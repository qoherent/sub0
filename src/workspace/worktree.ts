// @sigil implements design/workspace.sigil Workspace
//
// A git worktree for one task: prepared before its child starts, captured as one commit on its task
// branch when the child run ends, and discarded on request. It holds no state of its own: everything it
// needs is in git and in the arguments of each call.
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { isTaskId } from '../core/ids.js';
import { firstLine, GitMissingError, isLockError, runGit, type GitResult } from './git.js';

/** A workspace step that failed with a reason a person can act on. */
export class WorkspaceError extends Error {
  constructor(
    message: string,
    /** True when trying again later may work, such as a lock held by another git process. */
    readonly retryable = false,
    /** Cleanup error after preparation failed or was cancelled, when anything may remain. */
    readonly cleanupFailure?: string,
  ) {
    super(message);
    this.name = 'WorkspaceError';
  }
}

export interface WorktreesOptions {
  projectRoot: string;
  storeFolder: string;
  /** The wait between two tries of a call that failed on a held lock; defaults to 200. */
  retryDelayMs?: number;
}

export interface PrepareOptions {
  /** The start commit recorded when the worktree was first created, which a reused worktree keeps. */
  startCommit?: string;
  /** The commit a new branch is cut from instead of the head of the project root, resolved by `resolveBase`. */
  base?: string;
  /** Aborting it stops the preparation and removes what it made. */
  signal?: AbortSignal;
}

/** What `resolveBase` makes of a value the caller gave as a base. */
export interface ResolvedBase {
  commit: string;
  /** What to call it: the short name of a branch, tag or remote ref, else the full ref, else the short commit. */
  ref: string;
  /** Set when the value names the branch `subzero/<id>` of a well-formed task id. */
  taskId?: string;
}

export interface Prepared {
  /** The folder the child works in: the worktree, or the same folder inside it as the project root is inside the repository. */
  workingDirectory: string;
  /** The worktree itself. */
  path: string;
  branch: string;
  startCommit: string;
  /** The project root held uncommitted changes when the worktree was prepared, which the child does not see. */
  dirtyRoot: boolean;
}

export interface Captured {
  /** The tip of the task branch, when something changed and the worktree is on that branch. */
  commit?: string;
  /** The branch tip is not the start commit, or the tree held uncommitted changes. */
  changed: boolean;
  /** The worktree and its branch were removed because nothing changed. */
  removed: boolean;
  /** Why nothing was committed, or why the commit failed. */
  note?: string;
}

export interface DiscardReport {
  ok: boolean;
  /** Why the discard did not finish. Earlier steps may have succeeded. */
  refused?: string;
  /** Each step taken, in order. */
  steps: string[];
}

interface Listed {
  path: string;
  locked: boolean;
}

const AUTHOR = { name: 'subzero', email: 'subzero@localhost' };

export class Worktrees {
  private readonly retryDelayMs: number;

  constructor(private readonly options: WorktreesOptions) {
    this.retryDelayMs = options.retryDelayMs ?? 200;
  }

  /** Where the worktree of a task is: worktrees/<task id> of the store folder. */
  pathOf(taskId: string): string {
    mkdirSync(this.options.storeFolder, { recursive: true });
    return path.join(realpathSync(this.options.storeFolder), 'worktrees', taskId);
  }

  branchOf(taskId: string): string {
    return `subzero/${taskId}`;
  }

  /** Whether the directory of the worktree of a task exists and whether its branch does. */
  async state(taskId: string): Promise<{ directory: boolean; branch: boolean }> {
    return { directory: existsSync(this.pathOf(taskId)), branch: await this.hasBranch(this.branchOf(taskId)) };
  }

  /**
   * Make the worktree of a task ready: create it on the task branch cut from the base commit, else the head of the
   * project root, or reuse the one that exists, or add it again after its directory was lost. Anything the attempt created
   * is removed when it fails or is aborted, and the error says why.
   */
  async prepare(taskId: string, options: PrepareOptions = {}): Promise<Prepared> {
    const { signal } = options;
    const aborted = () => new WorkspaceError('the preparation of the worktree was cancelled');
    if (signal?.aborted) throw aborted();
    const root = await this.locate();
    const wt = this.pathOf(taskId);
    const branch = this.branchOf(taskId);
    const registered = await this.listed(wt);
    const cutFrom = options.base ?? root.head;
    let startCommit = options.startCommit ?? cutFrom;
    let createdWorktree = false;
    let createdBranch = false;

    try {
      if (registered !== undefined && existsSync(wt)) {
        if (!await this.matchesRepository(root.top, wt)) throw new WorkspaceError(unrecognizedWorktree(wt));
        if (!registered.locked) await this.lock(taskId, wt);
        return this.prepared(root, wt, branch, startCommit);
      }
      if (registered !== undefined) {
        // The directory is gone. A lock left by a crash would stop prune and add, so release it first.
        if (registered.locked) await this.git(root.top, ['worktree', 'unlock', wt]);
        await this.git(root.top, ['worktree', 'prune']);
      }
      mkdirSync(path.dirname(wt), { recursive: true });
      const hadBranch = await this.hasBranch(branch);
      // A directory that was already there is not ours to delete if the add fails.
      const existedBefore = existsSync(wt);
      createdWorktree = !existedBefore;
      createdBranch = !hadBranch;
      const added = hadBranch
        ? await this.git(root.top, ['worktree', 'add', wt, branch])
        : await this.git(root.top, ['worktree', 'add', '-b', branch, wt, cutFrom]);
      if (added.code !== 0) throw this.creationFailure(added);
      createdWorktree = true;
      if (!hadBranch) startCommit = cutFrom;
      if (signal?.aborted) throw aborted();
      await this.lock(taskId, wt);
      if (signal?.aborted) throw aborted();
      return this.prepared(root, wt, branch, startCommit);
    } catch (err) {
      let cleanupProblem: string | undefined;
      try {
        if (createdWorktree) cleanupProblem = await this.removeWithBranch(root.top, wt, createdBranch ? branch : undefined);
        else if (createdBranch) {
          const deleted = await this.git(root.top, ['branch', '-D', branch]);
          if (deleted.code !== 0 && await this.hasBranch(branch)) cleanupProblem = `could not delete the branch ${branch}: ${firstLine(deleted.stderr)}`;
        }
      } catch (cleanupError) {
        cleanupProblem = (cleanupError as Error).message;
      }
      if (cleanupProblem !== undefined) {
        throw new WorkspaceError(`${(err as Error).message}; cleanup failed: ${cleanupProblem}`, err instanceof WorkspaceError && err.retryable, cleanupProblem);
      }
      throw err;
    }
  }

  /**
   * Resolve the base value a caller gave to a commit, or undefined when it names none. A value that is empty, over
   * 256 characters, starts with a dash or holds a control character is refused before git sees it, so it can never
   * be read as an option.
   */
  async resolveBase(value: string): Promise<ResolvedBase | undefined> {
    if (value === '' || value.length > 256 || value.startsWith('-') || /[\u0000-\u001f\u007f]/.test(value)) return undefined;
    const root = await this.locate(false);
    const verified = await this.git(root.top, ['rev-parse', '--verify', '--quiet', `${value}^{commit}`]);
    const commit = verified.stdout.trim();
    if (verified.code !== 0 || commit === '') return undefined;
    const named = await this.git(root.top, ['rev-parse', '--symbolic-full-name', value]);
    const full = named.code === 0 ? named.stdout.trim().split('\n')[0] ?? '' : '';
    const short = /^refs\/(?:heads|tags|remotes)\/(.+)$/.exec(full);
    const ref = short !== null ? short[1]! : full.startsWith('refs/') ? full : commit.slice(0, 7);
    const own = /^refs\/heads\/subzero\/(.+)$/.exec(full);
    const taskId = own !== null && isTaskId(own[1]!) ? own[1]! : undefined;
    return { commit, ref, ...(taskId !== undefined ? { taskId } : {}) };
  }

  /**
   * Record what the child left when its run ended: commit it onto the task branch as subzero while the
   * worktree is still on that branch, and remove the worktree and branch when nothing changed.
   */
  async capture(taskId: string, startCommit: string): Promise<Captured> {
    const root = await this.locate(false);
    const wt = this.pathOf(taskId);
    const branch = this.branchOf(taskId);
    if (!existsSync(wt)) {
      const tip = await this.tip(root.top, branch);
      return {
        changed: tip !== undefined && tip !== startCommit,
        removed: false,
        note: `the worktree directory is missing (${wt}), so nothing was committed`,
      };
    }
    if (!await this.matchesRepository(root.top, wt)) {
      return { changed: true, removed: false, note: unrecognizedWorktree(wt) };
    }
    const head = await this.git(wt, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    const onBranch = head.code === 0 ? head.stdout.trim() : undefined;
    if (onBranch !== branch) {
      await this.unlock(wt);
      return {
        changed: true,
        removed: false,
        note: `the worktree is on ${onBranch ?? 'a detached HEAD'}, not ${branch}, so nothing was committed`,
      };
    }
    const status = await this.git(wt, ['status', '--porcelain', '--untracked-files=normal']);
    if (status.code !== 0) {
      // A failed status says nothing about the tree, so it must not read as clean and lead to its removal.
      await this.unlock(wt);
      return {
        changed: true,
        removed: false,
        note: `could not read the status of the worktree (${firstLine(status.stderr)}), so nothing was committed`,
      };
    }
    const dirty = status.stdout.trim() !== '';
    let note: string | undefined;
    if (dirty) {
      const message = `subzero: task ${taskId}`;
      const added = await this.git(wt, ['add', '-A']);
      const committed =
        added.code === 0
          ? await this.git(wt, ['-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-q', '-m', message], {
              GIT_AUTHOR_NAME: AUTHOR.name,
              GIT_AUTHOR_EMAIL: AUTHOR.email,
              GIT_COMMITTER_NAME: AUTHOR.name,
              GIT_COMMITTER_EMAIL: AUTHOR.email,
            })
          : added;
      if (committed.code !== 0) note = `could not commit the changes of the worktree: ${firstLine(committed.stderr)}`;
    }
    const tip = await this.tip(wt, 'HEAD');
    if (tip === undefined) {
      await this.unlock(wt);
      return {
        changed: true,
        removed: false,
        note: note ?? 'could not read the tip of the worktree, so nothing was recorded and the worktree was kept',
      };
    }
    const changed = dirty || tip !== startCommit;
    if (!changed) {
      const problem = await this.removeWithBranch(root.top, wt, branch);
      return problem === undefined
        ? { changed: false, removed: true }
        : { changed: false, removed: false, note: problem };
    }
    await this.unlock(wt);
    return { ...(note === undefined ? { commit: tip } : {}), changed: true, removed: false, ...(note !== undefined ? { note } : {}) };
  }

  /**
   * Remove the worktree and the task branch of a task. Unmerged commits and uncommitted changes are
   * refused unless forced, and a branch counts as merged only when the head of the project root reaches it.
   */
  async discard(taskId: string, options: { force?: boolean; startCommit?: string } = {}): Promise<DiscardReport> {
    const root = await this.locate(false);
    const wt = this.pathOf(taskId);
    const branch = this.branchOf(taskId);
    const registered = await this.listed(wt);
    const directory = existsSync(wt);
    const hasBranch = await this.hasBranch(branch);
    if (directory && (registered === undefined || !await this.matchesRepository(root.top, wt))) {
      return { ok: false, refused: unrecognizedWorktree(wt), steps: [] };
    }
    if (registered === undefined && !directory && !hasBranch) {
      return { ok: true, steps: [`nothing to remove: ${taskId} has no worktree and no branch`] };
    }

    const force = options.force === true;
    const reasons: string[] = [];
    const lostWorktree: string[] = [];
    const lostBranch: string[] = [];
    if (hasBranch) {
      const merged = await this.git(root.top, ['merge-base', '--is-ancestor', `refs/heads/${branch}`, 'HEAD']);
      if (merged.code > 1) {
        reasons.push(`could not determine whether the branch ${branch} is merged`);
        lostBranch.push(`could not determine whether deleting branch ${branch} may lose commits`);
      } else if (merged.code === 1) {
        const count = (await this.git(root.top, ['rev-list', '--count', `HEAD..refs/heads/${branch}`])).stdout.trim() || 'some';
        const plural = `commit${count === '1' ? '' : 's'}`;
        const split = options.startCommit !== undefined ? await this.commitSplit(root.top, branch, options.startCommit) : undefined;
        reasons.push(
          `the branch ${branch} holds ${count} ${plural} that the project root's HEAD does not reach` +
            (split !== undefined ? `: ${split.added} new since its start and ${split.inherited} inherited from its base ` : ' ') +
            `(a squash or rebase merge is not seen as merged)`,
        );
        const tip = (await this.tip(root.top, `refs/heads/${branch}`))?.slice(0, 7);
        lostBranch.push(
          `lost ${count} ${plural} that the project root's HEAD does not reach` + (tip !== undefined ? ` (the branch tip was ${tip})` : ''),
        );
      }
    }
    if (directory) {
      // The child can switch branches or detach HEAD. The task branch alone then does
      // not describe the commit the worktree would leave behind when removed.
      const currentBranch = await this.git(wt, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
      const onBranch = currentBranch.code === 0 ? currentBranch.stdout.trim() : undefined;
      if (onBranch !== branch) {
        const head = await this.tip(wt, 'HEAD');
        if (head === undefined) {
          reasons.push('the worktree HEAD could not be read');
          lostWorktree.push('the worktree HEAD could not be read; commits may become unreachable');
        }
        else {
          const merged = await this.git(root.top, ['merge-base', '--is-ancestor', head, 'HEAD']);
          if (merged.code === 1) {
            const label = onBranch === undefined ? 'a detached HEAD' : `branch ${onBranch}`;
            reasons.push(`the worktree is on ${label} at ${head.slice(0, 7)}, which the project root's HEAD does not reach`);
            if (onBranch === undefined) lostWorktree.push(`detached HEAD commit ${head.slice(0, 7)} may become unreachable`);
          } else if (merged.code !== 0) {
            reasons.push('could not determine whether the worktree HEAD is merged');
            lostWorktree.push(`could not determine whether worktree HEAD ${head.slice(0, 7)} is merged; commits may become unreachable`);
          }
        }
      }
      const status = await this.git(wt, ['status', '--porcelain', '--untracked-files=normal']);
      if (status.code !== 0) {
        reasons.push('the status of the worktree could not be read');
        lostWorktree.push('the status of the worktree could not be read; uncommitted changes may be lost');
      }
      else if (status.stdout.trim() !== '') {
        reasons.push('the worktree has uncommitted changes');
        lostWorktree.push('lost the uncommitted changes of the worktree');
      }
    }
    if (!force && reasons.length > 0) {
      return { ok: false, refused: `${reasons.join('; ')}; pass force to discard it and risk losing work`, steps: [] };
    }

    const steps: string[] = [];
    let ok = true;
    if (registered?.locked === true) {
      await this.unlock(wt);
      steps.push('unlocked the worktree');
    }
    if (directory) {
      const problem = await this.forceRemove(root.top, wt);
      if (problem !== undefined) {
        const risks = lostWorktree.map((item) => item === 'lost the uncommitted changes of the worktree'
          ? 'uncommitted changes may have been lost' : item);
        return { ok: false, refused: [...steps, problem, ...risks].join('; '), steps };
      }
      steps.push('removed the worktree');
      if (force) steps.push(...lostWorktree);
    }
    const pruned = await this.git(root.top, ['worktree', 'prune']);
    if (pruned.code !== 0) {
      const problem = `could not prune the worktree record: ${firstLine(pruned.stderr)}`;
      return { ok: false, refused: [...steps, problem].join('; '), steps };
    }
    steps.push('pruned stale worktree records');
    if (hasBranch) {
      const deleted = await this.git(root.top, ['branch', '-D', branch]);
      if (deleted.code === 0) {
        steps.push(`deleted the branch ${branch}`);
        if (force) steps.push(...lostBranch);
      }
      else {
        ok = false;
        steps.push(`could not delete the branch ${branch}: ${firstLine(deleted.stderr)}`);
      }
    }
    return { ok, steps };
  }

  private async git(cwd: string, args: string[], env: Record<string, string> = {}): Promise<GitResult> {
    try {
      return await runGit(cwd, args, { env, retryDelayMs: this.retryDelayMs });
    } catch (err) {
      if (err instanceof GitMissingError) throw new WorkspaceError(err.message);
      throw err;
    }
  }

  /**
   * The commits of a task branch that are new since its start commit and the commits that came from its base, when the
   * start commit is not reachable from the head of the project root. Undefined when it is reachable, or when git cannot say.
   */
  private async commitSplit(top: string, branch: string, startCommit: string): Promise<{ added: string; inherited: string } | undefined> {
    const reached = await this.git(top, ['merge-base', '--is-ancestor', startCommit, 'HEAD']);
    if (reached.code !== 1) return undefined;
    const added = await this.git(top, ['rev-list', '--count', `${startCommit}..refs/heads/${branch}`]);
    const inherited = await this.git(top, ['rev-list', '--count', `HEAD..${startCommit}`]);
    if (added.code !== 0 || inherited.code !== 0 || added.stdout.trim() === '' || inherited.stdout.trim() === '') return undefined;
    return { added: added.stdout.trim(), inherited: inherited.stdout.trim() };
  }

  /** The repository of the project root, its relative folder and head; refuses a folder git cannot make a worktree of. */
  private async locate(needHead = true): Promise<{ top: string; prefix: string; head: string; dirty: boolean }> {
    const root = this.options.projectRoot;
    const bare = await this.git(root, ['rev-parse', '--is-bare-repository']);
    if (bare.code !== 0) {
      throw new WorkspaceError(
        /not a git repository/.test(bare.stderr) ? 'the project root is not inside a git repository' : `git could not read the project root: ${firstLine(bare.stderr)}`,
      );
    }
    if (bare.stdout.trim() === 'true') throw new WorkspaceError('the project root is in a bare repository, which has no files to give a child');
    const top = await this.git(root, ['rev-parse', '--show-toplevel']);
    if (top.code !== 0) throw new WorkspaceError(`git could not find the top of the repository: ${firstLine(top.stderr)}`);
    if (!needHead) return { top: top.stdout.trim(), prefix: '', head: '', dirty: false };
    const prefix = (await this.git(root, ['rev-parse', '--show-prefix'])).stdout.trim();
    const head = await this.git(root, ['rev-parse', '--verify', 'HEAD']);
    if (head.code !== 0) throw new WorkspaceError('the repository has no commits yet, so a worktree has nothing to start from');
    const status = await this.git(root, ['status', '--porcelain', '--untracked-files=normal']);
    return { top: top.stdout.trim(), prefix, head: head.stdout.trim(), dirty: status.stdout.trim() !== '' };
  }

  private prepared(root: { prefix: string; dirty: boolean }, wt: string, branch: string, startCommit: string): Prepared {
    return { workingDirectory: path.resolve(wt, root.prefix), path: wt, branch, startCommit, dirtyRoot: root.dirty };
  }

  private async lock(taskId: string, wt: string): Promise<void> {
    await this.git(wt, ['worktree', 'lock', '--reason', `subzero task ${taskId}`, wt]);
  }

  private async unlock(wt: string): Promise<void> {
    await this.git(this.options.projectRoot, ['worktree', 'unlock', wt]);
  }

  private async hasBranch(branch: string): Promise<boolean> {
    return (await this.git(this.options.projectRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).code === 0;
  }

  private async tip(cwd: string, ref: string): Promise<string | undefined> {
    const result = await this.git(cwd, ['rev-parse', '--verify', '--quiet', ref]);
    return result.code === 0 ? result.stdout.trim() : undefined;
  }

  /** Check both ends of Git's worktree link without following an alias at the task path. */
  private async matchesRepository(top: string, wt: string): Promise<boolean> {
    const checkout = await this.git(wt, ['rev-parse', '--show-toplevel', '--absolute-git-dir']);
    const [checkoutTop, gitDir] = checkout.stdout.trimEnd().split('\n');
    const intended = path.join(normalize(path.dirname(wt)), path.basename(wt));
    if (checkout.code !== 0 || !checkoutTop || !gitDir || normalize(checkoutTop) !== intended) return false;

    const repo = await this.git(top, ['rev-parse', '--git-common-dir']);
    if (repo.code !== 0) return false;
    const worktreeRecords = path.join(normalize(path.resolve(top, repo.stdout.trimEnd())), 'worktrees');
    if (normalize(path.dirname(gitDir)) !== worktreeRecords) return false;
    try {
      const backlink = readFileSync(path.join(gitDir, 'gitdir'), 'utf8').trimEnd();
      return path.resolve(gitDir, backlink) === path.join(intended, '.git');
    } catch {
      return false;
    }
  }

  /** The worktree of a path as `git worktree list` reports it, or undefined when git does not list it. */
  private async listed(wt: string): Promise<Listed | undefined> {
    const result = await this.git(this.options.projectRoot, ['worktree', 'list', '--porcelain']);
    if (result.code !== 0) return undefined;
    const wanted = normalize(wt);
    for (const block of result.stdout.split('\n\n')) {
      const lines = block.split('\n');
      const first = lines.find((line) => line.startsWith('worktree '));
      if (first !== undefined && normalize(first.slice('worktree '.length)) === wanted) {
        return { path: wt, locked: lines.some((line) => line === 'locked' || line.startsWith('locked ')) };
      }
    }
    return undefined;
  }

  private creationFailure(result: GitResult): WorkspaceError {
    if (isLockError(result.stderr)) return new WorkspaceError('git is busy because another git process holds a lock on the repository; try again', true);
    return new WorkspaceError(`could not create the worktree: ${firstLine(result.stderr)}`);
  }

  /** Let Git remove a registered worktree, including a locked or dirty one. */
  private async forceRemove(top: string, wt: string): Promise<string | undefined> {
    if (!existsSync(wt)) return undefined;
    const removed = await this.git(top, ['worktree', 'remove', '--force', '--force', wt]);
    if (removed.code !== 0) return `could not remove the worktree: ${firstLine(removed.stderr)}; the worktree may be partially removed`;
    return undefined;
  }

  private async removeWorktree(top: string, wt: string): Promise<string | undefined> {
    await this.git(top, ['worktree', 'unlock', wt]);
    const problem = await this.forceRemove(top, wt);
    if (problem !== undefined) return problem;
    const pruned = await this.git(top, ['worktree', 'prune']);
    return pruned.code === 0 ? undefined : `could not prune the worktree record: ${firstLine(pruned.stderr)}`;
  }

  /** Remove a worktree and its branch: what a failed or aborted preparation made, or a task that changed nothing. */
  private async removeWithBranch(top: string, wt: string, branch: string | undefined): Promise<string | undefined> {
    const problem = await this.removeWorktree(top, wt);
    if (problem !== undefined) return problem;
    if (branch !== undefined) {
      const deleted = await this.git(top, ['branch', '-D', branch]);
      if (deleted.code !== 0 && await this.hasBranch(branch)) return `could not delete the branch ${branch}: ${firstLine(deleted.stderr)}`;
    }
    return undefined;
  }
}

function unrecognizedWorktree(wt: string): string {
  return `${wt} is not the registered task worktree; check what is at that path`;
}

/** A path as git reports it: symbolic links resolved where the path exists, else through its parent. */
function normalize(file: string): string {
  try {
    return realpathSync.native(file);
  } catch {
    try {
      return path.join(realpathSync.native(path.dirname(file)), path.basename(file));
    } catch {
      return path.resolve(file);
    }
  }
}

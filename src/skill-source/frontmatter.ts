import { parse as parseYaml } from 'yaml';

/** The `name` and `description` of a SKILL.md frontmatter, trimmed; an empty string stands for a missing or non-text value. */
export function frontmatter(text: string): { name: string; description: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (match === null) return { name: '', description: '' };
  try {
    const doc = parseYaml(match[1]!) as Record<string, unknown> | null;
    const pick = (key: string) => (typeof doc?.[key] === 'string' ? (doc[key] as string).trim() : '');
    return { name: pick('name'), description: pick('description') };
  } catch {
    return { name: '', description: '' };
  }
}

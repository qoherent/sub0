// @sigil implements design/pi-extension.sigil PiExtension (parent tool names)
//
// Tool-name descriptors shared by host adapters (pi and MCP) so coordinator reply helpers
// emit the exact tool names exposed by the active parent host.

export interface ParentToolNames {
  await: string;
  continue: string;
  cancel: string;
  tasks: string;
}

export const PI_TOOL_NAMES: ParentToolNames = {
  await: 'subzero_await',
  continue: 'subzero_continue',
  cancel: 'subzero_cancel',
  tasks: 'subzero_tasks',
};

export const MCP_PARENT_TOOL_NAMES: ParentToolNames = {
  await: 'await',
  continue: 'continue',
  cancel: 'cancel',
  tasks: 'tasks',
};

// Shared by the source freshness gate and the installed CLI. Paths refer to
// the merged resource array so they also work with directory-based plugins.
export const WORKBENCH_BLOCK_TYPE = 'workbench-action-bar';

export function workbenchIssues(root, surface) {
  const verbs = new Set(surface.verbs);
  const keys = new Set(surface.recognizedArgKeys);
  /** @type {{path:string, message:string, expected:string, agentInstruction:string}[]} */
  const issues = [];

  function check(action, path) {
    const click = action?.onClick;
    if (click == null) return; // Display-only action.
    const label = action.code || action.id || action.label || '(unnamed action)';
    function report(suffix, message, expected, agentInstruction) {
      issues.push({ path: path + suffix, message: 'action ' + JSON.stringify(label) + ': ' + message,
        expected, agentInstruction });
    }
    if (typeof click.action !== 'string') {
      report('/action', 'onClick.action must be a STRING verb', surface.verbs.join(' | '),
        'Use a workbench string verb with args, e.g. command.execute with args.command.');
      return;
    }
    if (!verbs.has(click.action)) {
      report('/action', 'unknown workbench action "' + click.action + '"', surface.verbs.join(' | '),
        'Choose a workbench verb from the action catalog.');
      return;
    }
    const args = click.args;
    if (click.action === 'command.execute' && !(args?.command || args?.commandCode)) {
      report('/args', 'command.execute requires args.command (or args.commandCode).',
        'command or commandCode', 'Set args.command to the command code.');
    }
    if (click.action === 'state.set' || args == null) return;
    if (typeof args !== 'object' || Array.isArray(args)) {
      report('/args', 'Invalid action arguments', 'object', 'Pass named arguments in an object.');
      return;
    }
    for (const key of Object.keys(args)) {
      if (keys.has(key)) continue;
      const hint = key === 'refresh' ? 'Did you mean "reload"? Rename refresh to reload.' :
        'Remove the unsupported argument or use a recognized key.';
      report('/args/' + escapeKey(key), 'unknown arg "' + key + '" on ' + click.action +
        ' — the runtime silently ignores it. ' + hint,
        key === 'refresh' ? 'reload' : surface.recognizedArgKeys.join(' | '), hint);
    }
  }

  function escapeKey(key) {
    return key.replaceAll('~', '~0').replaceAll('/', '~1');
  }
  function walk(node, path) {
    if (!node || typeof node !== 'object') return;
    if ((node.blockType || node.type) === WORKBENCH_BLOCK_TYPE && Array.isArray(node.actions)) {
      node.actions.forEach((action, index) => check(action, path + '/actions/' + index + '/onClick'));
    }
    for (const [key, child] of Object.entries(node)) walk(child, path + '/' + escapeKey(key));
  }
  walk(root, '');
  return issues;
}

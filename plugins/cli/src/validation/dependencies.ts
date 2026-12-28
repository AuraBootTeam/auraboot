import { rcompare, satisfies, valid, validRange } from 'semver';
import { loadPlugin, type PluginFiles } from '../utils/plugin-loader.js';

function requirements(plugin: PluginFiles) {
  return (plugin.manifest.dependencies ?? []).map(d => {
    const id = typeof d === 'string' ? d : d.pluginId;
    const range = typeof d === 'string' ? '*' : d.version ?? '*';
    if (!id?.trim() || !range.trim() || !validRange(range)) throw new Error('Invalid dependency ' + id + ' ' + range);
    return { id, range, owner: plugin.manifest.pluginId };
  }).sort((a, b) => a.id.localeCompare(b.id, 'en'));
}

// Resolve the entire closure before any network call. A later sibling can
// impose a tighter range, so retry lower candidates on a downstream conflict.
export function resolveGraph(root: PluginFiles, directories: string[]) {
  const candidates = new Map<string, PluginFiles[]>();
  for (const dir of directories) {
    const plugin = loadPlugin(dir);
    const { pluginId, version } = plugin.manifest;
    const pool = candidates.get(pluginId) ?? [];
    if (pool.some(p => p.manifest.version === version)) throw new Error('Ambiguous dependency: ' + pluginId + '@' + version);
    candidates.set(pluginId, [...pool, plugin]);
  }
  const rootId = root.manifest.pluginId;
  function solve(queue: ReturnType<typeof requirements>, selected: Map<string, PluginFiles>): PluginFiles[] {
    const [need, ...rest] = queue;
    if (!need) {
      const ordered: PluginFiles[] = [], done = new Set<string>();
      function visit(id: string, path: string[]) {
        if (path.includes(id)) throw new Error('Dependency cycle: ' + [...path, id].join(' -> '));
        if (done.has(id)) return;
        const plugin = selected.get(id)!;
        for (const edge of requirements(plugin)) visit(edge.id, [...path, id]);
        done.add(id);
        ordered.push(plugin);
      }
      visit(rootId, []);
      return ordered;
    }
    const { id, range, owner } = need;
    const chosen = selected.get(id);
    const pool = chosen ? [chosen] : candidates.get(id);
    if (!pool) throw new Error('Missing dependency: ' + owner + ' requires ' + id + '@' + range);
    const choices = pool.filter(p => valid(p.manifest.version) && satisfies(p.manifest.version, range))
      .sort((a, b) => rcompare(a.manifest.version, b.manifest.version));
    if (!choices.length) throw new Error('Incompatible dependency: ' + owner + ' requires ' + id + '@' + range +
      ', available ' + pool.map(p => p.manifest.version).join(', '));
    if (chosen) return solve(rest, selected);
    let failure;
    for (const candidate of choices) {
      try {
        return solve([...rest, ...requirements(candidate)], new Map(selected).set(id, candidate));
      } catch (error) { failure = error; }
    }
    throw failure;
  }
  const order = solve(requirements(root), new Map([[rootId, root]]));
  for (const id of candidates.keys()) {
    if (id === rootId || !order.some(p => p.manifest.pluginId === id)) throw new Error('Undeclared dependency: ' + id);
  }
  return order;
}

export function loadDependencies(plugin: PluginFiles, dirs: string[]) {
  return resolveGraph(plugin, dirs).slice(0, -1);
}

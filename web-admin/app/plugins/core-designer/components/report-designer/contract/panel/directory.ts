import type { DepartmentTree } from '~/shared/services/organizationService';

export type DirectoryRow = { value: string; label: string; parent?: string };

export function directoryIndex(roots: DepartmentTree, includeRoots: boolean, search: string) {
  const names = new Map<string, string>();
  const matches: DirectoryRow[] = [];
  const pending = [...roots].reverse();
  const needle = search.trim().toLowerCase();
  while (pending.length) {
    const node = pending.pop()!;
    if (includeRoots || node.parentPid) {
      names.set(node.pid, node.name);
      if (node.name.toLowerCase().includes(needle))
        matches.push({ value: node.pid, label: node.name, parent: node.parentPid ?? undefined });
    }
    for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i]);
  }
  return { matches, names };
}

export function directoryPage(index: ReturnType<typeof directoryIndex>, page: number) {
  const end = (page + 1) * 20;
  return { rows: index.matches.slice(end - 20, end), more: index.matches.length > end };
}

export function departmentChoices(roots: DepartmentTree) {
  const names = new Map<string, string>();
  const matches: DirectoryRow[] = [];
  const pending = roots.map((node) => ({ node, path: '' })).reverse();
  while (pending.length) {
    const { node, path } = pending.pop()!;
    if (names.has(node.pid)) continue;
    const label = path ? path + ' / ' + node.name : node.name;
    names.set(node.pid, label);
    matches.push({ value: node.pid, label });
    for (let i = node.children.length - 1; i >= 0; i--)
      pending.push({ node: node.children[i], path: label });
  }
  return { matches, names };
}

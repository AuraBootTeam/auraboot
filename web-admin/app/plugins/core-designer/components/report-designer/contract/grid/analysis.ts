export type Path = (string | null)[];
export type Query = {
  sheet: number;
  path: Path;
  minimum: string;
  maximum: string;
  details: boolean;
  page: number;
};
export type Group = { path: Path; count: number; total: string };
export type Target = {
  title: string;
  pid: string;
  revision: number;
  publication: number;
  parameters: Record<string, string>;
};
export type Tab = { index: number; label: string; trigger?: string };
export type Output = {
  tabs: Tab[];
  target?: Target;
  metric?: string;
  data?: {
    labels: string[];
    options: Path[];
    groups: Group[];
    count: number;
    total: string;
    ancestors?: string[];
    columns: string[];
    rows: Path[];
    page: number;
  };
};
export const initial = (sheet: number): Query => ({
  sheet,
  path: [],
  minimum: '',
  maximum: '',
  details: false,
  page: 0,
});
export function cascade(q: Query, i: number, value?: string | null): Query {
  const path = q.path.slice(0, i);
  if (value !== undefined) path.push(value);
  return { ...q, path, page: 0 };
}
export function visible(groups: Group[], depth: number, expanded: Set<string>) {
  const byParent = new Map<string, Group[]>();
  for (const row of groups) {
    const parent = JSON.stringify(row.path.slice(0, -1));
    const list = byParent.get(parent) ?? [];
    list.push(row);
    byParent.set(parent, list);
  }
  const result: Group[] = [];
  function visit(row: Group) {
    result.push(row);
    const key = JSON.stringify(row.path);
    if (expanded.has(key)) byParent.get(key)?.forEach(visit);
  }
  groups.filter((r) => r.path.length === depth + 1).forEach(visit);
  return result;
}

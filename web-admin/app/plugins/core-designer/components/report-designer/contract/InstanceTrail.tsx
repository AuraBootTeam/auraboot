import { useMemo, useState } from 'react';
import { useLabel, inputClass, buttonClass } from './grid/GridSetup';
import type { Graph } from './lineage';

export function InstanceTrail({
  graph,
  current,
  position,
}: {
  graph: Graph;
  current: number;
  position?: string;
}) {
  const t = useLabel();
  const snapshot = graph.instances!;
  const entries = useMemo(() => snapshot.instances ?? [], [snapshot]);
  const target = graph.nodes?.[current].target;
  const { roots, names, nested, templates } = useMemo(() => {
    const templates = new Map<string, number[]>();
    const roots: number[] = [],
      names = new Map<string, string>(),
      nested = new Map<number, number[]>();
    for (const node of graph.nodes ?? [])
      if (node.target && node.label && ['CELL', 'CHILD', 'WINDOW'].includes(node.kind ?? '')) {
        names.set(node.target, node.label);
        templates.set(node.target, node.inputs ?? []);
      }
    entries.forEach((item, i) => {
      if (item.container === -1 && item.target === target) roots.push(i);
      if (item.container != null && item.container >= 0) {
        const siblings = nested.get(item.container) ?? [];
        siblings.push(i);
        nested.set(item.container, siblings);
      }
    });
    return { roots, names, nested, templates };
  }, [graph, target, entries]);
  const [root, select] = useState<number | undefined>(() =>
    position ? roots.find((i) => entries[i].positions?.includes(position.split(':')[0])) : roots[0],
  );
  const [path, follow] = useState<number[]>(() => {
    if (!position || root == null) return [];
    const trail: number[] = [];
    let owner = root;
    const pieces = position.split(':');
    for (let depth = 1; depth < pieces.length; depth++) {
      const prefix = pieces.slice(0, depth + 1).join(':');
      const child = nested.get(owner)?.find((i) => entries[i].positions?.includes(prefix));
      if (child == null) break;
      trail.push(child);
      owner = child;
    }
    return trail;
  });
  const active = path.at(-1) ?? root;
  const item = active == null ? undefined : entries[active];
  const possible =
    item?.container === -1
      ? (templates.get(item.target ?? '') ?? []).flatMap((i) => {
          const n = graph.nodes?.[i];
          return n?.target && names.has(n.target) ? [names.get(n.target)!] : [];
        })
      : item?.possibleCells;
  function title(i: number) {
    const v = entries[i];
    const name = v.container === -1 ? names.get(v.target ?? '') : undefined;
    return [
      name ?? t('子表', 'Child') + ' ' + v.childAddress,
      t('行', 'Row') + ' ' + v.row,
      t('列', 'Column') + ' ' + v.column,
    ].join(' · ');
  }
  function links(label: string, list: number[] = [], test: string) {
    return (
      list.length > 0 && (
        <div
          data-testid={test}
          className="flex max-h-44 flex-wrap items-center gap-1 overflow-auto"
        >
          <strong>{label}</strong>
          {list.map((i) => (
            <button
              key={i}
              type="button"
              className={buttonClass}
              disabled={i === active || path.includes(i) || i === root}
              onClick={() => follow([...path, i])}
            >
              {title(i)}
            </button>
          ))}
        </div>
      )
    );
  }
  return (
    <section
      data-testid="instance-trail"
      className="my-2 space-y-2 rounded-md border border-blue-200 bg-white p-3 text-sm"
    >
      <label>
        {t('封存实例', 'Sealed instance')}{' '}
        <select
          className={inputClass}
          value={root ?? ''}
          onChange={(e) => {
            select(Number(e.target.value));
            follow([]);
          }}
        >
          {root == null && (
            <option value="" disabled>
              {t('未记录此坐标', 'Position not recorded')}
            </option>
          )}
          {roots.map((i) => (
            <option key={i} value={i}>
              {title(i)}
            </option>
          ))}
        </select>
      </label>
      {snapshot.truncated && (
        <p role="status">
          {t(
            '已达到实例或依赖记录上限，以下链路可能不完整。',
            'Trace limit reached. Dependencies may be incomplete.',
          )}
        </p>
      )}
      {item && active != null && (
        <>
          {path.length > 0 && (
            <div>
              <button
                type="button"
                className={buttonClass}
                onClick={() => follow(path.slice(0, -1))}
              >
                {t('返回上一步', 'Back')}
              </button>{' '}
              {title(active)}
            </div>
          )}
          {!!possible?.length && (
            <p data-testid="instance-possible" className="max-h-24 overflow-auto">
              {t('模板可能读取的格子', 'Possible template cells')} · {possible.join(' · ')}
            </p>
          )}
          {links(t('父格', 'Parents'), item.parents, 'instance-parents')}
          {links(t('实际读取', 'Actual reads'), item.reads, 'instance-reads')}
          {links(t('格式条件读取', 'Formatting reads'), item.conditions, 'instance-conditions')}
          {links(t('关联子表实例', 'Nested instances'), nested.get(active), 'instance-children')}
          {!item.reads?.length &&
            !item.conditions?.length &&
            !nested.has(active) &&
            !item.truncated && (
              <p>{t('此实例没有读取其他格的值。', 'No other cell values were read.')}</p>
            )}
          {item.truncated && <p>{t('此实例的依赖已截断', 'This instance was truncated')}</p>}
        </>
      )}
    </section>
  );
}

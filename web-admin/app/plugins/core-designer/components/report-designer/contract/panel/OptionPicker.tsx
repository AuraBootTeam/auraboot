import { type DirectoryRow as Row } from './directory';
import { useEffect, useState } from 'react';
import { request } from '../../services/reportDesignerService';
import type { PanelControl } from '../report';
import type { Values, Value } from './engine';
import { buttonClass as button, inputClass as input, useLabel } from '../grid/GridSetup';
export type Publication = { pid: string; revision: number; publication?: number };

type Options = { rows: Row[]; more: boolean; resolved?: Row[] };
async function directoryRows(
  widget: string,
  search: string,
  page: number,
  selected: string[],
  signal: AbortSignal,
  after?: Pick<Row, 'label' | 'value'>,
): Promise<Options> {
  if (widget === 'member') {
    const { searchTenantMembers } = await import('~/shared/services/tenantMemberSearchService');
    const members = await searchTenantMembers({
      pageNum: page + 1,
      pageSize: 20,
      status: 'active',
      ...(search.trim() ? { keyword: search.trim() } : {}),
    });
    return {
      rows: members.flatMap((m) => {
        const user = m.user;
        const label = user?.realName || user?.username || user?.email;
        return user?.pid && label ? [{ value: user.pid, label }] : [];
      }),
      more: members.length === 20,
    };
  }
  return request<Options>('/api/org/departments/options', {
    method: 'POST',
    signal,
    body: JSON.stringify({
      includeRoots: widget === 'organization',
      search,
      page,
      selected,
      after,
    }),
  });
}
type Props = {
  parameter: string;
  label: string;
  multiple: boolean;
  widget: PanelControl['widget'];
  spec?: NonNullable<PanelControl['lookup']>;
  report?: Publication;
  values: Values;
  update: (v: Value) => void;
};
function keys(v?: Value) {
  return Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : [];
}
function tree(rows: Row[]) {
  const children = new Map<string, Row[]>(),
    seen = new Set<string>(),
    out: { row: Row; depth: number }[] = [];
  for (const r of rows)
    if (r.parent) {
      const list = children.get(r.parent) ?? [];
      list.push(r);
      children.set(r.parent, list);
    }
  function visit(row: Row, depth: number) {
    if (seen.has(row.value)) return;
    seen.add(row.value);
    out.push({ row, depth });
    for (const child of children.get(row.value) ?? []) visit(child, depth + 1);
  }
  for (const row of rows)
    if (!row.parent || !rows.some((r) => r.value === row.parent)) visit(row, 0);
  for (const row of rows) visit(row, 0);
  return out;
}
export function OptionPicker(props: Props) {
  const parents = keys(props.spec?.dependsOn ? props.values[props.spec.dependsOn] : undefined);
  return (
    <Results
      key={JSON.stringify([props.report, parents, props.parameter, props.widget, props.spec])}
      {...props}
      parents={parents}
    />
  );
}
function Results({
  report,
  parameter,
  spec,
  widget,
  label,
  values,
  parents,
  multiple,
  update,
}: Props & { parents: string[] }) {
  const t = useLabel(),
    selected = keys(values[parameter]);
  const [search, filter] = useState(''),
    [trail, go] = useState<Pick<Row, 'value' | 'label'>[]>([]),
    [data, set] = useState<Options & { key: string }>(),
    [fail, error] = useState(''),
    [retry, reload] = useState(0);
  const disabled = !!spec?.dependsOn && !parents.length;
  const directory = widget !== 'lookup';
  const enabled = directory || !!report;
  const url = report?.publication
    ? '/api/report-library/options'
    : '/api/report-definitions/options';
  const page = trail.length;
  const pinned = JSON.stringify(
    widget === 'organization' || widget === 'department' ? selected : [],
  );
  const after = widget === 'member' ? undefined : trail.at(-1);
  const body = JSON.stringify({
    report,
    query: { parameter, parents, search, page, after },
  });
  useEffect(() => {
    if (!enabled || disabled) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void (
        directory
          ? directoryRows(widget, search, page, JSON.parse(pinned), controller.signal, after)
          : request<Options>(url, {
              method: 'POST',
              body,
              signal: controller.signal,
            })
      )
        .then((result) => {
          if (!controller.signal.aborted) {
            error('');
            set({ ...result, key: body + pinned });
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) error(body + pinned);
        });
    }, 180);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [body, disabled, enabled, retry, url, directory, widget, search, page, pinned, after]);
  if (disabled) return <span>{t('请先选择上级', 'Select the parent first')}</span>;
  if (!enabled)
    return <span>{t('保存后按当前权限加载候选项', 'Save to load authorized options')}</span>;
  const active = data?.key === body + pinned && fail !== body + pinned ? data : undefined;
  const current = active;
  const labels = selected.flatMap(
    (key) => active?.resolved?.find((r) => r.value === key)?.label ?? [],
  );
  return (
    <div
      data-testid="option-picker"
      aria-busy={!current && fail !== body + pinned}
      className="space-y-2"
    >
      <input
        type="search"
        className={input}
        aria-label={label + t('搜索', ' search')}
        value={search}
        maxLength={100}
        onChange={(e) => {
          filter(e.target.value);
          go([]);
        }}
      />
      <button type="button" className={button} onClick={() => update('')}>
        {t('重置筛选', 'Clear filter')}
      </button>
      {selected.length > 0 && (
        <div className="text-xs break-words text-slate-500">
          {t('已选', 'Selected')} {selected.length}
          {labels.length > 0 && (
            <span data-testid="directory-selection"> · {labels.join(t('、', ', '))}</span>
          )}
        </div>
      )}
      {fail === body + pinned ? (
        <button
          type="button"
          className={button}
          onClick={() => {
            error('');
            reload(retry + 1);
          }}
        >
          {t('候选读取失败，重试', 'Options unavailable, retry')}
        </button>
      ) : !current ? (
        <span>{t('加载中', 'Loading')}</span>
      ) : (
        <>
          <div className="max-h-48 overflow-auto">
            {!current.rows.length && <span>{t('无匹配项', 'No matches')}</span>}
            {tree(current.rows).map(({ row, depth }) => (
              <label
                key={row.value}
                className="flex items-center gap-2 py-1"
                style={{ paddingLeft: depth * 12 }}
              >
                <input
                  type={multiple ? 'checkbox' : 'radio'}
                  checked={selected.includes(row.value)}
                  disabled={multiple && selected.length >= 100 && !selected.includes(row.value)}
                  onChange={(e) =>
                    update(
                      !multiple
                        ? row.value
                        : e.target.checked
                          ? [...selected, row.value]
                          : selected.filter((k) => k !== row.value),
                    )
                  }
                />
                {row.label}
              </label>
            ))}
          </div>
          {(page > 0 || current.more) && (
            <div>
              <button
                type="button"
                className={button}
                disabled={!page}
                onClick={() => go(trail.slice(0, -1))}
              >
                {t('上一页', 'Previous')}
              </button>{' '}
              {page + 1}{' '}
              <button
                type="button"
                className={button}
                disabled={!current.more}
                onClick={() => {
                  const last = current.rows.at(-1);
                  if (last) go([...trail, { label: last.label, value: last.value }]);
                }}
              >
                {t('下一页', 'Next')}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

import { businessName } from './SemanticExplorer';
import { useEffect, useState } from 'react';
import { api, type CatalogSource } from './catalog';
import { request } from '../services/reportDesignerService';
import { inputClass as input, buttonClass as btn, useLabel } from './grid/GridSetup';
import { uid } from './grid/commands';
import type { Dataset, Measure, Field } from './report';
export type Add = (ds: Dataset, metrics: Measure[]) => void;
export const labelId = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
export function CatalogPanel({
  mode,
  used,
  add,
  close,
}: {
  mode: 'queries' | 'semantic';
  used: string[];
  add: Add;
  close: () => void;
}) {
  const t = useLabel();
  const semantic = mode === 'semantic';
  const [options, set] = useState<CatalogSource[]>();
  const [error, fail] = useState(false);
  const [source, select] = useState<CatalogSource>();
  const [busy, lock] = useState(false);
  const [id, identify] = useState(used.length ? 'details' : 'main');
  const [fields, pick] = useState<Field[]>([]);
  const [metrics, choose] = useState<string[]>([]);
  const [filter, target] = useState('');
  const [value, fill] = useState('');
  useEffect(() => {
    let live = true;
    request<CatalogSource[]>(api + '/' + mode)
      .then((v) => {
        if (live) set(v);
      })
      .catch(() => {
        if (live) fail(true);
      });
    return () => {
      live = false;
    };
  }, [mode]);
  const grain = fields.filter((f) => !f.nullable).map((f) => f.id);
  return (
    <fieldset className="space-y-3" disabled={busy}>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1">
          {t('数据集编码', 'Dataset code')}
          <input className={input} value={id} onChange={(e) => identify(e.target.value)} />
        </label>
        <label className="grid gap-1">
          {semantic ? t('语义模型', 'Semantic model') : t('已发布查询', 'Published query')}
          <select
            className={input}
            value={source?.code ?? ''}
            onChange={async (e) => {
              const code = e.target.value;
              pick([]);
              choose([]);
              target('');
              fill('');
              select(undefined);
              fail(false);
              if (!code) return;
              lock(true);
              try {
                select(
                  semantic
                    ? options?.find((o) => o.code === code)
                    : await request<CatalogSource>(api + '/queries/' + encodeURIComponent(code)),
                );
              } catch {
                fail(true);
              } finally {
                lock(false);
              }
            }}
          >
            <option value="">
              {!options || busy
                ? t('读取中…', 'Loading…')
                : options.length
                  ? t('选择来源', 'Choose source')
                  : t('没有可用来源', 'No sources')}
            </option>
            {options?.map((o) => (
              <option key={o.code} value={o.code}>
                {o.title} · {o.code} v{o.version}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && <p role="alert">{t('读取失败，请核对来源权限。', 'Check source permissions.')}</p>}
      {source && (
        <>
          <div className="max-h-64 divide-y overflow-auto">
            {source.fields
              .filter((f) => labelId.test(f.id))
              .map((c) => {
                const f = fields.find((x) => x.id === c.id);
                const update = (patch: Partial<Field>) =>
                  pick(fields.map((x) => (x === f ? { ...x, ...patch } : x)));
                return (
                  <div className="flex flex-wrap items-center gap-3 py-1" key={c.id}>
                    <label className="mr-auto">
                      <input
                        type="checkbox"
                        value={c.id}
                        checked={!!f}
                        onChange={(e) => {
                          if (filter === c.id) target('');
                          pick(
                            e.target.checked
                              ? [
                                  ...fields,
                                  {
                                    id: c.id,
                                    label: c.id,
                                    nullable: !semantic,
                                    type: /date|time/i.test(c.type)
                                      ? 'date'
                                      : /decimal|number|int|long/i.test(c.type)
                                        ? 'decimal'
                                        : 'string',
                                  },
                                ]
                              : fields.filter((x) => x.id !== c.id),
                          );
                        }}
                      />{' '}
                      {c.id}
                    </label>
                    {f && (
                      <>
                        <select
                          aria-label={c.id + t('类型', ' type')}
                          className={input}
                          value={f.type}
                          onChange={(e) => update({ type: e.target.value as Field['type'] })}
                        >
                          {['string', 'decimal', 'integer', 'date', 'boolean'].map((x) => (
                            <option key={x}>{x}</option>
                          ))}
                        </select>
                        <label>
                          <input
                            type="checkbox"
                            disabled={semantic || !c.sortable}
                            checked={!f.nullable}
                            onChange={(e) => update({ nullable: !e.target.checked })}
                          />{' '}
                          {c.id} · {t('粒度键', 'Key')}
                        </label>
                      </>
                    )}
                  </div>
                );
              })}
          </div>
          {source.metrics.map((m) => (
            <label key={m.code} className="mr-4">
              <input
                type="checkbox"
                checked={metrics.includes(m.code)}
                onChange={(e) =>
                  choose(
                    e.target.checked ? [...metrics, m.code] : metrics.filter((x) => x !== m.code),
                  )
                }
              />{' '}
              {businessName(m.labels, m.code, t)} · {m.code} v{m.version}
            </label>
          ))}
          <div className="flex gap-3">
            <select
              className={input}
              aria-label={t('限定字段', 'Restrict field')}
              value={filter}
              onChange={(e) => target(e.target.value)}
            >
              <option value="">{t('不限', 'No filter')}</option>
              {fields
                .filter((f) => f.type === 'string')
                .map((f) => (
                  <option key={f.id}>{f.id}</option>
                ))}
            </select>
            {filter && (
              <input
                aria-label={t('匹配值', 'Match value')}
                className={input}
                value={value}
                onChange={(e) => fill(e.target.value)}
              />
            )}
          </div>
          <button
            className={btn}
            disabled={
              !labelId.test(id) ||
              used.includes(id) ||
              !grain.length ||
              (!!filter && !value) ||
              (semantic && !metrics.length)
            }
            onClick={() =>
              add(
                {
                  id,
                  fields,
                  grain,
                  orderBy: [],
                  filters: filter
                    ? [
                        {
                          field: filter,
                          operator: 'eq',
                          missing: 'reject',
                          value: { kind: 'literal', value },
                        },
                      ]
                    : [],
                  source: semantic
                    ? { kind: 'semantic', modelCode: source.code, version: source.version }
                    : { kind: 'namedQuery', queryCode: source.code, args: [] },
                },
                source.metrics
                  .filter((m) => metrics.includes(m.code))
                  .map((m) => ({
                    id: uid(),
                    kind: 'metric',
                    dataset: id,
                    metricCode: m.code,
                    version: m.version,
                    label: businessName(m.labels, m.code, t).slice(0, 64),
                    format: { kind: 'number', scale: 2 },
                  })),
              )
            }
          >
            {t('添加来源', 'Add source')}
          </button>
        </>
      )}
      <button className={btn} onClick={close}>
        {t('取消', 'Cancel')}
      </button>
    </fieldset>
  );
}

export function SourceSettings({ ds, update }: { ds: Dataset; update: (d: Dataset) => void }) {
  const t = useLabel();
  const [key, identify] = useState('');
  const [value, fill] = useState('');
  const source = ds.source;
  return (
    <details className="rounded border border-slate-200 p-2">
      <summary className="cursor-pointer">
        {t('字段标题与来源参数', 'Field labels and source arguments')}
      </summary>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {ds.fields.map((f) => (
          <label key={f.id} className="grid gap-1 break-all">
            {f.id}
            <input
              className={input}
              value={f.label}
              maxLength={64}
              onChange={(e) =>
                update({
                  ...ds,
                  fields: ds.fields.map((x) => (x === f ? { ...x, label: e.target.value } : x)),
                })
              }
            />
          </label>
        ))}
        {ds.filters.map(
          (f, i) =>
            f.value.kind === 'literal' && (
              <label key={i} className="grid gap-1">
                {t('筛选值', 'Filter value')} · {f.field}
                <input
                  className={input}
                  value={String(f.value.value)}
                  onChange={(e) =>
                    update({
                      ...ds,
                      filters: ds.filters.map((x) =>
                        x === f ? { ...x, value: { kind: 'literal', value: e.target.value } } : x,
                      ),
                    })
                  }
                />
              </label>
            ),
        )}
      </div>
      {source.kind === 'namedQuery' && (
        <div className="mt-2 space-y-2">
          <p>
            {t(
              '仅保存非敏感查询常量。身份与租户由平台注入。',
              'Use non-sensitive constants. The platform supplies identity and tenant.',
            )}
          </p>
          {source.args.map((a) => (
            <div key={a.name}>
              {a.name} = {a.value.kind === 'literal' ? String(a.value.value) : a.value.param}{' '}
              <button
                className={btn}
                onClick={() =>
                  update({ ...ds, source: { ...source, args: source.args.filter((x) => x !== a) } })
                }
              >
                {t('移除参数', 'Remove argument')}
              </button>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <input
              className={input}
              aria-label={t('参数名', 'Argument name')}
              value={key}
              onChange={(e) => identify(e.target.value)}
            />
            <input
              className={input}
              aria-label={t('常量', 'Constant')}
              value={value}
              onChange={(e) => fill(e.target.value)}
            />
            <button
              className={btn}
              disabled={
                !labelId.test(key) ||
                !value ||
                ['tenantId', 'currentUserId', 'currentUserPid'].includes(key) ||
                source.args.some((a) => a.name === key)
              }
              onClick={() => {
                update({
                  ...ds,
                  source: {
                    ...source,
                    args: [...source.args, { name: key, value: { kind: 'literal', value } }],
                  },
                });
                identify('');
                fill('');
              }}
            >
              {t('添加参数', 'Add argument')}
            </button>
          </div>
        </div>
      )}
    </details>
  );
}

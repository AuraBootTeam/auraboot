import { entryFlag, entryLabel } from './entry';
import { useState } from 'react';
import { approvalAccess, useApprovalAccess } from '~/shared/services/approvalAccess';
import type { ReportDocument, EntryColumn, EntryTable } from '../report';
import { write } from './commands';
import { type Point, type Coordinates, address } from './coordinates';
import { useLabel, buttonClass as btn, inputClass as input } from './GridSetup';

export function EntryDesigner({
  doc,
  idx,
  p,
  run,
  editing,
}: {
  doc: ReportDocument;
  idx?: Coordinates;
  p?: Point;
  run: (e: (draft: ReportDocument) => void) => boolean;
  editing: boolean;
}) {
  const t = useLabel(),
    form = doc.fill;
  const access = useApprovalAccess();
  type Process = { processKey: string; processName: string };
  const [processes, list] = useState<Process[]>([]),
    [notice, notify] = useState(''),
    [loading, load] = useState(false);
  async function discover() {
    load(true);
    notify('');
    try {
      const { items: rows } = await approvalAccess.catalog();
      list(rows);
      if (!rows.length) notify(t('暂无已部署的流程', 'No deployed workflows'));
    } catch {
      list([]);
      notify(
        t(
          '无法读取审批流程，请检查流程插件及读取权限。',
          'Check the workflow plugin and read permission.',
        ),
      );
    } finally {
      load(false);
    }
  }
  const sources = doc.datasets.filter((d) => d.source.kind === 'model');
  const tables = form?.tables ?? [];
  const current = p && idx?.get(p);
  const update = (i: number, edit: (v: EntryTable) => void) => run((d) => edit(d.fill!.tables[i]));
  const fields = (ds: string) =>
    sources
      .find((d) => d.id === ds)
      ?.fields.filter(
        (f) =>
          !f.id.startsWith('_') &&
          ![
            'pid',
            'id',
            'tenant_id',
            'env_id',
            'row_version',
            'version',
            'created_at',
            'updated_at',
            'deleted_flag',
            'created_by',
            'updated_by',
          ].includes(f.id),
      ) ?? [];
  function label(ds: string, key: string) {
    return fields(ds).find((f) => f.id === key)?.label ?? t('字段已移除', 'Field removed');
  }
  if (!sources.length && !form) return null;
  return (
    <details className="border-b bg-white p-3 text-sm" data-testid="entry-designer">
      <summary className="cursor-pointer font-medium text-blue-800">
        {t('填报设计', 'Data entry design')} · {tables.length}
      </summary>
      <fieldset disabled={editing} className="mt-2 space-y-3">
        <p className="text-xs text-slate-600">
          {doc.layout.kind === 'block'
            ? t(
                '按数据集配置填报区，发布后在报表中填写。',
                'Configure entry areas by dataset and fill them in the published report.',
              )
            : t(
                '选中画布单元格后绑定可录入字段。数据提交到发布版本对应的业务模型。',
                'Select a cell and bind a writable field. Entries use the published model.',
              )}
        </p>
        {sources.map((ds, index) => (
          <button
            key={ds.id}
            type="button"
            className={btn}
            disabled={
              tables.some((x) => x.dataset === ds.id) || tables.length >= 6 || !fields(ds.id).length
            }
            onClick={() =>
              run((d) => {
                const table = {
                  dataset: ds.id,
                  title: t('填报区 ', 'Entry area ') + (tables.length + 1),
                  single: false,
                  columns: fields(ds.id)
                    .slice(0, 48)
                    .map((f) => ({ field: f.id, required: !f.nullable })),
                };
                (d.fill ??= { review: false, tables: [] }).tables.push(table);
              })
            }
          >
            {t('添加填报区', 'Add entry area')}
            {sources.length > 1 && ' · ' + t('数据集 ', 'Dataset ') + (index + 1)}
          </button>
        ))}
        {form && (
          <label className="ml-3">
            <input
              type="checkbox"
              checked={form.review}
              disabled={!!form.workflowKey && !access?.catalog}
              onChange={(e) =>
                run((d) => {
                  d.fill!.review = e.target.checked;
                  if (!e.target.checked) delete d.fill!.workflowKey;
                })
              }
            />{' '}
            {t('提交后由他人复核，复核后由本人入账', 'Require a separate reviewer before posting')}
          </label>
        )}
        {form?.review && (
          <div
            className={
              'flex flex-wrap items-center gap-3 rounded-lg border p-3 ' +
              (form.workflowKey && !access?.available
                ? 'border-amber-200 bg-amber-50'
                : 'border-blue-100 bg-blue-50')
            }
          >
            <label className="flex items-center gap-2 font-medium">
              {t('审批流程', 'Approval workflow')}
              <select
                className={input}
                disabled={!access?.catalog}
                value={form.workflowKey ?? ''}
                onChange={(e) =>
                  run((d) => {
                    if (e.target.value) d.fill!.workflowKey = e.target.value;
                    else delete d.fill!.workflowKey;
                  })
                }
              >
                <option value="">{t('报表内复核', 'Report review')}</option>
                {form.workflowKey && !processes.some((x) => x.processKey === form.workflowKey) && (
                  <option value={form.workflowKey}>
                    {access?.catalog
                      ? t('已绑定流程，加载后查看', 'Bound workflow · load to inspect')
                      : t('保留原审批流程', 'Original workflow')}
                  </option>
                )}
                {processes.map((x) => (
                  <option key={x.processKey} value={x.processKey}>
                    {x.processName}
                  </option>
                ))}
              </select>
            </label>
            {access?.catalog ? (
              <button type="button" className={btn} disabled={loading} onClick={discover}>
                {t('加载已部署流程', 'Load deployed workflows')}
              </button>
            ) : (
              access && (
                <span role="status" className="text-sm text-slate-600">
                  {!access.available
                    ? form.workflowKey
                      ? t(
                          '审批服务不可用，已保留原流程绑定。恢复后可继续提交。',
                          'Approval service unavailable. Binding retained.',
                        )
                      : t(
                          '未启用审批服务，可使用报表内复核。',
                          'Approval service unavailable. Local review is available.',
                        )
                    : t('没有查看流程的权限', 'Workflow access required')}
                </span>
              )
            )}
            {notice && <span role="status">{notice}</span>}
            {form.workflowKey && access?.available && (
              <p className="text-sm text-blue-900">
                {t(
                  '请在填报页处理审批任务。通过后由填报人确认入账。',
                  'Review tasks here in Data entry. The submitter posts approved entries.',
                )}
              </p>
            )}
          </div>
        )}
        {tables.map((table, i) => {
          const choices = fields(table.dataset);
          const patch = (j: number, delta: Partial<EntryColumn>) =>
            update(i, (v) => {
              Object.assign(v.columns[j], delta);
            });
          return (
            <section className="space-y-2 rounded-lg border bg-slate-50 p-2" key={table.dataset}>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  aria-label={t('填报区标题', 'Area title')}
                  className={input}
                  value={table.title}
                  maxLength={80}
                  onChange={(e) =>
                    update(i, (v) => {
                      v.title = e.target.value;
                    })
                  }
                />
                <label>
                  <input
                    type="checkbox"
                    checked={table.single}
                    onChange={(e) =>
                      update(i, (v) => {
                        v.single = e.target.checked;
                      })
                    }
                  />{' '}
                  {t('单行主表', 'Single row')}
                </label>
                <select
                  className={input}
                  aria-label={t('唯一字段', 'Unique field')}
                  value={table.unique ?? ''}
                  onChange={(e) =>
                    update(i, (v) => {
                      v.unique = e.target.value || undefined;
                    })
                  }
                >
                  <option value="">{t('不校验重复', 'Allow duplicates')}</option>
                  {table.columns.map((c) => (
                    <option value={c.field} key={c.field}>
                      {label(table.dataset, c.field)}
                    </option>
                  ))}
                </select>
                {i > 0 && tables[0].single && (
                  <select
                    aria-label={t('主从映射', 'Parent mapping')}
                    className={input}
                    value={table.link ? table.link.master + '|' + table.link.detail : ''}
                    onChange={(e) =>
                      update(i, (v) => {
                        const [master, detail] = e.target.value.split('|');
                        v.link = master ? { master, detail } : undefined;
                      })
                    }
                  >
                    <option value="">{t('独立区域', 'Independent area')}</option>
                    {tables[0].columns.flatMap((a) =>
                      table.columns
                        .filter(
                          (b) =>
                            !b.region &&
                            !b.formula &&
                            b.initial === undefined &&
                            choices.find((f) => f.id === b.field)?.type ===
                              fields(tables[0].dataset).find((f) => f.id === a.field)?.type,
                        )
                        .map((b) => (
                          <option key={a.field + '|' + b.field} value={a.field + '|' + b.field}>
                            {label(tables[0].dataset, a.field)} → {label(table.dataset, b.field)}
                          </option>
                        )),
                    )}
                  </select>
                )}
                <button
                  type="button"
                  className={btn + ' ml-auto'}
                  onClick={() =>
                    run((d) => {
                      d.fill!.tables.splice(i, 1);
                      if (!d.fill!.tables.length) delete d.fill;
                      else if (!i) for (const v of d.fill!.tables) delete v.link;
                    })
                  }
                >
                  {t('移除填报区', 'Remove area')}
                </button>
              </div>
              {table.columns.map((c, j) => {
                const f = choices.find((f) => f.id === c.field);
                const earlier = table.columns
                  .slice(0, j)
                  .filter((x) =>
                    choices.some(
                      (y) => y.id === x.field && ['integer', 'decimal'].includes(y.type),
                    ),
                  );
                const mapped = table.link?.detail === c.field;
                const anchor =
                  c.cell &&
                  idx &&
                  doc.layout.kind === 'cellGrid' &&
                  doc.layout.cells.some((a) => a.id === c.cell)
                    ? address(idx.point(c.cell))
                    : null;
                return (
                  <div
                    key={c.field}
                    className="flex flex-wrap items-center gap-2 rounded bg-white p-2"
                    data-entry-field={c.field}
                  >
                    <strong className="w-28">{f?.label ?? t('字段已移除', 'Field removed')}</strong>
                    {p && (
                      <button
                        type="button"
                        className={btn}
                        disabled={
                          !c.cell &&
                          !!current &&
                          tables.some((v) => v.columns.some((x) => x.cell === current.id))
                        }
                        onClick={() =>
                          run((d) => {
                            const v = d.fill!.tables[i];
                            if (c.cell) delete v.columns[j].cell;
                            else if (d.layout.kind === 'cellGrid')
                              v.columns[j].cell =
                                current?.id ??
                                write(d.layout, p, { kind: 'text', text: f?.label ?? '' }).id;
                          })
                        }
                      >
                        {c.cell
                          ? t('解绑 ', 'Unbind ') + (anchor ?? t('引用', 'Reference'))
                          : t('绑定 ', 'Bind ') + address(p)}
                      </button>
                    )}
                    {i > 0 && !mapped && (
                      <select
                        className={input + ' max-w-full'}
                        aria-label={t('跨区联动', 'Region link') + ' ' + f?.label}
                        value={
                          c.region
                            ? [c.region.dataset, c.region.field, c.region.mode].join('|')
                            : ''
                        }
                        onChange={(e) => {
                          const [dataset, field, mode] = e.target.value.split('|');
                          patch(
                            j,
                            dataset
                              ? {
                                  region: {
                                    dataset,
                                    field,
                                    mode: mode as NonNullable<EntryColumn['region']>['mode'],
                                  },
                                  initial: undefined,
                                  formula: undefined,
                                }
                              : { region: undefined },
                          );
                        }}
                      >
                        <option value="">{t('独立录入', 'Direct input')}</option>
                        {tables.slice(0, i).map((source) =>
                          source.columns.map((col) => {
                            const origin = fields(source.dataset).find((x) => x.id === col.field);
                            if (!origin || !f) return null;
                            const same = origin.type === f.type;
                            const numeric = ['integer', 'decimal'].includes(f.type);
                            const prefix = source.dataset + '|' + col.field + '|';
                            return (
                              <optgroup key={prefix} label={source.title + ' · ' + origin.label}>
                                {same && source.single && (
                                  <option value={prefix + 'broadcast'}>
                                    {source.title} · {origin.label} · {t('整列带入', 'Broadcast')}
                                  </option>
                                )}
                                {same && (
                                  <option value={prefix + 'row'}>
                                    {source.title} · {origin.label} · {t('同行同步', 'Same row')}
                                  </option>
                                )}
                                {numeric && ['integer', 'decimal'].includes(origin.type) && (
                                  <option value={prefix + 'sum'}>
                                    {source.title} · {origin.label} · {t('求和', 'Sum')}
                                  </option>
                                )}
                                {numeric && (
                                  <option value={prefix + 'count'}>
                                    {source.title} · {origin.label} ·{' '}
                                    {t('非空计数', 'Count values')}
                                  </option>
                                )}
                              </optgroup>
                            );
                          }),
                        )}
                      </select>
                    )}
                    <label>
                      <input
                        type="checkbox"
                        checked={c.required}
                        onChange={(e) => patch(j, { required: e.target.checked })}
                      />{' '}
                      {t('必填', 'Required')}
                    </label>
                    {c.region ? (
                      <span>{t('自动计算 · 只读', 'Calculated · read only')}</span>
                    ) : mapped ? (
                      <span>{t('从主表带入', 'From parent')}</span>
                    ) : (
                      <>
                        {!c.formula && f?.type === 'boolean' && (
                          <select
                            aria-label={t('默认值', 'Default')}
                            className={input + ' w-32'}
                            value={entryFlag(c.initial)}
                            onChange={(e) => patch(j, { initial: e.target.value || undefined })}
                          >
                            <option value="">{t('无默认值', 'No default')}</option>
                            {['true', 'false'].map((v) => (
                              <option key={v} value={v}>
                                {entryLabel(v, f, t)}
                              </option>
                            ))}
                          </select>
                        )}
                        {!c.formula && f?.type !== 'boolean' && (
                          <input
                            className={input + ' w-32'}
                            placeholder={t('默认值', 'Default')}
                            aria-label={t('默认值', 'Default')}
                            value={c.initial ?? ''}
                            maxLength={1024}
                            onChange={(e) => patch(j, { initial: e.target.value || undefined })}
                          />
                        )}
                        {f?.type === 'string' && (
                          <input
                            className={input + ' w-48'}
                            aria-label={t('候选列表', 'Allowed choices')}
                            placeholder={t('选项以逗号分隔', 'Comma-separated options')}
                            defaultValue={c.choices?.join(',')}
                            onBlur={(e) => {
                              const values = e.target.value
                                .split(/[,，]/)
                                .map((x) => x.trim())
                                .filter(Boolean);
                              if (values.join(',') !== (c.choices ?? []).join(','))
                                patch(j, { choices: values.length ? values : undefined });
                            }}
                          />
                        )}
                        {f && ['integer', 'decimal'].includes(f.type) && (
                          <>
                            {(['minimum', 'maximum'] as const).map((k) => (
                              <input
                                type="number"
                                step="any"
                                className={input + ' w-24'}
                                key={k}
                                placeholder={k === 'minimum' ? t('下限', 'Min') : t('上限', 'Max')}
                                aria-label={k === 'minimum' ? t('下限', 'Min') : t('上限', 'Max')}
                                defaultValue={c[k]}
                                onBlur={(e) =>
                                  patch(j, {
                                    [k]: e.target.value ? e.target.valueAsNumber : undefined,
                                  })
                                }
                              />
                            ))}
                            <select
                              className={input}
                              value={c.formula?.op ?? ''}
                              disabled={!earlier.length}
                              aria-label={t('行内计算', 'Row formula')}
                              onChange={(e) =>
                                patch(j, {
                                  initial: undefined,
                                  formula: e.target.value
                                    ? {
                                        left: earlier[0].field,
                                        right: earlier.at(-1)!.field,
                                        op: e.target.value as NonNullable<
                                          EntryColumn['formula']
                                        >['op'],
                                      }
                                    : undefined,
                                })
                              }
                            >
                              <option value="">{t('手工录入', 'Manual')}</option>
                              {Object.entries({
                                add: '+',
                                subtract: '−',
                                multiply: '×',
                                divide: '÷',
                              }).map(([k, v]) => (
                                <option key={k} value={k}>
                                  {v}
                                </option>
                              ))}
                            </select>
                            {c.formula &&
                              (['left', 'right'] as const).map((key) => (
                                <select
                                  key={key}
                                  className={input}
                                  aria-label={
                                    key === 'left'
                                      ? t('左值', 'Left operand')
                                      : t('右值', 'Right operand')
                                  }
                                  value={c.formula![key]}
                                  onChange={(e) =>
                                    patch(j, { formula: { ...c.formula!, [key]: e.target.value } })
                                  }
                                >
                                  {earlier.map((f) => (
                                    <option key={f.field} value={f.field}>
                                      {label(table.dataset, f.field)}
                                    </option>
                                  ))}
                                </select>
                              ))}
                          </>
                        )}
                      </>
                    )}
                    <button
                      type="button"
                      disabled={j === 0}
                      className={btn}
                      aria-label={t('上移字段', 'Move field up')}
                      onClick={() =>
                        update(i, (v) => {
                          v.columns.splice(j - 1, 0, v.columns.splice(j, 1)[0]);
                        })
                      }
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className={btn}
                      disabled={table.columns.length === 1}
                      onClick={() =>
                        update(i, (v) => {
                          v.columns.splice(j, 1);
                          if (c.field === v.unique) delete v.unique;
                          if (c.field === v.link?.detail) delete v.link;
                        })
                      }
                    >
                      {t('排除', 'Exclude')}
                    </button>
                  </div>
                );
              })}
              {choices
                .filter((f) => !table.columns.some((c) => c.field === f.id))
                .map((f) => (
                  <button
                    key={f.id}
                    className={btn}
                    disabled={table.columns.length >= 48}
                    onClick={() =>
                      update(i, (v) => {
                        v.columns.push({ field: f.id, required: !f.nullable });
                      })
                    }
                  >
                    + {f.label}
                  </button>
                ))}
            </section>
          );
        })}
      </fieldset>
    </details>
  );
}

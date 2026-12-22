import { businessName, SemanticExplorers } from './SemanticExplorer';
import { PreparationPanel } from './PreparationPanel';
import { appended } from './preparation';
import { ModelCanvas, Calculations } from './ModelCanvas';
import { useEffect, useState } from 'react';
import {
  allowed,
  parentOf,
  type Point,
  api,
  attach,
  current,
  inspect,
  post,
  ready,
  type Inspection,
  type Revision,
  type Recipe,
  type CatalogSource,
  type Join,
} from './catalog';
import { request } from '../services/reportDesignerService';
import { inputClass as input, buttonClass as btn, useLabel, ModelSetup } from './grid/GridSetup';
import { uid } from './grid/commands';
import type { Dataset, Measure, Field } from './report';
import { numeric } from './modeling';
function bridgeCode(error: unknown) {
  if (!(error instanceof Error)) return;
  return (error.name + ' ' + error.message).match(/BRIDGE_[A-Z_]+/)?.[0];
}
function bridgeDiagnostic(code: string | undefined, t: ReturnType<typeof useLabel>) {
  switch (code) {
    case 'BRIDGE_WEIGHT_CONFLICT':
      return t(
        '同一关联键下，同一归属的权重不一致，请统一权重或补全关联键。',
        'One owner has conflicting weights for the same key. Align weights or refine the join.',
      );
    case 'BRIDGE_WEIGHT_VALUE':
      return t(
        '桥表权重必须为非负数，请处理空值或负数。',
        'Bridge weights must be nonnegative numbers. Resolve missing or negative values.',
      );
    case 'BRIDGE_WEIGHT_ZERO':
      return t('每个关联键至少需要一个正权重。', 'Each bridge key needs a positive weight.');
    case 'BRIDGE_WEIGHT_FIELD':
      return t(
        '请选择上游模型中的数值权重字段。',
        'Choose a numeric weight from the parent model.',
      );
    case 'BRIDGE_SUM_LEAF':
      return t(
        '桥表分摊只支持末级求和指标。',
        'Bridge allocation requires a leaf with sum measures only.',
      );
  }
}
const primary =
  'rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-40';
type Kind = 'model' | 'queries' | 'semantic';
type Add = (ds: Dataset, metrics: Measure[]) => void;
const labelId = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
export function DatasetStudio({ initialCode }: { initialCode?: string } = {}) {
  const t = useLabel();
  const [items, list] = useState<Revision[]>([]);
  const [versions, history] = useState<Revision[]>([]);
  const [code, identify] = useState('');
  const [title, name] = useState('');
  const [recipe, define] = useState<Recipe>();
  const [source, open] = useState<Kind>();
  const [result, preview] = useState<Inspection>();
  const [error, fail] = useState('');
  const [busy, lock] = useState(false);
  const [dirty, mark] = useState(false);
  const [selected, select] = useState<number>();
  const latest = versions[0]?.revision ?? 0;
  const active = current(versions);
  const doc = recipe?.document;
  const actions = {
    DRAFT: t('草稿', 'Draft'),
    PUBLISH: t('发布', 'Publish'),
    ROLLBACK: t('回滚', 'Rollback'),
    WITHDRAW: t('撤回', 'Withdraw'),
  };
  const modes = {
    model: t('业务模型', 'Business model'),
    queries: t('命名查询', 'Named query'),
    semantic: t('语义指标', 'Semantic metric'),
  };
  function change(next?: Recipe) {
    define(next);
    preview(undefined);
    mark(true);
    fail('');
  }
  async function run(fn: () => Promise<void>) {
    lock(true);
    fail('');
    try {
      await fn();
    } catch (e) {
      const msg = e instanceof Error ? e.message : '';
      if (prepError(msg)) {
        fail(prepError(msg));
        return;
      }
      const bridgeError = bridgeDiagnostic(bridgeCode(e), t);
      if (bridgeError) {
        fail(bridgeError);
        return;
      }
      const known = msg.match(
        /REVISION_CONFLICT|DATASET_SOURCE_DRIFT|DUPLICATE_GRAIN|NULL_FIELD|JOIN_TYPE|QUALITY_FAILED|CARDINALITY|QUERY_NOT_PUBLISHED|MODEL_REVISION|METRIC_REVISION|DATASET_SHAPE|FIELD_UNAVAILABLE|UNSTABLE_PAGE|SNAPSHOT_DOMAIN|METRIC_GRAIN|DATASET_TYPE|GROUP_LIMIT|REPORT_CODE|NULL_KEY|PARAMETER_REQUIRED/,
      );
      fail(
        known?.[0] === 'REVISION_CONFLICT'
          ? t('已有新版本，请重新打开再编辑。', 'Revision conflict. Reopen before editing.')
          : t(
              '操作未完成，请核对权限、字段类型、粒度键和数据质量。',
              'Check access, field types, grain and data quality.',
            ) + (known ? ' · ' + known[0] : ''),
      );
    } finally {
      lock(false);
    }
  }
  async function load(id: string, rev?: number, signal?: AbortSignal) {
    const entries = await request<Revision[]>(api + '?code=' + encodeURIComponent(id), { signal });
    const v = rev ?? entries[0].revision;
    const next = await request<Recipe>(api + '/' + encodeURIComponent(id) + '/' + v, { signal });
    signal?.throwIfAborted();
    identify(id);
    history(entries);
    select(v);
    name(next.document.title);
    define(next);
    preview(undefined);
    open(undefined);
    mark(false);
  }
  const loadError = t('读取目录失败', 'Catalog unavailable');
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    if (initialCode) lock(true);
    request<Revision[]>(api, { signal: controller.signal })
      .then((data) => {
        if (!live) return;
        list(data);
        if (initialCode) {
          const matched = data.find((item) => item.code === initialCode);
          if (!matched) fail(loadError);
          else return load(matched.code, matched.revision, controller.signal);
        }
      })
      .catch(() => {
        if (live) fail(loadError);
      })
      .finally(() => {
        if (live && initialCode) lock(false);
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [loadError, initialCode]);
  const leave = () =>
    (!dirty && !stepEditing) || window.confirm(t('放弃未保存的修改？', 'Discard changes?'));
  function save(action: Revision['action'], restore?: number) {
    void run(async () => {
      const rev = await post<number>('', { code, expected: latest, action, recipe, restore });
      await load(code, rev);
      list(await request<Revision[]>(api));
    });
  }
  const [stepEditing, setStepEditing] = useState(false);
  const [drop, setDrop] = useState<{ code: string; p: Point }>();
  const [live, diagnose] = useState('');
  const prepError = (e: string) => {
    const code = e.match(/PREP_(\d+)_([A-Z_]+)/);
    if (!code) return '';
    const hints: Record<string, string> = {
      GRAIN: t(
        '输出粒度重复或为空，请去重或分组',
        'Duplicate or null grain. Deduplicate or group.',
      ),
      MAPPING: t('请逐列映射同类型字段', 'Map fields with matching types'),
      CATEGORY: t('透视类别不完整或重复', 'Missing or duplicate pivot categories'),
      STATE: t('无法合并不同聚合状态，请先处理原始列', 'Incompatible measures. Use raw inputs.'),
      NULL_KEY: t('分组键含空值，请填补或过滤', 'Fill or filter null group keys'),
      LIMIT: t('超过加工预算，请先筛选或减少列', 'Filter rows or reduce columns first'),
    };
    return (
      t('加工步骤 ', 'Step ') +
      code[1] +
      ' · ' +
      (hints[code[2]] ?? t('请检查字段、类型与表达式', 'Check fields, types and expressions'))
    );
  };
  const pending = t('正在检查关联质量…', 'Checking relationships…');
  const incomplete = t(
    '请补全同类型关联键和明细汇总',
    'Complete matching keys and detail measures',
  );
  const invalid = t(
    '检查失败，核对粒度、字段及指标后重试',
    'Check grain, fields and measures before retrying',
  );
  useEffect(() => {
    diagnose('');
    if (!recipe || source || busy || result) return;
    if (!ready(recipe)) {
      diagnose(incomplete);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      diagnose(pending);
      void inspect(recipe).then(
        (value) => {
          if (active) preview(value);
        },
        (e) => {
          if (active)
            diagnose(
              bridgeCode(e) ??
                (e instanceof Error ? e.message : '').match(/PREP_\d+_[A-Z_]+/)?.[0] ??
                invalid,
            );
        },
      );
    }, 550);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [recipe, source, busy, result, pending, incomplete, invalid]);
  const add: Add = (ds, metrics) => {
    const next = attach(recipe, ds, metrics, title.trim());
    if (source === 'model' && drop) next.positions = { ...recipe?.positions, [ds.id]: drop.p };
    change(next);
    setDrop(undefined);
    open(undefined);
  };
  const canSave = labelId.test(code) && !!title.trim() && !!recipe && !source && !stepEditing;
  return (
    <main
      className="min-h-screen flex-1 overflow-auto bg-slate-100 p-6 text-sm text-slate-800"
      data-testid="dataset-studio"
    >
      <fieldset disabled={busy} className="mx-auto max-w-screen-2xl space-y-4">
        <header className="flex flex-wrap items-center gap-3">
          <a
            className="text-blue-700"
            href="/report-designer"
            onClick={(e) => {
              if (!leave()) e.preventDefault();
            }}
          >
            ← {t('报表目录', 'Report library')}
          </a>
          <h1 className="mr-auto text-xl font-semibold">{t('数据集设计器', 'Dataset designer')}</h1>
          <span role="status">
            {busy
              ? t('处理中…', 'Working…')
              : dirty
                ? t('未保存', 'Unsaved')
                : active
                  ? t('已发布', 'Published') + ' v' + active.revision
                  : t('未发布', 'Not published')}
          </span>
          <button className={btn} disabled={!canSave || !dirty} onClick={() => save('DRAFT')}>
            {t('保存草稿', 'Save draft')}
          </button>
          <button
            className={btn}
            disabled={!canSave || !recipe || !ready(recipe)}
            onClick={() =>
              run(async () => {
                preview(undefined);
                preview(await inspect(recipe!));
              })
            }
          >
            {t('质量预检', 'Preflight')}
          </button>
          <button
            className={primary}
            disabled={
              !canSave ||
              !result ||
              !!result.issues.length ||
              (!dirty && selected === active?.revision)
            }
            onClick={() => save('PUBLISH')}
          >
            {t('发布数据集', 'Publish dataset')}
          </button>
        </header>
        {error && (
          <div role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-red-800">
            {error}
          </div>
        )}
        <div className="grid items-start gap-4 lg:grid-cols-[220px_minmax(0,1fr)_210px]">
          <aside className="max-h-[75vh] space-y-2 overflow-auto rounded-xl border bg-white p-3">
            <button
              className={btn + ' w-full'}
              onClick={() => {
                if (!leave()) return;
                history([]);
                identify('');
                name('');
                change();
                mark(false);
                select(undefined);
                open(undefined);
              }}
            >
              ＋ {t('新建数据集', 'New dataset')}
            </button>
            {items.map((x) => (
              <button
                className="block w-full rounded-md p-2 text-left break-words hover:bg-slate-50 aria-pressed:bg-blue-50"
                key={x.code}
                aria-pressed={code === x.code}
                onClick={() => {
                  if (leave()) void run(() => load(x.code));
                }}
              >
                <strong>{x.title}</strong>
                <span className="block text-xs text-slate-500">
                  {x.code} · v{x.revision} {actions[x.action]}
                </span>
              </button>
            ))}
          </aside>
          <section className="min-w-0 space-y-3">
            <section className="space-y-4 rounded-xl border bg-white p-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="grid gap-1">
                  {t('共享编码', 'Shared code')}
                  <input
                    className={input}
                    disabled={!!latest}
                    maxLength={64}
                    value={code}
                    onChange={(e) => {
                      identify(e.target.value);
                      mark(true);
                    }}
                  />
                </label>
                <label className="grid gap-1">
                  {t('数据集名称', 'Dataset name')}
                  <input
                    className={input}
                    maxLength={128}
                    value={title}
                    onChange={(e) => {
                      name(e.target.value);
                      change(
                        recipe && {
                          ...recipe,
                          document: { ...recipe.document, title: e.target.value.trim() },
                        },
                      );
                    }}
                  />
                </label>
              </div>
              {code && !labelId.test(code) && (
                <p role="alert">
                  {t(
                    '编码用字母开头，仅含字母、数字和下划线',
                    'Use a letter followed by letters, digits or underscores',
                  )}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <strong className="mr-auto">
                  {recipe
                    ? t('关联明细来源', 'Join detail source')
                    : t('选择主数据源', 'Choose master source')}
                </strong>
                {(Object.keys(modes) as Kind[]).map((k) => (
                  <button
                    key={k}
                    className={btn + ' aria-pressed:bg-blue-100'}
                    aria-pressed={source === k}
                    disabled={
                      !title.trim() || !labelId.test(code) || (doc?.datasets.length ?? 0) >= 8
                    }
                    onClick={() => {
                      setDrop(undefined);
                      open(k);
                    }}
                  >
                    {modes[k]}
                  </button>
                ))}
              </div>
              <ModelCanvas
                recipe={recipe}
                result={result}
                change={change}
                enabled={
                  !!title.trim() && labelId.test(code) && !source && (doc?.datasets.length ?? 0) < 8
                }
                pick={(code, p) => {
                  setDrop({ code, p });
                  open('model');
                }}
              />
              {live && !prepError(live) && (
                <p aria-live="polite" className="text-xs text-blue-700">
                  {bridgeDiagnostic(live, t) ?? (live.startsWith('BRIDGE_') ? invalid : live)}
                </p>
              )}
              {source === 'model' ? (
                <ModelSetup
                  key={drop?.code}
                  initialModel={drop?.code}
                  datasetIds={doc?.datasets.map((x) => x.id) ?? []}
                  create={(grid) => add({ ...grid.datasets[0], id: grid.title }, [])}
                  cancel={() => open(undefined)}
                />
              ) : (
                source && (
                  <CatalogPanel
                    key={source}
                    mode={source}
                    used={doc?.datasets.map((d) => d.id) ?? []}
                    add={add}
                    close={() => open(undefined)}
                  />
                )
              )}
            </section>
            {recipe &&
              recipe.document.datasets.map((ds, i) => (
                <article
                  id={'mapping-' + ds.id}
                  key={ds.id}
                  className="space-y-3 rounded-xl border bg-white p-4"
                >
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="rounded bg-blue-50 px-2 py-1 text-blue-800">
                      {i ? t('明细', 'Detail') : t('主表', 'Master')}
                    </span>
                    <strong>{ds.id}</strong>
                    <span className="mr-auto text-slate-500">
                      {'modelCode' in ds.source
                        ? ds.source.modelCode
                        : ds.source.kind === 'namedQuery'
                          ? ds.source.queryCode
                          : ds.source.kind}
                    </span>
                    {(!i && recipe.document.datasets.length > 1) ||
                    appended(recipe, ds.id) ||
                    recipe.joins.some((j) => j.parent === ds.id) ? null : (
                      <button
                        className={btn}
                        onClick={() =>
                          change(
                            !i
                              ? undefined
                              : {
                                  ...recipe,
                                  positions: Object.fromEntries(
                                    Object.entries(recipe.positions ?? {}).filter(
                                      ([id]) => id !== ds.id,
                                    ),
                                  ),
                                  summaries: recipe.summaries?.filter((x) => x.dataset !== ds.id),
                                  distincts: recipe.distincts?.filter((x) => x.dataset !== ds.id),
                                  ratios: recipe.ratios?.filter(
                                    (x) =>
                                      !recipe.document.measures.some(
                                        (m) =>
                                          m.dataset === ds.id &&
                                          [x.numerator, x.denominator].includes(m.id),
                                      ),
                                  ),
                                  document: {
                                    ...recipe.document,
                                    datasets: recipe.document.datasets.filter((x) => x !== ds),
                                    measures: recipe.document.measures.filter(
                                      (x) => x.dataset !== ds.id,
                                    ),
                                  },
                                  joins: recipe.joins.filter((j) => j.dataset !== ds.id),
                                },
                          )
                        }
                      >
                        {t('移除来源', 'Remove source')}
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {ds.fields.map((f) => (
                      <span className="rounded border px-2 py-1 text-xs" key={f.id}>
                        {ds.grain.includes(f.id) ? '◆ ' : ''}
                        {f.label} · {f.type}
                        {!ds.grain.includes(f.id) && ds.source.kind === 'model' && (
                          <label className="ml-2 text-slate-600">
                            <input
                              type="checkbox"
                              checked={!f.nullable}
                              disabled={recipe.joins.some((j) =>
                                j.keys.some(
                                  (k) =>
                                    (j.dataset === ds.id && k.detail === f.id) ||
                                    (parentOf(recipe, j).id === ds.id && k.master === f.id),
                                ),
                              )}
                              onChange={() =>
                                change({
                                  ...recipe,
                                  document: {
                                    ...recipe.document,
                                    datasets: recipe.document.datasets.map((d) =>
                                      d === ds
                                        ? {
                                            ...d,
                                            fields: d.fields.map((x) =>
                                              x === f ? { ...x, nullable: !x.nullable } : x,
                                            ),
                                          }
                                        : d,
                                    ),
                                  },
                                })
                              }
                            />{' '}
                            {t('非空', 'Required')}
                          </label>
                        )}
                      </span>
                    ))}
                  </div>
                  <SourceSettings
                    ds={ds}
                    update={(next) =>
                      change({
                        ...recipe,
                        document: {
                          ...recipe.document,
                          datasets: recipe.document.datasets.map((x) => (x === ds ? next : x)),
                        },
                      })
                    }
                  />
                  {ds.filters.map((f, index) => (
                    <p className="text-xs text-slate-600" key={index}>
                      {f.field} {f.operator}{' '}
                      {f.value.kind === 'literal' ? String(f.value.value) : f.value.param}
                    </p>
                  ))}
                  {appended(recipe, ds.id) && <span>{t('用于上下追加', 'Used for append')}</span>}
                  {i > 0 && !appended(recipe, ds.id) && (
                    <JoinPanel key={ds.id} recipe={recipe} ds={ds} change={change} />
                  )}
                  {recipe.document.measures
                    .filter((m) => m.dataset === ds.id)
                    .map((m) => (
                      <p key={m.id}>
                        {m.label} ·{' '}
                        {m.kind === 'metric'
                          ? m.metricCode + ' v' + m.version
                          : m.kind === 'aggregate'
                            ? m.op.toUpperCase() + '(' + m.field + ')'
                            : 'COUNT(*)'}
                      </p>
                    ))}
                </article>
              ))}
            {recipe && <Calculations recipe={recipe} change={change} />}
            {recipe && (
              <PreparationPanel
                key={code + '-' + selected}
                onEditing={setStepEditing}
                diagnostic={prepError(live)}
                recipe={recipe}
                change={change}
                result={result}
              />
            )}
            {recipe && <SemanticExplorers recipe={recipe} />}
            {result && <Results result={result} recipe={recipe} />}
          </section>
          <aside className="space-y-3 rounded-xl border bg-white p-3">
            <strong>{t('版本记录', 'Versions')}</strong>
            {active && (
              <button
                className={btn + ' w-full'}
                disabled={dirty}
                onClick={() => {
                  if (
                    window.confirm(
                      t(
                        '撤回会停止所有旧版本的新读取，确认撤回？',
                        'Stop reads of all prior versions?',
                      ),
                    )
                  )
                    save('WITHDRAW');
                }}
              >
                {t('撤回发布', 'Withdraw')}
              </button>
            )}
            {versions.map((v) => (
              <div className="space-y-1 border-t pt-2" key={v.revision}>
                <button
                  className="w-full text-left aria-pressed:text-blue-700"
                  aria-pressed={selected === v.revision}
                  onClick={() => {
                    if (leave()) void run(() => load(code, v.revision));
                  }}
                >
                  v{v.revision} · {actions[v.action]} {v.restoredFrom ? '← v' + v.restoredFrom : ''}
                </button>
                <p className="text-xs text-slate-500">
                  {new Date(v.created).toLocaleString()} · {v.author}
                </p>
                {['ROLLBACK', 'PUBLISH'].includes(v.action) && active?.revision !== v.revision && (
                  <button
                    disabled={dirty}
                    className={btn}
                    onClick={() => {
                      if (
                        window.confirm(
                          t('重新校验后发布为新版本？', 'Revalidate and publish a new revision?'),
                        )
                      )
                        save('ROLLBACK', v.revision);
                    }}
                  >
                    {t('恢复为新版本', 'Restore')} v{v.revision}
                  </button>
                )}
              </div>
            ))}
          </aside>
        </div>
      </fieldset>
    </main>
  );
}

function JoinPanel({
  recipe,
  ds,
  change,
}: {
  recipe: Recipe;
  ds: Dataset;
  change: (r: Recipe) => void;
}) {
  const t = useLabel();
  const join = recipe.joins.find((j) => j.dataset === ds.id)!;
  const first = recipe.document.measures.find((m) => m.dataset === ds.id);
  const [field, select] = useState(
    first?.kind === 'aggregate' ? first.field : (ds.fields.find(numeric)?.id ?? ''),
  );
  const [op, operation] = useState<'sum' | 'avg' | 'min' | 'max' | 'countRows'>(
    first?.kind === 'aggregate' && first.op !== 'count'
      ? first.op
      : first?.kind === 'countRows'
        ? 'countRows'
        : field
          ? 'sum'
          : 'countRows',
  );
  const master = parentOf(recipe, join);
  const update = (patch: Partial<Join>) =>
    change({ ...recipe, joins: recipe.joins.map((j) => (j === join ? { ...j, ...patch } : j)) });
  const outputs = recipe.document.measures.filter((m) => m.dataset === ds.id);
  const [target, pickOutput] = useState<string>();
  const output =
    outputs.find((m) => m.id === target) ?? (target === undefined ? outputs[0] : undefined);
  return (
    <div className="space-y-2 border-t pt-3">
      <label>
        {t('上游模型', 'Parent source')}{' '}
        <select
          className={input}
          value={master.id}
          onChange={(e) => {
            const parent = recipe.document.datasets.find((d) => d.id === e.target.value)!;
            update({
              parent: parent.id,
              weightField: undefined,
              keys: parent.grain.map((id) => ({ master: id, detail: '' })),
            });
          }}
        >
          {recipe.document.datasets
            .filter((d) => allowed(recipe, d.id, ds.id))
            .map((d) => (
              <option key={d.id} value={d.id}>
                {d.id}
              </option>
            ))}
        </select>
      </label>
      {join.keys.map((k, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2">
          <select
            className={input}
            aria-label={t('主表键', 'Master key')}
            value={k.master}
            onChange={(e) =>
              update({
                keys: join.keys.map((x, n) =>
                  i === n ? { master: e.target.value, detail: '' } : x,
                ),
              })
            }
          >
            {master.fields
              .filter((f) => !f.nullable)
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
          </select>
          →{' '}
          <select
            aria-label={t('明细键', 'Detail key')}
            className={input}
            value={k.detail}
            onChange={(e) =>
              update({
                keys: join.keys.map((x, n) => (i === n ? { ...x, detail: e.target.value } : x)),
              })
            }
          >
            <option value="">{t('选择同类型键', 'Match key type')}</option>
            {ds.fields
              .filter(
                (f) => !f.nullable && f.type === master.fields.find((m) => m.id === k.master)?.type,
              )
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
          </select>
          <button
            className={btn}
            disabled={join.keys.length === 1}
            onClick={() => update({ keys: join.keys.filter((_, n) => i !== n) })}
          >
            −
          </button>
        </div>
      ))}
      <button
        className={btn}
        disabled={join.keys.length >= master.fields.filter((f) => !f.nullable).length}
        onClick={() =>
          update({
            keys: [
              ...join.keys,
              {
                master: master.fields
                  .filter((f) => !f.nullable)
                  .map((f) => f.id)
                  .find((id) => !join.keys.some((k) => k.master === id))!,
                detail: '',
              },
            ],
          })
        }
      >
        {t('增加关联键', 'Add key')}
      </button>
      <div className="flex flex-wrap gap-4">
        <label>
          <input
            type="checkbox"
            checked={!!join.splitEqually}
            onChange={(e) =>
              update({ splitEqually: e.target.checked, unique: false, weightField: undefined })
            }
          />
          {t('桥表均摊', 'Split by bridge')}
        </label>
        <label>
          {t('桥表分摊权重', 'Bridge weight')}{' '}
          <select
            className={input}
            value={join.weightField ?? ''}
            onChange={(e) =>
              update({
                weightField: e.target.value || undefined,
                splitEqually: false,
                unique: false,
              })
            }
          >
            <option value="">{t('不按权重分摊', 'No weighting')}</option>
            {master.fields.filter(numeric).map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
        {join.weightField && (
          <p className="basis-full text-xs text-blue-800">
            {t(
              '末级金额按上游权重占比分摊。相同归属只计一次，权重必须一致且非负。尾差优先分给余数最大的归属。',
              'Split leaf sums by parent weight. Duplicate owners count once and must have identical nonnegative weights. Largest remainders receive residual units first.',
            )}
          </p>
        )}
        {join.splitEqually && (
          <p className="basis-full text-xs text-blue-800">
            {t(
              '仅用于末级求和。相同归属只分一次，尾差按主表粒度键的文本顺序分配。',
              'Leaf sums only. Duplicate owners count once. Residuals follow master keys in text order.',
            )}
          </p>
        )}
        {(['unique', 'rejectOrphans', 'fillZero'] as const).map((key, i) => (
          <label key={key}>
            <input
              type="checkbox"
              disabled={key === 'unique' && (!!join.splitEqually || !!join.weightField)}
              checked={join[key]}
              onChange={(e) => update({ [key]: e.target.checked })}
            />{' '}
            {t(
              ['要求一对一', '拒绝孤立明细', '缺失补零'][i],
              ['One to one', 'Reject orphans', 'Zero fill'][i],
            )}
          </label>
        ))}
      </div>
      {ds.source.kind !== 'semantic' && (
        <div className="flex flex-wrap gap-2">
          {outputs.length > 0 && (
            <select
              aria-label={t('输出指标', 'Output measure')}
              value={output?.id ?? ''}
              className={input}
              onChange={(e) => {
                pickOutput(e.target.value);
                const m = outputs.find((x) => x.id === e.target.value);
                if (m?.kind === 'aggregate') {
                  operation(m.op === 'count' ? 'countRows' : m.op);
                  select(m.field);
                } else if (m?.kind === 'countRows') operation('countRows');
              }}
            >
              <option value="">{t('新增汇总', 'New aggregate')}</option>
              {outputs.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          )}
          <select
            className={input}
            aria-label={t('汇总方式', 'Aggregation')}
            value={op}
            onChange={(e) => operation(e.target.value as typeof op)}
          >
            {['sum', 'avg', 'min', 'max', 'countRows'].map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
          {op !== 'countRows' && (
            <select
              className={input}
              aria-label={t('汇总字段', 'Aggregate field')}
              value={field}
              onChange={(e) => select(e.target.value)}
            >
              {ds.fields.filter(numeric).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          )}
          <button
            className={btn}
            disabled={!field && op !== 'countRows'}
            onClick={() => {
              const base = {
                id: output?.id ?? uid(),
                dataset: ds.id,
                label:
                  ds.id +
                  ' · ' +
                  (op === 'countRows'
                    ? t('记录数', 'Rows')
                    : ds.fields.find((f) => f.id === field)?.label) +
                  ' ' +
                  op,
                format: { kind: 'number' as const, scale: 2 },
              };
              const metric: Measure =
                op === 'countRows'
                  ? { ...base, kind: op }
                  : { ...base, kind: 'aggregate', op, field };
              pickOutput(metric.id);
              change({
                ...recipe,
                document: {
                  ...recipe.document,
                  measures: [...recipe.document.measures.filter((m) => m.id !== metric.id), metric],
                },
              });
            }}
          >
            {t('设置汇总', 'Set aggregate')}
          </button>
        </div>
      )}
    </div>
  );
}
function Lineage({ recipe }: { recipe: Recipe }) {
  const t = useLabel();
  const field = (ds: string, id: string) =>
    ds +
    ' · ' +
    (recipe.document.datasets.find((d) => d.id === ds)?.fields.find((f) => f.id === id)?.label ??
      t('字段已移除', 'Removed field'));
  function allocation(dataset: string) {
    const join = recipe.joins.find((j) => j.dataset === dataset);
    if (join?.weightField)
      return (
        t(' · 按权重分摊：', ' · Weighted by ') + field(parentOf(recipe, join).id, join.weightField)
      );
    return join?.splitEqually ? t(' · 按归属均摊', ' · Equal share by owner') : '';
  }
  const definitions = new Map<string, { title: string; description: string }>();
  for (const d of recipe.document.datasets)
    for (const f of d.fields)
      if (d === recipe.document.datasets[0])
        definitions.set(f.id, { title: f.label, description: field(d.id, f.id) });
  for (const m of recipe.document.measures)
    definitions.set(m.id, {
      title: m.label,
      description:
        m.kind === 'aggregate'
          ? m.op.toUpperCase() + ' (' + field(m.dataset, m.field) + ')' + allocation(m.dataset)
          : m.kind === 'metric'
            ? m.metricCode + ' · ' + m.version
            : m.dataset +
              ' · ' +
              (m.kind === 'countRows'
                ? t('记录数', 'Row count')
                : t('派生指标', 'Derived measure')),
    });
  for (const m of recipe.distincts ?? [])
    definitions.set(m.id, {
      title: m.label,
      description: t('去重计数', 'Distinct count') + ' · ' + field(m.dataset, m.field),
    });
  for (const m of recipe.summaries ?? [])
    definitions.set(m.id, {
      title: m.label,
      description:
        (m.op === 'weighted'
          ? t('加权均值', 'Weighted average')
          : m.op === 'opening'
            ? t('最早有效日期合计', 'Sum on first valid date')
            : t('最晚有效日期合计', 'Sum on last valid date')) +
        ' · ' +
        field(m.dataset, m.field) +
        ' / ' +
        field(m.dataset, m.basis),
    });
  for (const m of recipe.ratios ?? [])
    definitions.set(m.id, {
      title: m.label,
      description: [m.numerator, m.denominator]
        .map((k) => definitions.get(k)?.description ?? t('来源已变化', 'Source changed'))
        .join(' ÷ '),
    });
  return (
    <details className="rounded border p-2" data-testid="measure-lineage">
      <summary>
        {t('加工前字段血缘与口径', 'Source fields and definitions before processing')}
      </summary>
      <dl className="grid grid-cols-[minmax(7rem,1fr)_3fr] gap-2 text-sm">
        {[...definitions].map(([key, d]) => (
          <div className="contents" key={key}>
            <dt className="font-medium">{d.title}</dt>
            <dd>{d.description}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function Results({ result: r, recipe }: { result: Inspection; recipe?: Recipe | null }) {
  const t = useLabel();
  function operation(dataset: string, index: number) {
    const join = recipe?.joins.find((j) => j.dataset === dataset);
    if (recipe && join?.weightField) {
      const label = parentOf(recipe, join).fields.find((f) => f.id === join.weightField)?.label;
      return (
        t('归属去重与加权分摊', 'Deduplicate and allocate by weight') + (label ? ' · ' + label : '')
      );
    }
    if (join?.splitEqually) return t('归属去重与均摊', 'Deduplicate and split');
    return index ? t('哈希匹配与归组', 'Hash match and group') : t('主表扫描', 'Root scan');
  }
  return (
    <section data-testid="quality" className="space-y-3 rounded-xl border bg-white p-4">
      <strong>
        {r.issues.length ? t('未通过', 'Failed') : t('预检通过', 'Passed')} · {r.count}{' '}
        {t('行', 'rows')}
      </strong>
      {r.issues.length > 0 && (
        <p role="alert" className="text-red-700">
          {r.issues
            .map((issue) =>
              issue === 'MASTER_DUPLICATE'
                ? t('主表关联键重复，请补齐关联字段。', 'Duplicate master key. Add key fields.')
                : issue.endsWith('/CARDINALITY')
                  ? issue.split('/')[0] +
                    t(
                      ' 存在重复明细键，请核对一对一关系。',
                      ' has duplicate detail keys. Check cardinality.',
                    )
                  : issue.split('/')[0] + t(' 存在未匹配主表的明细。', ' has orphan details.'),
            )
            .join(' · ')}
        </p>
      )}
      {recipe && <Lineage recipe={recipe} />}
      <div data-testid="execution-plan" className="space-y-2">
        <h3 className="font-semibold">{t('执行计划', 'Execution plan')}</h3>
        {r.plan?.map((step, i) => (
          <div
            key={step.dataset}
            className="flex flex-wrap items-center gap-3 rounded-lg border border-blue-100 p-3"
          >
            <span className="rounded bg-blue-50 px-2 text-blue-800">
              {i + 1} · {operation(step.dataset, i)}
            </span>
            <strong>
              {step.parent && step.parent + ' → '}
              {step.dataset}
            </strong>
            <span>{step.keys.map((k) => k.master + ' = ' + k.detail).join(' + ')}</span>
            <span className="ml-auto">
              {step.input} {t('行', 'rows')} → {step.linked} {t('归属', 'linked')} → {step.groups}{' '}
              {t('组', 'groups')}
            </span>
            <small className="w-full text-slate-600">
              {step.outputs
                .map(
                  (id) => (r.stages?.[0]?.fields ?? r.fields).find((f) => f.id === id)?.label ?? id,
                )
                .join(' · ')}
            </small>
          </div>
        ))}
      </div>
      {r.quality.map((q) => (
        <div key={q.dataset} className="rounded bg-slate-50 p-3">
          {q.dataset} · {q.cardinality} · {t('明细', 'Details')} {q.rows}　{t('匹配', 'Matched')}{' '}
          {q.matched}　{t('缺失', 'Missing')} {q.missing}　{t('孤立', 'Orphans')} {q.orphans}　
          {t('重复键', 'Duplicates')} {q.duplicateKeys}
        </div>
      ))}
      <div className="overflow-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr>
              {r.fields.map((f) => (
                <th className="bg-blue-50 p-2" key={f.id}>
                  {f.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {r.sample.map((row, i) => (
              <tr key={i}>
                {r.fields.map((f) => (
                  <td className="border-b p-2" key={f.id}>
                    {String(row[f.id] ?? '—')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function CatalogPanel({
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

function SourceSettings({ ds, update }: { ds: Dataset; update: (d: Dataset) => void }) {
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

import './dataset-studio.css';
import { SemanticExplorers } from './SemanticExplorer';
import { PreparationPanel } from './PreparationPanel';
import { appended } from './preparation';
import { ModelCanvas, Calculations } from './ModelCanvas';
import { useEffect, useState } from 'react';
import {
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
} from './catalog';
import { request } from '../services/reportDesignerService';
import { inputClass as input, buttonClass as btn, useLabel, ModelSetup } from './grid/GridSetup';
import { JoinPanel } from './DatasetJoins';
import { Results } from './DatasetResults';
import { type Add, CatalogPanel, SourceSettings, labelId } from './DatasetSources';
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
const primary = 'report-action';
type Kind = 'model' | 'queries' | 'semantic';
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
        <nav className="dataset-path" aria-label={t('设计步骤', 'Design steps')}>
          {[
            ['model-canvas', t('关联画布', 'Model canvas')],
            ['preparation', t('加工步骤', 'Preparation')],
            ['quality', t('预检结果', 'Quality checks')],
            ['dataset-versions', t('版本记录', 'Versions')],
          ].map(([id, label], i) => (
            <button
              key={id}
              type="button"
              disabled={(id === 'preparation' && !recipe) || (id === 'quality' && !result)}
              onClick={(e) => {
                const target = e.currentTarget
                  .closest('main')
                  ?.querySelector<HTMLElement>('[data-testid="' + id + '"]');
                if (target) {
                  target.tabIndex = -1;
                  target.focus({ preventScroll: true });
                  target.scrollIntoView({ block: 'start' });
                }
              }}
            >
              <span>{i + 1}</span>
              {label}
            </button>
          ))}
          {result && (
            <strong role="status">
              {result.issues.length
                ? t('待处理问题', 'Issues') + ' · ' + result.issues.length
                : t('预检通过', 'Passed') + ' · ' + result.count + t(' 行', ' rows')}
            </strong>
          )}
        </nav>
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
          <aside
            data-testid="dataset-versions"
            className="space-y-3 rounded-xl border bg-white p-3"
          >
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

import { reconcile } from './trialComparison';
import { Guide } from './Guide';
import { useState } from 'react';
import { userPreferenceService } from '~/shared/services/userPreferenceService';
import { request } from '../services/reportDesignerService';
import { api, type Revision, type Inspection } from './catalog';
import Decimal from 'decimal.js';
import {
  controlTotal,
  missingBindings,
  eligible,
  industries,
  template,
  type Industry,
  type Mapping,
} from './industry';
import { buttonClass as btn, inputClass as input, useLabel } from './grid/GridSetup';
import type { ReportDocument } from './report';
type Install = Mapping & { id: string; name: string; kind: string };
export function TemplateMarket({
  entry,
  create,
}: {
  entry: Revision;
  create: (doc: ReportDocument) => void;
}) {
  const t = useLabel(),
    zh = t('zh', 'en') === 'zh',
    key = 'report.templates.' + entry.code + '.' + entry.revision;
  const [source, inspect] = useState<Inspection>(),
    [previous, prior] = useState<Install[]>([]),
    [items, setItems] = useState<Install[]>([]),
    [spec, pick] = useState<Industry>(industries[0]),
    [dimension, group] = useState(''),
    [metric, measure] = useState(''),
    [message, warn] = useState(''),
    [busy, wait] = useState(false);
  const [proof, record] = useState<{
    control?: ReturnType<typeof controlTotal>;
    key: string;
    rows: number;
    total: number;
    groups: number;
  }>();
  const binding = JSON.stringify([key, spec[0], dimension, metric]);
  const dimensions = source?.fields.filter((f) => source.grain.includes(f.id)) ?? [],
    metrics = source ? eligible(source) : [];
  async function check() {
    const r = await request<Inspection>(api + '/' + entry.code + '/' + entry.revision + '/check');
    if (r.issues.length) throw Error();
    return r;
  }
  async function run(task: () => Promise<void>) {
    wait(true);
    warn('');
    try {
      await task();
    } catch {
      warn(
        t(
          '无法应用，请检查发布版本、依赖字段与权限。',
          'Check publication, fields and permissions.',
        ),
      );
    } finally {
      wait(false);
    }
  }
  async function persist(next: Install[]) {
    if (next.length > 24) throw Error();
    await userPreferenceService.set(key, next);
    setItems(next);
  }
  const name = spec[zh ? 3 : 4];
  return (
    <fieldset data-testid="industry-market" disabled={busy} className="w-full min-w-0 space-y-3">
      <button
        type="button"
        className={btn}
        onClick={() =>
          run(async () => {
            const r = await check();
            const saved = (await userPreferenceService.get<Install[]>(key)) ?? [];
            if (!Array.isArray(saved)) throw Error();
            record(undefined);
            prior([]);
            inspect(r);
            setItems(saved);
            measure(eligible(r)[0]?.id ?? '');
            group(r.grain[0] ?? '');
          })
        }
      >
        {t('行业模板市场', 'Industry templates')}
      </button>
      {message && <p role="alert">{message}</p>}
      {source && (
        <div className="space-y-4 rounded-xl border bg-white p-4">
          <Guide entry={entry} source={source} create={create} />
          <nav className="flex flex-wrap gap-2">
            {industries.map((i) => (
              <button
                type="button"
                key={i[0]}
                data-testid={'industry-' + i[0]}
                aria-pressed={i === spec}
                className={btn + ' aria-pressed:bg-blue-100 aria-pressed:text-blue-800'}
                onClick={() => pick(i)}
              >
                {i[zh ? 1 : 2]}
              </button>
            ))}
          </nav>
          <h3 className="font-semibold">
            {name} · {spec[6] ? 'CellGrid' : 'Block'} · {entry.title} v{entry.revision}
          </h3>
          <div className="flex flex-wrap items-end gap-3">
            <label>
              {t('分组字段', 'Group by')}{' '}
              <select className={input} value={dimension} onChange={(e) => group(e.target.value)}>
                <option value="">{t('请选择', 'Select a field')}</option>
                {dimensions.map((f) => (
                  <option value={f.id} key={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('数值字段', 'Numeric field')} · {spec[5].toUpperCase()}{' '}
              <select className={input} value={metric} onChange={(e) => measure(e.target.value)}>
                <option value="">{t('请选择', 'Select a field')}</option>
                {metrics.map((f) => (
                  <option value={f.id} key={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className={btn}
              disabled={busy || !dimension || !metric}
              onClick={() =>
                run(async () => {
                  record(undefined);
                  const r = await check(),
                    m = { dimension, metric };
                  const make = (grid: boolean) => template(entry, r, spec, m, zh, grid);
                  const result = await reconcile(make(false), make(true));
                  const control = controlTotal(r, m, spec[5]);
                  if (
                    control &&
                    (control.groups !== result.groups ||
                      r.count !== result.rows ||
                      control.expected !== new Decimal(result.total).toFixed(2))
                  )
                    throw Error('CONTROL_MISMATCH');
                  record({ key: binding, ...result, control });
                })
              }
            >
              {t('核对模板', 'Verify template')}
            </button>
            {proof?.key === binding && (
              <output data-testid="template-proof">
                Block = CellGrid · {proof.rows} {t('条', 'rows')} · {proof.groups}{' '}
                {t('组', 'groups')} · {spec[5].toUpperCase()} {proof.total}
                {proof.control ? (
                  <span className="block text-emerald-800">
                    {t('独立验算', 'Independent check')} {proof.control.expected} ·{' '}
                    {t('空值', 'Missing')} {proof.control.missing} · {t('负数', 'Negative')}{' '}
                    {proof.control.negative}
                  </span>
                ) : (
                  <span className="block">
                    {t(
                      '样本非全量，仅核对两种报表结果',
                      'Partial sample. Only the two reports were compared.',
                    )}
                  </span>
                )}
              </output>
            )}
            <button
              type="button"
              className={btn}
              disabled={!dimension || !metric || items.length >= 24}
              onClick={() =>
                run(async () => {
                  template(entry, await check(), spec, { dimension, metric }, zh);
                  await persist([
                    { id: crypto.randomUUID(), kind: spec[0], dimension, metric, name },
                    ...items,
                  ]);
                })
              }
            >
              {t('安装到个人模板', 'Install for me')}
            </button>
          </div>
          {!metric || !dimension ? (
            <p role="alert">
              {t('缺少分组键或非键数值字段。', 'Requires a grouping key and numeric measure.')}
            </p>
          ) : (
            <>
              <p>
                {t(
                  '授权样本，最多五行。确认字段单位与粒度后再使用。',
                  'Up to five authorized samples. Verify units and grain.',
                )}
              </p>
              <table className="w-full text-left text-sm">
                <thead className="bg-blue-50">
                  <tr>
                    <th>{dimensions.find((f) => f.id === dimension)?.label}</th>
                    <th>{metrics.find((f) => f.id === metric)?.label}</th>
                  </tr>
                </thead>
                <tbody>
                  {source.sample.slice(0, 5).map((row, i) => (
                    <tr className="border-b" key={i}>
                      <td>{String(row[dimension] ?? '—')}</td>
                      <td>{String(row[metric] ?? '—')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          <h4>
            {t('个人模板', 'Personal templates')} · {items.length}
          </h4>
          {entry.revision > 1 && (
            <button
              type="button"
              className={btn}
              onClick={() =>
                run(async () => {
                  const releases = await request<Revision[]>(
                    api + '?code=' + encodeURIComponent(entry.code),
                  );
                  const old = releases
                    .filter(
                      (v) =>
                        v.code === entry.code &&
                        v.revision < entry.revision &&
                        ['PUBLISH', 'ROLLBACK'].includes(v.action),
                    )
                    .sort((a, b) => b.revision - a.revision)[0];
                  const saved = old
                    ? await userPreferenceService.get<Install[]>(
                        'report.templates.' + entry.code + '.' + old.revision,
                      )
                    : [];
                  prior(saved ?? []);
                  if (!saved?.length)
                    warn(
                      t('上一发布版没有个人模板', 'No personal templates on the previous release.'),
                    );
                })
              }
            >
              {t('从上一版迁入模板', 'Import previous templates')}
            </button>
          )}
          {[...previous, ...items].map((item) => {
            const missing = missingBindings(source, item);
            const migrating = previous.includes(item);
            return (
              <div
                key={item.id}
                data-testid={'installed-' + item.kind}
                className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 p-2"
              >
                <strong>{item.name}</strong>
                {missing.length > 0 && (
                  <span role="alert">
                    {t('失效字段', 'Unavailable fields')} · {missing.join(', ')}
                  </span>
                )}
                {(migrating || missing.length > 0) && (
                  <button
                    className={btn}
                    type="button"
                    onClick={() => {
                      const def = industries.find((i) => i[0] === item.kind);
                      if (!def) return;
                      pick(def);
                      record(undefined);
                      group(dimensions.some((d) => d.id === item.dimension) ? item.dimension : '');
                      measure(metrics.some((d) => d.id === item.metric) ? item.metric : '');
                      warn(
                        t(
                          '请选择替代字段，核对后安装为当前版本。',
                          'Select replacements, verify and install for this version.',
                        ),
                      );
                    }}
                  >
                    {t('重新映射', 'Remap fields')}
                  </button>
                )}
                <span>
                  {item.dimension} · {item.metric}
                </span>
                <button
                  type="button"
                  className={btn}
                  disabled={migrating || !!missing.length}
                  onClick={() =>
                    run(async () => {
                      const def = industries.find((i) => i[0] === item.kind);
                      if (!def) throw Error();
                      create(template(entry, await check(), def, item, zh));
                    })
                  }
                >
                  {t('创建可编辑副本', 'Create editable copy')}
                </button>
                <button
                  type="button"
                  className={btn}
                  disabled={migrating}
                  onClick={() => run(() => persist(items.filter((i) => i.id !== item.id)))}
                >
                  {t('卸载模板', 'Uninstall template')}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </fieldset>
  );
}

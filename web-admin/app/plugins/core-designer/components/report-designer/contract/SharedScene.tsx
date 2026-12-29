import { usePortal, verifyShare, type Place } from './Portal';
import {
  createContext,
  useMemo,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useLocation } from 'react-router';
import { z } from 'zod';
import { useAuth } from '~/contexts/AuthContext';
import { Surface } from './Continuity';
import { useLabel } from './grid/GridSetup';
import { type Query } from './grid/analysis';
import { type Parameter, type ParameterPanel } from './report';
import { initialize, restoreQuery, type Values } from './panel/engine';
import { locked, matchesInput } from './panel/bindings';
import { readerQuery } from './readerQuery';
import type { Selection } from './charts/model';

const word = z.string().max(512);
const member = word.nullable();
const decimal = z
  .string()
  .max(70)
  .regex(/^(?:-?\d+(?:\.\d+)?)?$/);
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((d) => Number.isFinite(Date.parse(d)) && new Date(d).toISOString().startsWith(d));
const schema = z
  .object({
    version: z.literal(1),
    scope: z.string().max(500),
    params: z.record(
      z.string().regex(/^[a-zA-Z][\w.-]*$/),
      z.union([word, z.array(word).max(250), z.object({ start: date, end: date }).strict()]),
    ),
    grid: z
      .object({
        sheet: z.number().int().min(-1).max(256),
        path: z.array(member).max(64),
        minimum: decimal,
        maximum: decimal,
        details: z.boolean(),
        page: z.number().int().min(0).max(100000),
      })
      .strict()
      .optional(),
    charts: z
      .array(
        z
          .object({
            group: word,
            source: word,
            keys: z.array(member).max(250),
            prefix: z.array(member).max(64),
            pairs: z
              .array(z.tuple([member, member]))
              .max(250)
              .optional(),
          })
          .strict(),
      )
      .max(100)
      .optional(),
  })
  .strict();
export type Scene = z.infer<typeof schema>;
export function decodeScene(
  raw: string,
  scope: string,
  fields: Parameter[],
  panel?: ParameterPanel,
): Scene | undefined {
  try {
    if (!raw || raw.length > 32000) return;
    const item = schema.parse(JSON.parse(raw));
    if (item.scope !== scope) return;
    const { minimum, maximum } = item.grid ?? {};
    if (minimum && maximum && Number(minimum) > Number(maximum)) return;
    const restored = panel
      ? restoreQuery(panel, fields, initialize(panel, fields), item.params)
      : undefined;
    if (restored?.error) return;
    const values = restored?.values ?? item.params;
    for (const [id, v] of Object.entries(item.params)) {
      const f = fields.find((f) => f.id === id);
      if (
        !f ||
        f.input !== 'user' ||
        locked(f, values) ||
        restored?.hidden[id] ||
        restored?.disabled[id] ||
        (f.visibleWhen && !matchesInput(f.visibleWhen, values))
      )
        return;
      if (restored && JSON.stringify(values[id]) !== JSON.stringify(v)) return;
      if (Array.isArray(v) && (!panel || !('multiple' in f && f.multiple))) return;
      if (typeof v === 'object' && !Array.isArray(v)) {
        if (f.kind !== 'dateRange' || v.start > v.end) return;
        continue;
      }
      for (const s of Array.isArray(v) ? v : [v]) {
        if (s === '' && !f.required) continue;
        if (
          f.kind === 'dateRange' ||
          (f.kind === 'number' && !decimal.safeParse(s).success) ||
          (f.kind === 'date' && !date.safeParse(s).success) ||
          (f.kind === 'select' && !f.options.some((o) => o.value === s))
        )
          return;
      }
    }
    if (readerQuery(fields, values) !== 'ready') return;
    return item;
  } catch {
    return;
  }
}
type Live = { grid?: Query; charts?: Selection[] };
export const SceneContext = createContext<{
  pending: Live;
  share?: () => Promise<unknown>;
  live: Live;
  reject: () => void;
} | null>(null);
export function SharedScene({
  identity,
  fields,
  panel,
  children,
  report,
}: {
  report: { pid: string; place: Place };
  identity: string;
  fields: Parameter[];
  panel?: ParameterPanel;
  children: (saved?: Scene) => ReactNode;
}) {
  const { user, impersonation } = useAuth();
  const { hash } = useLocation();
  const scope = JSON.stringify([user?.tenantId, identity]);
  const key = JSON.stringify(['report-scene', scope, user?.pid ?? user?.id]);
  const t = useLabel();
  const [draft, review] = useState<string>(),
    [saved, apply] = useState<Scene>(),
    [issue, warn] = useState(false);
  const portal = usePortal(useMemo(() => [report], [report]));
  const pending = useRef<Live>({});
  const share =
    report.place.share && user && !impersonation ? () => verifyShare(report.pid) : undefined;
  const [live] = useState<Live>({});
  const [epoch, bump] = useState(0);
  const candidate = draft && decodeScene(draft, scope, fields, panel);
  const usable = !!user && !impersonation;
  const [reported, reject] = useState(false);
  const [tools, open] = useState(false);
  const [copy, link] = useState('');
  const [receipt, notify] = useState('');
  const commit = (raw: string) => {
    review(raw);
    warn(!decodeScene(raw, scope, fields, panel));
  };
  const params = useRef<Values>({});
  const incoming = hash.startsWith('#scene=');
  const actions = usable && (
    <>
      {portal.actions(report)}
      {portal.message && <span role="status">{portal.message}</span>}
      <button
        className="ux-tool"
        onClick={() => {
          open(true);
          link('');
          notify('');
        }}
      >
        {t('保存与分享现场', 'Save or share view')}
      </button>
      {incoming && (
        <button
          className="ux-chip"
          onClick={() => {
            try {
              commit(decodeURIComponent(hash.slice(7)));
            } catch {
              commit('!');
            }
          }}
        >
          {t('核对分享现场', 'Review shared view')}
        </button>
      )}
      {reported && (
        <span role="alert">
          {t(
            '部分条件不可用，未能还原全部现场，请重新核对。',
            'Some conditions could not be restored. Check before using results.',
          )}
        </span>
      )}
      {tools && (
        <Surface title={t('保存与分享现场', 'Save or share view')} onClose={() => open(false)}>
          <p>
            {t(
              '链接含可编辑条件和选中成员。仅提供给可见这些名称的读者。数据按接收人的当前权限重新查询。',
              'The link includes visible inputs and selected members. Share only with eligible readers. Access is rechecked.',
            )}
          </p>
          <div className="ux-row my-3">
            {(['save', 'link', 'restore', 'remove'] as const).map((op, i) => (
              <button
                key={op}
                disabled={op === 'link' && !share}
                className="ux-tool"
                onClick={async () => {
                  try {
                    if (op === 'remove') {
                      localStorage.removeItem(key);
                      notify(t('已移除', 'Removed'));
                      return;
                    }
                    if (op === 'restore') {
                      open(false);
                      commit(localStorage.getItem(key) || '!');
                      return;
                    }
                    const raw = JSON.stringify({
                      version: 1,
                      scope,
                      params: params.current,
                      ...live,
                    });
                    if (!decodeScene(raw, scope, fields, panel)) {
                      notify(
                        t('请核对查询条件或缩小选择', 'Check query inputs or reduce selection'),
                      );
                      return;
                    }
                    if (op === 'save') {
                      localStorage.setItem(key, raw);
                      notify(t('现场已保存', 'View saved'));
                      return;
                    }
                    link('');
                    try {
                      if (!share) return;
                      await share();
                    } catch {
                      notify(t('分享权限已变更，请刷新', 'Refresh to check sharing access'));
                      return;
                    }
                    const url =
                      location.origin + location.pathname + '#scene=' + encodeURIComponent(raw);
                    link(url);
                    try {
                      await navigator.clipboard.writeText(url);
                      notify(t('已复制现场链接', 'View link copied'));
                    } catch {
                      notify(t('请手动复制', 'Copy manually'));
                    }
                  } catch {
                    notify(t('浏览器存储不可用', 'Storage unavailable'));
                  }
                }}
              >
                {t(
                  ['保存现场', '复制现场链接', '恢复现场', '移除现场'][i],
                  ['Save view', 'Copy view link', 'Restore view', 'Remove view'][i],
                )}
              </button>
            ))}
          </div>
          {copy && (
            <input
              aria-label={t('现场链接', 'View link')}
              className="w-full"
              readOnly
              value={copy}
              onFocus={(e) => e.target.select()}
            />
          )}
          <p role="status">{receipt}</p>
        </Surface>
      )}
      {draft && (
        <Surface
          title={t('核对分析现场', 'Review analysis view')}
          onClose={() => review(undefined)}
        >
          {issue || !candidate ? (
            <p role="alert">
              {t(
                '未找到有效现场，请核对版本与条件。',
                'No valid view. Check the version and inputs.',
              )}
            </p>
          ) : (
            <>
              {fields
                .filter((f) => Object.hasOwn(candidate.params, f.id))
                .map((f) => (
                  <p key={f.id}>
                    {f.label} · {JSON.stringify(candidate.params[f.id])}
                  </p>
                ))}
              {candidate.grid && (
                <p>
                  {candidate.grid.path.join(' / ')} · {t('金额', 'Amount')}{' '}
                  {candidate.grid.minimum || '—'} ~ {candidate.grid.maximum || '—'}
                </p>
              )}
              {candidate.charts?.map((c) => (
                <p key={c.source}>
                  {[...c.prefix, ...(c.pairs?.map((p) => p.join(' × ')) ?? c.keys)].join(' / ')}
                </p>
              ))}
              <button
                className="ux-tool"
                onClick={() => {
                  reject(false);
                  pending.current = { charts: candidate.charts, grid: candidate.grid };
                  apply(candidate);
                  review(undefined);
                  bump((x) => x + 1);
                }}
              >
                {t('按我的权限重新查询', 'Requery with my access')}
              </button>
            </>
          )}
        </Surface>
      )}
    </>
  );
  return (
    <SceneContext.Provider
      value={{ live, pending: pending.current, share, reject: () => reject(true) }}
    >
      <Actions.Provider value={{ actions, params }}>
        <div className="contents" key={epoch}>
          {children(saved)}
        </div>
      </Actions.Provider>
    </SceneContext.Provider>
  );
}
const Actions = createContext<{ actions: ReactNode; params: { current: Values } } | null>(null);
export function SceneActions({ values }: { values: Values }) {
  const ctx = useContext(Actions);
  useEffect(() => {
    if (ctx) ctx.params.current = values;
  }, [ctx, values]);
  return ctx?.actions ?? null;
}

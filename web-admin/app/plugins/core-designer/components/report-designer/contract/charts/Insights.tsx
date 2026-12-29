import { SceneContext } from '../SharedScene';
import { useContext, useState, useEffect } from 'react';
import Decimal from 'decimal.js';
import { Bookmark, Copy, ChartColumn, Layers3, Target, ArrowUpRight } from 'lucide-react';
import { useAuth } from '~/contexts/AuthContext';
import { type Chart, type Selection, project, matches } from './model';
import { Surface } from '../Continuity';
import { useLabel } from '../grid/GridSetup';

export type Links = Record<string, Selection | undefined>;
export function summarize(c: Chart, selected?: Selection) {
  const leaves = c.leaves.filter((l) => !selected || matches(l.path, selected));
  const scoped = { ...c, leaves };
  const total = project(scoped, [], undefined, () => null)[0]?.value ?? null;
  const axis = Math.min(selected?.prefix.length ?? 0, c.labels.length - 1);
  const members = project(scoped, [], undefined, (l) => l.path[axis]);
  const best = members
    .filter((r) => r.value !== null)
    .sort((a, b) => new Decimal(b.value!).cmp(a.value!))[0];
  const share =
    best &&
    total &&
    c.spec.aggregate === 'sum' &&
    new Decimal(total).gt(0) &&
    members.every((r) => r.value === null || new Decimal(r.value).gte(0))
      ? new Decimal(best.value!).mul(100).div(total).toFixed(1) + '%'
      : null;
  return {
    total,
    axis,
    best,
    share,
    members: members.length,
    records: leaves.reduce((n, l) => n + l.count, 0),
  };
}
export function Insights({ chart, selection }: { chart: Chart; selection?: Selection }) {
  const t = useLabel(),
    r = summarize(chart, selection);
  const renderNumber = (v: string | null) =>
    v === null
      ? '—'
      : v.replace(/\B(?=(\d{3})+(?!\d))/g, (m, index) =>
          v.indexOf('.') === -1 || index < v.indexOf('.') ? ',' : '',
        );
  const all =
    selection &&
    chart.spec.aggregate === 'sum' &&
    chart.leaves.every((l) => l.value === null || new Decimal(l.value).gte(0))
      ? summarize(chart).total
      : null;
  const proportion =
    all && new Decimal(all).gt(0) && r.total !== null
      ? new Decimal(r.total).mul(100).div(all).toFixed(1) + '%'
      : null;
  const cards = [
    {
      icon: ChartColumn,
      label: chart.spec.title,
      value: renderNumber(r.total),
      note:
        proportion && !(r.members === 1 && proportion === '100.0%')
          ? t('占查询总额', 'Share of query') + ' ' + proportion
          : selection
            ? r.members === 1
              ? (r.best?.key ?? t('当前联动范围', 'Linked scope'))
              : t('当前联动范围', 'Linked scope')
            : t('当前查询范围', 'Query scope'),
    },
    {
      icon: Layers3,
      label: t('参与计算的记录', 'Contributing records'),
      value: r.records,
      note: chart.labels[r.axis] + ' · ' + r.members + t(' 项', ' members'),
    },
    ...(r.members > 1
      ? [
          {
            icon: Target,
            label: chart.labels[r.axis] + ' · ' + t('最高值', 'Maximum'),
            value: r.best ? renderNumber(r.best.value) : '—',
            note: r.best?.key ?? '—',
          },
        ]
      : []),
    ...(r.members > 1 && r.share
      ? [
          {
            icon: ArrowUpRight,
            label: t('首位贡献', 'Top contribution'),
            value: r.share,
            note: r.best.key ?? '—',
          },
        ]
      : []),
  ];
  return (
    <section className="ux-insights" data-testid="chart-insights">
      {cards.map(({ label, value, note, icon: Icon }, i) => (
        <div key={i}>
          <span>
            <Icon size={16} />
            {label}
          </span>
          <strong>{value}</strong>
          <small>{note}</small>
        </div>
      ))}
    </section>
  );
}

export function chartConditions(charts: Chart[], links: Links) {
  return charts.flatMap((c) => {
    const v = links[c.spec.group];
    if (!v || v.source !== c.spec.id) return [];
    return [
      ...v.prefix,
      ...(v.keys.length
        ? [
            v.pairs || v.keys.includes(null)
              ? null
              : v.keys.length === 1
                ? v.keys[0]
                : v.keys.filter((k): k is string => k !== null),
          ]
        : []),
    ].map((value, i) => ({ id: c.spec.levels[i], label: c.labels[i], value }));
  });
}
// Validate every member against a freshly authorized board. Never deserialize data rows.
export function readView(raw: string, scope: string, charts: Chart[]): Links | undefined {
  try {
    if (raw.length > 12000) return;
    const input = JSON.parse(raw);
    if (
      input.scope !== scope ||
      !Array.isArray(input.selections) ||
      !input.selections.length ||
      input.selections.length > charts.length
    )
      return;
    const out: Links = Object.create(null);
    for (const v of input.selections) {
      const c = charts.find((x) => x.spec.id === v.source);
      if (
        !c ||
        out[c.spec.group] ||
        !Array.isArray(v.keys) ||
        !Array.isArray(v.prefix) ||
        v.prefix.length >= c.spec.levels.length ||
        v.keys.length > 250 ||
        (v.pairs !== undefined &&
          (!Array.isArray(v.pairs) ||
            !v.pairs.length ||
            v.pairs.length > 250 ||
            c.spec.mark !== 'heatmap' ||
            v.prefix.length + 2 > c.spec.levels.length)) ||
        (!v.prefix.length && !v.keys.length)
      )
        return;
      if (![...v.prefix, ...v.keys].every((k) => k === null || typeof k === 'string')) return;
      if (
        v.pairs &&
        (!v.pairs.every(
          (pair: unknown) =>
            Array.isArray(pair) &&
            pair.length === 2 &&
            v.keys.includes(pair[0]) &&
            c.leaves.some(
              (l) =>
                v.prefix.every((k: unknown, i: number) => l.path[i] === k) &&
                l.path[v.prefix.length] === pair[0] &&
                l.path[v.prefix.length + 1] === pair[1],
            ),
        ) ||
          !v.keys.every((k: unknown) => v.pairs.some((p: unknown[]) => p[0] === k)))
      )
        return;
      const sel: Selection = {
        ...(v.pairs ? { pairs: v.pairs } : {}),
        source: c.spec.id,
        group: c.spec.group,
        keys: v.keys,
        prefix: v.prefix,
      };
      const found = c.leaves.filter((l) => matches(l.path, sel));
      if (
        !found.length ||
        v.keys.some((k: string | null) => !found.some((l) => l.path[v.prefix.length] === k))
      )
        return;
      out[c.spec.group] = sel;
    }
    return out;
  } catch {
    return;
  }
}
export function ViewTools({
  scope: base,
  criteria,
  charts,
  links,
  apply,
}: {
  scope: string;
  criteria?: string;
  charts: Chart[];
  links: Links;
  apply: (v: Links) => void;
}) {
  const t = useLabel(),
    { user, impersonation } = useAuth();
  const [open, toggle] = useState(false),
    [notice, say] = useState(''),
    [url, link] = useState('');
  const scene = useContext(SceneContext);
  const identity = JSON.stringify([base, user?.tenantId, criteria]);
  const [stamp, stampView] = useState<{ identity: string; scope: string }>();
  useEffect(() => {
    let active = true;
    if (!window.crypto?.subtle) return;
    void window.crypto.subtle
      .digest('SHA-256', new TextEncoder().encode(identity))
      .then((bytes) => {
        if (active)
          stampView({
            identity,
            scope: Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join(
              '',
            ),
          });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [identity]);
  const scope = stamp?.identity === identity ? stamp.scope : '';
  const storage = JSON.stringify(['chart-view', user?.tenantId, user?.pid ?? user?.id, scope]);
  const raw = JSON.stringify({ scope, selections: Object.values(links).filter(Boolean) });
  const [incoming, receive] = useState('');
  useEffect(() => {
    function check() {
      const hash = window.location.hash;
      if (!hash.startsWith('#chart=')) return receive('');
      try {
        receive(decodeURIComponent(hash.slice(7)) || '!');
      } catch {
        receive('!');
      }
    }
    check();
    window.addEventListener('hashchange', check);
    return () => window.removeEventListener('hashchange', check);
  }, [scope]);
  const reviewed = incoming ? readView(incoming, scope, charts) : undefined;
  const available = readView(raw, scope, charts);
  const restore = (str: string) => {
    const next = readView(str, scope, charts);
    if (!next) {
      say(
        t(
          '当前数据、权限或版本无法还原这份视图。',
          'View unavailable for this data, access or version.',
        ),
      );
      return;
    }
    apply(next);
    toggle(false);
    receive('');
  };
  if (!scope || !user || impersonation) return null;
  return (
    <>
      <button
        className="ux-tool"
        onClick={() => {
          say('');
          link('');
          toggle(true);
        }}
      >
        <Bookmark size={14} />
        {t('图表视图', 'Chart view')}
      </button>
      {incoming && (
        <button
          data-essential
          className="ux-chip"
          onClick={() => {
            toggle(true);
            say('');
            link('');
          }}
        >
          {t('核对分享条件', 'Review shared selection')}
        </button>
      )}
      {open && (
        <Surface title={t('图表视图', 'Chart view')} onClose={() => toggle(false)}>
          <p>
            {t(
              '仅保存图表路径和选中项，不含报表参数、明细或访问权限。接收人需使用相同的查询条件，按当前可见数据恢复。',
              'Only the chart path and selection are saved. Restore with the same query parameters. No data rows or access grants are shared.',
            )}
          </p>
          {incoming && (
            <div className="my-3">
              <p className="mb-2">
                {reviewed
                  ? chartConditions(charts, reviewed)
                      .map((v) => v.label + ' · ' + (v.value ?? t('多项', 'Multiple')))
                      .join(' / ')
                  : t(
                      '查询条件、版本或可见范围不匹配，无法还原。',
                      'Query, release or access mismatch. Cannot restore.',
                    )}
              </p>
              <button disabled={!reviewed} className="ux-chip" onClick={() => restore(incoming)}>
                {t('应用链接中的选择', 'Apply shared selection')}
              </button>
            </div>
          )}
          <p className="my-3">
            {chartConditions(charts, links)
              .map((v) => v.label + ' · ' + (v.value ?? '—'))
              .join(' / ')}
          </p>
          {!available && (
            <p>{t('请先下钻或选择图形，最多可选 250 项。', 'Drill or select up to 250 marks.')}</p>
          )}
          <div className="ux-row my-3">
            <button
              className="ux-tool"
              disabled={!available}
              onClick={() => {
                try {
                  localStorage.setItem(storage, raw);
                  say(t('已保存到此浏览器', 'Saved on this browser'));
                } catch {
                  say(t('无法写入浏览器', 'Storage unavailable'));
                }
              }}
            >
              {t('保存到本机', 'Save locally')}
            </button>
            <button
              className="ux-tool"
              onClick={() => {
                try {
                  restore(localStorage.getItem(storage) ?? '');
                } catch {
                  say(t('无法读取', 'Cannot read view'));
                }
              }}
            >
              {t('恢复本机视图', 'Restore local view')}
            </button>
            <button
              className="ux-tool"
              onClick={() => {
                try {
                  localStorage.removeItem(storage);
                  say(t('已移除', 'Removed'));
                } catch {
                  say(t('无法移除', 'Cannot remove'));
                }
              }}
            >
              {t('移除', 'Remove')}
            </button>
          </div>
          <p>
            {t(
              '链接会包含所选成员名称，仅向有权查看这些名称的人员提供。',
              'Links contain member names. Share only with authorized readers.',
            )}
          </p>
          <button
            className="ux-tool my-2"
            disabled={!available || !scene?.share}
            onClick={async () => {
              link('');
              try {
                if (!scene?.share) return;
                await scene.share();
              } catch {
                say(t('无法分享，请刷新', 'Refresh before sharing'));
                return;
              }
              const src = location.origin + location.pathname + '#chart=' + encodeURIComponent(raw);
              link(src);
              try {
                await navigator.clipboard.writeText(src);
                say(t('链接已复制', 'Link copied'));
              } catch {
                say(t('请手动复制链接', 'Copy link manually'));
              }
            }}
          >
            <Copy size={14} />
            {t('复制图表链接', 'Copy chart link')}
          </button>
          {url && (
            <input
              className="w-full"
              aria-label={t('图表链接', 'Chart link')}
              value={url}
              onFocus={(e) => e.target.select()}
              readOnly
            />
          )}
          <p role="status">{notice}</p>
        </Surface>
      )}
    </>
  );
}

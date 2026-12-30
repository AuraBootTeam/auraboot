import type { ReactNode } from 'react';
import { SourceStatus } from '~/plugins/core-designer/components/report-designer/contract/ReaderTools';
import { Clock3, Star } from 'lucide-react';
import { Link } from 'react-router';
import { assetKey, type Asset } from './analysisCatalog';
import type { BusinessPeriod } from '~/plugins/core-designer/components/report-designer/contract/businessPeriod';

// Decorative templates convey the asset kind, never invented measurements.
function Cover({ variant }: { variant: number }) {
  return (
    <svg viewBox="0 0 320 110" aria-hidden="true" preserveAspectRatio="xMidYMin slice">
      <rect x="52" y="16" width="216" height="116" rx="9" fill="white" />
      <rect x="66" y="28" width="48" height="5" rx="2" fill="currentColor" />
      <rect x="212" y="27" width="42" height="7" rx="3" fill="currentColor" opacity=".2" />
      {variant !== 2 &&
        [66, 131, 196].map((x) => (
          <g key={x} fill="currentColor">
            <rect x={x} y="42" width="58" height="22" rx="4" opacity=".1" />
            <rect x={x + 7} y="48" width="22" height="3" rx="2" opacity=".4" />
            <rect x={x + 7} y="55" width="34" height="4" rx="2" />
          </g>
        ))}
      {variant === 0 ? (
        <>
          {[17, 22, 19, 32, 28, 37, 27, 31, 39].map((h, i) => (
            <rect
              key={i}
              x={66 + i * 13}
              y={115 - h}
              width="9"
              height={h}
              fill="currentColor"
              opacity=".24"
              rx="2"
            />
          ))}
          <path
            d="M66 93 81 86 95 91 113 76 136 82 151 73 165 77 181 68"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
          />
          <circle
            cx="221"
            cy="96"
            r="19"
            fill="none"
            stroke="currentColor"
            strokeWidth="10"
            opacity=".17"
          />
          <circle
            cx="221"
            cy="96"
            r="19"
            fill="none"
            stroke="currentColor"
            strokeWidth="10"
            strokeDasharray="81 130"
          />
        </>
      ) : (
        <g transform={variant === 2 ? 'translate(0 -29)' : undefined} fill="currentColor">
          <rect x="66" y="73" width="188" height="10" rx="2" opacity=".8" />
          {[0, 1, 2, 3].map((y) =>
            [0, 1, 2, 3, 4].map((x) => (
              <rect
                key={x}
                x={66 + x * 38}
                y={87 + y * 14}
                width="35"
                height="11"
                rx="1"
                opacity={x === 2 ? '.28' : '.12'}
              />
            )),
          )}
        </g>
      )}
    </svg>
  );
}

export function partitionAssets(rows: Asset[], landing: boolean) {
  const seen = new Set<string>();
  const unique = rows.filter((row) => {
    const id = row.kind + ':' + assetKey(row);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  const recent = unique
    .filter((r) => r.seen)
    .sort((a, b) => Date.parse(b.seen!) - Date.parse(a.seen!));
  const picks = landing
    ? (recent.length ? recent : unique.filter((r) => r.favorite)).slice(0, 3)
    : [];
  return { picks, rest: unique.filter((row) => !picks.includes(row)) };
}
export function AnalysisHighlights({
  rows,
  favorite,
  period,
  centerKey,
  remember,
  label: l,
}: {
  rows: Asset[];
  favorite: (row: Asset) => ReactNode;
  period: BusinessPeriod;
  centerKey: string;
  remember: (id: string) => void;
  label: (zh: string, en: string) => string;
}) {
  const recent = rows.some((row) => row.seen);
  return (
    <section className="hub-highlights">
      <h2>
        {recent ? <Clock3 size={18} /> : <Star size={18} />}
        {recent ? l('最近访问', 'Recently viewed') : l('常用收藏', 'Starred assets')}
      </h2>
      <div>
        {rows.map((row, index) => {
          const id = 'center-link-' + row.kind + '-' + assetKey(row);
          return (
            <article key={id} data-testid={'asset-' + row.kind + '-' + assetKey(row)}>
              <Link
                id={id}
                to={row.href}
                state={{ fromCenter: 'all', centerKey, businessPeriod: period }}
                onClick={() => remember(id)}
              >
                <div className="hub-cover">
                  <Cover variant={index} />
                </div>
                <strong>{row.title}</strong>
                <small>
                  {row.kind === 'dashboard'
                    ? l('看板', 'Dashboard')
                    : l('已发布报表', 'Published report')}{' '}
                  {row.seen && ' · ' + new Date(row.seen).toLocaleDateString()}
                </small>
                {row.kind === 'report' && <SourceStatus value={row} />}
              </Link>
              {favorite(row)}
            </article>
          );
        })}
      </div>
    </section>
  );
}

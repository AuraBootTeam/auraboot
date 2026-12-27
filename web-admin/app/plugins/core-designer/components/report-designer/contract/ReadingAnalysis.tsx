import { useEffect, useState, useRef } from 'react';
import Decimal from 'decimal.js';
import { useSealedAccess } from './ReaderAccess';
import { remaining } from './Expiry';
import { address } from './grid/coordinates';
import { buttonClass as button, inputClass, useLabel } from './grid/GridSetup';
import type { Plan } from './grid/PaperPanel';

type Result = {
  job: { runId: string; revision: number; expiresAt: string; createdAt: string };
  page: number;
  plan: Plan;
  historical?: boolean;
};
type Item = { ref: string; text: string; value: string; context: string };
type Snapshot = { result: Result; conditions: string; selected?: Item };
const Exact = Decimal.clone({ precision: 1024 });
export function difference(current: string, baseline: string) {
  if (![current, baseline].every((x) => x.length <= 500 && /^[-+]?\d+(?:\.\d+)?$/.test(x))) return;
  return new Exact(current).minus(baseline).toFixed();
}

// Keep physical coordinates. Row order is not a business key across runs.
export function visibleItems(plan: Plan) {
  const items: Item[] = [];
  plan.pages[0].lines.forEach((line, r) => {
    const context = line.boxes
      .map((b) => b.ink?.text)
      .filter(Boolean)
      .join(' · ');
    for (const b of line.boxes) {
      const ref = address({ r, c: b.x });
      if (b.ink?.text?.trim())
        items.push({ ref, text: b.ink.text, value: b.raw ?? b.ink.text, context });
      const figure = b.figure;
      figure?.series.forEach((s, i) =>
        s.values.forEach((v, j) => {
          if (v !== null)
            items.push({
              ref: ref + ' / ' + (i + 1) + '.' + (j + 1),
              text: v,
              value: v,
              context: [figure.title, s.label, figure.categories[j]].join(' · '),
            });
        }),
      );
    }
  });
  return items;
}
function Selection({
  snapshot,
  title,
  choose,
  selected,
  testId,
}: {
  testId: string;
  snapshot: Snapshot;
  title: string;
  choose: (item: Item) => void;
  selected?: Item;
}) {
  const { result, conditions } = snapshot;
  const t = useLabel();
  const [query, search] = useState('');
  const [order, sort] = useState('');
  const items = visibleItems(result.plan).filter((x) =>
    (x.ref + ' ' + x.context + ' ' + x.text).toLowerCase().includes(query.trim().toLowerCase()),
  );
  if (order)
    items.sort((a, b) => {
      const d = difference(a.value, b.value);
      if (d === undefined)
        return (
          Number(difference(b.value, '0') !== undefined) -
          Number(difference(a.value, '0') !== undefined)
        );
      return new Exact(d).cmp(0) * (order === 'asc' ? 1 : -1);
    });
  return (
    <section data-testid={testId} className="min-w-0 space-y-2 rounded-lg border bg-white p-3">
      <h3 className="font-semibold">
        {title} · v{result.job.revision} · {t('第 ' + result.page + ' 页', 'Page ' + result.page)}
      </h3>
      <p className="break-words text-slate-600">
        {new Date(result.job.createdAt).toLocaleString()} ·{' '}
        {conditions || t('报表默认条件', 'Report defaults')}
      </p>
      <div className="flex flex-wrap gap-2">
        <input
          className={inputClass + ' min-w-0 flex-1'}
          aria-label={title + t('页内查找', ' page search')}
          placeholder={t('按值、行内容或格地址查找', 'Value, row or cell address')}
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <select
          className={inputClass}
          aria-label={title + t('排序', ' order')}
          value={order}
          onChange={(e) => sort(e.target.value)}
        >
          <option value="">{t('原顺序', 'Original order')}</option>
          <option value="desc">{t('数值降序', 'Largest first')}</option>
          <option value="asc">{t('数值升序', 'Smallest first')}</option>
        </select>
      </div>
      <div className="max-h-64 overflow-auto">
        {!items.length && (
          <p role="status">
            {t(
              '本页无匹配值，请调整搜索或切换页码。',
              'No matching values. Change search or page.',
            )}
          </p>
        )}
        {items.map((item) => (
          <button
            key={item.ref}
            type="button"
            onClick={() => choose(item)}
            aria-pressed={selected?.ref === item.ref}
            className="block w-full border-b px-2 py-2 text-left break-words hover:bg-slate-50 aria-pressed:bg-blue-100"
          >
            <span className="mr-2 text-xs text-slate-600">{item.ref}</span>
            <b className="tabular-nums">{item.text}</b>
            {item.context !== item.text && (
              <span className="block text-xs text-slate-600">{item.context}</span>
            )}
          </button>
        ))}
      </div>
    </section>
  );
}
function Compare({
  base,
  now,
  selectReference,
}: {
  base?: Snapshot;
  now?: Snapshot;
  selectReference: (item: Item) => void;
}) {
  const t = useLabel();
  const toolbar = useRef<HTMLDivElement>(null);
  const a = base?.selected;
  const [b, right] = useState<Item>();
  const diff = a && b ? difference(b.value, a.value) : undefined;
  function locate() {
    const root = toolbar.current?.closest('[data-testid="reader-query"]');
    const ref = b?.ref.split(' ')[0];
    if (!ref) return;
    const target = root?.querySelector<HTMLElement>(
      '[data-testid="sealed-preview"] [data-physical="' + ref + '"]',
    );
    if (!target) return;
    target.scrollIntoView({ block: 'center', inline: 'center' });
    target.animate?.(
      [
        { outline: '3px solid #2563eb', outlineOffset: '-3px' },
        { outline: '3px solid transparent', outlineOffset: '-3px' },
      ],
      { duration: 2400 },
    );
  }
  return (
    <>
      <div ref={toolbar} className={'grid gap-3 ' + (base && now ? 'md:grid-cols-2' : '')}>
        {base && (
          <Selection
            testId="reference-page"
            title={t('对照', 'Reference')}
            snapshot={base}
            choose={selectReference}
            selected={a}
          />
        )}
        {now && (
          <Selection
            testId="current-page"
            title={t('当前', 'Current')}
            snapshot={now}
            choose={right}
            selected={b}
          />
        )}
      </div>
      {b && now && (
        <button className={button} type="button" onClick={locate}>
          {t('定位到当前报表', 'Locate in report')} · {b.ref}
        </button>
      )}
      {base && now && (
        <p role="status" className="rounded-lg bg-blue-50 p-3 break-words text-blue-900">
          {t(
            '请确认指标和单位一致，再分别选择两侧的值。',
            'Check measure and units, then select a value on each side.',
          )}
          {a && b && (
            <>
              {' '}
              {a.ref} · {a.value} → {b.ref} · {b.value}{' '}
              <strong>
                {diff === undefined
                  ? a.value === b.value
                    ? t('相同', 'Equal')
                    : t('不同', 'Different')
                  : t('原值差额（当前 − 对照）', 'Raw difference (current − reference)') +
                    ' ' +
                    diff}
              </strong>
            </>
          )}
        </p>
      )}
    </>
  );
}
export function ReadingAnalysis({ shown, conditions }: { shown?: Result; conditions: string }) {
  const t = useLabel();
  const [base, pin] = useState<Snapshot>();
  const [expanded, toggle] = useState(false);
  useSealedAccess(base?.result.job.runId);
  useEffect(() => {
    if (!base) return;
    let timer: number;
    const check = () => {
      const ms = remaining(base.result.job.expiresAt);
      if (ms <= 0) pin(undefined);
      else timer = window.setTimeout(check, Math.min(ms, 2147483647));
    };
    check();
    return () => window.clearTimeout(timer);
  }, [base]);
  const now = shown && !shown.historical ? { result: shown, conditions } : undefined;
  if (!now && !base) return null;
  const same =
    base &&
    now &&
    base.result.job.runId === now.result.job.runId &&
    base.result.page === now.result.page;
  return (
    <div data-testid="reading-analysis" className="space-y-2 text-sm print:hidden">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={button}
          aria-expanded={expanded}
          onClick={() => toggle(!expanded)}
        >
          {t('继续分析', 'Analyze results')}
        </button>
        {now && !same && (
          <button
            type="button"
            className={button}
            onClick={() => {
              pin(now);
              toggle(true);
            }}
          >
            {base ? t('替换对照页', 'Replace reference') : t('固定本页对照', 'Pin page to compare')}
          </button>
        )}
        {base && (
          <button type="button" className={button} onClick={() => pin(undefined)}>
            {t('取消对照', 'Unpin reference')}
          </button>
        )}
        {base && (!now || same) && (
          <span>
            {t(
              '已固定，请修改条件后查询或翻页。',
              'Pinned. Change filters and run again, or change page.',
            )}
          </span>
        )}
      </div>
      {expanded && (
        <Compare
          key={JSON.stringify([
            base?.result.job.runId,
            base?.result.page,
            now?.result.job.runId,
            now?.result.page,
          ])}
          base={base}
          selectReference={(selected) => pin((current) => current && { ...current, selected })}
          now={same ? undefined : now}
        />
      )}
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import { LocateFixed } from 'lucide-react';
import { address } from './grid/coordinates';
import { useLabel } from './grid/GridSetup';
import type { Plan } from './grid/PaperPanel';

type Page = Plan['pages'][number];

// Only show unambiguous label/value pairs, preserving the server's formatting.
// Don't infer totals or combine cells across headers, spans or sheets.
export function pageHighlights(page: Page) {
  const pairs: { label: string; text: string; ref: string }[] = [];
  for (const [r, line] of page.lines.entries()) {
    if (line.plot || line.png) continue;
    const cells = line.boxes.filter((b) => b.ink?.text?.trim());
    if (
      cells.length !== 2 ||
      cells.some((b) => b.figure || b.child || b.rowspan > 1 || b.colspan > 1)
    )
      continue;
    const [label, value] = cells;
    if (
      !/\p{L}/u.test(label.ink.text) ||
      !/^[+−-]?\s*[$¥€£]?\s*\d[\d., ]*%?$/.test(value.ink.text.trim())
    )
      continue;
    pairs.push({ label: label.ink.text, text: value.ink.text, ref: address({ r, c: value.x }) });
    if (pairs.length === 4) break;
  }
  return pairs;
}

export function PageHighlights({ page }: { page: Page }) {
  const t = useLabel();
  const [selected, select] = useState('');
  const located = useRef<HTMLElement | null>(null);
  useEffect(() => () => located.current?.removeAttribute('data-located'), []);
  const pairs = pageHighlights(page);
  if (!pairs.length) return null;
  return (
    <section
      data-testid="page-highlights"
      className="reader-highlights print:hidden"
      aria-label={t('本页数值摘录', 'Values on this page')}
    >
      {pairs.map(({ label, text, ref }) => (
        <button
          key={ref}
          type="button"
          aria-pressed={selected === ref}
          onClick={(event) => {
            const preview = event.currentTarget.closest('[data-testid="sealed-preview"]');
            const cell = preview?.querySelector<HTMLElement>('[data-physical="' + ref + '"]');
            if (!cell) return;
            select(ref);
            located.current?.removeAttribute('data-located');
            located.current = cell;
            cell.setAttribute('data-located', '');
            if (!cell.hasAttribute('tabindex') && !cell.matches('button')) cell.tabIndex = -1;
            cell.focus({ preventScroll: true });
            cell.scrollIntoView({ block: 'center', inline: 'nearest' });
          }}
        >
          <span>
            {label === 'Gross'
              ? t('毛额 · Gross', label)
              : label === 'Weighted'
                ? t('加权值 · Weighted', label)
                : label}
          </span>
          <b>{text}</b>
          <small>
            <LocateFixed size={14} aria-hidden />
            {t('定位', 'Locate')} {ref}
          </small>
        </button>
      ))}
    </section>
  );
}

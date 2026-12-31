import { render, fireEvent, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PageHighlights, pageHighlights } from './PageHighlights';
import type { Plan } from './grid/PaperPanel';

vi.mock('./grid/GridSetup', () => ({ useLabel: () => (_: string, en: string) => en }));
const row = (...values: string[]) => ({
  boxes: values.map((text, x) => ({ x, ink: { text }, raw: 'unformatted' })),
});
const page = (...lines: unknown[]) => ({ lines }) as Plan['pages'][number];

it('uses displayed text and physical coordinates, skipping headings and complex rows', () => {
  expect(
    pageHighlights(
      page(
        row('Metric', 'Value'),
        row(),
        row('Gross', '1,234.56'),
        row('Margin', '−2%'),
        row('Subtotal', '10', '20'),
        row('2026', '11'),
        { ...row('Chart', '49'), png: 'x' },
        { boxes: [{ ink: { text: 'Group' }, rowspan: 2 }, { ink: { text: '5' } }] },
      ),
    ),
  ).toEqual([
    { label: 'Gross', text: '1,234.56', ref: 'B3' },
    { label: 'Margin', text: '−2%', ref: 'B4' },
  ]);
});
it('bounds highlights and never invents an aggregate', () => {
  expect(
    pageHighlights(page(...Array.from({ length: 9 }, (_, i) => row('Sales', String(i))))).map(
      (p) => p.text,
    ),
  ).toEqual(['0', '1', '2', '3']);
  expect(pageHighlights(page(row('Net', ''), row('ABC', '—')))).toEqual([]);
});
it('focuses the matching displayed cell without invoking a business action', () => {
  const action = vi.fn();
  render(
    <section data-testid="sealed-preview">
      <PageHighlights page={page(row('Gross', '23.33'))} />
      <button data-physical="B1" onClick={action}>
        23.33
      </button>
    </section>,
  );
  const target = document.querySelector<HTMLElement>('[data-physical]')!;
  target.scrollIntoView = vi.fn();
  fireEvent.click(screen.getByRole('button', { name: /Gross/ }));
  expect(document.activeElement).toBe(target);
  expect(target.scrollIntoView).toHaveBeenCalledOnce();
  expect(action).not.toHaveBeenCalled();
});

it('marks disabled paper cells without enabling or firing them', () => {
  render(
    <section data-testid="sealed-preview">
      <PageHighlights page={page(row('Net', '4'), row('Tax', '1'))} />
      <button data-physical="B1" disabled>
        4
      </button>
      <button data-physical="B2" disabled>
        1
      </button>
    </section>,
  );
  const [net, tax] = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-physical]'));
  net.scrollIntoView = tax.scrollIntoView = vi.fn();
  fireEvent.click(screen.getByRole('button', { name: /Net/ }));
  expect(net.hasAttribute('data-located')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: /Tax/ }));
  expect(net.hasAttribute('data-located')).toBe(false);
  expect(tax.hasAttribute('data-located')).toBe(true);
  expect(tax.disabled).toBe(true);
});

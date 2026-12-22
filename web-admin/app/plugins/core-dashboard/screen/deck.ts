import { z } from 'zod';
import type { Dashboard, Widget } from '../types';
import type {
  Parameter,
  ParameterPanel,
} from '~/plugins/core-designer/components/report-designer/contract/report';

const text = z.string().max(160);
const pixels = z.number().int().min(0).max(1200);
const key = z.string().regex(/^d[a-z0-9]{1,32}$/);
const dimension = z.object({ id: key, label: text, choices: z.string().max(1024) });
const rule = z.object({
  source: text,
  condition: z.enum(['eq', 'ne', 'filled', 'empty']),
  test: text,
  action: z.enum(['clear', 'set', 'hide', 'show', 'enable', 'disable', 'refresh']),
  target: text,
  value: text,
});
const asset = z.object({
  id: text,
  name: text,
  version: z.number().int().positive(),
  retired: z.boolean(),
  widget: z.custom<Widget>(
    (v) =>
      !!v &&
      typeof v === 'object' &&
      'id' in v &&
      typeof v.id === 'string' &&
      'config' in v &&
      !!v.config &&
      typeof v.config === 'object',
  ),
});
const uid = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,64}$/)
  .optional();
const tile = z.object({
  uid,
  source: z.enum(['widget', 'report', 'heading']),
  view: z.enum(['table', 'bar', 'line']).optional(),
  ref: text,
  publication: z.number().int().positive().optional(),
  fields: z.record(key, text).optional(),
  mobile: z.object({ order: pixels, height: pixels.min(72), hidden: z.boolean() }).optional(),
  shared: z.object({ pid: text, version: z.number().int().positive() }).optional(),
  title: text,
  field: text,
  x: pixels,
  y: pixels,
  w: pixels.min(100),
  h: pixels.min(48),
  locked: z.boolean(),
});
const duration = z.union([z.literal(0), z.number().int().min(5).max(86400)]);
const theme = z.enum(['ink', 'light', 'marine', 'forest', 'sunset']);
const schema = z.object({
  templates: z
    .array(
      z.object({
        name: text,
        theme,
        ratio: z.enum(['wide', 'standard']),
        slots: z
          .array(tile.pick({ x: true, y: true, w: true, h: true, mobile: true }))
          .min(1)
          .max(60),
      }),
    )
    .max(12)
    .optional(),
  version: z.literal(1),
  ratio: z.enum(['wide', 'standard']),
  theme,
  revision: text.optional(),
  dimensions: z.array(dimension).max(8).optional(),
  rules: z.array(rule).max(32).optional(),
  assets: z.array(asset).max(48).optional(),
  live: z.string().max(1024).optional(),
  motion: z.enum(['fade', 'rise', 'off']).optional(),
  refresh: duration,
  rotate: duration,
  filter: text,
  choices: z.string().max(1024),
  slides: z
    .array(z.object({ uid, title: text, items: z.array(tile).max(60) }))
    .min(1)
    .max(30),
});
export type Deck = z.infer<typeof schema>;
export type Tile = z.infer<typeof tile>;
export type Slide = Deck['slides'][number];
export const height = (ratio: Deck['ratio']) => (ratio === 'wide' ? 675 : 900);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(n)));
export function fit(item: Tile, H: number): Tile {
  const w = clamp(item.w, 100, 1200),
    h = clamp(item.h, 48, H);
  return { ...item, w, h, x: clamp(item.x, 0, 1200 - w), y: clamp(item.y, 0, H - h) };
}
export function move(item: Tile, dx: number, dy: number, H: number, resize: boolean, snap: number) {
  if (item.locked) return item;
  const grid = (v: number) => Math.round(v / snap) * snap;
  return fit(
    resize
      ? {
          ...item,
          w: Math.min(1200 - item.x, grid(item.w + dx)),
          h: Math.min(H - item.y, grid(item.h + dy)),
        }
      : { ...item, x: grid(item.x + dx), y: grid(item.y + dy) },
    H,
  );
}
export function reorder<T>(list: T[], from: number, to: number) {
  const next = list.slice();
  if (from >= 0 && from < list.length && to >= 0 && to < list.length)
    next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
export function flow(items: Tile[], width: number) {
  const indexed = items.map((item, i) => ({ item, i }));
  return width >= 800
    ? indexed
    : indexed.sort((a, b) => a.item.y - b.item.y || a.item.x - b.item.x || a.i - b.i);
}
export function createTile(source: Tile['source'], ref: string, title: string): Tile {
  return {
    source,
    ref,
    title: title.slice(0, 160),
    field: '',
    x: 40,
    y: 40,
    w: 560,
    h: source === 'heading' ? 72 : 360,
    locked: false,
  };
}
export function readDeck(raw: unknown): Deck | undefined {
  const result = schema.safeParse(raw);
  if (!result.success) return;
  const deck = result.data;
  const ids = new Set((deck.dimensions ?? []).map((d) => d.id));
  if (ids.size !== (deck.dimensions?.length ?? 0) || deck.dimensions?.some((d) => !d.label.trim()))
    return;
  if (deck.filter.trim()) ids.add('selection');
  if (deck.rules?.some((r) => !ids.has(r.source) || (r.action !== 'refresh' && !ids.has(r.target))))
    return;
  for (const [i, slide] of deck.slides.entries()) {
    slide.uid ??= 's' + i;
    slide.items = slide.items.map((item, j) =>
      fit({ ...item, uid: item.uid ?? 't' + j }, height(deck.ratio)),
    );
    if (new Set(slide.items.map((t) => t.uid)).size !== slide.items.length) return;
  }
  if (new Set(deck.slides.map((s) => s.uid)).size !== deck.slides.length) return;
  return deck;
}
export function seed(board: Dashboard): Deck {
  const slides: Slide[] = [];
  const ordered = board.widgets.slice().sort((a, b) => a.y - b.y || a.x - b.x);
  for (let i = 0; i < Math.max(ordered.length, 1); i += 6) {
    const widgets = ordered.slice(i, i + 6);
    const cols = widgets.length < 2 ? 1 : widgets.length > 4 ? 3 : 2;
    const w = 1200 / cols,
      h = Math.floor(675 / Math.ceil(widgets.length / cols));
    slides.push({
      uid: 's' + slides.length,
      title: board.title.slice(0, 160),
      items: widgets.map((widget, j) => ({
        ...createTile('widget', widget.id, ''),
        uid: 't' + j,
        x: (j % cols) * w + 6,
        y: Math.floor(j / cols) * h + 6,
        w: w - 12,
        h: h - 12,
        field: widget.config.linkage?.emitField ?? '',
      })),
    });
  }
  return {
    version: 1,
    ratio: 'wide',
    theme: 'ink',
    rotate: 0,
    refresh: 0,
    filter: '',
    choices: '',
    slides: slides.slice(0, 30),
  };
}
export function binding(deck: Deck) {
  const choices = [
    ...new Set(
      deck.choices
        .split(/[,，\n]/)
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
  const common = { id: 'selection', label: deck.filter, required: false, input: 'user' } as const;
  const params: Parameter[] = deck.filter.trim()
    ? [
        choices.length
          ? {
              ...common,
              kind: 'select',
              options: choices.map((value) => ({ value, label: value })),
            }
          : { ...common, kind: 'text' },
      ]
    : [];
  for (const d of deck.dimensions ?? []) {
    const options = [
      ...new Set(
        d.choices
          .split(/[,，]/)
          .map((x) => x.trim())
          .filter(Boolean),
      ),
    ];
    params.push(
      options.length
        ? {
            ...common,
            id: d.id,
            label: d.label,
            kind: 'select',
            options: options.map((value) => ({ value, label: value })),
          }
        : { ...common, id: d.id, label: d.label, kind: 'text' },
    );
  }
  const panel: ParameterPanel = {
    columns: Math.min(3, Math.max(1, params.length)),
    controls: params.map((p) => ({
      parameter: p.id,
      widget: p.kind === 'select' ? 'chips' : 'auto',
      span: 1,
    })),
    rules: params.map((p) => ({
      event: 'pick',
      source: p.id === 'selection' ? 'screen' : p.id,
      conditions: [],
      actions: [{ kind: 'set', parameter: p.id, value: { fromKind: 'event' } }],
    })),
  };
  for (const r of deck.rules ?? []) {
    panel.rules.push({
      event: 'change',
      source: r.source,
      conditions: [
        {
          left: { fromKind: 'parameter', parameter: r.source },
          op: r.condition,
          right: { fromKind: 'literal', text: r.test },
        },
      ],
      actions: [
        {
          kind: r.action,
          parameter: r.action === 'refresh' ? undefined : r.target,
          value: r.action === 'set' ? { fromKind: 'literal', text: r.value } : undefined,
        },
      ],
    });
  }
  return { params, panel: params.length ? panel : undefined };
}

export function linked(widget: Widget, field: string): Widget {
  if (!field) return widget;
  return {
    ...widget,
    config: {
      ...widget.config,
      linkage: {
        enabled: true,
        groupId: 'screen',
        receiveFilter: true,
        emitFilter: true,
        emitField: field,
      },
    },
  };
}
export function present(source: Widget, item: Tile, enabled: boolean): Widget {
  const widget = enabled ? linked(source, item.field) : source;
  const visualization = widget.config.visualization;
  const original = visualization?.exploration;
  if (!item.view || !original || typeof original !== 'object') return widget;
  return {
    ...widget,
    config: {
      ...widget.config,
      visualization: { ...visualization, exploration: { ...original, view: item.view } },
    },
  };
}
export function advance(index: number, count: number, direction: number) {
  return (index + count + direction) % count;
}

import { type Deck, type Tile, readDeck, height, fit } from './deck';
import type { Dashboard, Widget } from '../types';

export const themes = {
  ink: ['#020617', '#22d3ee'],
  light: ['#f1f5f9', '#1d4ed8'],
  marine: ['linear-gradient(130deg,#061830,#104b77)', '#5eead4'],
  forest: ['linear-gradient(135deg,#052e2b,#136553)', '#bef264'],
  sunset: ['linear-gradient(140deg,#381354,#983945)', '#fcd34d'],
};
export function arrange(deck: Deck, slide: number, style: 'focus' | 'grid' | 'brief') {
  const H = height(deck.ratio);
  const items = deck.slides[slide].items;
  const main = style !== 'grid' && items.length > 1;
  const columns = Math.max(1, Math.ceil(Math.sqrt(items.length - Number(main))));
  const rows = Math.ceil((items.length - Number(main)) / columns);
  const left = main ? (style === 'brief' ? 380 : 740) : 0;
  const next = items.map((item, i) => {
    if (item.locked) return item;
    if (main && !i) return fit({ ...item, x: 16, y: 16, w: left - 24, h: H - 32 }, H);
    const j = i - Number(main),
      w = (1184 - left) / columns,
      h = (H - 16) / rows;
    return fit(
      {
        ...item,
        x: left + 16 + (j % columns) * w,
        y: 16 + Math.floor(j / columns) * h,
        w: w - 16,
        h: h - 16,
      },
      H,
    );
  });
  return {
    ...deck,
    theme: ({ focus: 'marine', grid: 'forest', brief: 'sunset' } as const)[style],
    slides: deck.slides.map((p, i) => (i === slide ? { ...p, items: next } : p)),
  };
}
export function publish(deck: Deck, widget: Widget, name: string): Deck {
  const prior = deck.assets ?? [];
  const version = 1 + Math.max(0, ...prior.filter((a) => a.id === widget.id).map((a) => a.version));
  return {
    ...deck,
    assets: [
      ...prior,
      { id: widget.id, name, version, retired: false, widget: structuredClone(widget) },
    ],
  };
}
export function available(source: Dashboard) {
  return source.status === 'published'
    ? (readDeck(source.layoutConfig.screen)?.assets?.filter((a) => !a.retired) ?? [])
    : [];
}
export function resolve(source: Dashboard, tile: Tile) {
  if (!source.pid || source.pid !== tile.shared?.pid) return;
  return available(source).find((a) => a.id === tile.ref && a.version === tile.shared?.version)
    ?.widget;
}
export function mobile(item: Tile, i: number) {
  return (
    item.mobile ?? {
      order: i + 1,
      height: item.source === 'heading' ? 80 : Math.max(310, Math.min(420, item.h)),
      hidden: false,
    }
  );
}
export function stack(items: Tile[]) {
  return items
    .map((item, i) => ({ item, i, layout: mobile(item, i) }))
    .filter((e) => !e.layout.hidden)
    .sort((a, b) => a.layout.order - b.layout.order || a.i - b.i);
}
export function mapped(tile: Tile, values: Record<string, string> = {}) {
  return Object.fromEntries(
    Object.entries(tile.fields ?? {})
      .filter(([id, key]) => key && values[id])
      .map(([id, key]) => [key, values[id]]),
  );
}
// Merge independent properties only. Structural edits and overlapping changes require an explicit choice.
export function reconcile(base: Deck, mine: Deck, theirs: Deck, choice?: 'mine' | 'theirs') {
  const conflicts: string[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  function merge(a: unknown, b: unknown, c: unknown, path: string): unknown {
    if (same(a, b)) return c;
    if (same(a, c) || same(b, c)) return b;
    if (
      Array.isArray(a) &&
      Array.isArray(b) &&
      Array.isArray(c) &&
      a.length === b.length &&
      a.length === c.length &&
      /\.(slides|items)$/.test(path)
    ) {
      if (
        path.endsWith('.slides') ||
        a.every(
          (v, i) =>
            v.ref === b[i].ref &&
            v.ref === c[i].ref &&
            v.source === b[i].source &&
            v.source === c[i].source,
        )
      )
        return a.map((v, i) => merge(v, b[i], c[i], path + '.' + (i + 1)));
    }
    if ([a, b, c].every((o) => o && typeof o === 'object' && !Array.isArray(o))) {
      const [x, y, z] = [a, b, c] as Record<string, unknown>[];
      return Object.fromEntries(
        [...new Set([...Object.keys(x), ...Object.keys(y), ...Object.keys(z)])].map((k) => [
          k,
          merge(x[k], y[k], z[k], path + '.' + k),
        ]),
      );
    }
    conflicts.push(path);
    return choice === 'mine' ? b : c;
  }
  const result = merge(base, mine, theirs, 'screen') as Deck;
  return { conflicts, deck: readDeck({ ...result, revision: theirs.revision }) };
}

export function capture(deck: Deck, slide: number) {
  const page = deck.slides[slide];
  return {
    name: page.title,
    theme: deck.theme,
    ratio: deck.ratio,
    slots: page.items.map(({ x, y, w, h, mobile }) => ({ x, y, w, h, mobile })),
  };
}
export function applyLayout(
  deck: Deck,
  slide: number,
  layout: NonNullable<Deck['templates']>[number],
): Deck {
  const H = height(deck.ratio),
    scale = H / height(layout.ratio);
  const next = deck.slides[slide].items.map((item, i) => {
    const slot = layout.slots[i];
    if (item.locked || !slot) return item;
    return fit({ ...item, ...slot, y: slot.y * scale, h: slot.h * scale }, H);
  });
  return {
    ...deck,
    theme: layout.theme,
    slides: deck.slides.map((s, i) => (slide === i ? { ...s, items: next } : s)),
  };
}

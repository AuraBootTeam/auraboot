import { actions, empty, limit, type Timeline } from './history';
import type { ReportDocument } from './report';
import { Coordinates } from './grid/coordinates';

export type PendingInput = { text: string; r: number; c: number; position?: number };
export type Draft = {
  buffer?: PendingInput;
  writer?: string;
  code: string;
  version?: number;
  doc: ReportDocument;
  updated: number;
  log: Timeline;
};
function usable(doc: ReportDocument) {
  if (
    doc?.version !== '2.1.0' ||
    !doc.page ||
    !doc.policy ||
    typeof doc.title !== 'string' ||
    !Array.isArray(doc.styles) ||
    !Array.isArray(doc.parameters) ||
    !Array.isArray(doc.measures) ||
    !Array.isArray(doc.datasets) ||
    !doc.datasets.every((d) => Array.isArray(d.fields))
  )
    return false;
  if (doc.layout?.kind === 'block') return Array.isArray(doc.layout.blocks);
  if (doc.layout?.kind !== 'cellGrid') return false;
  const grid = doc.layout;
  if (
    !grid.rows.length ||
    !grid.columns.length ||
    !Array.isArray(grid.merges) ||
    !doc.datasets.some((d) => d.id === grid.dataset)
  )
    return false;
  new Coordinates(grid);
  return true;
}
export function readBackup(text: string): Draft {
  const draft = JSON.parse(text) as Draft;
  if (
    !usable(draft.doc) ||
    typeof draft.code !== 'string' ||
    !Number.isFinite(draft.updated) ||
    (draft.version !== undefined && (!Number.isSafeInteger(draft.version) || draft.version < 1))
  )
    throw Error('INVALID_DRAFT');
  const input = draft.buffer;
  if (input !== undefined) {
    const root = draft.doc.layout;
    const grid =
      root.kind !== 'cellGrid'
        ? undefined
        : input?.position === undefined
          ? root
          : [root, ...(root.tabs ?? []).map((t) => t.layout)].find(
              (g) => (g.sheet?.position ?? 0) === input.position,
            );
    if (
      !grid ||
      typeof input?.text !== 'string' ||
      !Number.isSafeInteger(input.r) ||
      !Number.isSafeInteger(input.c) ||
      !grid.rows[input.r] ||
      !grid.columns[input.c]
    )
      delete draft.buffer;
  }
  // Keep an intact current draft even when its optional history cannot be read.
  try {
    const log = draft.log;
    if (
      Array.isArray(log?.past) &&
      Array.isArray(log.future) &&
      log.past.length + log.future.length <= limit &&
      [...log.past, ...log.future].every(
        (step) => actions.includes(step.action) && usable(step.doc),
      )
    )
      return draft;
  } catch {
    // A malformed historical layout should not prevent current document recovery.
  }
  return { ...draft, log: empty };
}

// Reserve browser storage for the current document first. Only serialize nearby
// steps until the history budget is reached. Never remove the prior successful
// draft before its replacement is accepted by the browser.
export function writeBackup(
  storage: Pick<Storage, 'setItem'>,
  key: string,
  draft: Draft,
  budget = 1024 * 1024,
): 'saved' | 'limited' {
  const { log, ...current } = draft;
  const base = JSON.stringify(current);
  const past: string[] = [],
    future: string[] = [];
  const stacks = { past, future };
  let remaining = budget;
  for (let i = 1; i <= Math.max(log.past.length, log.future.length); i++) {
    for (const side of ['past', 'future'] as const) {
      const step = log[side].at(-i);
      if (!step || stacks[side].length !== i - 1) continue;
      const text = JSON.stringify(step);
      if (text.length * 2 > remaining) continue;
      remaining -= text.length * 2;
      stacks[side].unshift(text);
    }
    if (past.length < i && future.length < i) break;
  }
  const total = log.past.length + log.future.length;
  while (past.length + future.length) {
    try {
      storage.setItem(
        key,
        base.slice(0, -1) +
          ',"log":{"past":[' +
          past.join(',') +
          '],"future":[' +
          future.join(',') +
          ']}}',
      );
      return total === past.length + future.length ? 'saved' : 'limited';
    } catch (e) {
      if (!(e instanceof DOMException) || e.name !== 'QuotaExceededError') throw e;
      past.splice(0, Math.ceil(past.length / 2));
      future.splice(0, Math.ceil(future.length / 2));
    }
  }
  storage.setItem(key, base);
  return total ? 'limited' : 'saved';
}

import { useState } from 'react';
import type { ReportDocument } from './report';

export const actions = [
  'grid',
  'block',
  'model',
  'inputs',
  'charts',
  'page',
  'import',
  'repair',
  'restore',
  'dialogue',
] as const;
export type Action = (typeof actions)[number];
type Step = { doc: ReportDocument; action: Action; at?: number };
export type Timeline = { past: Step[]; future: Step[] };
export const limit = 80;
export const empty: Timeline = { past: [], future: [] };

// PostgreSQL JSON objects can return in a different key order. Arrays stay ordered.
export function differs(a: unknown, b: unknown): boolean {
  if (a === b) return false;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return true;
  if (Array.isArray(a))
    return !Array.isArray(b) || a.length !== b.length || a.some((x, i) => differs(x, b[i]));
  if (Array.isArray(b)) return true;
  const left = a as Record<string, unknown>,
    right = b as Record<string, unknown>;
  return (
    Object.keys(left).some((k) => differs(left[k], right[k])) ||
    Object.keys(right).some(
      (k) => right[k] !== undefined && !Object.prototype.hasOwnProperty.call(left, k),
    )
  );
}
function describe(a: ReportDocument, b: ReportDocument): Action {
  if (differs(a.panel, b.panel) || differs(a.parameters, b.parameters)) return 'inputs';
  if (differs(a.datasets, b.datasets) || differs(a.measures, b.measures)) return 'model';
  if (differs(a.charts, b.charts)) return 'charts';
  if (differs(a.page, b.page)) return 'page';
  return b.layout.kind === 'cellGrid' ? 'grid' : 'block';
}

export function record(
  log: Timeline,
  doc: ReportDocument,
  next: ReportDocument,
  action?: Action,
): Timeline {
  if (doc === next) return log;
  return {
    past: [
      ...log.past.slice(1 - limit),
      { doc, at: Date.now(), action: action ?? describe(doc, next) },
    ],
    future: [],
  };
}

// Both stacks end at the nearest transition. Carry its label to the opposite
// stack together with the document we are leaving, including the active sheet.
export function travel(log: Timeline, doc: ReportDocument, delta: number) {
  const from = delta < 0 ? 'past' : 'future';
  const to = delta < 0 ? 'future' : 'past';
  if (!Number.isInteger(delta) || !delta || Math.abs(delta) > log[from].length) return;
  const next = { past: [...log.past], future: [...log.future] };
  for (let i = 0; i < Math.abs(delta); i++) {
    const step = next[from].pop()!;
    next[to].push({ doc, action: step.action, at: step.at });
    doc = step.doc;
  }
  return { doc, log: next };
}

export function useReportHistory(apply: (doc: ReportDocument) => void) {
  const [log, replace] = useState<Timeline>(empty);
  function commit(previous: ReportDocument, next: ReportDocument) {
    if (previous === next) return;
    replace(record(log, previous, next));
    apply(next);
  }
  function move(doc: ReportDocument, delta: number) {
    const result = travel(log, doc, delta);
    if (!result) return;
    replace(result.log);
    apply(result.doc);
    return result.doc;
  }
  return { log, replace, commit, move };
}
export type Journal = ReturnType<typeof useReportHistory>;

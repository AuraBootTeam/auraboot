import type { CellGridReport, WorkbookProof } from '../report';
import type { importWorkbook } from './excel';
import { Coordinates } from './coordinates';
import type { Binding } from './mapWorkbook';
import { tabs } from './workbook';
import type { Instance } from '../MatrixPreview';

type Parsed = Awaited<ReturnType<typeof importWorkbook>>;
const normalize = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_：:()-]/g, '');
function reference(result: Parsed): WorkbookProof {
  return {
    omissions: result.warnings,
    sheets: tabs(result.next).map(({ layout: g, page }) => {
      const idx = new Coordinates(g);
      return {
        name: idx.name,
        dataset: g.dataset,
        page,
        headers: g.repeatHeaderRows,
        breaks: g.rows.filter((r) => r.breakAfter).map((r) => r.id),
        merges: g.merges,
        checks: g.cells.map(({ id, content, chart }) => ({
          id,
          ref: idx.label(id),
          content,
          ...(chart ? { chart } : {}),
          ...(content.kind === 'number' ? { original: content.value } : result.originals.get(id)),
        })),
      };
    }),
  };
}
// Workbook ids are regenerated on import. Match coordinates and captions, ignoring sample numbers.
function shape(p: WorkbookProof) {
  return JSON.stringify(
    p.sheets.map((s) => {
      const refs = new Map(s.checks.map((c) => [c.id, c.ref]));
      return [
        s.name,
        s.dataset,
        s.headers,
        s.merges.map((m) => [refs.get(m.anchor), m.rowSpan, m.columnSpan]),
        s.checks
          .map((c) => [
            c.ref,
            c.content.kind === 'text' ? c.content.text : (c.formula ?? null),
            !!c.chart,
          ])
          .sort(),
      ];
    }),
  );
}
export function suggest(result: Parsed) {
  const proof = reference(result),
    prior = result.next.workbookProof;
  const reuse = !!prior && shape(proof) === shape(prior);
  const bindings: Binding[] = [],
    issues: { at: string; reason: 'missing' | 'type' | 'duplicate' | 'limit' }[] = [];
  const locked: string[] = [];
  const required: Binding[] = [];
  tabs(result.next).forEach(({ layout }, tab) => {
    const old = new Map((reuse ? prior.sheets[tab].checks : []).map((c) => [c.ref, c]));
    const idx = new Coordinates(layout),
      fields = result.next.datasets.find((d) => d.id === layout.dataset)!.fields;
    for (const cell of proof.sheets[tab].checks) {
      const { ref, id } = cell,
        prev = old.get(ref),
        at = idx.name + '!' + ref;
      if (prev?.field) required.push({ tab, ref, field: prev.field });
      if (prev?.locked && cell.original !== undefined) locked.push(id);
      if (cell.content.kind !== 'number') continue;
      const { r, c } = idx.point(id);
      const titles = [idx.get({ r, c: c - 1 }), idx.get({ r: r - 1, c })]
        .flatMap((x) => (x?.content.kind === 'text' ? [normalize(x.content.text)] : []))
        .filter(Boolean);
      const candidates = fields.filter((f) =>
        prev?.field
          ? f.id === prev.field
          : titles.includes(normalize(f.label)) || titles.includes(normalize(f.id)),
      );
      const f = candidates[0];
      if (!f) {
        if (prev?.field) issues.push({ at, reason: 'missing' });
        continue;
      }
      if (
        candidates.length !== 1 ||
        fields.some((other) => other !== f && normalize(other.label) === normalize(f.label))
      ) {
        issues.push({ at, reason: 'duplicate' });
        continue;
      }
      if (
        !['decimal', 'integer'].includes(f.type) ||
        (prev?.fieldType && prev.fieldType !== f.type)
      ) {
        issues.push({ at, reason: 'type' });
        continue;
      }
      if (bindings.length >= 128) {
        issues.push({ at, reason: 'limit' });
        continue;
      }
      bindings.push({ tab, ref, field: f.id });
    }
  });
  return { proof, bindings, issues, reuse, locked, required };
}

export function attach(
  doc: CellGridReport,
  reference: WorkbookProof,
  bindings: Binding[],
  locked: string[],
): CellGridReport {
  const workbookProof = structuredClone(reference);
  tabs(doc).forEach(({ layout }, tab) => {
    const idx = new Coordinates(layout);
    const fields = doc.datasets.find((d) => d.id === layout.dataset)!.fields;
    for (const item of workbookProof.sheets[tab].checks) {
      const b = bindings.find((b) => b.tab === tab && b.ref === item.ref);
      if (b) {
        const field = fields.find((f) => f.id === b.field)!;
        item.field = field.id;
        item.fieldType = field.type as 'decimal' | 'integer';
        item.content = structuredClone(idx.byId(item.id).content);
      }
      if (locked.includes(item.id)) item.locked = true;
    }
  });
  return { ...doc, workbookProof };
}
const same = (a: unknown, b: unknown) => {
  const stable = (x: unknown) =>
    JSON.stringify(x, (_, v) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
        : v,
    );
  return stable(a) === stable(b);
};
function decimal(s: string) {
  return s
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '')
    .replace(/^-0$/, '0');
}
export type Difference = {
  at: string;
  kind:
    | 'sheet'
    | 'page'
    | 'headers'
    | 'merges'
    | 'breaks'
    | 'chart'
    | 'field'
    | 'formula'
    | 'text'
    | 'value'
    | 'omission'
    | 'pending';
  critical: boolean;
  before?: string;
  after?: string;
};
export function compareWorkbook(doc: CellGridReport, instances?: Instance[]) {
  const diffs: Difference[] = [],
    proof = doc.workbookProof;
  if (!proof) return diffs;
  const book = tabs(doc);
  const values = new Map<string, (string | null)[]>();
  for (const v of instances ?? []) {
    if (!values.has(v.id)) values.set(v.id, []);
    values.get(v.id)!.push(v.value);
  }
  for (const at of proof.omissions)
    diffs.push({
      at,
      kind: 'omission',
      critical: / · (chart|objects|chart span|print area|brk)$/.test(at),
    });
  if (book.length > proof.sheets.length)
    diffs.push({ at: book[proof.sheets.length].layout.sheet!.name, kind: 'sheet', critical: true });
  proof.sheets.forEach((s, i) => {
    const tab = book[i],
      g = tab?.layout;
    if (!g || s.name !== g.sheet?.name || s.dataset !== g.dataset) {
      diffs.push({ at: s.name, kind: 'sheet', critical: true });
      return;
    }
    const idx = new Coordinates(g);
    const breaks = g.rows.filter((r) => r.breakAfter).map((r) => r.id);
    if (!same(s.page, tab.page)) diffs.push({ at: s.name, kind: 'page', critical: true });
    if (s.headers !== g.repeatHeaderRows)
      diffs.push({
        at: s.name,
        kind: 'headers',
        critical: true,
        before: String(s.headers),
        after: String(g.repeatHeaderRows),
      });
    if (!same(s.merges, g.merges))
      diffs.push({
        at: s.name,
        kind: 'merges',
        critical: true,
        before: String(s.merges.length),
        after: String(g.merges.length),
      });
    if (!same(s.breaks, breaks)) {
      const rows = (ids: string[]) =>
        ids.map((id) => g.rows.findIndex((r) => r.id === id) + 1 || '—').join(', ') || '—';
      diffs.push({
        at: s.name,
        kind: 'breaks',
        critical: true,
        before: rows(s.breaks),
        after: rows(breaks),
      });
    }
    const fields = doc.datasets.find((d) => d.id === s.dataset)?.fields;
    for (const c of s.checks) {
      const at = s.name + '!' + c.ref,
        live = idx.owners.has(c.id) ? idx.byId(c.id) : undefined;
      const changed = (kind: Difference['kind'], before?: string, after?: string) =>
        diffs.push({ at, kind, critical: true, before, after });
      if (!live || idx.label(c.id) !== c.ref) {
        changed('sheet', c.ref, live ? idx.label(c.id) : '—');
        continue;
      }
      if (!same(c.chart, live.chart)) changed('chart');
      const content = c.content;
      if (c.field) {
        const m = doc.measures.find(
          (m) => live.content.kind === 'measure' && live.content.measure === m.id,
        );
        if (
          !same(content, live.content) ||
          !fields?.some((f) => f.id === c.field && f.type === c.fieldType) ||
          m?.kind !== 'aggregate' ||
          m.field !== c.field ||
          m.dataset !== s.dataset ||
          m.op !== 'sum'
        )
          changed('field', c.field, m?.label);
      } else if (!same(content, live.content) && (content.kind !== 'number' || c.locked)) {
        changed(
          content.kind === 'formula' ? 'formula' : content.kind === 'number' ? 'value' : 'text',
          c.formula ?? (content.kind === 'text' ? content.text : c.original),
          live.content.kind === 'text'
            ? live.content.text
            : live.content.kind === 'number'
              ? live.content.value
              : undefined,
        );
      }
      if (c.original === undefined) continue;
      const data = values.get(c.id);
      const after = instances
        ? data?.length === 1
          ? data[0]
          : null
        : live.content.kind === 'number'
          ? live.content.value
          : undefined;
      if (after === undefined) {
        diffs.push({ at, kind: 'pending', critical: false, before: c.original });
        continue;
      }
      if (after === null || decimal(after) !== decimal(c.original))
        diffs.push({
          at,
          kind: 'value',
          critical: !!c.locked,
          before: c.original,
          after: after ?? '—',
        });
    }
  });
  return diffs;
}

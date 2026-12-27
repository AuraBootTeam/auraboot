import type { CellGridReport, Cell, Style, Format, CellRule, Page } from '../report';
import { uid, validateGrid } from './commands';
import { GridError, Coordinates, address, type Point } from './coordinates';
import { mapRefs, parseFormula } from './language';
import { assemble, newGrid, type Tab } from './workbook';
import { decodeChart, readCharts } from './excelCharts';
import { openPackage } from './xlsxPackage';

const all = (node: ParentNode | undefined, selector: string) =>
  Array.from(node?.querySelectorAll(selector) ?? []);
const attr = (node: Element | null | undefined, key: string) => node?.getAttribute(key) ?? '';
const num = (node: Element | null | undefined, key: string, def = 0) =>
  Number(attr(node, key) || def);
const mm = (v: number) => Math.max(1, Math.min(500, Math.round(v * 100) / 100));
function point(ref: string): Point {
  const a = /^([A-Z]{1,3})([1-9][0-9]*)$/.exec(ref.replaceAll('$', ''));
  if (!a) throw new GridError('ADDRESS', 0, ref);
  const r = Number(a[2]) - 1,
    c = [...a[1]].reduce((n, s) => n * 26 + s.charCodeAt(0) - 64, 0) - 1;
  if (r >= 10000 || c >= 1024) throw new GridError('LIMIT');
  return { r, c };
}
function area(ref: string) {
  const [a, b] = ref.split(':');
  const start = point(a),
    end = point(b ?? a);
  if (end.r < start.r || end.c < start.c) throw new GridError('ADDRESS', 0, ref);
  return { start, end };
}
function color(node: Element | null | undefined) {
  const rgb = attr(node, 'rgb').slice(-6);
  if (/^[a-f0-9]{6}$/i.test(rgb)) return '#' + rgb.toUpperCase();
  if (node?.hasAttribute('indexed'))
    return ['#000000', '#FFFFFF', '#FF0000', '#00FF00', '#0000FF', '#FFFF00', '#FF00FF', '#00FFFF'][
      num(node, 'indexed') % 8
    ];
}
function style(font?: Element, fill?: Element, border?: Element, align?: Element | null) {
  const out: Partial<Style> = {};
  const foreground = color(font?.querySelector('color')),
    bg = color(fill?.querySelector('fgColor')) ?? color(fill?.querySelector('bgColor'));
  if (foreground) out.color = foreground;
  if (bg) out.fill = bg;
  const bold = font?.querySelector('b');
  if (bold) out.bold = !['0', 'false'].includes(attr(bold, 'val'));
  const size = num(font?.querySelector('sz'), 'val');
  if (size) out.fontPt = Math.max(6, Math.min(96, Math.round(size)));
  const h = attr(align, 'horizontal');
  if (h === 'center' || h === 'left' || h === 'right') out.align = h;
  if (attr(align, 'wrapText') === '1') out.wrap = true;
  if (border?.querySelector('left[style],right[style]')) out.border = 'all';
  else if (border?.querySelector('bottom[style]')) out.border = 'bottom';
  else if (border?.querySelector('top[style]')) out.border = 'top';
  return out;
}
function format(code: string): Format | undefined {
  if (!code || code === 'General') return;
  if (/[yd]/i.test(code)) return { kind: 'date' };
  if (!code.includes('0')) return;
  return {
    kind: code.includes('%') ? 'percent' : /[$¥￥]/.test(code) ? 'currency' : 'number',
    grouping: code.includes(','),
    scale: Math.min(12, /[.]([0#]+)/.exec(code)?.[1].length ?? 0),
  };
}
const builtins: Record<number, string> = {
  1: '0',
  2: '0.00',
  3: '#,##0',
  4: '#,##0.00',
  9: '0%',
  10: '0.00%',
  14: 'yyyy-mm-dd',
  15: 'yyyy-mm-dd',
  16: 'yyyy-mm-dd',
  17: 'yyyy-mm-dd',
  22: 'yyyy-mm-dd',
};
function pageSettings(xml: Document): Page {
  const setup = xml.querySelector('pageSetup'),
    margin = xml.querySelector('pageMargins');
  const paper: Record<number, 'A3' | 'A4' | 'A5' | 'letter' | 'legal'> = {
    1: 'letter',
    5: 'legal',
    8: 'A3',
    9: 'A4',
    11: 'A5',
  };
  const m = (side: string) => Math.round(num(margin, side, 0.5) * 254) / 10;
  return {
    paper: { kind: 'standard', size: paper[num(setup, 'paperSize')] ?? 'A4' },
    orientation: attr(setup, 'orientation') === 'landscape' ? 'landscape' : 'portrait',
    marginMm: { left: m('left'), right: m('right'), top: m('top'), bottom: m('bottom') },
    fit: num(setup, 'fitToWidth', 1) ? 'width' : 'actual',
    maxDataRows: 0,
    keepGroup: true,
    keepTotal: true,
  };
}
function formula(source: string, idx: Coordinates) {
  return parseFormula(
    '=' +
      source
        .replace(/^=/, '')
        .replace(
          /"(?:[^"]|"")*"|'(?:[^']|'')*'|\b_xlfn\.ANCHORARRAY\(\s*((?:(?:'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?\$?[A-Z]+\$?\d+)\s*\)|\b(?:_xlfn\.(?:_xlws\.)?(?:FILTER|SORT|UNIQUE|XLOOKUP)|AVERAGE)\s*\(/giu,
          (token, ref) =>
            ref
              ? ref + '#'
              : token.endsWith('(')
                ? token.replace(/^_xlfn\.(?:_xlws\.)?/i, '').replace(/^AVERAGE/i, 'AVG')
                : token,
        ),
    idx,
  ).expr;
}
export async function importWorkbook(file: File, doc: CellGridReport) {
  const read = await openPackage(file);
  const charts: {
    tab: number;
    cell: Cell;
    start: Point;
    end: Point;
    chart: Document;
    layer: number;
  }[] = [];
  const book = await read('xl/workbook.xml'),
    rels = await read('xl/_rels/workbook.xml.rels');
  const shared = all(await read('xl/sharedStrings.xml', true), 'si').map((si) =>
    all(si, 't')
      .map((t) => t.textContent)
      .join(''),
  );
  const st = await read('xl/styles.xml', true);
  const fonts = all(st, 'fonts > font'),
    fills = all(st, 'fills > fill'),
    borders = all(st, 'borders > border');
  const formats = { ...builtins };
  for (const n of all(st, 'numFmts > numFmt')) formats[num(n, 'numFmtId')] = attr(n, 'formatCode');
  const styles: Style[] = [],
    ids = new Map<string, string>();
  function remember(s: Partial<Style>) {
    const key = JSON.stringify(s);
    let id = ids.get(key);
    if (!id) {
      if (styles.length >= 256) throw new GridError('LIMIT');
      id = uid();
      ids.set(key, id);
      styles.push({ ...s, id });
    }
    return id;
  }
  const xf = all(st, 'cellXfs > xf').map((x) => ({
    style: remember(
      style(
        fonts[num(x, 'fontId')],
        fills[num(x, 'fillId')],
        borders[num(x, 'borderId')],
        x.querySelector('alignment'),
      ),
    ),
    format: format(formats[num(x, 'numFmtId')]),
  }));
  const dx = all(st, 'dxfs > dxf').map((x) =>
    remember(
      style(
        x.querySelector('font') ?? undefined,
        x.querySelector('fill') ?? undefined,
        x.querySelector('border') ?? undefined,
      ),
    ),
  );
  const list: Tab[] = [],
    warnings = new Set<string>();
  const originals = new Map<string, { formula: string; original?: string }>();
  const pending: { cell: Cell; source: string; delta?: Point; tab: number; at: string }[] = [];
  const conditions: { cell: Cell; rule: CellRule; source: string; tab: number; delta: Point }[] =
    [];
  const sheets = all(book, 'sheets > sheet');
  if (!sheets.length || sheets.length > 16) throw new GridError('LIMIT');
  let count = 0,
    work = 0;
  for (const [i, sheet] of sheets.entries()) {
    const name = attr(sheet, 'name'),
      rid =
        sheet.getAttributeNS(
          'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
          'id',
        ) ?? attr(sheet, 'r:id');
    const target = attr(
      all(rels, 'Relationship').find((r) => attr(r, 'Id') === rid),
      'Target',
    );
    const path = target.startsWith('/') ? target.slice(1) : 'xl/' + target;
    if (
      !/^xl\/worksheets\/[^/]+\.xml$/.test(path) ||
      ['hidden', 'veryHidden'].includes(attr(sheet, 'state'))
    )
      throw new GridError('PACKAGE', 0, name);
    const xml = await read(path);
    const g = newGrid(doc, name, i);
    const page = pageSettings(xml);
    list.push({ layout: g, page });
    const cells = all(xml, 'sheetData > row > c'),
      merges = all(xml, 'mergeCells > mergeCell');
    let height = 1,
      width = 1;
    for (const item of [...cells, ...merges]) {
      const p = area(attr(item, item.localName === 'c' ? 'r' : 'ref')).end;
      height = Math.max(height, p.r + 1);
      width = Math.max(width, p.c + 1);
    }
    const chartIssues = new Set<string>();
    const figures = await readCharts(read, path, xml, chartIssues);
    for (const issue of chartIssues) warnings.add(name + '!A1 · ' + issue.split(' · ').at(-1));
    for (const f of figures) {
      height = Math.max(height, f.end.r);
      width = Math.max(width, f.end.c);
    }
    // The trailing rows and columns of a printed form may have no cells.
    // Include them before applying the normal grid allocation budget.
    let printArea: ReturnType<typeof area> | undefined;
    for (const n of all(book, 'definedName')) {
      if (attr(n, 'name') !== '_xlnm.Print_Area' || num(n, 'localSheetId') !== i) continue;
      const ref = n.textContent ?? '';
      if (ref.includes(',') || !ref.includes('!')) {
        warnings.add(name + '!A1 · print area');
        continue;
      }
      const { start, end } = area(ref.slice(ref.lastIndexOf('!') + 1));
      printArea = { start, end };
      height = Math.max(height, end.r + 1);
      width = Math.max(width, end.c + 1);
    }
    const spills = new Set<string>();
    for (const cell of cells) {
      const f = cell.querySelector('f');
      if (attr(f, 't') !== 'array') continue;
      if (!/\b(?:SORT|FILTER|UNIQUE|ANCHORARRAY)\s*\(/i.test(f?.textContent ?? ''))
        throw new GridError('FORMULA', 0, name + '!' + attr(cell, 'r'));
      const { start, end } = area(attr(f, 'ref') || attr(cell, 'r'));
      if (address(start) !== attr(cell, 'r')) throw new GridError('FORMULA');
      height = Math.max(height, end.r + 1);
      width = Math.max(width, end.c + 1);
      if ((work += (end.r - start.r + 1) * (end.c - start.c + 1)) > 200000)
        throw new GridError('LIMIT');
      for (let r = start.r; r <= end.r; r++)
        for (let c = start.c; c <= end.c; c++)
          if (r !== start.r || c !== start.c) spills.add(address({ r, c }));
    }
    if ((work += height * width) > 100000 || (count += cells.length) > 10000)
      throw new GridError('LIMIT');
    const defaults = xml.querySelector('sheetFormatPr');
    g.rows = Array.from({ length: height }, () => ({
      id: uid(),
      heightMm: mm((num(defaults, 'defaultRowHeight', 15) * 25.4) / 72),
    }));
    g.columns = Array.from({ length: width }, () => ({
      id: uid(),
      widthMm: mm((num(defaults, 'defaultColWidth', 10) * 7 * 25.4) / 96),
    }));
    for (const r of all(xml, 'sheetData > row')) {
      const row = g.rows[num(r, 'r') - 1];
      if (row && r.hasAttribute('ht')) row.heightMm = mm((num(r, 'ht') * 25.4) / 72);
    }
    for (const c of all(xml, 'cols > col'))
      for (let j = Math.max(0, num(c, 'min') - 1); j < Math.min(width, num(c, 'max')); j++)
        if (c.hasAttribute('width')) g.columns[j].widthMm = mm((num(c, 'width') * 7 * 25.4) / 96);
    for (const br of all(xml, 'rowBreaks > brk')) {
      const row = g.rows[num(br, 'id') - 1];
      if (row) row.breakAfter = true;
    }
    const pane = xml.querySelector('pane');
    if (attr(pane, 'state').startsWith('frozen'))
      g.freeze = {
        rows: Math.min(height, Math.floor(num(pane, 'ySplit'))),
        columns: Math.min(width, Math.floor(num(pane, 'xSplit'))),
      };
    for (const n of all(book, 'definedName'))
      if (attr(n, 'name') === '_xlnm.Print_Titles' && num(n, 'localSheetId') === i) {
        const titles = /!\$?1:\$?(\d+)/.exec(n.textContent ?? '');
        if (titles) g.repeatHeaderRows = Math.min(height, 100, +titles[1]);
      }
    if (printArea) {
      const { start, end } = printArea;
      g.printArea = {
        firstRow: g.rows[start.r].id,
        lastRow: g.rows[end.r].id,
        firstColumn: g.columns[start.c].id,
        lastColumn: g.columns[end.c].id,
      };
    }
    const at = new Map<string, Cell>();
    const covered = new Set<string>();
    for (const m of merges) {
      const { start, end } = area(attr(m, 'ref'));
      if ((work += (end.r - start.r + 1) * (end.c - start.c + 1)) > 250000)
        throw new GridError('LIMIT');
      for (let r = start.r; r <= end.r; r++)
        for (let c = start.c; c <= end.c; c++)
          if (r !== start.r || c !== start.c) covered.add(address({ r, c }));
    }
    function ensure(p: Point) {
      const key = address(p);
      let cell = at.get(key);
      if (!cell) {
        cell = {
          id: uid(),
          row: g.rows[p.r].id,
          column: g.columns[p.c].id,
          scope: { left: { mode: 'auto' }, top: { mode: 'auto' } },
          content: { kind: 'text', text: ' ' },
        };
        at.set(key, cell);
        g.cells.push(cell);
      }
      return cell;
    }
    const masters = new Map<string, { source: string; origin: Point }>();
    for (const node of cells) {
      const f = node.querySelector('f');
      if (attr(f, 't') === 'shared' && f?.textContent) {
        const id = attr(f, 'si');
        if (!id || masters.has(id)) throw new GridError('FORMULA', 0, name + '!' + attr(node, 'r'));
        masters.set(id, { source: f.textContent, origin: point(attr(node, 'r')) });
      }
    }
    for (const node of cells) {
      const ref = attr(node, 'r');
      if (covered.has(ref) || (spills.has(ref) && !node.querySelector('f'))) continue;
      const c = ensure(point(ref)),
        type = attr(node, 't'),
        value = node.querySelector('v')?.textContent ?? '',
        f = node.querySelector('f');
      const fmt = xf[num(node, 's')];
      if (fmt) {
        c.style = fmt.style;
        if (fmt.format) c.format = fmt.format;
      }
      if (f) {
        const kind = attr(f, 't'),
          master = kind === 'shared' ? masters.get(attr(f, 'si')) : undefined;
        const source = master?.source ?? f.textContent;
        if (!source || (!master && kind && kind !== 'normal' && kind !== 'array'))
          throw new GridError('FORMULA', 0, name + '!' + ref);
        const pt = point(ref),
          delta = master ? { r: pt.r - master.origin.r, c: pt.c - master.origin.c } : undefined;
        originals.set(c.id, {
          formula: source,
          ...(/^-?\d+(?:\.\d+)?$/.test(value) ? { original: value } : {}),
        });
        pending.push({ cell: c, source, delta, tab: i, at: name + '!' + ref });
      } else if (value && (!type || type === 'n')) {
        if (fmt?.format?.kind === 'date') {
          const origin =
            attr(book.querySelector('workbookPr'), 'date1904') === '1'
              ? Date.UTC(1904, 0, 1)
              : Date.UTC(1899, 11, 30);
          c.content = {
            kind: 'text',
            text: new Date(origin + Number(value) * 86400000).toISOString().slice(0, 10),
          };
        } else if (/^-?\d+(?:\.\d+)?$/.test(value)) c.content = { kind: 'number', value };
        else throw new GridError('NUMBER', 0, name + '!' + ref);
      } else {
        const text =
          type === 's'
            ? shared[+value]
            : type === 'inlineStr'
              ? all(node, 'is t')
                  .map((t) => t.textContent)
                  .join('')
              : type === 'b'
                ? value === '1'
                  ? 'TRUE'
                  : 'FALSE'
                : value;
        if (text?.length > 4000) throw new GridError('LIMIT');
        c.content = { kind: 'text', text: text || ' ' };
      }
    }
    for (const m of merges) {
      const { start, end } = area(attr(m, 'ref'));
      g.merges.push({
        anchor: ensure(start).id,
        rowSpan: end.r - start.r + 1,
        columnSpan: end.c - start.c + 1,
      });
    }
    const rules = all(xml, 'conditionalFormatting > cfRule').sort(
      (a, b) => num(a, 'priority') - num(b, 'priority'),
    );
    for (const node of rules) {
      const issueAt =
        name + '!' + (node.parentElement?.getAttribute('sqref')?.split(/[: ]/)[0] || 'A1');
      const kind = attr(node, 'type');
      const rule: CellRule = { op: 'always', stop: attr(node, 'stopIfTrue') === '1' };
      if (node.hasAttribute('dxfId')) rule.style = dx[num(node, 'dxfId')];
      const source = node.querySelector('formula')?.textContent;
      if (kind === 'cellIs') {
        const ops: Record<string, CellRule['op']> = {
          greaterThan: 'gt',
          greaterThanOrEqual: 'ge',
          lessThan: 'lt',
          lessThanOrEqual: 'le',
          equal: 'eq',
          notEqual: 'ne',
        };
        const op = ops[attr(node, 'operator')];
        if (!op || !source || !/^[-]?\d+(?:\.\d+)?$/.test(source)) {
          warnings.add(issueAt + ' · ' + kind);
          continue;
        }
        rule.op = op;
        rule.value = source;
      } else if (kind === 'expression' && source) rule.op = 'formula';
      else if (['colorScale', 'dataBar', 'iconSet'].includes(kind)) {
        rule.domainId = uid();
        const colors = all(node, 'color').map(color),
          bounds = all(node, 'cfvo');
        if (kind === 'dataBar') {
          rule.visual = 'bar';
          rule.high = colors[0];
        }
        if (kind === 'colorScale') {
          rule.visual = 'scale';
          rule.low = colors[0];
          rule.high = colors.at(-1);
          if (colors.length === 3) rule.mid = colors[1];
        }
        if (kind === 'iconSet') {
          rule.visual = 'icons';
          if (
            bounds.length === 3 &&
            ['percent', 'num'].includes(attr(bounds[1], 'type')) &&
            attr(bounds[1], 'type') === attr(bounds[2], 'type')
          ) {
            rule.cuts = bounds.slice(1).map((v) => attr(v, 'val'));
            rule.absoluteCuts = attr(bounds[1], 'type') === 'num';
          } else warnings.add(issueAt + ' · iconSet');
          rule.icons = /TrafficLights/.test(attr(node.querySelector('iconSet'), 'iconSet'))
            ? 'lights'
            : 'arrows';
        }
        if (
          kind !== 'iconSet' &&
          bounds.length >= 2 &&
          [bounds[0], bounds.at(-1)].every((b) => attr(b, 'type') === 'num')
        ) {
          rule.minimum = attr(bounds[0], 'val');
          rule.maximum = attr(bounds.at(-1), 'val');
        }
      } else {
        warnings.add(issueAt + ' · ' + kind);
        continue;
      }
      if (!rule.style && !rule.visual) {
        warnings.add(issueAt + ' · ' + kind);
        continue;
      }
      for (const region of attr(node.parentElement, 'sqref').trim().split(/\s+/)) {
        const { start, end } = area(region);
        for (let r = start.r; r <= Math.min(end.r, height - 1); r++)
          for (let c = start.c; c <= Math.min(end.c, width - 1); c++) {
            if (++work > 250000) throw new GridError('LIMIT');
            const cell = at.get(address({ r, c }));
            if (!cell) continue;
            const copy = { ...rule };
            if ((cell.rules ??= []).push(copy) > 16) throw new GridError('LIMIT');
            if (rule.op === 'formula' && source)
              conditions.push({
                cell,
                rule: copy,
                source,
                tab: i,
                delta: { r: r - start.r, c: c - start.c },
              });
          }
      }
    }
    for (const [j, f] of figures.entries())
      charts.push({ ...f, tab: i, cell: ensure(f.start), layer: j + 1 });
    for (const element of all(
      xml,
      'extLst,autoFilter,colBreaks > brk,[hidden="1"],dataValidation,hyperlink',
    )) {
      const ref =
        attr(element, 'ref') ||
        attr(element, 'sqref') ||
        element.closest('c')?.getAttribute('r') ||
        (element.localName === 'row'
          ? 'A' + attr(element, 'r')
          : address({
              r: 0,
              c: Math.max(0, num(element, element.localName === 'brk' ? 'id' : 'min', 1) - 1),
            }));
      warnings.add(name + '!' + ref + ' · ' + element.localName);
    }
  }
  const next = assemble({ ...doc, styles }, list, 0);
  const indices = list.map((_, i) => new Coordinates(assemble(next, list, i).layout));
  for (const f of charts) {
    try {
      if (f.cell.chart) throw new GridError('SLOT');
      f.cell.chart = decodeChart(indices[f.tab], f.chart, f.start, f.end, f.layer);
    } catch (e) {
      if (!(e instanceof GridError)) throw e;
      warnings.add(indices[f.tab].name + '!' + address(f.start) + ' · chart');
    }
  }
  const invalid: string[] = [];
  for (const f of pending) {
    try {
      const idx = indices[f.tab],
        expr = formula(f.source, idx),
        delta = f.delta;
      f.cell.content = {
        kind: 'formula',
        expr: delta ? mapRefs(expr, (ref) => idx.shift(ref, delta)) : expr,
      };
    } catch {
      invalid.push(f.at);
    }
  }
  for (const item of conditions) {
    const idx = indices[item.tab];
    try {
      item.rule.expr = mapRefs(
        parseFormula('=' + item.source.replace(/^=/, ''), idx, true).expr,
        (ref) => idx.shift(ref, item.delta),
      );
    } catch {
      invalid.push(idx.name + '!' + idx.label(item.cell.id));
    }
  }
  if (invalid.length) throw new GridError('FORMULA', 0, [...new Set(invalid)].join(' / '));
  validateGrid(next.layout);
  return {
    next,
    originals,
    warnings: [...warnings],
    sheetsInfo: list.map(({ layout }, i) => ({
      name: indices[i].name,
      merges: layout.merges.length,
      breaks: layout.rows.filter((r) => r.breakAfter).length,
      headers: layout.repeatHeaderRows,
      formulas: pending.filter((f) => f.tab === i).length,
    })),
    sheets: sheets.length,
    cells: count,
    formulas: pending.length,
    conditions: list.reduce(
      (n, s) => n + s.layout.cells.reduce((k, c) => k + (c.rules?.length ?? 0), 0),
      0,
    ),
  };
}

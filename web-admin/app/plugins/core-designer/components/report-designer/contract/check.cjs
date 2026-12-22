const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const modules = path.resolve(__dirname, '../../../../../..', 'node_modules');
const root = path.resolve(modules, '../../platform/src');
const read = (file) =>
  JSON.parse(
    fs.readFileSync(
      path.join(
        root,
        file.startsWith('examples/') ? 'test' : 'main',
        'resources/report/v2.1',
        path.basename(file),
      ),
      'utf8',
    ),
  );
const Ajv = require('ajv/dist/2020').default;
const ajv = new Ajv({ strict: true });
const schema = read('report.schema.json');
const current = ajv.compile(schema);
const template = ajv.compile(read('template.schema.json'));
process.chdir(__dirname);
const names = ['operations.block', 'budget.cellgrid', 'reconciliation.cellgrid', 'panel.block', 'panel.cellgrid','charts.block','charts.cellgrid','figures.cellgrid'];
const docs = names.map((n) => read('examples/' + n + '.json'));
const child = read('examples/orderList.block.json');
const modes = ['block', 'cellgrid'].map((k) => ajv.compile(read(k + '.schema.json')));
// Generate only from the schema vocabulary used by this contract. Fail on unsupported shape.
function type(s) {
  if (s.$ref) return s.$ref.split('/').pop();
  if (Object.hasOwn(s, 'const')) return JSON.stringify(s.const);
  if (s.enum) return s.enum.map((x) => JSON.stringify(x)).join(' | ');
  if (s.oneOf) return s.oneOf.map(type).join(' | ');
  if (s.type === 'object') {
    assert.equal(s.additionalProperties, false);
    return (
      '{\n' +
      Object.entries(s.properties)
        .map(([k, v]) => '  ' + k + (s.required.includes(k) ? '' : '?') + ': ' + type(v) + ';')
        .join('\n') +
      '\n}'
    );
  }
  if (s.type === 'array') return 'Array<' + type(s.items) + '>';
  if (s.type === 'integer') return 'number';
  assert(['boolean', 'number', 'string'].includes(s.type));
  return s.type;
}
const types =
  '// Generated from report.schema.json by check.cjs --write. Validate runtime data separately.\n\n' +
  Object.entries(schema.$defs)
    .map(([k, v]) => 'export type ' + k + ' = ' + type(v) + ';')
    .join('\n\n') +
  '\n';
const pretty = execFileSync(
  process.execPath,
  [
    path.join(modules, 'prettier/bin/prettier.cjs'),
    '--no-config',
    '--parser',
    'typescript',
    '--single-quote',
  ],
  { input: types, encoding: 'utf8' },
);
if (process.argv.includes('--write')) fs.writeFileSync('report.ts', pretty);
assert(fs.readFileSync('report.ts', 'utf8') === pretty, 'Stale report.ts, regenerate with --write');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'report-types-'));
try {
  fs.writeFileSync(path.join(tmp, 'report.ts'), pretty);
  fs.writeFileSync(
    path.join(tmp, 'examples.ts'),
    `import type {ReportDocument,BlockReport,CellGridReport} from './report';
 const block = ${JSON.stringify(docs[0], null, 2)} satisfies BlockReport;
 const grid = ${JSON.stringify(docs[1], null, 2)} satisfies CellGridReport;
 const advanced = ${JSON.stringify(docs[2], null, 2)} satisfies CellGridReport;
 const child = ${JSON.stringify(child)} satisfies BlockReport;
 const panelBlock = ${JSON.stringify(docs[3])} satisfies BlockReport;
 const panelGrid = ${JSON.stringify(docs[4])} satisfies CellGridReport;
 const liveBlock = ${JSON.stringify(docs[5])} satisfies BlockReport;
 const liveGrid = ${JSON.stringify(docs[6])} satisfies CellGridReport;
 const drawings = ${JSON.stringify(docs[7])} satisfies CellGridReport;
 const both: ReportDocument[] = [drawings, block, grid, advanced, child, panelBlock, panelGrid, liveBlock, liveGrid];
 import type { WindowOperation, Content, ReportTemplate } from './report';
 const wrapped: ReportTemplate = {format:'auraboot.report-template',version:2,dsl:advanced};
 // @ts-expect-error Growth needs a time interval.
 const missing: WindowOperation = {op:'growth',missing:'null'};
 const monthly: WindowOperation[] = [{op:'movingAverage',months:3},{op:'yearToDate',startMonth:4}];
 // @ts-expect-error Rolling averages need a width.
 const unbounded: WindowOperation = {op:'movingAverage'};
 // @ts-expect-error Fiscal boundaries use a month number.
 const badStart: WindowOperation = {op:'yearToDate',startMonth:'April'};
 // @ts-expect-error Subreports must pin a revision.
 const unpinned: Content = {kind:'subreport',reportCode:'a',relation:'b',bindings:[]};
 // @ts-expect-error A grid cannot be used as a flow of blocks.
 const wrong: BlockReport = grid;`,
  );
  execFileSync(
    process.execPath,
    [
      path.join(modules, 'typescript/bin/tsc'),
      '--strict',
      '--noEmit',
      '--target',
      'ES2022',
      'examples.ts',
    ],
    { cwd: tmp, stdio: 'inherit' },
  );
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
const pack = (dsl) => ({ format: 'auraboot.report-template', version: 2, dsl });
for (const d of [...docs, child]) {
  const m = d.layout.kind === 'block' ? 0 : 1;
  assert(current(d) && modes[m](d) && !modes[1 - m](d));
  const page = { ...d.page, subtotalSource: m ? 'amount' : 'facts:actual', requireCharts: true };
  const published = { ...d, page };
  assert(current(published) && modes[m](published) && template(pack(published)));
  assert(!current({ ...d, page: { ...page, subtotalSource: '' } }));
  assert(!current({ ...d, page: { ...page, requireCharts: 'true' } }));
  assert(template(pack(d)) && !template({ ...pack(d), version: 1 }));
  assert(!current({ ...d, version: '2.0.0' }) && !current({ ...d, unknown: true }));
}
console.log('Report 2.1 contract, templates, layouts and strict types OK');

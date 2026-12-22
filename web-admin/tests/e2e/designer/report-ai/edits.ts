import { Coordinates } from '../../../../app/plugins/core-designer/components/report-designer/contract/grid/coordinates';
import { localTrial } from '../../../../app/plugins/core-designer/components/report-designer/contract/grid/localTrial';
import type {
  CellGridReport,
  ReportDocument,
} from '../../../../app/plugins/core-designer/components/report-designer/contract/report';

// Independent oracles. Never generate the expected post-state with the parser under test.
export const expectedEdits: Record<string, unknown> = {
  'edit-01': '区域月报',
  'edit-02': 18,
  'edit-03': 'landscape',
  'edit-04': 'pageBreak',
  'edit-05': '金额',
  'edit-06': ['bar', 'e2et_order_remark', '金额'],
  'edit-07': '月度汇总',
  'edit-08': 32,
  'edit-09': 15,
  'edit-10': 6,
  'edit-11': 'e2et_order_remark',
  'edit-12': '订单核对',
};
export function readEdit(id: string, doc: ReportDocument) {
  const layout = doc.layout;
  if (id === 'edit-01' || id === 'edit-12') return doc.title;
  if (id === 'edit-02') return doc.page.maxDataRows;
  if (id === 'edit-03') return doc.page.orientation;
  if (layout.kind === 'block') {
    const b = layout.blocks.at(-1)!;
    const label = (key: string) => doc.measures.find((m) => m.id === key)?.label;
    if (id === 'edit-04') return b.kind;
    if (id === 'edit-05' && b.kind === 'cards') return label(b.measures[0]);
    if (id === 'edit-06' && b.kind === 'chart')
      return [b.series[0].mark, b.category, label(b.series[0].measure)];
  } else {
    if (id === 'edit-08') return layout.columns[1].widthMm;
    if (id === 'edit-09') return layout.rows[1].heightMm;
    const index = new Coordinates(layout);
    const cell = index.get({ r: id === 'edit-07' ? 0 : 1, c: id === 'edit-10' ? 2 : 0 });
    if (!cell) return;
    const n = cell.content;
    if (id === 'edit-07' && n.kind === 'text') return n.text;
    if (id === 'edit-10' && n.kind === 'formula') {
      const v = localTrial(doc as CellGridReport, index).values.get(cell.id);
      if (v?.kind === 'number' && v.value != null) return Number(v.value);
    }
    if (id === 'edit-11' && n.kind === 'dimension') return n.field;
  }
}

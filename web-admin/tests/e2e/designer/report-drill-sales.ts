import type { APIRequestContext } from '@playwright/test';
import { load, post } from './report-dataset-support';

export const salesRows = [
  ['华东', '杭州店', '2026-03-01', 125],
  ['华东', '杭州店', '2026-03-02', 200],
  ['华东', '上海店', '2026-03-02', 175],
  ['华南', '广州店', '2026-03-01', 250],
  ['华南', '深圳店', '2026-03-02', 125],
  ['华北', '北京店', '2026-03-01', 135],
] as const;

export async function seedSales(request: APIRequestContext, code: string) {
  for (const [region, store, date, amount] of salesRows)
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_desc: store,
      e2et_order_date: date,
      e2et_order_amount: amount,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
}
export function salesDocument(mode: 'block' | 'cellgrid', code: string) {
  const doc = load('charts.' + mode);
  const ds = doc.datasets[0];
  ds.filters[0].value.value = code;
  ds.fields.find((f: { id: string }) => f.id === 'e2et_order_desc').label = '门店';
  ds.fields.push({ id: 'e2et_order_date', type: 'date', label: '订单日期', nullable: false });
  const levels = ['e2et_order_remark', 'e2et_order_desc', 'e2et_order_date'];
  ds.grain = levels;
  doc.panel.rules = [];
  doc.panel.controls[0].choices = ['华东', '华南', '华北'].map((value) => ({
    label: value,
    value,
  }));
  doc.title = '销售经营分析 · ' + (mode === 'block' ? '区域驾驶舱' : '订单明细');
  for (const chart of doc.charts) chart.levels = levels;
  if (mode === 'cellgrid') doc.layout.sheet.name = '销售明细';
  if (mode === 'cellgrid')
    doc.layout.analysis = {
      levels,
      details: [...levels, 'e2et_order_amount'],
      trigger: doc.layout.cells[0].id,
      amount: 'e2et_order_amount',
    };
  return doc;
}

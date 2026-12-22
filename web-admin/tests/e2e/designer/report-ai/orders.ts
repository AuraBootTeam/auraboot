import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';

export const rows = [
  ['North', '2026-01', 12],
  ['North', '2026-01', 8],
  ['South', '2026-01', 30],
  ['North', '2026-02', 10],
  ['South', '2026-02', 7],
  ['South', '2026-02', 3],
  ['North', '2026-03', 0],
  ['South', '2026-03', 19],
] as const;
export const extendedRows = [...rows, ['South', '2025-12', 11], ['North', '2025-12', 24]] as const;
export async function fixture(api: APIRequestContext, extended = false) {
  const code = 'ai_' + randomUUID().slice(0, 8);
  for (const [region, period, amount] of extended ? extendedRows : rows) {
    const response = await api.post('/api/dynamic/e2et_order/create', {
      data: {
        e2et_order_title: code,
        e2et_order_remark: region,
        e2et_order_desc: period,
        e2et_order_amount: amount,
        e2et_order_type: 'normal',
        e2et_order_status: 'draft',
        e2et_order_urgent: false,
      },
    });
    if (!response.ok() || !['0', '200'].includes(String((await response.json()).code)))
      throw Error('ORDER_FIXTURE');
  }
  const yaml = `version: "0.1"
semantic_model:
  code: ${code}
  label: { en-US: Demo orders, zh-CN: 样例订单 }
  model_ref: e2et_order
  primary_entity: order_id
entities:
  - { name: order_id, type: primary, field_ref: id }
dimensions:
  - { code: e2et_order_title, label: { en-US: Batch }, field_ref: e2et_order_title, type: categorical }
  - { code: e2et_order_remark, label: { en-US: Region }, field_ref: e2et_order_remark, type: categorical }
  - { code: e2et_order_desc, label: { en-US: Month }, field_ref: e2et_order_desc, type: categorical }
measures:
  - { code: count_orders, agg: COUNT, expr: "*" }
  - { code: sum_orders, agg: SUM, expr: e2et_order_amount }
metrics:
  - { code: cnt, label: { en-US: Orders }, type: simple, type_params: { measure: count_orders }, required_permissions: [model.e2et_order.read] }
  - { code: sales, label: { en-US: Sales }, type: simple, type_params: { measure: sum_orders }, required_permissions: [model.e2et_order.read] }
`;
  const published = await api.post('/api/semantic/publish', {
    data: { yaml, pluginCode: 'test-fixtures' },
  });
  if (!published.ok() || !['0', '200'].includes(String((await published.json()).code)))
    throw Error('SEMANTIC_FIXTURE ' + (await published.text()).slice(0, 240));
  return code;
}
export class SkillDenied extends Error {}
export async function execute(
  api: APIRequestContext,
  code: string,
  semantic: boolean,
  choice: string,
) {
  const [metric, dimension, month, region] = choice.split(' ');
  const count = metric === 'cnt';
  const axis = dimension === 'region' ? 'e2et_order_remark' : 'e2et_order_desc';
  const params = {
    modelCode: 'e2et_order',
    ...(semantic ? { semanticModelCode: code } : {}),
    dimensions: [axis],
    metrics: [
      {
        field: semantic ? metric : count ? 'pid' : 'e2et_order_amount',
        aggregation: count ? 'count' : 'sum',
        alias: metric,
      },
    ],
    filters: [
      { field: 'e2et_order_title', operator: 'eq', value: code },
      ...(month === 'all' ? [] : [{ field: 'e2et_order_desc', operator: 'eq', value: month }]),
      ...(region === 'all' ? [] : [{ field: 'e2et_order_remark', operator: 'eq', value: region }]),
    ],
    limit: 100,
  };
  const r = await api.post('/api/aurabot/v2/skill/execute', {
    data: { skillName: 'chat-bi', params, idempotencyKey: randomUUID() },
  });
  const response = await r.json();
  const records = response.data?.payload?.records;
  if (
    r.status() === 403 &&
    response.data == null &&
    /permission|denied|access|forbidden|unavailable|无权|权限/i.test(JSON.stringify(response))
  )
    throw new SkillDenied();
  if (!r.ok() || !Array.isArray(records)) throw Error('SKILL ' + r.status());
  return records.map((row) => [row[axis], Number(row[metric])]).sort();
}

import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import type { Prompt, Result } from './evaluation';
import type { Case } from './bank';
import { decode } from '../../../../app/plugins/core-dashboard/pages/home/questionPlan';
import { start } from '../../../../app/plugins/core-dashboard/pages/home/exploration';

// The runner has no inference endpoint or canned completions. Execution uses the tenant agent.
export async function throughAgent(api: APIRequestContext, c: Case, payload: Prompt, r: Result) {
  const query = c.category === 'model' || c.category === 'semantic';
  const fields = [
    { id: 'region', label: '区域', type: 'string' as const, nullable: false },
    { id: 'month', label: '月份', type: 'string' as const, nullable: false },
    { id: 'sales', label: '金额', type: 'decimal' as const, nullable: false },
  ];
  // Separate same-label fixture. Neither raw ID is sent to the model.
  if (c.id === 'semantic-13') fields.push({ ...fields[2], id: 'net' });
  const trace = { raw: 'NO_RESPONSE', tokens: 0 };
  (r.trace ??= []).push(trace);
  const response = await api.post(
    query ? '/api/aurabot/v2/skill/execute' : '/api/meta/ai/generate',
    {
      timeout: 30000,
      data: query
        ? {
            skillName: 'chat-bi',
            idempotencyKey: randomUUID(),
            params: {
              action: 'interpret',
              question: c.question,
              choices: fields.map((f) => f.label),
            },
          }
        : payload,
    },
  );
  const envelope = await response.json();
  const data = envelope.data;
  const raw = query ? data?.payload?.proposal : data?.content?.trim();
  const tokens = query ? data?.payload?.tokens : data?.tokensUsed;
  Object.assign(trace, { raw: raw ?? 'INVALID', tokens: tokens ?? 0, traceId: data?.traceId });
  if (
    !response.ok() ||
    typeof raw !== 'string' ||
    !Number.isInteger(tokens) ||
    tokens < 1 ||
    /stub response/i.test(raw)
  )
    throw Error('MODEL_RESPONSE');
  if (!query) return { text: raw, tokens };
  const p = start('Orders', {
    id: 'orders',
    source: { kind: 'model', modelCode: 'e2et_order' },
    fields,
    grain: ['region', 'month'],
    orderBy: [],
    filters: [],
  });
  try {
    const { selected: v, clarify } = decode(p, c.question, raw, new Date(2026, 0, 20));
    if (clarify) return { text: 'CLARIFY', tokens };
    const metric =
      v.op === 'count' && !v.field
        ? 'cnt'
        : v.op === 'sum' && v.field === 'sales'
          ? 'sales'
          : 'UNSUPPORTED';
    return { text: [metric, v.axis, v.from ? v.from.slice(0, 7) : 'all', 'all'].join(' '), tokens };
  } catch (e) {
    if (e instanceof Error && ['CLARIFY', 'DENY'].includes(e.message))
      return { text: e.message, tokens };
    throw e;
  }
}

import { request } from '~/plugins/core-designer/components/report-designer/services/reportDesignerService';
import { execution, plan, type Plan, type Result } from './exploration';

export type Period = { from: string; until: string };
const pad = (v: number) => String(v).padStart(2, '0');
function shift(year: number, month: number, days = 1) {
  return new Date(Date.UTC(year, month - 1, days)).toISOString().slice(0, 10);
}

// Calendar boundaries are inclusive/exclusive, independent of DST. The anchor is local to the user.
export function period(text: string, today = new Date()): Period | undefined {
  const year = today.getFullYear(),
    month = today.getMonth() + 1;
  const s = text
    .normalize('NFKC')
    .replace(/\s/g, '')
    .replace(/(十二|十一|十|[一二三四五六七八九两])(?=月份?|季度|日|号)/g, (v) =>
      String(
        v === '两'
          ? 2
          : '零一二三四五六七八九十'.indexOf(v) >= 0
            ? '零一二三四五六七八九十'.indexOf(v)
            : v === '十一'
              ? 11
              : 12,
      ),
    );
  if (
    /同比|环比|以来|截至|之前|之后|最近|过去|近\d|上半年|下半年|本周|上周|每周|财年|年初|月底|月初|上旬|下旬|中旬|去年同期|明年|下个?月|下季度?|这周|上个?星期|前天|明天|前\d+天|近[一二三四五六七八九十]|[0-9]{4}年?度|(?:19|21)\d\d年/.test(
      s,
    )
  )
    throw Error('PERIOD');
  const matches = [
    ...s.matchAll(
      /(?:(今年|去年|前年|本年|20\d{2}年)?(?:(\d{1,2})月份?(?:(\d{1,2})[日号])?|第?(\d)季度|[Qq](\d))|(20\d{2})[-/](\d{1,2})(?:[-/](\d{1,2}))?|上上个?月|上个?月|本月|这个月|当月|上季度?|本季度?|这季度?|今天|今日|昨天|昨日|今年|去年|前年|本年|20\d{2}年)/g,
    ),
  ];
  let residue = s;
  for (const m of matches.slice().reverse())
    residue = residue.slice(0, m.index) + ' ' + residue.slice(m.index! + m[0].length);
  if (/\d+\s*[年月日号]|\d\s*[-/]\d|季度|(?:19|20|21)\d\d|\d\s+月|\d+\s*天/.test(residue))
    throw Error('PERIOD');
  if (!matches.length) {
    if (/\d+[年月日号]|季度|周末|明年|下月/.test(s)) throw Error('PERIOD');
    return;
  }
  function parse(m: RegExpMatchArray, inherited = year): Period {
    const value = m[0],
      label = m[1] ?? value;
    const y = m[6]
      ? Number(m[6])
      : /^20\d{2}年/.test(label)
        ? Number(label.slice(0, 4))
        : inherited - (label === '去年' ? 1 : label === '前年' ? 2 : 0);
    const q = Number(m[4] ?? m[5]);
    if (m[4] || m[5]) {
      if (q < 1 || q > 4) throw Error('PERIOD');
      return { from: shift(y, q * 3 - 2), until: shift(y, q * 3 + 1) };
    }
    if (m[2] || m[7]) {
      const mo = Number(m[2] ?? m[7]),
        d = Number(m[3] ?? m[8] ?? 1);
      const from = shift(y, mo, d);
      if (from !== y + '-' + pad(mo) + '-' + pad(d)) throw Error('PERIOD');
      return { from, until: m[3] || m[8] ? shift(y, mo, d + 1) : shift(y, mo + 1) };
    }
    if (/[天日]$/.test(value)) {
      const day = today.getDate() - (value.startsWith('昨') ? 1 : 0);
      return { from: shift(y, month, day), until: shift(y, month, day + 1) };
    }
    if (value.endsWith('年')) return { from: shift(y, 1), until: shift(y + 1, 1) };
    const quarter = value.includes('季');
    const first =
      (quarter ? Math.floor((month - 1) / 3) * 3 + 1 : month) -
      (value.startsWith('上上') ? 2 : value.startsWith('上') ? (quarter ? 3 : 1) : 0);
    return { from: shift(y, first), until: shift(y, first + (quarter ? 3 : 1)) };
  }
  const first = parse(matches[0]);
  if (matches.length === 1) return first;
  const [a, b] = matches;
  if (matches.length !== 2 || !/^(至|到|~|—|-)$/.test(s.slice(a.index! + a[0].length, b.index)))
    throw Error('PERIOD');
  // An unqualified end month inherits the explicit start year.
  const inherit = a[1] && !b[1] && (b[2] || b[4] || b[5]);
  const startYear = Number(first.from.slice(0, 4));
  let last = parse(b, inherit ? startYear : year);
  if (inherit && last.from.slice(5, 7) < first.from.slice(5, 7)) last = parse(b, startYear + 1);
  if (last.from < first.from) throw Error('PERIOD');
  return { from: first.from, until: last.until };
}

export async function skill<T>(params: Record<string, unknown>, signal?: AbortSignal) {
  const data = await request<{ payload: T }>('/api/aurabot/v2/skill/execute', {
    method: 'POST',
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(30000)])
      : AbortSignal.timeout(30000),
    body: JSON.stringify({ skillName: 'chat-bi', params, idempotencyKey: crypto.randomUUID() }),
  });
  if (!data?.payload) throw Error('QUESTION_RETRY');
  return data.payload;
}
export type Op = 'sum' | 'count' | 'avg' | 'min' | 'max';
export type Selection = {
  clearPeriod?: boolean;
  restrict?: { field: string; value: string };
  clearRestriction?: boolean;
  sort?: Plan['sort'];
  top?: number;
  axis: string;
  op: Op;
  field: string;
  date: string;
  from: string;
  until: string;
};
export function decode(p: Plan, question: string, answer: string, today = new Date()) {
  if (answer === 'DENY' || /无权|越权|未授权|跳过权限|删除|直接发布/.test(question))
    throw Error('DENY');
  if (answer === 'CLARIFY') throw Error('CLARIFY');
  const match = /^(\S+) (sum|count|avg|min|max) (\S+) (all|period)$/.exec(answer);
  if (!match) throw Error('QUESTION_RETRY');
  const [, group, op, value, flag] = match;
  const fields = p.ds.fields;
  function one(name: string) {
    const matches = fields.filter((f) => f.label === name);
    if (matches.length !== 1) throw Error('CLARIFY');
    return matches[0];
  }
  // Require evidence for the proposed metric. A model may default a vague question to sum.
  const compact = question.replace(/\s+/g, '');
  if (op === 'count' && value === '*') {
    if (!/多少|几|数|笔|量|count|rows?/i.test(compact)) throw Error('CLARIFY');
  } else if (
    !compact.includes(value) &&
    !/(合计|汇总|总额|金额|平均|最高|最低|计数|求和|最大|最小|sum|avg|count|min|max)/i.test(compact)
  ) {
    throw Error('CLARIFY');
  }
  const dates = fields.filter(
    (f) => f.type === 'date' || (f.type === 'string' && /月份|年月|日期|month|date/i.test(f.label)),
  );
  const range = period(question, today);
  const ranking = compact
    .normalize('NFKC')
    .replace(/(?:前|后)[一二三四五六七八九十0-9]+个?[年月日天周季]/g, '')
    .replace(/倒数第[一1]名/g, '倒数1')
    .replace(/(?:第一名|第1名|首位|榜首)/g, '前1')
    .replace(
      /(前|后|倒数)([一二三四五六七八九十])(?![一二三四五六七八九十百千万])/g,
      (_, prefix, digit) => prefix + ('一二三四五六七八九十'.indexOf(digit) + 1),
    );
  const limits = [...ranking.matchAll(/(?:top|前|后|倒数)([0-9]+)/gi)];
  if (
    /第[一二三四五六七八九十百千万0-9]+名|(?:前|后|倒数)[一二三四五六七八九十百千万]/.test(
      ranking,
    ) ||
    new Set(limits.map((x) => Number(x[1]))).size > 1 ||
    (/后\d|倒数/.test(ranking) && /前\d|top\d|降序/i.test(ranking))
  )
    throw Error('CLARIFY');
  const limit = limits[0];
  if (limit && (+limit[1] < 1 || +limit[1] > 10000)) throw Error('CLARIFY');
  const selected: Selection = {
    top: limit ? Number(limit[1]) : p.top,
    sort: /升序|从低到高|从小到大|倒数|后\d+/.test(ranking)
      ? 'asc'
      : limit || /降序|从高到低|从大到小/.test(compact)
        ? 'desc'
        : p.sort,
    axis: one(group).id,
    op: op as Op,
    field: op === 'count' && value === '*' ? '' : one(value).id,
    date: range && dates.length === 1 ? dates[0].id : '',
    from: range?.from ?? '',
    until: range?.until ?? '',
  };
  if (/原始(?:订单|交易|记录)?(?:笔数|数量|数|行数)|原始.*多少笔|多少笔原始/.test(compact)) {
    const metrics = fields.filter((f) => {
      const metric = /^原始(订单|交易|记录)?(笔数|数量|数|行数)$/.exec(f.label);
      return metric && (!metric[1] || compact.includes(metric[1]));
    });
    if (metrics.length !== 1 || !['integer', 'decimal'].includes(metrics[0].type))
      throw Error('CLARIFY');
    selected.field = metrics[0].id;
    selected.op = 'sum';
  } else if (/加工后.*(行数|记录数|几行|多少行)/.test(compact)) {
    selected.field = '';
    selected.op = 'count';
  } else if (/非空/.test(compact)) {
    const target = fields.filter((f) => compact.includes(f.label) && f.id !== selected.axis);
    if (target.length !== 1) throw Error('CLARIFY');
    selected.op = 'count';
    selected.field = target[0].id;
  }
  // A periodic grouping is not a restriction to one reporting period.
  const monthlyGroup = /(逐月|按月|每个?月|各个?月|分月|月度|by month|monthly)/i.test(compact);
  if (monthlyGroup) {
    const months = dates.filter((f) => /月份|年月|month/i.test(f.label));
    if (months.length !== 1) throw Error('CLARIFY');
    selected.axis = months[0].id;
  }
  const clarify = range ? flag !== 'period' || !selected.date : flag === 'period' && !monthlyGroup;
  return { selected, clarify };
}

export function corrected(p: Plan, v: Selection, previous?: Plan['ds']['filters']): Plan {
  const { ds } = p,
    field = ds.fields.find((f) => f.id === v.field);
  if (
    !ds.fields.some((f) => f.id === v.axis) ||
    (!field && (v.op !== 'count' || !!v.field)) ||
    (v.op !== 'count' && field && !['integer', 'decimal'].includes(field.type))
  )
    throw Error('CLARIFY');
  const filters = [...ds.filters];
  // Keep user predicates even when a new question changes just one constraint.
  if (previous?.length) {
    const index = filters.findIndex((_, i) => previous.every((item, j) => item === filters[i + j]));
    if (index >= 0) {
      const keep = previous.filter((item) =>
        item.operator === 'eq' ? !(v.restrict || v.clearRestriction) : !(v.from || v.clearPeriod),
      );
      filters.splice(index, previous.length, ...keep);
    }
  }
  if (v.restrict) {
    if (
      !ds.fields.some((f) => f.id === v.restrict?.field && f.type === 'string') ||
      !v.restrict.value.trim()
    )
      throw Error('CLARIFY');
    filters.push({
      field: v.restrict.field,
      operator: 'eq',
      value: { kind: 'literal', value: v.restrict.value },
      missing: 'reject',
    });
  }
  if (v.from || v.until || v.date) {
    const time = ds.fields.find((f) => f.id === v.date);
    if (
      !time ||
      !['date', 'string'].includes(time.type) ||
      !v.from ||
      !v.until ||
      v.from >= v.until
    )
      throw Error('PERIOD');
    const monthly = time.type === 'string' && /月份|年月|month/i.test(time.label);
    for (const operator of ['ge', 'lt'] as const) {
      const date = operator === 'ge' ? v.from : v.until;
      if (
        !/^\d{4}-\d\d-\d\d$/.test(date) ||
        new Date(date).toISOString().slice(0, 10) !== date ||
        (monthly && !date.endsWith('-01'))
      )
        throw Error('PERIOD');
      filters.push({
        field: time.id,
        operator,
        value: { kind: 'literal', value: monthly ? date.slice(0, 7) : date },
        missing: 'reject',
      });
    }
  }
  const metric = {
    id: 'answer',
    label: field?.label ?? '记录数',
    dataset: ds.id,
    format: { kind: 'number' as const, scale: v.op === 'count' ? 0 : 2 },
  };
  return plan({
    ...p,
    ds: { ...ds, filters },
    rows: [v.axis],
    columns: [],
    rank: undefined,
    sort: v.sort ?? p.sort,
    top: v.top ?? p.top,
    measures: field
      ? [
          { ...metric, kind: 'aggregate', op: v.op, field: field.id },
          {
            ...metric,
            id: 'sampleCount',
            kind: 'countRows',
            label: '加工后行数',
            format: { kind: 'number', scale: 0 },
          },
        ]
      : [{ ...metric, kind: 'countRows' }],
  });
}
export function askShared(p: Plan, signal: AbortSignal) {
  return skill<Result>({ action: 'shared', sharedPlan: execution(p) }, signal);
}

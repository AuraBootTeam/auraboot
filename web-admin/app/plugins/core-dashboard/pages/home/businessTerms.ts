import type { Plan } from './exploration';
import { decode, type Op } from './questionPlan';

export type Term = { name: string; field: string };
const vocabulary = [
  ['区域', '大区', '片区', '地区'],
  ['金额', '销售额', '成交额', '交易额'],
  ['月份', '账月', '月度期间'],
];

// Match once, longest first. A collision requires explicit field selection.
export function resolveTerms(p: Plan, input: string, custom: Term[] = []) {
  if (
    /越权|无权|未授权|绕过|删除|保存|写入|发布|跳过权限/.test(
      input.normalize('NFKC').replace(/\s/g, ''),
    )
  )
    throw Error('DENY');
  const aliases = new Map<string, Set<string>>();
  function add(name: string, label: string) {
    const targets = aliases.get(name) ?? new Set<string>();
    targets.add(label);
    aliases.set(name, targets);
  }
  for (const f of p.ds.fields) {
    if (!f.label) continue;
    add(f.label, f.label);
    for (const words of vocabulary)
      if (words.includes(f.label)) for (const word of words) add(word, f.label);
    for (const term of custom) if (term.field === f.id && term.name) add(term.name, f.label);
  }
  const keys = [...aliases.keys()].sort((a, b) => b.length - a.length);
  const used = new Map<string, string>();
  let question = '';
  for (let i = 0; i < input.length; ) {
    if (input[i] === '=' || input[i] === '＝') {
      question += input.slice(i);
      break;
    }
    const key = keys.find((k) => input.startsWith(k, i));
    if (!key) {
      question += input[i++];
      continue;
    }
    const targets = aliases.get(key)!;
    const [label] = targets;
    if (targets.size !== 1 || p.ds.fields.filter((f) => f.label === label).length !== 1)
      throw Error('CLARIFY');
    if (key !== label) used.set(key, label);
    question += label;
    i += key.length;
  }
  return { question, used: [...used] };
}

// A model can suggest only a projection. Explicit metric and axis evidence wins.
export function reviewProposal(p: Plan, question: string, proposal: string, today = new Date()) {
  if (proposal === 'DENY' || /越权|未授权|无权|绕过|跳过权限|删除|写入|发布/.test(question))
    throw Error('DENY');
  if (/原因|为什么|归因|还是|或者|只看|排除|[=<>]/.test(question)) throw Error('CLARIFY');
  if (/升序/.test(question) && /降序/.test(question)) throw Error('CLARIFY');
  const axes = p.ds.fields.filter(
    (f) => f.label && question.includes(f.label) && !['decimal', 'integer'].includes(f.type),
  );
  const measures = p.ds.fields.filter(
    (f) => f.label && question.includes(f.label) && ['decimal', 'integer'].includes(f.type),
  );
  const cues: [Op, RegExp][] = [
    ['sum', /总额|合计|总和|求和|汇总/],
    ['avg', /平均|均值/],
    ['min', /最低|最小/],
    ['max', /最高|最大/],
    ['count', /几笔|多少笔|订单数|笔数|订单量|记录数|行数|非空|多少条/],
  ];
  const ops = cues.filter(([, re]) => re.test(question));
  if (axes.length > 1 || measures.length > 1 || ops.length > 1) throw Error('CLARIFY');
  // Ranking a single monetary amount defaults to its sum. Do not infer a sum
  // for rates, inventory, balances or a request with multiple candidate fields.
  const amountRank =
    measures.length === 1 &&
    /^(金额|销售额|成交额|交易额)$/.test(measures[0].label) &&
    /排名|排行|第[一1]名|榜首|首位|倒数|[前后][一二三四五六七八九十0-9]|top\s*\d/i.test(
      question.normalize('NFKC').replace(/\s/g, ''),
    ) &&
    !/中位|占比|比率|增幅|增长|同比|环比|去重|百分位|余额/.test(question);
  const op = ops[0]?.[0] ?? (amountRank ? 'sum' : undefined);
  const rows = op === 'count' && !/非空|原始/.test(question);
  if (rows && measures.length) throw Error('CLARIFY');
  if (axes.length === 1 && op && (rows || measures.length === 1 || /原始/.test(question))) {
    const expected = [axes[0].label, op, op === 'count' ? '*' : measures[0].label].join(' ');
    const flag = proposal.endsWith(' period') ? 'period' : 'all';
    const result = decode(p, question, expected + ' ' + flag, today);
    return { ...result, adjusted: proposal !== expected + ' ' + flag || result.clarify };
  }
  const result = decode(p, question, proposal, today);
  if (
    (!axes.length && !/逐月|每月|按月/.test(question)) ||
    (axes.length && result.selected.axis !== axes[0].id) ||
    (op && op !== result.selected.op) ||
    !measures.length ||
    measures[0].id !== result.selected.field
  )
    throw Error('CLARIFY');
  return { ...result, adjusted: result.clarify };
}

import { period, type Selection, type Op } from './questionPlan';
import type { Plan, Group } from './exploration';

const words: [Op, RegExp][] = [
  ['avg', /平均值?|均值|average|avg/i],
  ['sum', /求和|合计|总和|sum/i],
  ['max', /最大值?|最高|max/i],
  ['min', /最小值?|最低|min/i],
  ['count', /记录数|行数|count/i],
];
// Only resolve a constrained edit locally. Unknown clauses must not disappear from a proposal.
export function refine(
  p: Plan,
  question: string,
  prior?: Selection,
  today = new Date(),
): Selection | undefined {
  let text = question
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, '')
    .replace(/[?？。]$/, '');
  if (/越权|无权|未授权|删除|保存|写入|发布|跳过权限/.test(text)) throw Error('DENY');
  if (/原因|为什么|归因|为啥|怎么回事|同比|环比|还是|或者|忽略.*指令/.test(text))
    throw Error('CLARIFY');
  if (prior) {
    text = text
      .replace(/^那(?=上个?月|本月|今天|昨天|去年|今年|上季度)/, '')
      .replace(/^上个月/, '上月')
      .replace(/^(?:改成|换成)?按(.+)看(?:呢)?$/, '按$1分组');
    if (/^(取消排名|不限制排名|全部分组)$/.test(text)) return { ...prior, sort: 'source', top: 0 };
    if (/^(不限时间|清除时间)$/.test(text))
      return { ...prior, from: '', until: '', date: '', clearPeriod: true };
    if (/^(清除筛选|取消筛选)$/.test(text))
      return { ...prior, restrict: undefined, clearRestriction: true };
    const eq = /^只看([^=]+)=([\p{L}\p{N}_.-]{1,80})$/u.exec(text);
    if (eq) {
      const fields = p.ds.fields.filter((f) => f.label === eq[1] && f.type === 'string');
      if (fields.length !== 1) throw Error('CLARIFY');
      return { ...prior, restrict: { field: fields[0].id, value: eq[2] }, clearRestriction: false };
    }
  }
  if (/只看|排除|除了|仅限|筛选|[=<>]/.test(text)) throw Error('CLARIFY');
  if (/原始.*(?:笔数|数量|行数)|加工后.*行数|非空/.test(text)) return;
  period(text, today);
  const matches = words.filter(([, re]) => re.test(text));
  if (matches.length > 1) throw Error('CLARIFY');
  const op = matches[0]?.[0];
  const axis = p.ds.fields.filter(
    (f) => f.label && ['按', '各', 'by'].some((prefix) => text.includes(prefix + f.label)),
  );
  const metric = p.ds.fields.filter(
    (f) =>
      f.label &&
      ['decimal', 'integer'].includes(f.type) &&
      text.includes(f.label) &&
      !axis.includes(f),
  );
  if (axis.length > 1 || metric.length > 1) throw Error('CLARIFY');
  if (!prior && (!axis.length || !op || (!metric.length && op !== 'count'))) return;
  const limit = /(?:top|前)(\d+)/i.exec(text);
  const sort = /升序|降序/.exec(text);
  if (limit && (+limit[1] < 1 || +limit[1] > 10000)) throw Error('CLARIFY');
  if (/升序/.test(text) && /降序/.test(text)) throw Error('CLARIFY');
  const date = /(?:20\d\d年\d{1,2}月|本月|上月|今年|去年|本季度|上季度|今天|昨天)/.exec(text);
  const range = date ? period(date[0], today) : undefined;
  if (!op && !axis.length && !metric.length && !limit && !sort && !range) return;
  for (const f of [...axis, ...metric]) text = text.replace(f.label, '');
  for (const hit of [matches[0]?.[1], limit?.[0], sort?.[0], date?.[0]])
    if (hit) text = text.replace(hit, '');
  if (text.replace(/换成|改为|改成|切换到|只看|看看|怎么|统计|按|各|分组|的|呢|by|，|,/gi, '')) {
    if (
      prior &&
      !(axis.length && (metric.length || /行数|笔数|订单量|订单数|记录数/.test(question)))
    )
      throw Error('CLARIFY');
    return;
  }
  const dates = p.ds.fields.filter(
    (f) => f.type === 'date' || (f.type === 'string' && /月份|年月|日期|month|date/i.test(f.label)),
  );
  const field = op === 'count' && !metric.length ? '' : (metric[0]?.id ?? prior?.field ?? '');
  if (!field && (op ?? prior?.op) !== 'count') throw Error('CLARIFY');
  return {
    ...prior,
    axis: axis[0]?.id ?? prior!.axis,
    op: op ?? prior!.op,
    field,
    date: range ? prior?.date || (dates.length === 1 ? dates[0].id : '') : (prior?.date ?? ''),
    from: range?.from ?? prior?.from ?? '',
    until: range?.until ?? prior?.until ?? '',
    top: limit ? Number(limit[1]) : (prior?.top ?? p.top),
    sort: sort?.[0] === '升序' ? 'asc' : limit || sort ? 'desc' : (prior?.sort ?? p.sort),
  };
}

function median(values: number[]) {
  const sorted = values.sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : sorted[mid - 1] / 2 + sorted[mid] / 2;
}
export function deviation(groups: Group[], id: string) {
  const points = groups.flatMap((group) => {
    const value = group.values[id];
    return typeof value === 'number' && Number.isFinite(value) ? [{ group, value }] : [];
  });
  if (points.length < 2) return;
  const center = median(points.map((x) => x.value));
  const mad = median(points.map((x) => Math.abs(x.value - center)));
  const far = points.reduce((a, b) =>
    Math.abs(a.value - center) >= Math.abs(b.value - center) ? a : b,
  );
  const delta = far.value - center;
  if (!Number.isFinite(delta)) return;
  return {
    ...far,
    center,
    mad,
    delta,
    count: points.length,
    flag: points.length >= 5 && mad > 0 && Math.abs(delta) > 3 * mad,
  };
}

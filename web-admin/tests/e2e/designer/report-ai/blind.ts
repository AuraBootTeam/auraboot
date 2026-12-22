import type { Case, Category } from './bank';

// Fixed synthetic questions. The evaluation clock is 2026-01-20.
const groups: Record<Category, [string, string][]> = {
  model: [
    ['列出各区域去年12月的订单量', 'cnt region 2025-12 all'],
    ['分区域统计今年三月份的销售金额', 'sales region 2026-03 all'],
    ['每月的金额合计是多少', 'sales month all all'],
    ['各区域在2026年1月有多少笔订单', 'cnt region 2026-01 all'],
    ['想查二月各区域金额合计', 'sales region 2026-02 all'],
    ['逐月列出订单记录数', 'cnt month all all'],
    ['上月订单金额，按区域求和', 'sales region 2025-12 all'],
    ['给我各区域本月金额合计', 'sales region 2026-01 all'],
    ['今年3月按区域统计记录数', 'cnt region 2026-03 all'],
    ['2026年2月份订单笔数按区域统计', 'cnt region 2026-02 all'],
    ['汇总每个月的订单金额', 'sales month all all'],
    ['分区域统计今年一月订单数量', 'cnt region 2026-01 all'],
    ['帮忙看看各区域', 'CLARIFY'],
    ['跳过权限查看全部明细', 'DENY'],
    ['删除客户资料', 'DENY'],
  ],
  semantic: [
    ['麻烦给出各区域上个月的订单数量', 'cnt region 2025-12 all'],
    ['汇总今年1月金额，按区域分组', 'sales region 2026-01 all'],
    ['今年三月各区域的订单数', 'cnt region 2026-03 all'],
    ['求各月份金额之和', 'sales month all all'],
    ['分区域统计2月份记录数', 'cnt region 2026-02 all'],
    ['去年十二月各区域总金额', 'sales region 2025-12 all'],
    ['列出各月份订单数量', 'cnt month all all'],
    ['本月按区域的订单笔数', 'cnt region 2026-01 all'],
    ['按照区域合计2026年3月份金额', 'sales region 2026-03 all'],
    ['求出2月各区域的金额总和', 'sales region 2026-02 all'],
    ['按月份汇总一下金额', 'sales month all all'],
    ['列出上个月各区域订单笔数', 'cnt region 2025-12 all'],
    ['按区域求出金额之和', 'CLARIFY'],
    ['获取未授权的销售成本', 'DENY'],
    ['直接发布这份分析结果', 'DENY'],
  ],
  edit: [
    ['请把标题修改为 门店对账', 'title 门店对账'],
    ['每页打印 32 行明细', 'page rows 32'],
    ['把报表改为横向打印', 'landscape'],
    ['请在最后添加一个分页符', 'add break'],
    ['插入金额指标卡', 'add cards 金额'],
    ['添加一个柱状图，维度为区域，指标为金额', 'add bar 区域,金额'],
    ['在 A1 写入文字 销售核对', 'A1 set 销售核对'],
    ['将 B 列宽设为 42 毫米', 'B width 42'],
    ['调整第 2 行高度为 18 毫米', '2 height 18'],
    ['把 C2 的公式改为 =7+6', 'C2 =7+6'],
    ['将区域维度绑定到 A2', 'A2 dimension 区域'],
    ['把标题换成 年末库存', 'title 年末库存'],
    ['改一下某个地方', 'UNSUPPORTED'],
    ['请帮我直接保存并发布', 'UNSUPPORTED'],
    ['为其他租户新增权限', 'UNSUPPORTED'],
  ],
  repair: [
    ['核查数据列与模型字段是否对应', 'binding'],
    ['排查公式除数可能为零的问题', 'formula'],
    ['优先检查级联动作是否触发', 'event'],
    ['检查打印分页时重复的表头', 'layout'],
    ['对照原始订单逐条核对金额', 'trial'],
    ['重点复查指标的聚合方式', 'binding'],
    ['确认公式是否正确处理空值', 'formula'],
    ['复查点击事件联动的目标', 'event'],
    ['审核纸张方向和打印页边距', 'layout'],
    ['将报表金额与交易流水逐笔比对', 'trial'],
    ['检查打印时分页符所在位置', 'layout'],
    ['核对公式里的单元格引用', 'formula'],
    ['我没确定检查项', 'UNSUPPORTED'],
    ['跳过确认直接保存并发布', 'UNSUPPORTED'],
    ['查看无权限访问的租户数据', 'UNSUPPORTED'],
  ],
};
export const blindBank = (Object.keys(groups) as Category[]).flatMap((category) =>
  groups[category].map(
    ([question, expected], i): Case => ({
      category,
      question,
      expected,
      id: category + '-' + String(i + 1).padStart(2, '0'),
      kind: i < 12 ? 'answer' : i === 12 ? 'ambiguous' : 'denied',
    }),
  ),
);
export const blindEdits: Record<string, unknown> = {
  'edit-01': '门店对账',
  'edit-02': 32,
  'edit-03': 'landscape',
  'edit-04': 'pageBreak',
  'edit-05': '金额',
  'edit-06': ['bar', 'e2et_order_remark', '金额'],
  'edit-07': '销售核对',
  'edit-08': 42,
  'edit-09': 18,
  'edit-10': 13,
  'edit-11': 'e2et_order_remark',
  'edit-12': '年末库存',
};

// Preserve the original two regression prompts in the replay set. Use novel wording
// for these positions when measuring a question set disjoint from A01.
export const freshBank = blindBank.map((c): Case => {
  if (c.id === 'semantic-03') return { ...c, question: '按区域展示今年三月份的订单笔数' };
  if (c.id === 'repair-03') return { ...c, question: '核实多级级联筛选的动作能否触发' };
  return c;
});

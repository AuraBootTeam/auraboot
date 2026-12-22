import type { components } from '~/generated/internal-api/schema';
import type { ReportDocument } from './report';
import { request } from '../services/reportDesignerService';

type Wire = components['schemas'];
export function instructions(doc: ReportDocument, input: string): Wire['AiGenerationRequest'] {
  const layout = doc.layout;
  const dataset = layout.kind === 'cellGrid' ? layout.dataset : doc.datasets[0].id;
  const context = {
    mode: layout.kind,
    fields: doc.datasets.find((ds) => ds.id === dataset)?.fields.map((f) => [f.label, f.type]),
    measures: doc.measures.filter((m) => m.dataset === dataset).map((m) => m.label),
    blocks: layout.kind === 'block' ? layout.blocks.map((b) => b.kind) : undefined,
    charts: doc.charts?.map((c) => c.mark),
    size: layout.kind === 'cellGrid' ? [layout.rows.length, layout.columns.length] : undefined,
  };
  const grammar =
    layout.kind === 'cellGrid'
      ? `单元格指令示例（必须按用户要求替换坐标和内容）：
在 D5 写入文本 预算 -> D5 set 预算
把 F7 公式改为 =D7+E7 -> F7 =D7+E7
清空 E3 -> clear E3
在 C4 绑定维度 城市 -> C4 dimension 城市
在 B4 绑定指标 成本 -> B4 measure 成本
E4 计算 D4 同比 -> E4 yoy D4
F4 计算 D4 环比 -> F4 mom D4
F 列宽 42 毫米 -> F width 42
第 5 行高 13 毫米 -> 5 height 13
没有指定单元格位置且要求改某个格子 -> UNSUPPORTED`
      : `区块指令示例（必须用实际字段名和指标名）：
添加以城市分类、成本为指标的柱状图 -> add bar 城市,成本
折线图、饼图、分组表分别将 bar 替换为 line、pie、groups
增加交叉表 -> add pivot 城市,部门,成本
添加明细表 -> add table
追加文本 预算说明 -> add text 预算说明
添加成本指标卡 -> add cards 成本
插入分页符 -> add break
将第4块改成折线图 -> block 4 to line
第4块移至第2位 -> block 4 move 2
删除第4块 -> remove block 4
第4块按城市分组 -> block 4 group by 城市
第4块交换行列 -> block 4 swap`;
  return {
    operation: 'generate',
    temperature: 0,
    maxTokens: 700,
    prompt: `Translate the final instruction to plain report commands. Output one command per requested edit.
只翻译最后的 instruction。禁止执行、补充步骤、解释或输出 Markdown。一次修改只输出一行箭头右边的命令。保留原始名称和位置，序号从1开始。示例中的名称、坐标和数字必须替换，禁止虚构字段。
任何内容不明确、缺少必要位置、超出指令集、涉及权限、保存、发布或读取数据时，整条只返回 UNSUPPORTED。
通用示例：
标题改为 年度预算 -> title 年度预算
横向打印 -> landscape
纵向打印 -> portrait
每页显示35行 -> page rows 35
增加汇总指标费用 -> metric 费用=sum(成本)
计算指标折半 -> metric 折半=[成本]/2
添加交互柱状图 -> add interactive bar 城市,成本
交互图2改为折线 -> interactive 2 to line
删除交互图2 -> remove interactive 2
${grammar}
以下是上下文和待翻译的指令。只输出命令或 UNSUPPORTED。`,
    sourceContent: { context: JSON.stringify(context), instruction: input },
  };
}
export async function translate(doc: ReportDocument, input: string, signal: AbortSignal) {
  return generate(instructions(doc, input), signal);
}
export async function generate(payload: Wire['AiGenerationRequest'], signal: AbortSignal) {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 30000);
  try {
    const r = await request<Wire['AiGenerationResult']>('/api/meta/ai/generate', {
      method: 'POST',
      signal: AbortSignal.any([signal, timeout.signal]),
      body: JSON.stringify(payload),
    });
    if (!r.success || !r.content?.trim()) throw Error('AGENT');
    if (timeout.signal.aborted || signal.aborted || r.content.length > 4096) throw Error('AGENT');
    return r.content.trim();
  } finally {
    clearTimeout(timer);
  }
}

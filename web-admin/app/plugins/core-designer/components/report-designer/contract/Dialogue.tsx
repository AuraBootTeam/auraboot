import { useEffect, useRef, useState } from 'react';
import { MessagesSquare } from 'lucide-react';
import { buttonClass as btn, useLabel } from './grid/GridSetup';
import { propose, caption, type Proposal } from './dialogEdits';
import { translate } from './dialogAgent';
import type { ReportDocument } from './report';
import { request } from '../services/reportDesignerService';
import type { Preview } from './ContractPanel';

type Props = {
  doc: ReportDocument;
  code: string;
  disabled: boolean;
  apply: (next: ReportDocument, plan: Preview, run: boolean, elapsed: number) => void;
};
type Review = Proposal & {
  base: ReportDocument;
  code: string;
  plan: Preview;
  elapsed: number;
  turns: string[];
};
const primary = 'rounded-md bg-blue-700 px-4 py-2 text-white hover:bg-blue-800 disabled:opacity-50';
export function Dialogue({ doc, code, disabled, apply }: Props) {
  const t = useLabel();
  const [input, set] = useState(''),
    [agent, enable] = useState(false),
    [review, update] = useState<Review>(),
    [error, warn] = useState(''),
    [busy, loading] = useState(false),
    [log, record] = useState<string[]>([]);
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    if (review && (review.base !== doc || review.code !== code)) {
      warn(t('原稿或编码已变化，请重新生成建议。', 'Draft changed. Generate a fresh proposal.'));
      update(undefined);
    }
  }, [doc, code, review, t]);
  const draft = review?.base === doc && review.code === code ? review : undefined;
  const working = draft?.next ?? doc;
  const layout = working.layout;
  const ds = working.datasets.find(
    (s) => s.id === (layout.kind === 'cellGrid' ? layout.dataset : working.datasets[0]?.id),
  );
  const baseExamples =
    layout.kind === 'block'
      ? [
          t('添加柱状图', 'add bar'),
          t('改为折线图', 'change to line'),
          t('添加分页符', 'add break'),
        ]
      : [
          t('A1 写入 合计', 'A1 set Total'),
          t('B1 =100+25', 'B1 =100+25'),
          t('B列宽 36', 'B width 36'),
        ];
  const examples = [
    ...baseExamples,
    t('标题改为 月度经营分析', 'title Monthly performance'),
    t('纵向打印', 'portrait'),
    t('每页20行', 'page rows 20'),
  ];
  useEffect(() => {
    active.current?.abort();
    loading(false);
    return () => active.current?.abort();
  }, [doc, code, disabled]);
  async function prepare() {
    if (disabled || busy || !input.trim()) return;
    const controller = new AbortController();
    active.current = controller;
    loading(true);
    warn('');
    const source = draft?.next ?? doc;
    let step = agent ? 'agent' : 'local';
    try {
      const text = agent ? await translate(source, input, controller.signal) : input;
      if (controller.signal.aborted) return;
      step = 'parse';
      const { next, changes } = propose(source, text, t);
      const all = [...(draft?.changes ?? []), ...changes];
      if (all.length > 24) throw Error('LIMIT');
      step = 'compile';
      const start = performance.now();
      const plan = await request<Preview>(
        '/api/report-definitions/compile?code=' + encodeURIComponent(code || 'StudioDraft'),
        { method: 'POST', body: JSON.stringify(next), signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (plan.diagnostic || !Number.isInteger(plan.steps)) throw Error('COMPILE');
      update({
        base: doc,
        next,
        code,
        plan,
        elapsed: Math.round(performance.now() - start),
        changes: all,
        turns: [...(draft?.turns ?? []), input.trim()],
      });
      set('');
    } catch (e) {
      if (controller.signal.aborted) return;
      const reason = e instanceof Error ? e.message : '';
      warn(
        step === 'agent'
          ? t('Agent 暂不可用，可关闭后使用示例指令。', 'Agent unavailable. Try local commands.')
          : step === 'compile'
            ? t(
                '草稿编译失败。请检查公式、绑定和报表编码，原稿未变。',
                'Compilation failed. Check formulas, bindings and report code.',
              )
            : reason === 'BINDING'
              ? t(
                  '字段或指标缺失、重名或类型不匹配。请核对当前数据集。',
                  'Check field and measure names and types.',
                )
              : reason === 'WINDOW'
                ? t(
                    '同比环比需要同一行的月度日历汇总格和空白目标格。',
                    'Growth needs a monthly total on this row and a blank target.',
                  )
                : reason === 'UNCHANGED'
                  ? t('没有产生变更。', 'Nothing changed.')
                  : reason === 'LIMIT'
                    ? t(
                        '请分批提出修改，每批最多 16 条，累计最多 24 条。',
                        'Use at most 16 commands per turn and 24 per proposal.',
                      )
                    : t(
                        '无法完整执行这组指令。请核对位置、引用和示例格式，或尝试 Agent。',
                        'Check positions, references and command examples or try Agent.',
                      ),
      );
    } finally {
      if (!controller.signal.aborted) loading(false);
    }
  }
  function finish(run: boolean) {
    if (!draft || disabled || busy || input.trim()) return;
    record([...log, ...draft.turns].slice(-4));
    update(undefined);
    warn('');
    apply(draft.next, draft.plan, run, draft.elapsed);
  }
  return (
    <details
      data-testid="report-dialog"
      className="rounded-xl border border-blue-200 bg-white text-sm text-slate-800"
    >
      <summary className="cursor-pointer px-4 py-3 font-semibold text-blue-800">
        <MessagesSquare className="mr-2 inline size-4" />
        {t('对话编辑', 'Edit by conversation')} ·{' '}
        {layout.kind === 'block' ? 'Block' : layout.sheet?.name || 'CellGrid'}
      </summary>
      <div className="grid gap-4 border-t p-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="min-w-0 space-y-3">
          <p>
            {t(
              '可连续追加修改，每行一条。确认后整批计入一步历史。',
              'Enter one change per line. Review multiple turns as one undo step.',
            )}
          </p>
          <div className="flex flex-wrap gap-1">
            {examples.map((s) => (
              <button
                key={s}
                className={btn}
                disabled={busy || disabled}
                onClick={() => set(input ? input + '\n' + s : s)}
              >
                {s}
              </button>
            ))}
          </div>
          <details className="rounded-lg bg-slate-50 p-3 break-words">
            <summary className="cursor-pointer">
              {t('可用字段、指标与指令', 'Fields, measures and syntax')}
            </summary>
            <p>{ds?.fields.map((f) => f.label).join(' · ')}</p>
            <p>
              {working.measures
                .filter((m) => m.dataset === ds?.id)
                .map((m) => m.label)
                .join(' · ')}
            </p>
            {layout.kind === 'block' && (
              <p>{layout.blocks.map((b, i) => i + 1 + ' ' + caption(b, t)).join(' · ')}</p>
            )}
            <p className="mt-2 whitespace-pre-line">
              {layout.kind === 'block'
                ? t(
                    '区块3按地区分组\n区块4交换行列\n添加分组表 地区,金额\n添加交叉表 地区,渠道,金额\n添加指标卡 金额\n添加文本 说明\n区块3移到2\n删除区块3',
                    'block 3 group by Region\nblock 4 swap\nadd groups Region,Sales\nadd pivot Region,Channel,Sales\nadd cards Sales\nadd text Notes\nblock 3 move 2\nremove block 3',
                  )
                : t(
                    'A2 维度 地区\nB2 指标 金额\nC2 =B2*2\n清空 C2\nC2 同比 B2\nD2 环比 B2',
                    'A2 dimension Region\nB2 measure Sales\nC2 =B2*2\nclear C2\nC2 yoy B2\nD2 mom B2',
                  )}
            </p>
            <p className="whitespace-pre-line">
              {t(
                '添加交互柱状图 地区,金额\n交互图1改为折线图\n删除交互图1\n添加指标 合计=求和(金额)\n添加指标 折后=[合计]*0.9',
                'add interactive bar Region,Amount\ninteractive 1 to line\nremove interactive 1\nmetric Total=sum(Amount)\nmetric Discounted=[Total]*0.9',
              )}
            </p>
          </details>
          <textarea
            aria-label={t('修改要求', 'Change request')}
            className="w-full rounded-lg border p-3"
            rows={4}
            maxLength={2048}
            disabled={busy || disabled}
            placeholder={examples[0]}
            value={input}
            onChange={(e) => {
              set(e.target.value);
              warn('');
            }}
          />
          <label className="flex items-start gap-2 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={agent}
              disabled={disabled || busy}
              onChange={(e) => enable(e.target.checked)}
            />
            {t(
              '使用 Agent 理解描述。会发送当前输入、字段与指标名称、类型和布局概要。',
              'Use Agent. Send this message, field and measure names, types and layout summary.',
            )}
          </label>
          <button
            className={primary}
            disabled={busy || disabled || !input.trim()}
            onClick={prepare}
          >
            {busy
              ? t('正在校验…', 'Checking…')
              : draft
                ? t('追加修改', 'Refine proposal')
                : t('生成修改建议', 'Propose changes')}
          </button>
          {busy && (
            <button
              className={btn}
              onClick={() => {
                active.current?.abort();
                loading(false);
              }}
            >
              {t('取消请求', 'Cancel request')}
            </button>
          )}
          {error && (
            <p role="alert" className="text-red-700">
              {error}
            </p>
          )}
        </div>
        <div className="min-w-0 space-y-3 rounded-xl bg-slate-50 p-4">
          <strong>{t('变更审阅', 'Review changes')}</strong>
          {draft ? (
            <>
              <div
                className="max-h-72 space-y-2 overflow-auto break-words"
                data-testid="dialog-diff"
              >
                {draft.turns.map((s, i) => (
                  <p key={i} className="rounded-lg bg-blue-100 px-3 py-2 whitespace-pre-line">
                    {s}
                  </p>
                ))}
                {draft.changes.map((v, i) => (
                  <div
                    className="grid grid-cols-[1fr_2fr_2fr] gap-2 rounded-lg bg-white p-2"
                    key={i}
                  >
                    <b>{v.target}</b>
                    <del className="text-rose-800">{v.before}</del>
                    <ins className="text-teal-800">{v.after}</ins>
                  </div>
                ))}
              </div>
              <p className="text-teal-800">
                {t('编译通过', 'Compiled')} · {draft.plan.steps} {t('步骤', 'steps')} ·{' '}
                {draft.plan.edges} {t('依赖', 'dependencies')}
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  className={primary}
                  disabled={disabled || busy || !!input.trim()}
                  onClick={() => finish(true)}
                >
                  {t('应用并预览', 'Apply and preview')}
                </button>
                <button
                  className={btn}
                  disabled={disabled || busy || !!input.trim()}
                  onClick={() => finish(false)}
                >
                  {t('应用到草稿', 'Apply to draft')}
                </button>
                <button
                  className={btn}
                  disabled={busy}
                  onClick={() => {
                    update(undefined);
                    set('');
                    warn('');
                  }}
                >
                  {t('拒绝全部', 'Reject all')}
                </button>
              </div>
            </>
          ) : (
            <>
              <p>
                {t(
                  '修改前后对比将在这里显示。应用只更新当前草稿。',
                  'Compare edits here before applying to the current draft.',
                )}
              </p>
              {log.map((s, i) => (
                <p key={i} className="rounded border bg-white p-2 break-words">
                  {t('曾应用', 'Previously applied')} · {s}
                </p>
              ))}
            </>
          )}
        </div>
      </div>
    </details>
  );
}

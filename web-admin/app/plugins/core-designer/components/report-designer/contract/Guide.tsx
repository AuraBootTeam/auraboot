import { useState, useMemo } from 'react';
import { shared, type Inspection, type Revision } from './catalog';
import { blank } from './grid/commands';
import { ExcelImport } from './grid/ExcelImport';
import { useLabel, buttonClass, inputClass } from './grid/GridSetup';
import { eligible } from './industry';
import type { ReportDocument } from './report';
import { request } from '../services/reportDesignerService';
import { type Evidence, propose, gridEvidence, explain, sheetMapping } from './guidance';

export function Guide({
  entry,
  source,
  create,
}: {
  entry: Revision;
  source: Inspection;
  create: (doc: ReportDocument) => void;
}) {
  const t = useLabel();
  const base = useMemo(() => blank(entry.title, shared(entry, source)), [entry, source]);
  const sample = (dim: string, value: string) =>
    t('按 ' + dim + ' 汇总 ' + value + ' 图表', 'by ' + dim + ' sum ' + value + ' chart');
  const [prompt, change] = useState(() =>
      sample(source.grain[0] ?? '', eligible(source)[0]?.id ?? ''),
    ),
    [question, ask] = useState(t('最高', 'max')),
    [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [result, show] = useState<ReturnType<typeof propose> & { evidence: Evidence }>();
  async function draft(file?: File) {
    show(undefined);
    wait(true);
    fail('');
    try {
      if (file) {
        const m = await sheetMapping(file, source);
        edit(sample(m.dimension, m.metric), prompt);
        return;
      }
      const proposal = propose(prompt, entry, source);
      const code = 'trial_' + crypto.randomUUID().replaceAll('-', '');
      const post = <T,>(path: string, body: unknown) =>
        request<T>('/api/report-definitions/' + path, {
          method: 'POST',
          body: JSON.stringify(body),
        });
      const plan = await post<{ diagnostic?: unknown }>('compile?code=' + code, proposal.doc);
      if (plan.diagnostic) throw Error('COMPILE');
      const evidence = await post<Evidence>('trial', { code, dsl: proposal.doc, parameters: {} });
      show({ ...proposal, evidence: gridEvidence(evidence, proposal) });
    } catch {
      fail(
        file
          ? t('未匹配到唯一的分组和数值表头。', 'Missing or ambiguous headers.')
          : t(
              '未生成草稿，请检查句式、粒度、字段名和数据权限。',
              'Check syntax, grain, fields and access.',
            ),
      );
    } finally {
      wait(false);
    }
  }
  const [previous, remember] = useState('');
  const [target, select] = useState('indicator');
  function edit(next: string, undo = '') {
    remember(undo);
    change(next);
    show(undefined);
    select('indicator');
    fail('');
  }
  const label = (id: string) => source.fields.find((f) => f.id === id)?.label || id;
  function suggestions() {
    try {
      const { m } = propose(prompt, entry, source);
      const peer = eligible(source).find((f) => f.id !== m.metric);
      const d = label(m.dimension),
        v = label(m.metric);
      return [
        peer
          ? t(
              '按 ' + d + ' 对比 ' + v + ' 与 ' + label(peer.id) + ' 图表',
              'by ' + d + ' compare ' + v + ' and ' + label(peer.id) + ' chart',
            )
          : '',
        t('按 ' + d + ' 每笔均值 ' + v + ' 表格', 'by ' + d + ' per row ' + v + ' grid'),
        sample(d, v),
      ].filter((text) => {
        if (!text || text === prompt) return false;
        try {
          const candidate = propose(text, entry, source);
          return (
            candidate.m.dimension === m.dimension &&
            candidate.m.metric === m.metric &&
            (!candidate.peer || candidate.peer === peer?.id)
          );
        } catch {
          return false;
        }
      });
    } catch {
      return [];
    }
  }
  const answer = result
    ? explain(result.evidence, result.peer ? target : result.measure, question)
    : undefined;
  return (
    <fieldset
      disabled={busy}
      data-testid="report-guide"
      className="min-w-0 space-y-3 rounded-lg border border-blue-200 bg-blue-50 p-3"
    >
      <legend className="font-semibold">
        {t('报表助手 · 规则匹配', 'Report assistant · rule based')}
      </legend>
      <p>
        {t(
          '按 分组字段 汇总 数值字段 图表。也可输入「按 地区 对比 销售 与 预算 表格」。支持平均、最大、最小、每笔均值和表格。支持从各工作表前十行匹配表头，也可保留完整工作簿布局。',
          'Use by FIELD sum METRIC chart. Try by region compare sales and budget grid. Also avg, max, min, per row and grid. Match headers in the first ten rows across sheets or import the workbook layout.',
        )}
      </p>
      <label>
        {t('匹配 Excel 表头', 'Match Excel headers')}{' '}
        <input
          type="file"
          accept=".xlsx"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void draft(f);
          }}
        />
      </label>
      <details data-testid="template-workbook">
        <summary>{t('迁移工作簿布局', 'Migrate workbook layout')}</summary>
        <ExcelImport
          doc={base}
          disabled={busy}
          apply={(make) => {
            create(make());
            return true;
          }}
        />
      </details>
      <input
        className={inputClass + ' w-full bg-white'}
        aria-label={t('分析需求', 'Analysis request')}
        value={prompt}
        maxLength={300}
        onChange={(e) => edit(e.target.value)}
      />
      <div className="flex flex-wrap gap-2" data-testid="alternatives">
        {suggestions().map((text) => (
          <button
            type="button"
            className={buttonClass + ' max-w-full break-all whitespace-normal'}
            key={text}
            onClick={() => edit(text, prompt)}
          >
            {text}
          </button>
        ))}
        {previous && (
          <button type="button" className={buttonClass} onClick={() => edit(previous)}>
            {t('撤销建议', 'Undo suggestion')}
          </button>
        )}
      </div>
      <button type="button" className={buttonClass} onClick={() => void draft()}>
        {t('生成建议并试算', 'Suggest and run trial')}
      </button>
      {error && <p role="alert">{error}</p>}
      {result && (
        <section className="space-y-2 rounded bg-white p-3" data-testid="advice">
          <h4>
            {result.doc.title} · {result.doc.layout.kind}
          </h4>
          <p>
            {entry.title} v{entry.revision} · {result.m.dimension} → {result.operation} (
            {result.m.metric}) {result.peer && ' vs SUM (' + result.peer + ')'}
          </p>
          <p>
            {result.doc.layout.kind === 'block'
              ? t(
                  '比较各组，使用指标卡、柱图与分组小计。',
                  'Compare groups with cards, columns and subtotals.',
                )
              : t(
                  '按分组向下展开，独立计算总计。',
                  'Expand groups down and calculate totals independently.',
                )}
          </p>
          <p className="text-xs break-all">
            {t('试算摘要', 'Trial digest')} {result.evidence.digest} ·{' '}
            {result.evidence.groups.length} {t('组', 'groups')}
          </p>
          {result.peer && (
            <div>
              <label>
                {t('分析指标', 'Metric to inspect')}{' '}
                <select
                  className={inputClass}
                  value={target}
                  onChange={(e) => select(e.target.value)}
                >
                  <option value="indicator">{label(result.m.metric)}</option>
                  <option value="comparison">{label(result.peer)}</option>
                </select>
              </label>
              <p>
                {t(
                  '选主指标输入「最大差异」，按主指标减对照指标的绝对值排序，保留正负号。',
                  'Select the first metric and ask “gap” for the largest absolute difference, signed first minus second.',
                )}
              </p>
            </div>
          )}
          <label>
            {t('问数（最高、最低、合计、异常）', 'Ask (max, min, total, outliers)')}{' '}
            <input className={inputClass} value={question} onChange={(e) => ask(e.target.value)} />
          </label>
          <div data-testid="answer">
            {answer ? (
              <>
                {'mad' in answer && (
                  <p>
                    {t(
                      '偏离中位数超过三倍绝对偏差中位数',
                      'Distance from median exceeds three median absolute deviations',
                    )}{' '}
                    · {answer.middle} ± 3 × {answer.mad}
                  </p>
                )}
                {!answer.rows.length
                  ? t('未见异常', 'No outliers')
                  : answer.rows.slice(0, 20).map((r, i) => (
                      <p key={i}>
                        {r.label} · {r.value}
                      </p>
                    ))}
                {answer.rows.length > 20 && t('仅列前 20 项', 'First 20 shown')}
              </>
            ) : (
              t(
                '证据不足或不支持该问题。异常分析至少需要五组有效值及非零离散度。',
                'Insufficient evidence or unsupported question. Outliers need five groups and non-zero dispersion.',
              )
            )}
          </div>
          <button type="button" className={buttonClass} onClick={() => create(result.doc)}>
            {t('确认使用草稿', 'Use this draft')}
          </button>
          <button type="button" className={buttonClass} onClick={() => show(undefined)}>
            {t('放弃建议', 'Discard suggestion')}
          </button>
        </section>
      )}
    </fieldset>
  );
}

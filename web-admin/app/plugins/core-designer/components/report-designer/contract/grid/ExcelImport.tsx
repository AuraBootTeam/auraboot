import { useRef, useState } from 'react';
import type { CellGridReport } from '../report';
import { mapWorkbook, type Binding } from './mapWorkbook';
import { attach, suggest } from './workbookProof';
import { GridError } from './coordinates';
import { buttonClass as button, useLabel } from './GridSetup';
import type { importWorkbook } from './excel';

export function ExcelImport({
  doc,
  apply,
  disabled,
}: {
  doc: CellGridReport;
  apply: (make: () => CellGridReport) => boolean;
  disabled: boolean;
}) {
  const t = useLabel();
  const [review, set] = useState<{
    base: CellGridReport;
    plan: ReturnType<typeof suggest>;
    result: Awaited<ReturnType<typeof importWorkbook>>;
  }>();
  const [error, warn] = useState(''),
    [busy, wait] = useState(false);
  const [bindings, bind] = useState<Binding[]>([]);
  const [period, range] = useState('');
  const [acceptStatic, confirmStatic] = useState(false);
  const [locked, lock] = useState<string[]>([]);
  const plan = review?.base === doc ? review.plan : undefined;
  const unbound =
    plan?.required.filter((r) => !bindings.some((b) => b.tab === r.tab && b.ref === r.ref)) ?? [];
  const dataset = doc.datasets.find((d) => d.id === doc.layout.dataset)!;
  const metrics = dataset.fields.filter((f) => f.type === 'integer' || f.type === 'decimal');
  const dates = dataset.fields.filter((f) => f.type === 'date');
  const generation = useRef(0);
  const result = review?.base === doc ? review.result : undefined;
  async function load(file: File) {
    const version = ++generation.current;
    wait(true);
    warn('');
    set(undefined);
    bind([]);
    confirmStatic(false);
    range('');
    try {
      const { importWorkbook } = await import('./excel');
      const parsed = await importWorkbook(file, doc);
      if (version === generation.current) {
        const plan = suggest(parsed);
        set({ base: doc, result: parsed, plan });
        lock(plan.locked);
        if (plan.reuse) bind(plan.bindings);
      }
    } catch (e) {
      if (version === generation.current) {
        const reason = e instanceof GridError ? e.code : 'PACKAGE';
        warn(
          (reason === 'FORMULA'
            ? t('无法转换公式，请检查', 'Unsupported formula at')
            : reason === 'CYCLE'
              ? t('检测到循环引用', 'Circular reference')
              : reason === 'LIMIT'
                ? t('文件或工作表超出导入限制', 'Workbook exceeds import limits')
                : t(
                    '无法导入。请选择无宏、无外链、无隐藏表的 XLSX 文件。',
                    'Choose an XLSX without macros, links or hidden sheets.',
                  )) +
            ' ' +
            (e instanceof GridError ? e.token : ''),
        );
      }
    } finally {
      if (version === generation.current) wait(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 py-2 text-xs text-slate-600">
      <label className={button + ' cursor-pointer'}>
        {busy ? t('正在解析…', 'Reading…') : t('导入 Excel 模板', 'Import Excel template')}
        <input
          className="sr-only"
          aria-label={t('Excel 工作簿文件', 'Excel workbook file')}
          accept=".xlsx"
          type="file"
          disabled={busy || disabled}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void load(f);
          }}
        />
      </label>
      {error && (
        <span role="alert" className="text-red-700">
          {error}
        </span>
      )}
      {result && plan ? (
        <div data-testid="excel-review" className="flex flex-wrap items-center gap-2">
          <b>
            {result.sheets} {t('张表', 'sheets')} · {result.cells} {t('格', 'cells')} ·{' '}
            {result.formulas} {t('个公式', 'formulas')} · {result.conditions}{' '}
            {t('条条件', 'conditions')}
          </b>
          <span>
            {t(
              '替换当前画布及样式，保留数据集，可撤销。',
              'Replace sheets and styles, retain datasets. Undo is available.',
            )}
          </span>
          <ul className="w-full text-sm" data-testid="import-sheets">
            {result.sheetsInfo.map((s) => (
              <li key={s.name}>
                {s.name} · {t('公式', 'Formulas')} {s.formulas} · {t('合并', 'Merges')} {s.merges} ·{' '}
                {t('手动分页', 'Page breaks')} {s.breaks} · {t('重复表头', 'Header rows')}{' '}
                {s.headers ?? 0}
              </li>
            ))}
          </ul>
          <div className="w-full space-y-2 rounded border p-2" data-testid="import-bindings">
            <strong>{t('绑定模板中的数值单元格', 'Bind numeric cells')}</strong>
            <div className="flex flex-wrap items-center gap-2" data-testid="mapping-plan">
              <span>
                {plan.reuse
                  ? t('同结构模板，已复用映射', 'Reused matching template')
                  : t('按相邻标题推荐', 'Matched nearby captions')}{' '}
                · {plan.bindings.length}
              </span>
              {!!plan.bindings.length && (
                <button className={button} type="button" onClick={() => bind(plan.bindings)}>
                  {t('采用推荐映射', 'Apply suggested mappings')}
                </button>
              )}
              <span>
                {t(
                  '每个映射均汇总筛选后的全部记录。分组明细请先核对范围。',
                  'Each mapping sums all filtered rows. Check the scope for grouped detail.',
                )}
              </span>
            </div>
            {plan.issues.map(({ at, reason }) => (
              <div className="text-amber-800" key={at}>
                {at} ·{' '}
                {
                  {
                    missing: t('原字段已删除', 'Field removed'),
                    type: t('字段类型变化或非数值', 'Changed or nonnumeric type'),
                    duplicate: t('字段重名或多个匹配', 'Ambiguous field'),
                    limit: t('映射超过上限', 'Mapping limit'),
                  }[reason]
                }{' '}
                · {t('请手动确认', 'Review manually')}
              </div>
            ))}
            {unbound.length > 0 && (
              <label className="block text-red-700">
                <input
                  type="checkbox"
                  checked={acceptStatic}
                  onChange={(e) => confirmStatic(e.target.checked)}
                />
                {t(
                  '原映射缺失，请重新绑定或确认改用固定值',
                  'Missing mappings. Rebind or accept static values',
                )}{' '}
                · {unbound.map((b) => plan.proof.sheets[b.tab].name + '!' + b.ref).join(', ')}
              </label>
            )}
            <details>
              <summary>
                {t('锁定关键原值，发布时重新验算', 'Lock original values for publication')} ·{' '}
                {locked.length}
              </summary>
              <p>
                {t(
                  '仅适用于无必填输入的报表。公式需要 Excel 已保存计算结果。',
                  'Requires no mandatory inputs. Formulas need a cached Excel result.',
                )}
              </p>
              <div className="max-h-36 overflow-auto">
                {plan.proof.sheets.map((s) =>
                  s.checks
                    .filter((c) => c.original !== undefined)
                    .map((c) => (
                      <label key={c.id} className="block">
                        <input
                          type="checkbox"
                          checked={locked.includes(c.id)}
                          disabled={!!period || doc.parameters.some((p) => p.required)}
                          onChange={(e) =>
                            lock(
                              e.target.checked
                                ? [...locked, c.id]
                                : locked.filter((id) => id !== c.id),
                            )
                          }
                        />{' '}
                        {s.name}!{c.ref} · {c.original}
                      </label>
                    )),
                )}
              </div>
            </details>
            {bindings.map((b, i) => {
              const change = (patch: Partial<Binding>) =>
                bind(bindings.map((item, n) => (i === n ? { ...item, ...patch } : item)));
              return (
                <div key={i} className="flex flex-wrap gap-2">
                  <select
                    aria-label={t('目标表', 'Target sheet')}
                    value={b.tab}
                    onChange={(e) => change({ tab: Number(e.target.value) })}
                  >
                    {result.sheetsInfo.map((s, n) => (
                      <option key={n} value={n}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <input
                    className="w-20 border"
                    aria-label={t('目标格', 'Target cell')}
                    placeholder="B2"
                    maxLength={8}
                    value={b.ref}
                    onChange={(e) => change({ ref: e.target.value.toUpperCase() })}
                  />
                  <select
                    aria-label={t('汇总数值', 'Sum field')}
                    value={b.field}
                    onChange={(e) => change({ field: e.target.value })}
                  >
                    {metrics.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.label}
                        {metrics.filter((m) => m.label === f.label).length > 1 ? ' · ' + f.id : ''}
                      </option>
                    ))}
                  </select>
                  <button type="button" onClick={() => bind(bindings.filter((_, n) => n !== i))}>
                    {t('移除映射', 'Remove mapping')}
                  </button>
                </div>
              );
            })}
            {!!metrics.length && (
              <button
                className={button}
                type="button"
                disabled={bindings.length >= 128}
                onClick={() => bind([...bindings, { tab: 0, ref: '', field: metrics[0].id }])}
              >
                {t('添加映射', 'Add mapping')}
              </button>
            )}
            {!!dates.length && (
              <label>
                {t('业务期间', 'Business period')}
                <select
                  disabled={locked.length > 0}
                  value={period}
                  onChange={(e) => range(e.target.value)}
                >
                  <option value="">{t('保留现有筛选', 'Keep current filters')}</option>
                  {dates.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {!!result.warnings.length && (
            <span className="text-amber-700">
              {t('未还原的对象或规则', 'Skipped objects or rules')} {result.warnings.join(' / ')}
            </span>
          )}
          <button
            disabled={disabled || (unbound.length > 0 && !acceptStatic)}
            className={button}
            type="button"
            onClick={() => {
              try {
                const next = mapWorkbook(result.next, bindings, period);
                warn('');
                if (apply(() => attach(next, plan.proof, bindings, locked))) set(undefined);
              } catch (e) {
                warn(
                  t(
                    '映射失败，请使用未重复的数值格，检查期间字段',
                    'Check numeric cells, duplicates and date field',
                  ) +
                    ' ' +
                    (e instanceof GridError ? e.token : ''),
                );
              }
            }}
          >
            {t('应用工作簿', 'Apply workbook')}
          </button>
          <button
            className={button}
            type="button"
            onClick={() => {
              warn('');
              set(undefined);
            }}
          >
            {t('取消导入', 'Cancel import')}
          </button>
        </div>
      ) : (
        <span>
          {t(
            "支持 .xlsx · 8 MB / 16 张表 · 引用示例 =SUM('明细'!B2:B8)",
            "XLSX · 8 MB / 16 sheets · =SUM('Sales'!B2:B8)",
          )}
        </span>
      )}
    </div>
  );
}

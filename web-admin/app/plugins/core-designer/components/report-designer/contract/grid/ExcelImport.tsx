import { useRef, useState } from 'react';
import type { CellGridReport } from '../report';
import { mapWorkbook, type Binding } from './mapWorkbook';
import { planImport, seal } from './archive';
import { attach } from './workbookProof';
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
    imported: Awaited<ReturnType<typeof planImport>>;
    result: Awaited<ReturnType<typeof importWorkbook>>;
  }>();
  const [error, warn] = useState(''),
    [busy, wait] = useState(false);
  const [bindings, bind] = useState<Binding[]>([]);
  const [period, range] = useState('');
  const [locked, lock] = useState<string[]>([]);
  const plan = review?.base === doc ? review.imported.plan : undefined;
  const unbound =
    (plan
      ? [
          ...plan.required,
          ...plan.bindings.filter(
            (b) => !plan.required.some((r) => b.ref === r.ref && b.tab === r.tab),
          ),
        ]
      : []
    ).filter((r) => !bindings.some((b) => b.tab === r.tab && b.ref === r.ref)) ?? [];
  const requiredLocks =
    plan?.proof.sheets.flatMap((s, tab) =>
      s.checks
        .filter((c) => bindings.some((b) => b.tab === tab && b.ref === c.ref))
        .map((c) => c.id),
    ) ?? [];
  const effectiveLocks = [...new Set([...locked, ...requiredLocks])];
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const latest = useRef(doc);
  latest.current = doc;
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
    range('');
    try {
      const { importWorkbook } = await import('./excel');
      const parsed = await importWorkbook(file, doc);
      const imported = await planImport(parsed, file);
      if (version === generation.current) {
        const { plan } = imported;
        set({ base: doc, result: parsed, imported });
        setInputs(
          Object.fromEntries(
            (plan.reuse ? (doc.workbookProof?.inputs ?? []) : []).map((p) => [p.id, p.value]),
          ),
        );
        lock(plan.locked);
        if (plan.reuse || imported.shared) bind(plan.bindings);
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
      {busy && review && (
        <div
          role="status"
          className="fixed inset-0 z-[100] grid place-items-center bg-slate-950/10"
        >
          <span className="rounded bg-white p-4 shadow">
            {t('正在核验并封存原件，请稍候…', 'Checking and archiving original workbook…')}
          </span>
        </div>
      )}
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
                {review?.imported.shared
                  ? t('已复用其他报表的映射', 'Reused mappings from another report')
                  : plan.reuse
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
                  '按分组键汇总，未列出分组键的映射汇总全部筛选结果。',
                  'Grouped sums use the listed keys. Other mappings sum all filtered rows.',
                )}
              </span>
            </div>
            {plan.issues.map(({ at, reason }) => (
              <div className="text-amber-800" key={at}>
                {at} ·{' '}
                {
                  {
                    group: t('分组键缺失或不唯一', 'Incomplete or ambiguous group'),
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
              <p className="block text-amber-800">
                {t('请补齐原件中的指标映射', 'Bind all recognized metrics before applying')}·{' '}
                {unbound.map((b) => plan.proof.sheets[b.tab].name + '!' + b.ref).join(', ')}
              </p>
            )}
            <details>
              <summary>
                {t('锁定关键原值，发布时重新验算', 'Lock original values for publication')} ·{' '}
                {effectiveLocks.length}
              </summary>
              <p>
                {t(
                  '映射格自动锁定。发布时按固定参数验算，并从原件独立计算数值公式。',
                  'Mapped values are locked. Release rechecks frozen inputs and independently evaluates numeric formulas.',
                )}
              </p>
              {effectiveLocks.length > 0 &&
                [
                  ...doc.parameters,
                  ...(period
                    ? [{ id: 'period', label: t('业务期间', 'Business period'), kind: 'dateRange' }]
                    : []),
                ].map((p) => {
                  const value = JSON.parse(inputs[p.id] ?? 'null');
                  const update = (v: unknown) =>
                    setInputs({ ...inputs, [p.id]: JSON.stringify(v) });
                  return (
                    <div
                      key={p.id}
                      className="flex items-center gap-2 py-1"
                      data-testid="locked-input"
                    >
                      {p.label}
                      {p.kind === 'dateRange' ? (
                        (['start', 'end'] as const).map((k) => (
                          <label key={k}>
                            {k === 'start' ? t('开始', 'Start') : t('结束', 'End')}
                            <input
                              type="date"
                              value={value?.[k] ?? ''}
                              onChange={(e) => update({ ...value, [k]: e.target.value })}
                            />
                          </label>
                        ))
                      ) : (
                        <input
                          className="border"
                          aria-label={p.label}
                          type={p.kind === 'date' ? 'date' : 'text'}
                          value={value ?? ''}
                          onChange={(e) => update(e.target.value)}
                        />
                      )}
                    </div>
                  );
                })}
              <div className="max-h-36 overflow-auto">
                {plan.proof.sheets.map((s) =>
                  s.checks
                    .filter((c) => c.original !== undefined)
                    .map((c) => (
                      <label key={c.id} className="block">
                        <input
                          type="checkbox"
                          checked={effectiveLocks.includes(c.id)}
                          disabled={busy || requiredLocks.includes(c.id)}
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
                bind(
                  bindings.map((item, n) => {
                    if (i !== n) return item;
                    const next = { ...item, ...patch };
                    next.groupMatch = plan.byTarget.get(next.tab + '!' + next.ref);
                    return next;
                  }),
                );
              return (
                <div key={i} className="flex flex-wrap gap-2">
                  {b.groupMatch?.map((g) => (
                    <span key={g.field} className="rounded bg-blue-50 px-2 py-1">
                      {dataset.fields.find((f) => f.id === g.field)?.label} = {g.value}
                    </span>
                  ))}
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
                <select disabled={busy} value={period} onChange={(e) => range(e.target.value)}>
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
            disabled={busy || disabled || unbound.length > 0}
            className={button}
            type="button"
            onClick={async () => {
              if (!review) return;
              const version = ++generation.current;
              wait(true);
              try {
                const next = attach(
                  mapWorkbook(result.next, bindings, period),
                  plan.proof,
                  bindings,
                  effectiveLocks,
                );
                warn('');
                if (effectiveLocks.length) {
                  next.workbookProof!.inputs = [];
                  for (const p of next.parameters) {
                    const value = JSON.parse(inputs[p.id] ?? 'null');
                    if (!value && !p.required) continue;
                    if (
                      !value ||
                      (p.kind === 'dateRange' &&
                        (!value.start || !value.end || value.start > value.end))
                    ) {
                      warn(
                        t('请填写有效的锁定参数', 'Enter valid frozen inputs') + ' · ' + p.label,
                      );
                      return;
                    }
                    next.workbookProof!.inputs.push({ id: p.id, value: JSON.stringify(value) });
                  }
                }
                next.workbookProof = await seal(review.imported, next.workbookProof!);
                if (latest.current === doc && version === generation.current && apply(() => next))
                  set(undefined);
              } catch (e) {
                if (!(e instanceof GridError)) {
                  warn(
                    t(
                      '原件核对失败，请检查合并区域、行列尺寸、数字和公式是否支持验算',
                      'Check the original merges, dimensions, numbers and supported numeric formulas.',
                    ),
                  );
                  return;
                }
                warn(
                  t(
                    '映射失败，请使用未重复的数值格，检查期间字段',
                    'Check numeric cells, duplicates and date field',
                  ) +
                    ' ' +
                    (e instanceof GridError ? e.token : ''),
                );
              } finally {
                wait(false);
              }
            }}
          >
            {t('应用工作簿', 'Apply workbook')}
          </button>
          <button
            className={button}
            type="button"
            onClick={() => {
              generation.current++;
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

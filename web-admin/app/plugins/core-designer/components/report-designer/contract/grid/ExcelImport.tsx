import { useRef, useState } from 'react';
import type { CellGridReport } from '../report';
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
    result: Awaited<ReturnType<typeof importWorkbook>>;
  }>();
  const [error, warn] = useState(''),
    [busy, wait] = useState(false);
  const generation = useRef(0);
  const result = review?.base === doc ? review.result : undefined;
  async function load(file: File) {
    const version = ++generation.current;
    wait(true);
    warn('');
    set(undefined);
    try {
      const { importWorkbook } = await import('./excel');
      const parsed = await importWorkbook(file, doc);
      if (version === generation.current) set({ base: doc, result: parsed });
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
      {result ? (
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
          {!!result.warnings.length && (
            <span className="text-amber-700">
              {t('未还原的对象或规则', 'Skipped objects or rules')} {result.warnings.join(' / ')}
            </span>
          )}
          <button
            disabled={disabled}
            className={button}
            type="button"
            onClick={() => {
              if (apply(() => result.next)) set(undefined);
            }}
          >
            {t('应用工作簿', 'Apply workbook')}
          </button>
          <button className={button} type="button" onClick={() => set(undefined)}>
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

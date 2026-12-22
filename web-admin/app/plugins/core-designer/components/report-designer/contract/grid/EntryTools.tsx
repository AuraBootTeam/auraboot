import { useState } from 'react';
import { buttonClass as btn, useLabel } from './GridSetup';
import {
  entryLabel,
  entryIssues,
  downloadTemplate,
  stageWorkbook,
  EntryImportError,
  type Form,
  type Rows,
} from './entry';

export function EntryTools({
  form,
  rows,
  persisted,
  apply,
  locate,
}: {
  form: Form;
  rows: Rows;
  persisted: boolean;
  apply: (next: Rows) => void;
  locate: (ti: number, i: number, j: number) => void;
}) {
  const t = useLabel();
  const [checking, check] = useState(false);
  const [proposal, stage] = useState<{
    original: Rows;
    data: Awaited<ReturnType<typeof stageWorkbook>>;
  }>();
  const [failure, fail] = useState('');
  const [busy, wait] = useState(false);
  const current = proposal?.original === rows ? proposal.data : undefined;
  const issues = checking || current ? entryIssues(form, current?.next ?? rows) : [];
  const reasons = {
    rowKey: t('行标识重复或无效，请删除后重建', 'Invalid or duplicate row key. Recreate the row.'),
    empty: t('请添加明细', 'Add a row'),
    required: t('请填写', 'Required'),
    type: t('格式错误', 'Invalid format'),
    duplicate: t('值重复', 'Duplicate'),
    range: t('超出上下限', 'Out of range'),
    choice: t('不在候选项中', 'Invalid choice'),
    size: t('同行联动需要相同行数', 'Linked areas must have equal row counts'),
    formula: t('除数不能为零', 'Division by zero'),
  };
  async function load(file: File) {
    wait(true);
    fail('');
    stage(undefined);
    try {
      stage({ original: rows, data: await stageWorkbook(file, form, rows, persisted) });
    } catch (error) {
      const where =
        error instanceof EntryImportError
          ? [error.sheet + '!' + error.cell, error.expected].filter(Boolean).join(' · ')
          : '';
      fail(
        [
          where,
          t(
            '未导入任何区域。请使用原模板，核对工作表、表头和行数，仅填写值。',
            'Nothing imported. Check sheets, headers and row limits. Use values only.',
          ),
        ].join(' '),
      );
    } finally {
      wait(false);
    }
  }
  return (
    <section
      className="min-w-0 space-y-2 rounded-lg border bg-slate-50 p-3 text-sm"
      data-testid="entry-tools"
    >
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={btn}
          onClick={() =>
            void downloadTemplate(form).catch(() => fail(t('模板下载失败', 'Template unavailable')))
          }
        >
          {t('下载填报模板', 'Download entry template')}
        </button>
        <label className="max-w-full">
          {t('整本导入', 'Import workbook')}{' '}
          <input
            data-testid="entry-workbook"
            className="max-w-full text-xs"
            type="file"
            accept=".xlsx"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void load(file);
            }}
          />
        </label>
        <button type="button" className={btn} onClick={() => check(true)}>
          {t('检查全部区域', 'Check all areas')}
        </button>
      </div>
      <p className="text-xs text-slate-600">
        {t(
          '每区一张工作表。明细追加，单行区覆盖，联动和公式列自动重算。全表最多 300 行。',
          'One sheet per area. Append details, replace single rows and recompute derived columns. 300 rows total.',
        )}
      </p>
      {proposal && !current && (
        <p role="status">
          {t('草稿已更改，请重新导入。', 'Draft changed. Import the file again.')}
        </p>
      )}
      {busy && <p role="status">{t('正在核对模板…', 'Checking template…')}</p>}
      {failure && (
        <p role="alert" className="text-red-700">
          {failure}
        </p>
      )}
      {current && (
        <div
          className="space-y-2 rounded border border-blue-200 bg-white p-3"
          data-testid="entry-staged"
        >
          <strong>{t('导入预览 · 尚未修改草稿', 'Import preview · Draft unchanged')}</strong>
          {current.changes.map((s, ti) => {
            const area = form.config.tables[ti];
            const samples = current.next[area.dataset].slice(s.start, s.start + 3);
            return (
              <section key={s.sheet} className="space-y-1">
                <p className="font-medium">
                  {s.sheet} · {s.replace ? t('替换', 'Replace') : t('追加', 'Append')} {s.count}
                  {s.count > 3 && t(' · 预览前 3 行', ' · First 3 rows')}
                </p>
                <div className="overflow-x-auto rounded border">
                  <table className="w-full text-left text-xs whitespace-nowrap">
                    <thead className="bg-slate-50">
                      <tr>
                        {area.columns.map((c) => (
                          <th className="px-2 py-1" key={c.field}>
                            {form.fields[area.dataset][c.field].label}
                            {(c.region || c.formula || c.field === area.link?.detail) && (
                              <span className="text-blue-700">{t(' · 自动', ' · Auto')}</span>
                            )}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {samples.map((row, i) => (
                        <tr key={row.key} className="border-t">
                          {area.columns.map((c, j) => {
                            const bad = issues.some(
                              (x) => x.ti === ti && x.i === s.start + i && x.j === j,
                            );
                            const value = entryLabel(
                              row.values[c.field],
                              form.fields[area.dataset][c.field],
                              t,
                            );
                            return (
                              <td
                                key={c.field}
                                title={value}
                                className={
                                  'max-w-48 truncate px-2 py-1 ' +
                                  (bad ? 'bg-red-50 text-red-800' : '')
                                }
                              >
                                {value || '—'}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            );
          })}
          <button
            type="button"
            className={btn}
            onClick={() => {
              apply(current.next);
              stage(undefined);
              check(true);
            }}
          >
            {issues.length ? t('载入并纠错', 'Load for correction') : t('确认导入', 'Apply import')}
          </button>
          <button type="button" className={btn} onClick={() => stage(undefined)}>
            {t('放弃导入', 'Discard import')}
          </button>
        </div>
      )}
      {(checking || current) && (
        <div data-testid="entry-issues" className="max-h-44 overflow-y-auto">
          <p role="status">
            {t('本地检查', 'Local checks')} · {issues.length}
          </p>
          {issues.slice(0, 100).map(({ ti, i, j, reason }) => {
            const table = form.config.tables[ti],
              column = table.columns[j];
            return (
              <button
                key={[ti, i, j].join('-')}
                type="button"
                disabled={!!current}
                className="block text-left text-red-700 enabled:underline"
                onClick={() => locate(ti, i, j)}
              >
                {table.title} ·{' '}
                {reason !== 'empty' && (
                  <>
                    {t('行', 'Row')} {i + 1} ·{' '}
                  </>
                )}
                {column && (
                  <>
                    {t('列', 'Column')} {j + 1} · {form.fields[table.dataset][column.field].label}{' '}
                    ·{' '}
                  </>
                )}
                {reasons[reason]}
              </button>
            );
          })}
          {issues.length > 100 && <p>{t('仅显示前 100 项', 'First 100 shown')}</p>}
        </div>
      )}
    </section>
  );
}

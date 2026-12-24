import { Input } from '~/ui/ui/input';
import { useState } from 'react';
import { buttonClass as btn, useLabel } from './GridSetup';
import {
  entryLabel,
  fieldLabel,
  correctImport,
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
  const [limit, more] = useState(100);
  const [editing, choose] = useState<number>();
  const [replacement, setReplacement] = useState('');
  const active = editing == null ? undefined : issues[editing];
  function editable(issue: (typeof issues)[number]) {
    if (!current) return false;
    const { ti, i, j } = issue,
      area = form.config.tables[ti],
      c = area.columns[j],
      part = current.changes[ti];
    return (
      !!c &&
      !c.region &&
      !c.formula &&
      area.link?.detail !== c.field &&
      i >= part.start &&
      i < part.start + part.count
    );
  }
  function editor() {
    if (!current || !active || !editable(active)) return null;
    const { ti, i, j } = active,
      area = form.config.tables[ti],
      field = area.columns[j].field,
      meta = form.fields[area.dataset][field],
      list = current.next[area.dataset];
    const raw = list[i].values[field],
      options =
        area.columns[j].choices ?? (meta.type === 'boolean' ? ['true', 'false'] : undefined);
    const count = issues.filter(
      (x) =>
        editable(x) &&
        x.ti === ti &&
        x.j === j &&
        x.reason === active.reason &&
        list[x.i].values[field] === raw,
    ).length;
    const fix = (all: boolean) => {
      stage({ original: rows, data: correctImport(form, current, active, replacement, all) });
      choose(undefined);
    };
    const label = t('更正为', 'Replace with');
    return (
      <div
        data-testid="entry-correction"
        className="space-y-2 rounded border border-amber-300 bg-white p-3"
      >
        <p className="break-all">
          {area.title} · {t('行', 'Row')} {i + 1} · {fieldLabel(meta, t)} ·{' '}
          {String(raw ?? '') || t('空值', 'Blank')}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <label>
            {label}{' '}
            {options ? (
              <select
                className={btn}
                aria-label={label}
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
              >
                <option value="">{t('请选择', 'Choose')}</option>
                {options.map((code) => (
                  <option key={code} value={code}>
                    {entryLabel(code, meta, t)}
                  </option>
                ))}
              </select>
            ) : (
              <Input
                aria-label={label}
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
              />
            )}
          </label>
          <button
            type="button"
            className={btn}
            disabled={!replacement.trim()}
            onClick={() => fix(false)}
          >
            {t('更正此格', 'Correct cell')}
          </button>
          {count > 1 && (
            <button
              type="button"
              className={btn}
              disabled={!replacement.trim()}
              onClick={() => fix(true)}
            >
              {t('更正本列相同错误', 'Correct matching errors in column')} ({count})
            </button>
          )}
          <button type="button" className={btn} onClick={() => choose(undefined)}>
            {t('取消', 'Cancel')}
          </button>
        </div>
      </div>
    );
  }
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
    choose(undefined);
    more(100);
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
            void downloadTemplate(form, t).catch(() =>
              fail(t('模板下载失败', 'Template unavailable')),
            )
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
                            {fieldLabel(form.fields[area.dataset][c.field], t)}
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
      {editor()}
      {(checking || current) && (
        <div data-testid="entry-issues" className="max-h-44 overflow-y-auto">
          <p role="status">
            {t('本地检查', 'Local checks')} · {issues.length}
          </p>
          {issues.slice(0, limit).map((issue, index) => {
            const { ti, i, j, reason } = issue;
            const table = form.config.tables[ti],
              column = table.columns[j];
            return (
              <button
                key={[ti, i, j].join('-')}
                type="button"
                disabled={!!current && !editable(issue)}
                className="block text-left text-red-700 enabled:underline"
                onClick={() => {
                  if (!current) locate(ti, i, j);
                  else {
                    setReplacement('');
                    choose(index);
                  }
                }}
              >
                {table.title} ·{' '}
                {reason !== 'empty' && (
                  <>
                    {t('行', 'Row')} {i + 1} ·{' '}
                  </>
                )}
                {column && (
                  <>
                    {t('列', 'Column')} {j + 1} ·{' '}
                    {fieldLabel(form.fields[table.dataset][column.field], t)} ·{' '}
                  </>
                )}
                {reasons[reason]}
              </button>
            );
          })}
          {issues.length > limit && (
            <button className={btn} type="button" onClick={() => more(limit + 100)}>
              {t('查看更多', 'Show more')}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

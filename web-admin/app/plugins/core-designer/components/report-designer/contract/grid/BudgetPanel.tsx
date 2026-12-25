import { useState } from 'react';
import { useLabel, buttonClass as btn, inputClass as input } from './GridSetup';
import type { Form } from './entry';
export type Dispatch = { employees: string[]; due: string; dataset: string; field: string };
export type Budget = Omit<Dispatch, 'employees'> & {
  assigned: boolean;
  version: number;
  sealed: boolean;
  reminders: number;
  tasks: { name: string; departments: string[]; state: string; amount?: string }[];
  totals: { departments: string[]; posted: number; expected: number; amount: string }[];
};
export function BudgetPanel({
  budget,
  form,
  review,
  disabled,
  send,
  labels,
}: {
  budget?: Budget;
  form: Form;
  review: boolean;
  disabled: boolean;
  send: (action: string, id?: string, dispatch?: Dispatch) => void;
  labels: Record<string, string>;
}) {
  const t = useLabel();
  const [codes, setCodes] = useState(''),
    [due, setDue] = useState(''),
    [index, choose] = useState(0);
  const fields = Object.entries(form.fields).flatMap(([dataset, columns]) =>
    Object.entries(columns)
      .filter(([, f]) => ['integer', 'decimal'].includes(f.type))
      .map(([field, f]) => ({ dataset, field, label: f.label })),
  );
  const metric = fields[index];
  const employees = codes.split(/[，,\s]+/).filter(Boolean);
  if (!budget && !review) return null;
  if (!budget && !form.config.review)
    return <p>{t('组织下发需要启用复核。', 'Enable review for organization assignments.')}</p>;
  const total = budget?.totals[0];
  return (
    <fieldset
      data-testid="annual-budget"
      disabled={disabled}
      className="space-y-2 rounded-lg border bg-slate-50 p-3 text-sm"
    >
      <legend className="font-semibold">{t('组织填报', 'Organization entry')}</legend>
      {!budget ? (
        <div className="flex flex-wrap items-end gap-2">
          <label>
            {t('填报人工号（逗号分隔）', 'Employee codes (comma-separated)')}
            <input className={input} value={codes} onChange={(e) => setCodes(e.target.value)} />
          </label>
          <label>
            {t('截止日期', 'Due date')}
            <input
              type="date"
              className={input}
              value={due}
              onChange={(e) => setDue(e.target.value)}
            />
          </label>
          <label>
            {t('汇总字段', 'Sum field')}
            <select
              className={input}
              value={index}
              onChange={(e) => choose(Number(e.target.value))}
            >
              {fields.map((f, i) => (
                <option key={i} value={i}>
                  {form.config.tables.find((table) => table.dataset === f.dataset)?.title} ·{' '}
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className={btn}
            disabled={!metric || !employees.length || !due}
            onClick={() =>
              send('DISPATCH', undefined, {
                employees,
                due,
                dataset: metric.dataset,
                field: metric.field,
              })
            }
          >
            {labels.DISPATCH}
          </button>
        </div>
      ) : (
        <>
          <p>
            {form.fields[budget.dataset][budget.field].label} · {t('截止', 'Due')} {budget.due} ·{' '}
            {t('催报次数', 'Reminders')} {budget.reminders} · v{budget.version}{' '}
            {budget.sealed && t('已封存', 'Sealed')}
          </p>
          {review && total && (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr>
                      <th>{t('部门', 'Department')}</th>
                      <th>{t('已入账 / 应报', 'Posted / Assigned')}</th>
                      <th>{t('合计', 'Sum')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {budget.totals.map((r, i) => (
                      <tr key={i}>
                        <th>{r.departments.join(' / ') || t('全部部门', 'All departments')}</th>
                        <td>
                          {r.posted} / {r.expected}
                        </td>
                        <td>{r.amount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {budget.tasks.map((r, i) => (
                <p key={i}>
                  {r.departments.join(' / ')} · {r.name} · {labels[r.state]} {r.amount}
                </p>
              ))}
              {!budget.sealed && (
                <button
                  className={btn}
                  type="button"
                  onClick={() => send(total.expected === total.posted ? 'SEAL' : 'REMIND')}
                >
                  {total.expected === total.posted ? labels.SEAL : labels.REMIND}
                </button>
              )}
            </>
          )}
        </>
      )}
    </fieldset>
  );
}

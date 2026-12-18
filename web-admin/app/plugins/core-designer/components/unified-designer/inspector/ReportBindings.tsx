import { loadModelFieldsByModelCodes } from '../persistence/modelFieldsRepository';
import { useEffect, useState } from 'react';
import type { Contract } from '../../report-designer/contract/embed';
import { request } from '../../report-designer/services/reportDesignerService';
import type { ModelFieldDefinition } from '../types';

type Item = { pid: string; title: string; revision: number };
type Bindings = Record<string, string>;
const control = 'w-full min-w-0 rounded-md border border-slate-300 bg-white p-2 text-sm';
function useLibrary<T>(url: string, attempt: number) {
  const [result, set] = useState<{ url: string; attempt: number; data: T | null }>();
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const complete = (data: T | null) => {
      if (!controller.signal.aborted) set({ url, attempt, data });
    };
    request<T>(url, { signal: controller.signal, cache: 'no-store' }).then(complete, () =>
      complete(null),
    );
    return () => controller.abort();
  }, [url, attempt]);
  return result?.url === url && result.attempt === attempt ? result.data : undefined;
}

export function ReportBindings({
  config,
  modelFields,
  locale,
  apply,
}: {
  config?: Record<string, unknown>;
  modelFields: ModelFieldDefinition[];
  locale: string;
  apply: (value: Record<string, unknown>) => void;
}) {
  const zh = locale.startsWith('zh');
  const [query, search] = useState('');
  const [attempt, retry] = useState(0);
  const [draft, edit] = useState<{ pid: string; bindings: Bindings }>();
  const pid = draft?.pid ?? (typeof config?.reportPid === 'string' ? config.reportPid : '');
  const bindings = draft?.bindings ?? ((config?.bindings ?? {}) as Bindings);
  const catalog = useLibrary<Item[]>('/api/report-library', attempt);
  const item = catalog?.find((row) => row.pid === pid);
  const contract = useLibrary<Contract>(
    item ? '/api/report-library/embed?pid=' + encodeURIComponent(pid) : '',
    attempt,
  );
  const fields = contract?.fields ?? [];
  const choices = [
    { code: '$pid', label: zh ? '当前记录 ID' : 'Current record ID' },
    ...modelFields.map((f) => ({
      code: f.code,
      label: typeof f.label === 'string' ? f.label : f.label?.[locale] || f.label?.en || f.code,
    })),
  ];
  const valid = (key: string) => choices.some((c) => c.code === bindings[key]);
  const unsupported = (f: Contract['fields'][number]) => f.multiple || f.kind === 'dateRange';
  const ready =
    !!item && !!contract && fields.every((f) => !f.required || (!unsupported(f) && valid(f.id)));
  const error = catalog === null || contract === null || !!(catalog && pid && !item);
  return (
    <div className="space-y-3 text-sm" data-testid="report-bindings">
      <input
        type="search"
        aria-label={zh ? '搜索已发布报表' : 'Find published reports'}
        className={control}
        placeholder={zh ? '按报表名称搜索' : 'Search by title'}
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      <label className="block">
        {zh ? '已发布报表' : 'Published report'}
        <select
          className={control}
          data-testid="related-report"
          value={pid}
          onChange={(e) => edit({ pid: e.target.value, bindings: {} })}
        >
          <option value="">{zh ? '请选择报表' : 'Choose a report'}</option>
          {catalog
            ?.filter(
              (row) =>
                row.pid === pid || row.title.toLowerCase().includes(query.trim().toLowerCase()),
            )
            .map((row) => (
              <option key={row.pid} value={row.pid}>
                {row.title} · v{row.revision}
              </option>
            ))}
        </select>
      </label>
      {error ? (
        <p role="alert">
          {zh
            ? '无法读取报表，请重试或选择其他报表。'
            : 'Report unavailable. Retry or choose another report.'}{' '}
          <button type="button" className="underline" onClick={() => retry(attempt + 1)}>
            {zh ? '重试' : 'Retry'}
          </button>
        </p>
      ) : !catalog || (item && !contract) ? (
        <p role="status">{zh ? '正在读取…' : 'Loading…'}</p>
      ) : null}
      {contract && fields.length === 0 && <p>{zh ? '无需记录参数' : 'No record inputs'}</p>}
      {fields.map((f, i) => {
        const name = f.label?.trim() || (zh ? '参数 ' : 'Parameter ') + (i + 1);
        return (
          <label key={f.id} className="block">
            {name}
            {f.required ? ' *' : ''}
            {unsupported(f) ? (
              <span className="block text-amber-700">
                {zh ? '暂不支持多值或日期范围' : 'Multiple values and date ranges are unsupported'}
              </span>
            ) : (
              <select
                className={control}
                data-testid={'report-input-' + f.id}
                value={bindings[f.id] ?? ''}
                onChange={(e) => edit({ pid, bindings: { ...bindings, [f.id]: e.target.value } })}
              >
                <option value="">{zh ? '选择记录字段' : 'Choose a field'}</option>
                {choices.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
            )}
          </label>
        );
      })}
      <button
        type="button"
        disabled={!ready}
        data-testid="apply-report"
        className="w-full rounded-md bg-blue-700 p-2 text-white disabled:opacity-50"
        onClick={() => {
          if (!ready) return;
          const mapped = Object.fromEntries(
            fields.filter((f) => !unsupported(f) && valid(f.id)).map((f) => [f.id, bindings[f.id]]),
          );
          apply({ ...config, reportPid: pid, reportTitle: item.title, bindings: mapped });
          edit(undefined);
        }}
      >
        {zh ? '应用关联' : 'Apply bindings'}
      </button>
      {draft && (
        <p role="status">
          {zh ? '应用关联后，再保存页面。' : 'Apply bindings before saving the page.'}
        </p>
      )}
    </div>
  );
}

export function ModelReportBindings({
  modelCode,
  ...props
}: Omit<Parameters<typeof ReportBindings>[0], 'modelFields'> & { modelCode?: string }) {
  const [fields, set] = useState<ModelFieldDefinition[]>();
  useEffect(() => {
    let live = true;
    set(undefined);
    if (modelCode)
      loadModelFieldsByModelCodes([modelCode]).then(
        (rows) => {
          if (live) set(rows[modelCode] ?? []);
        },
        () => {
          if (live) set([]);
        },
      );
    else set([]);
    return () => {
      live = false;
    };
  }, [modelCode]);
  return fields ? <ReportBindings {...props} modelFields={fields} /> : null;
}

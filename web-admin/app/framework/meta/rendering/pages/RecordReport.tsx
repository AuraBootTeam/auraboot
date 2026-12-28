import { getLocalizedText } from '~/routes/_shared/dynamic-route-utils';
import { createContext, Suspense, useContext, useState, type ComponentType } from 'react';
import { useAuth } from '~/contexts/AuthContext';
import type { BlockConfig } from '~/framework/meta/schemas/types';

type Reader = ComponentType<{ pid: string; source: string; notify: (state: string) => void }>;
export const RecordReportContext = createContext<Reader | null>(null);

function scalar(value: unknown): string | null {
  if (
    typeof value !== 'string' &&
    !(typeof value === 'number' && Number.isFinite(value)) &&
    typeof value !== 'boolean'
  )
    return null;
  const text = String(value);
  return text.trim() && text.length <= 512 ? text : null;
}

function date(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().startsWith(value)
  );
}

export function reportInputs(
  bindings: unknown,
  pid: string | undefined,
  record: Record<string, unknown> | undefined,
) {
  if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) return null;
  const read = (field: unknown) => {
    if (field === '$pid') return pid;
    if (
      typeof field === 'string' &&
      /^[A-Za-z_][A-Za-z0-9_]*$/.test(field) &&
      record &&
      Object.hasOwn(record, field)
    )
      return record[field];
  };
  const result: Record<string, unknown> = Object.create(null);
  for (const [name, field] of Object.entries(bindings)) {
    if (Array.isArray(field)) {
      if (!field.length || field.length > 100) return null;
      const list: string[] = [];
      for (const key of field) {
        const value = read(key);
        const values = Array.isArray(value) ? value : [value];
        if (!values.length || list.length + values.length > 100) return null;
        for (const entry of values) {
          const text = scalar(entry);
          if (text === null) return null;
          list.push(text);
        }
      }
      result[name] = list;
    } else if (field && typeof field === 'object') {
      if (
        Object.keys(field).length !== 2 ||
        !Object.hasOwn(field, 'start') ||
        !Object.hasOwn(field, 'end')
      )
        return null;
      const range = field as Record<string, unknown>;
      const start = read(range.start),
        end = read(range.end);
      if (!date(start) || !date(end) || start > end) return null;
      result[name] = { start, end };
    } else {
      const text = scalar(read(field));
      if (text === null) return null;
      result[name] = text;
    }
  }
  const source = JSON.stringify(result);
  return source.length <= 32768 ? source : null;
}

function Session({
  reader: View,
  pid,
  source,
  zh,
}: {
  reader: Reader;
  pid: string;
  source: string;
  zh: boolean;
}) {
  const [state, notify] = useState('loading');
  const [attempt, retry] = useState(0);
  if (state === 'unavailable')
    return (
      <div role="alert">
        {zh ? '报表暂不可用' : 'Report unavailable'}{' '}
        <button
          type="button"
          className="text-accent underline"
          onClick={() => {
            retry(attempt + 1);
            notify('loading');
          }}
        >
          {zh ? '重试' : 'Retry'}
        </button>
      </div>
    );
  return (
    <div aria-busy={state === 'loading'}>
      {state === 'loading' && <p role="status">{zh ? '正在加载报表…' : 'Loading report…'}</p>}
      <Suspense fallback={null}>
        <View key={attempt} pid={pid} source={source} notify={notify} />
      </Suspense>
    </div>
  );
}

export function RecordReport({
  block,
  record,
  recordPid,
  locale,
}: {
  block: BlockConfig;
  record?: Record<string, unknown>;
  recordPid?: string;
  locale: string;
}) {
  const reader = useContext(RecordReportContext);
  const { user, hasPermission } = useAuth();
  if (block.permissionCode && !hasPermission(block.permissionCode)) return null;
  const zh = locale.startsWith('zh');
  const pid = block.props?.reportPid;
  const heading = block.title ? (
    <h3 className="mb-3 text-sm font-semibold">{getLocalizedText(block.title, locale)}</h3>
  ) : null;
  const source = reportInputs(block.props?.bindings, recordPid, record);
  if (!reader || typeof pid !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(pid))
    return <p role="alert">{zh ? '报表嵌入不可用' : 'Embedding unavailable'}</p>;
  if (source === null)
    return (
      <div className="my-4">
        {heading}
        <p role="status">
          {zh ? '请先补全报表所需的记录信息' : 'Complete the required record fields first'}
        </p>
      </div>
    );
  return (
    <section
      className="my-4 min-w-0 overflow-auto"
      aria-label={zh ? '关联报表' : 'Related report'}
      data-testid={'record-report-' + block.id}
    >
      {heading}
      <Session
        key={JSON.stringify([user?.tenantId, user?.pid ?? user?.id, recordPid, pid, source])}
        reader={reader}
        pid={pid}
        source={source}
        zh={zh}
      />
    </section>
  );
}

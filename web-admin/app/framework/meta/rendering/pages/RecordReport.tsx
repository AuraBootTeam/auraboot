import { createContext, Suspense, useContext, useState, type ComponentType } from 'react';
import { useAuth } from '~/contexts/AuthContext';
import type { BlockConfig } from '~/framework/meta/schemas/types';

type Reader = ComponentType<{ pid: string; source: string; notify: (state: string) => void }>;
export const RecordReportContext = createContext<Reader | null>(null);

export function reportInputs(
  bindings: unknown,
  pid: string | undefined,
  record: Record<string, unknown> | undefined,
) {
  if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) return null;
  const result: Record<string, string> = Object.create(null);
  for (const [name, field] of Object.entries(bindings)) {
    if (typeof field !== 'string' || (field !== '$pid' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(field)))
      return null;
    const value =
      field === '$pid' ? pid : record && Object.hasOwn(record, field) ? record[field] : undefined;
    if (
      typeof value !== 'string' &&
      !(typeof value === 'number' && Number.isFinite(value)) &&
      typeof value !== 'boolean'
    )
      return null;
    if (!String(value).trim()) return null;
    result[name] = String(value);
  }
  return JSON.stringify(result);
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
  const source = reportInputs(block.props?.bindings, recordPid, record);
  if (!reader || typeof pid !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(pid))
    return <p role="alert">{zh ? '报表嵌入不可用' : 'Embedding unavailable'}</p>;
  if (source === null)
    return (
      <p role="status">
        {zh ? '请先补全报表所需的记录信息' : 'Complete the required record fields first'}
      </p>
    );
  return (
    <section
      className="my-4 min-w-0 overflow-auto"
      aria-label={zh ? '关联报表' : 'Related report'}
      data-testid={'record-report-' + block.id}
    >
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

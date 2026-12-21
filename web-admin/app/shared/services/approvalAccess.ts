import { useEffect, useState } from 'react';

export type ApprovalAccess = {
  available: boolean;
  catalog?: boolean;
  execute?: boolean;
  manage?: boolean;
};

const root = '/api/approval-access';
type Command = 'inspect' | 'create' | 'deploy' | 'undeploy' | 'remove' | 'start' | 'approve';

async function call<T>(path: string, data?: unknown): Promise<T> {
  const response = await fetch(root + path, {
    cache: 'no-store',
    ...(data
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        }
      : {}),
  });
  if (!response.ok) throw Error('Approval access failed');
  const result = await response.json();
  if (![0, 200].includes(Number(result.code)) || !result.data) throw Error('Approval unavailable');
  return result.data;
}

export const approvalAccess = {
  discover: () => call<ApprovalAccess>(''),
  catalog: () => call<{ items: { processKey: string; processName: string }[] }>('/catalog'),
  current: (instance: string) =>
    call<{ taskId?: string }>('/current?instance=' + encodeURIComponent(instance)),
  template: <T = { status: string }>(command: Command, data: unknown) =>
    call<T>('/templates/' + command, data),
};

export function useApprovalAccess() {
  const [access, set] = useState<ApprovalAccess>();
  useEffect(() => {
    let active = true;
    let generation = 0;
    const refresh = () => {
      const request = ++generation;
      void approvalAccess
        .discover()
        .catch(() => ({ available: false }))
        .then((value) => {
          if (active && generation === request) set(value);
        });
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
    };
  }, []);
  return access;
}

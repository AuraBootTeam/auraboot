import { useEffect, useRef, useState } from 'react';
import { usePermissions } from '~/contexts/AuthContext';
import type { components } from '~/generated/internal-api/schema';
import { get, post } from '~/shared/services/http-client';
import { Button } from '~/ui/ui/button';
import { Textarea } from '~/ui/ui/textarea';
import { ResultHelper } from '~/utils/type';

export type Progress = Required<components['schemas']['RunProgress']>;
type Operation = 'pause' | 'instruction' | 'resume';
type Props = {
  runPid: string;
  l: (zh: string, en: string) => string;
  onProgress: (progress: Progress) => void;
};

const labels: Record<Progress['state'], [string, string]> = {
  RUNNING: ['执行中', 'Running'],
  QUEUED: ['排队中', 'Queued'],
  COMPLETED: ['已完成', 'Completed'],
  PARTIAL: ['部分完成，请先核对已有成果', 'Partially completed. Review existing results first.'],
  WAITING_USER: ['已暂停，等待补充指令', 'Paused for input'],
  WAITING_APPROVAL: ['等待审批', 'Awaiting approval'],
  BUDGET_EXCEEDED: ['已达到预算上限', 'Budget limit reached'],
  FAILED: ['执行失败', 'Failed'],
  CANCELLED: ['已取消', 'Cancelled'],
};

export function RunExecutionControls({ runPid, l, onProgress }: Props) {
  const { hasPermission } = usePermissions();
  const canManage = hasPermission('acp.runtime.manage');
  const [progress, setProgress] = useState<Progress>();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState<Operation>();
  const [notice, setNotice] = useState<'saved' | 'failed'>();
  const [unavailable, setUnavailable] = useState(false);
  const [revision, refresh] = useState(0);
  const lock = useRef(false);

  // Always read from the original run. The server follows only authorized successor links.
  useEffect(() => {
    if (busy) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const result = await get<Progress>(`/api/agent/run/${encodeURIComponent(runPid)}/progress`);
        if (closed || lock.current) return;
        const next = result.data;
        if (
          !ResultHelper.isSuccess(result) ||
          !next?.runPid ||
          !Object.hasOwn(labels, next.state)
        ) {
          setUnavailable(true);
          return;
        }
        setUnavailable(false);
        setProgress(next);
        onProgress(next);
        if (['RUNNING', 'QUEUED', 'WAITING_USER', 'WAITING_APPROVAL'].includes(next.state)) {
          timer = setTimeout(read, next.state.startsWith('WAITING_') ? 5000 : 2000);
        }
      } catch {
        if (!closed) setUnavailable(true);
      }
    }
    void read();
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [runPid, busy, revision, onProgress]);

  // Never carry unsent instructions to a different run after another client resumes.
  useEffect(() => {
    setDraft('');
    setNotice(undefined);
  }, [progress?.runPid, progress?.state]);

  async function submit(operation: Operation) {
    if (!progress || lock.current || !canManage || unavailable) return;
    lock.current = true;
    setBusy(operation);
    setNotice(undefined);
    try {
      const result = await post(
        `/api/agent/run/${encodeURIComponent(progress.runPid)}/${operation}`,
        operation === 'instruction' ? { instruction: draft.trim() } : {},
      );
      if (!ResultHelper.isSuccess(result)) {
        setNotice('failed');
      } else if (operation === 'instruction') {
        setDraft('');
        setNotice('saved');
      } else {
        // An accepted mutation is not a terminal state. Wait for authoritative progress.
        setProgress(undefined);
      }
    } catch {
      setNotice('failed');
    } finally {
      lock.current = false;
      setBusy(undefined);
      refresh((n) => n + 1);
    }
  }

  const pending = progress?.state === 'RUNNING' && progress.pauseRequested;
  return (
    <section
      className="mb-4 space-y-3 rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900"
      data-testid="run-progress"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="status" className="text-sm font-medium text-gray-900 dark:text-gray-100">
          {unavailable
            ? l(
                '当前账号无法读取进度或连接已中断',
                'Progress unavailable. Check access or connection.',
              )
            : !progress
              ? l('正在确认进度…', 'Checking progress…')
              : pending
                ? l('将在当前步骤结束后暂停', 'Pausing after this step')
                : l(...labels[progress.state])}
          {!unavailable && progress && ['RUNNING', 'WAITING_USER'].includes(progress.state) && (
            <span className="ml-3 text-xs text-gray-500">
              {l(`第 ${progress.step + 1} 步`, `Step ${progress.step + 1}`)}
            </span>
          )}
        </div>
        {unavailable ? (
          <Button size="sm" variant="outline" onClick={() => refresh((n) => n + 1)}>
            {l('刷新进度', 'Refresh progress')}
          </Button>
        ) : (
          canManage &&
          progress?.state === 'RUNNING' &&
          !pending && (
            <Button size="sm" variant="outline" disabled={!!busy} onClick={() => submit('pause')}>
              {l('暂停执行', 'Pause')}
            </Button>
          )
        )}
      </div>
      {!unavailable && canManage && progress?.state === 'WAITING_USER' && (
        <div className="space-y-2">
          <label className="block text-sm">
            {l('补充下一步指令（可选）', 'Additional instructions for the next step (optional)')}
            <Textarea
              className="mt-2"
              rows={3}
              maxLength={2000}
              value={draft}
              disabled={!!busy}
              onChange={(e) => {
                setDraft(e.target.value);
                setNotice(undefined);
              }}
            />
          </label>
          {draft.trim() && (
            <p className="text-xs text-gray-600 dark:text-gray-300">
              {l(
                '请先保存指令，或清空后按原计划恢复。',
                'Save your instructions or clear the field to resume the original plan.',
              )}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="mr-auto text-xs text-gray-500">{draft.length} / 2000</span>
            <Button
              size="sm"
              variant="outline"
              disabled={!!busy || !draft.trim() || draft.length > 2000}
              onClick={() => submit('instruction')}
            >
              {l('保存指令', 'Save instructions')}
            </Button>
            <Button
              size="sm"
              data-testid={`resume-run-${progress.runPid}`}
              disabled={!!busy || !!draft.trim()}
              onClick={() => submit('resume')}
            >
              {l('恢复执行', 'Resume')}
            </Button>
          </div>
        </div>
      )}
      {notice === 'saved' && (
        <p role="status">
          {l('指令已保存，恢复后生效。', 'Instructions saved for the next step.')}
        </p>
      )}
      {notice === 'failed' && (
        <p role="alert" className="text-sm text-red-600">
          {l(
            '无法确认操作结果，请先核对进度和权限。',
            'Action unconfirmed. Check progress and permissions before retrying.',
          )}
        </p>
      )}
    </section>
  );
}

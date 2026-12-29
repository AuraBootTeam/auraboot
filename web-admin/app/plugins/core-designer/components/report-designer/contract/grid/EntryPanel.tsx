import '../report-operations.css';
import { ReportDateInput } from '../ReportDateInput';
import { ArrowUp, ArrowDown } from 'lucide-react';
import { EntryTools } from './EntryTools';
import { Input } from '~/ui/ui/input';
import { EntryCanvas } from './EntryCanvas';
import { BudgetPanel, type Budget, type Dispatch } from './BudgetPanel';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { approvalAccess, useApprovalAccess } from '~/shared/services/approvalAccess';
import { usePermission } from '~/contexts/AuthContext';
import { request } from '../../services/reportDesignerService';
import type { EntryTable } from '../report';
import {
  type Form,
  entryLabel,
  fieldLabel,
  alternateHeaders,
  templateParts,
  moveEntry,
  approvalCount,
  readEntryLink,
  recoverDecision,
  type Rows,
  evaluate,
  paste,
  fresh,
  readEntries,
  EntryImportError,
  importSpace,
} from './entry';
import { useLabel, buttonClass as btn, inputClass as input } from './GridSetup';
type Item = { id: string; state: string; own: boolean; revision: number; updated: string };
type Result = {
  budget?: Budget;
  archives: {
    generation: number;
    version: number;
    totals: Budget['totals'];
    differences: { departments: string[]; previous?: string; current?: string; delta: string }[];
  }[];
  workflowInstance?: string;
  workflowPhase?: 'RUNNING' | 'ENDED' | 'UNKNOWN';
  reviewComment?: string;
  form: Form;
  submit: boolean;
  review: boolean;
  locked: boolean;
  current?: Item;
  items: Item[];
  rows: Rows;
  history: { action: string; revision: number; time: string }[];
};
type Target = { pid: string; generation: number; revision: number };
export function EntryPanel({ target, taskSearch }: { target: Target; taskSearch?: string }) {
  const t = useLabel(),
    submit = usePermission('report.fill.submit'),
    review = usePermission('report.fill.review');
  const [annual, yearly] = useState(false);
  const [period, month] = useState(() => new Date().toISOString().slice(0, 7));
  const [view, show] = useState<Result>(),
    [rows, edit] = useState<Rows>({}),
    [busy, wait] = useState(false),
    [error, setError] = useState(''),
    [dirty, mark] = useState(false);
  const access = useApprovalAccess();
  const execute = access?.execute;
  const [comment, reasonText] = useState(''),
    [taskId, assign] = useState<string>();
  const [inPlace, layout] = useState<Record<string, boolean>>({});
  const [positions, selectRow] = useState<Record<string, number>>({});
  const [location, point] = useState<{ ti: number; i: number; j: number }>();
  const [issue, flag] = useState<typeof location>();
  function warn(message: string) {
    setError(message);
    flag(undefined);
  }
  function locate(ti: number, i: number, j: number) {
    const dataset = view?.form.config.tables[ti]?.dataset;
    if (!dataset) return;
    if (j < 0) layout((prev) => ({ ...prev, [dataset]: false }));
    selectRow((prev) => ({ ...prev, [dataset]: i }));
    point({ ti, i, j });
  }
  useEffect(() => {
    if (!location || busy) return;
    const { ti, i, j } = location;
    const cell =
      j >= 0 ? document.getElementById('entry-' + [ti + 1, i + 1, j + 1].join('-')) : null;
    const node =
      (cell?.matches(':disabled') ? cell.parentElement : cell) ??
      document.getElementById('entry-row-' + (ti + 1) + '-' + (i + 1)) ??
      document.getElementById('entry-area-' + ti);
    node?.scrollIntoView({ block: 'center', inline: 'center' });
    node?.focus();
    point(undefined);
  }, [location, busy]);
  const opened = useRef(false);
  const openLinked = useEffectEvent(() => {
    if (opened.current || !taskSearch || (!submit && !review)) return;
    opened.current = true;
    const link = readEntryLink(taskSearch, target.generation);
    if (link === undefined) return;
    document.getElementById('report-entry')?.scrollIntoView({ block: 'start' });
    if (!link) {
      warn(
        t(
          '任务链接已失效，请返回任务中心刷新。',
          'This task link is no longer valid. Refresh the task center.',
        ),
      );
      return;
    }
    yearly(link.period.length === 4);
    month(link.period.length === 4 ? link.period + '-01' : link.period);
    void send('OPEN', link.id, undefined, link.period);
  });
  useEffect(() => {
    openLinked();
  });
  if (!submit && !review) return null;
  const item = view?.current,
    own = item?.own ?? true,
    editable =
      !!view?.submit &&
      ((!annual && !view.budget) || view.budget?.assigned) &&
      own &&
      !view?.locked &&
      (!item || ['DRAFT', 'REJECTED'].includes(item.state));
  const labels: Record<string, string> = {
    DISPATCH: annual
      ? t('下发年度预算', 'Dispatch budget')
      : t('下发月度填报', 'Dispatch monthly entry'),
    EXTEND: t('延期', 'Extend due date'),
    REMIND: t('催报未完成任务', 'Remind outstanding owners'),
    SEAL: annual ? t('封存预算', 'Seal budget') : t('封存月度填报', 'Seal monthly entry'),
    NEW: t('未填写', 'New'),
    DRAFT: t('草稿', 'Draft'),
    SAVE: t('暂存', 'Save draft'),
    SUBMIT: t('提交填报', 'Submit entry'),
    PENDING: t('待复核', 'Pending'),
    APPROVED: t('待入账', 'Approved'),
    REJECTED: t('已驳回', 'Rejected'),
    POSTED: t('已入账', 'Posted'),
    REOPEN: t('修订填报', 'Revise entry'),
    POST: t('确认入账', 'Post entry'),
    REJECT: t('驳回', 'Reject'),
    APPROVE: t('复核通过', 'Approve'),
    RECOVER: t('恢复草稿', 'Recover draft'),
    WITHDRAW: t('撤回填报', 'Withdraw entry'),
    LOCK: t('锁定期间', 'Lock period'),
    UNLOCK: t('解锁期间', 'Unlock period'),
  };
  async function send(action: string, id?: string, dispatch?: Dispatch, initialPeriod?: string) {
    if (busy) return;
    if (dirty && action === 'OPEN' && !confirm(t('放弃未暂存的修改？', 'Discard unsaved changes?')))
      return;
    wait(true);
    warn('');
    try {
      const decision = ['APPROVE', 'REJECT'].includes(action) && !!view?.workflowInstance;
      const body = JSON.stringify({
        pid: target.pid,
        revision: target.revision,
        generation: target.generation,
        period: initialPeriod ?? (annual ? period.slice(0, 4) : period),
        dispatch,
        action,
        id,
        expected:
          (annual || view?.budget || action === 'DISPATCH') &&
          ['DISPATCH', 'REMIND', 'EXTEND', 'SEAL', 'UNLOCK'].includes(action)
            ? (view?.budget?.version ?? 0)
            : (item?.revision ?? 0),
        ...(decision ? { taskId, comment } : {}),
        requestId: crypto.randomUUID(),
        rows: ['SAVE', 'SUBMIT'].includes(action) ? rows : undefined,
      });
      const executeCommand = (payload: string) =>
        request<Result>('/api/report-entries', { method: 'POST', body: payload });
      const data =
        decision || action === 'RECOVER' || action === 'SUBMIT'
          ? await recoverDecision(body, executeCommand)
          : await executeCommand(body);
      if (view && ['LOCK', 'UNLOCK'].includes(action)) {
        show({
          ...view,
          locked: data.locked,
          items: data.items,
          budget: data.budget,
          archives: data.archives,
          history: data.history,
        });
        return;
      }
      reasonText('');
      assign(undefined);
      if (
        data.workflowInstance &&
        data.review &&
        data.current?.own === false &&
        data.current.state === 'PENDING'
      ) {
        try {
          const task = await approvalAccess.current(data.workflowInstance);
          assign(task.taskId);
        } catch {
          warn(t('无法读取审批待办，请检查权限并重新加载。', 'Check task access and reload.'));
        }
      }
      const next = data.rows;
      for (const table of data.form.config.tables) next[table.dataset] ??= [fresh(table)];
      edit(evaluate(data.form, next));
      show(data);
      mark(false);
    } catch (e) {
      const message = e instanceof Error ? e.message : '',
        loc = message.match(/([A-Z_]+)\/(\d+)\/(\d+)(?:\/(\d+))?/);
      const reason: Record<string, string> = {
        ENTRY_KEYS: t('行标识冲突或包含未知字段', 'Conflicting row key or unknown field'),
        ENTRY_BUSINESS: t(
          '未通过业务校验，整批未写入',
          'Failed business validation. No changes saved.',
        ),
        ROW_COUNT: t('同行联动需要相同行数', 'Linked areas must have equal row counts'),
        RANGE: t('超出上下限', 'Out of range'),
        REQUIRED: t('必填', 'Required'),
        DUPLICATE: t('值重复', 'Duplicate'),
        DIV_ZERO: t('除数不能为零', 'Zero divisor'),
        LENGTH: t('超过 4096 个字符', 'More than 4096 characters'),
        BOOLEAN: t('请填写是或否', 'Choose yes or no'),
        TYPE: t('格式错误', 'Invalid type'),
        CHOICE: t('不在候选项中', 'Invalid choice'),
        LINK: t('缺少主表值', 'Missing master value'),
      };
      if (e instanceof Error && 'status' in e && (e.status === 403 || e.status === 401)) {
        show(undefined);
        edit({});
        reasonText('');
        assign(undefined);
        selectRow({});
        layout({});
        mark(false);
        point(undefined);
        warn(
          e.status === 403 && (message === 'ENTRY_WRITE' || e.name === 'ENTRY_WRITE')
            ? t(
                '未入账，页面数据已清空。请联系管理员核对目标数据的写入权限，首次入账需要新增权限，修订入账需要更新权限。',
                'Not posted. Page data was cleared. Ask an administrator to check write access. New records require create permission and revisions require update permission.',
              )
            : t(
                '当前无权执行此操作，已清空页面中的填报数据。请确认权限后重新打开。',
                'Access denied. Entry data has been cleared from this page. Check permissions before reopening.',
              ),
        );
      } else if (message.includes('ENTRY_WORKFLOW'))
        warn(
          t(
            '审批未完成，请核对流程、待办与驳回原因后重新加载。',
            'Check workflow, task and rejection reason, then reload.',
          ),
        );
      else if (message.includes('BUDGET_UNBALANCED'))
        warn(
          t(
            '集团合计与控制总额不一致，请复核后再封存。',
            'Reconcile the group total before sealing.',
          ),
        );
      else if (message.includes('BUDGET_DUE'))
        warn(t('延期日期必须晚于原截止日期。', 'Choose a later deadline.'));
      else if (message.includes('BUDGET_'))
        warn(
          t(
            '请检查员工归属、汇总字段和入账进度，再重新加载。',
            'Check staff assignments, sum field and posting progress, then reload.',
          ),
        );
      else if (loc && view?.form.config.tables[Number(loc[2]) - 1]) {
        const ti = Number(loc[2]) - 1,
          i = Number(loc[3]) - 1,
          table = view.form.config.tables[ti];
        const j = loc[4] ? Number(loc[4]) - 1 : -1,
          column = table.columns[j];
        locate(ti, i, column ? j : -1);
        warn(
          [
            table.title,
            t('第 ', 'Row ') + loc[3] + t(' 行', ''),
            column && t('第 ', 'Column ') + (j + 1) + t(' 列', ''),
            column && fieldLabel(view.form.fields[table.dataset][column.field], t),
            reason[loc[1]] ?? t('请检查输入', 'Check value'),
          ]
            .filter(Boolean)
            .join(' · '),
        );
        flag({ ti, i, j: column ? j : -1 });
      } else
        warn(
          /ENTRY_REVISION|ENTRY_CHANGED/.test(message)
            ? t(
                '记录已变化，请先保留修改再重新加载。',
                'Record changed. Keep your changes and reload.',
              )
            : t(
                '填报操作失败，请检查权限、期间、主从关系及字段值。',
                'Check access, period, linked records and values.',
              ),
        );
    } finally {
      wait(false);
    }
  }
  function replace(t: EntryTable, data: Rows[string]) {
    if (view) {
      edit(evaluate(view.form, { ...rows, [t.dataset]: data }));
      mark(true);
      warn('');
    }
  }
  function insert(table: EntryTable, matrix: string[][], i: number, j: number) {
    try {
      if (i + matrix.length > importSpace(table, rows).limit) {
        warn(
          t(
            '填报单所有表合计最多 300 行，单行表只能填一行。',
            'The form allows 300 rows in total and one row in a single-row table.',
          ),
        );
        return;
      }
      replace(table, paste(table, rows[table.dataset], matrix, i, j));
    } catch {
      warn(t('超出填报区域，请核对列数及行数。', 'Selection exceeds the entry area.'));
    }
  }
  const approvals = view ? approvalCount(view.history) : undefined;
  const visible = (!annual && !view?.budget) || view?.budget?.assigned || item ? view : undefined;
  const action = (name: string) => (
    <button
      type="button"
      className={btn}
      key={name}
      disabled={
        (!!view?.locked && name !== 'UNLOCK') ||
        (!!view?.form.config.workflowKey &&
          ((!execute &&
            ['RECOVER', 'SUBMIT', 'WITHDRAW', 'APPROVE', 'REJECT', 'POST'].includes(name)) ||
            (name === 'APPROVE' && !taskId) ||
            (name === 'REJECT' && !comment.trim())))
      }
      onClick={() => send(name, ['LOCK', 'UNLOCK'].includes(name) ? undefined : item?.id)}
    >
      {labels[name]}
    </button>
  );
  return (
    <fieldset
      disabled={busy}
      className="min-w-0 space-y-3 rounded-xl border bg-white p-3 md:p-4 max-md:[&_button]:min-h-11 max-md:[&_input]:min-h-11 max-md:[&_input]:text-base max-md:[&_select]:min-h-11 max-md:[&_select]:text-base"
      id="report-entry"
      data-testid="report-entry"
    >
      <div className="flex flex-wrap items-center gap-2">
        {view && (
          <ol
            className="flex w-full flex-wrap gap-2 text-sm"
            aria-label={t('填报进度', 'Entry progress')}
          >
            {[
              [
                t('录入与暂存', 'Edit and save'),
                !item || item.state === 'DRAFT' || item.state === 'REJECTED',
              ],
              [t('等待审批', 'Pending approval'), item?.state === 'PENDING'],
              [t('等待入账', 'Ready to post'), item?.state === 'APPROVED'],
              [t('已入账', 'Posted'), item?.state === 'POSTED'],
            ].map(([title, current], i) => (
              <li
                key={i}
                className={
                  current
                    ? 'rounded-lg bg-blue-50 px-2 font-semibold text-blue-800'
                    : 'px-2 text-slate-500'
                }
                aria-current={current ? 'step' : undefined}
              >
                {i + 1} · {title}
              </li>
            ))}
          </ol>
        )}
        <strong>{t('数据填报', 'Data entry')}</strong>
        {view && (
          <span className="entry-state" data-dirty={dirty}>
            {dirty
              ? t('有未保存修改', 'Unsaved edits')
              : editable
                ? t('可编辑', 'Editable')
                : t('只读', 'Read only')}
          </span>
        )}
        <label>
          <input
            type="checkbox"
            checked={annual}
            onChange={(e) => {
              if (dirty && !confirm(t('放弃未暂存的修改？', 'Discard unsaved changes?'))) return;
              yearly(e.target.checked);
              show(undefined);
              edit({});
              mark(false);
              warn('');
            }}
          />{' '}
          {t('按年填报', 'Annual entry')}
        </label>
        <ReportDateInput
          type={annual ? 'number' : 'month'}
          aria-label={t('填报期间', 'Entry period')}
          className={input}
          value={annual ? period.slice(0, 4) : period}
          onChange={(e) => {
            if (!dirty || confirm(t('放弃未暂存的修改？', 'Discard unsaved changes?'))) {
              month(annual ? e.target.value + '-01' : e.target.value);
              show(undefined);
              edit({});
              mark(false);
              warn('');
            }
          }}
        />
        <button type="button" className={btn} onClick={() => send('OPEN')}>
          {view ? t('重新加载填报', 'Reload entry') : t('打开填报', 'Open entry')}
        </button>
        {view && (
          <>
            <span role="status">
              {view.locked ? t('已锁定', 'Locked') : labels[item?.state ?? 'NEW']} · v
              {item?.revision ?? 0} {dirty && t('未暂存', 'Unsaved')}
            </span>
            {editable && (
              <>
                {action('SAVE')}
                {action('SUBMIT')}
              </>
            )}
            {own &&
              item?.state === 'PENDING' &&
              (view.workflowPhase === 'ENDED' ? (
                <>
                  {action('RECOVER')}
                  <span>
                    {t(
                      '流程已在填报外结束，未确认审批结果。恢复草稿会保留原数据，需重新提交审批。',
                      'The workflow ended externally. Recover the original data and resubmit for approval.',
                    )}
                  </span>
                </>
              ) : view.workflowPhase === 'UNKNOWN' ? (
                <span>
                  {t(
                    '无法确认流程状态，请重新打开填报。',
                    'Workflow status unavailable. Reopen the entry.',
                  )}
                </span>
              ) : (
                action('WITHDRAW')
              ))}
            {own && item?.state === 'APPROVED' && action('POST')}
            {own && item?.state === 'POSTED' && action('REOPEN')}
            {!own && view.review && item?.state === 'PENDING' && (
              <>
                {action('REJECT')}
                {action('APPROVE')}
              </>
            )}
            {view.review && !dirty && action(view.locked ? 'UNLOCK' : 'LOCK')}
          </>
        )}
      </div>
      {view && (annual || view.budget || (view.review && view.form.config.review)) && (
        <BudgetPanel
          form={view.form}
          budget={view.budget}
          review={view.review}
          disabled={dirty || view.locked}
          send={send}
          labels={labels}
        />
      )}
      {view?.review &&
        view.archives.map((a) => (
          <details
            data-testid="budget-archive"
            className="rounded border p-2"
            key={a.generation + '-' + a.version}
          >
            <summary>
              {t('封存记录', 'Sealed snapshot')} · {t('发布', 'Release')} {a.generation} · v
              {a.version} · {a.totals[0].amount}
            </summary>
            <div className="overflow-auto">
              <table className="mt-2 w-full text-right text-sm tabular-nums">
                <thead>
                  <tr>
                    <th className="text-left">{t('部门', 'Department')}</th>
                    <th>{t('封存金额', 'Sealed')}</th>
                    <th>{t('当前入账', 'Posted now')}</th>
                    <th>{t('变化额', 'Change')}</th>
                  </tr>
                </thead>
                <tbody>
                  {a.differences.map((r, i) => (
                    <tr key={i} className="border-t">
                      <td className="p-2 text-left">
                        {r.departments.join(' / ') || t('全部部门', 'All departments')}
                      </td>
                      <td>{r.previous ?? '—'}</td>
                      <td>{r.current ?? '—'}</td>
                      <td className="font-medium">{r.delta}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-slate-600">
              {t(
                '变化额为当前入账减封存金额。未分派的部门以横线显示，按零计算。',
                'Change is posted minus sealed. Unassigned departments display a dash and count as zero.',
              )}
            </p>
          </details>
        ))}
      {view?.form.config.workflowKey && (
        <div className="space-y-2 rounded-lg border border-blue-100 bg-blue-50 p-3">
          <strong className="text-blue-900">{t('流程审批', 'Workflow approval')}</strong>
          {view.workflowInstance && (
            <p data-testid="entry-approvals">
              {t('本次提交已通过的审批节点', 'Approvals since submission')} ·{' '}
              {approvals ?? t('仅显示最近记录', 'Partial history')}
              {item?.state === 'PENDING' && !taskId && view.workflowPhase !== 'ENDED' && approvals
                ? t(' · 等待后续审批，尚未入账', ' · Awaiting further approval before posting')
                : null}
            </p>
          )}
          {access && !execute && (
            <p role="status">
              {!access?.available
                ? t(
                    '审批服务不可用，原流程已保留。恢复后请重新加载。',
                    'Approval service unavailable. Reload after recovery.',
                  )
                : t('提交和审批需要流程执行权限。', 'Workflow execution permission required.')}
            </p>
          )}
          {view.reviewComment && (
            <p>
              {t('上次审批意见', 'Last review')} · {view.reviewComment}
            </p>
          )}
          {!own && view.review && execute && item?.state === 'PENDING' && (
            <>
              <p>
                {taskId
                  ? t('待你审批', 'Assigned to you')
                  : t(
                      '没有匹配的待办。仅已结束的流程可以退回修订。',
                      'No matching task. Only finished workflows can be returned for revision.',
                    )}
              </p>
              <label>
                {t('审批意见（驳回必填）', 'Review comment (required to reject)')}
                <textarea
                  className={input}
                  value={comment}
                  maxLength={500}
                  onChange={(e) => reasonText(e.target.value)}
                />
              </label>
            </>
          )}
        </div>
      )}
      {error && (
        <p className="text-red-700" role="alert">
          {error}
          {issue && (
            <button
              className={btn}
              type="button"
              onClick={() => locate(issue.ti, issue.i, issue.j)}
            >
              {t('返回错误位置', 'Return to error')}
            </button>
          )}
        </p>
      )}
      {view?.review && (
        <nav className="flex flex-wrap gap-2">
          {view.items.map((x, i) => (
            <button key={x.id} className={btn} onClick={() => send('OPEN', x.id)}>
              {x.own ? t('本人', 'Mine') : t('填报单 ', 'Entry ') + (i + 1)} · {labels[x.state]} ·{' '}
              {new Date(x.updated).toLocaleString()}
            </button>
          ))}
        </nav>
      )}
      {visible && editable && (
        <EntryTools
          form={visible.form}
          rows={rows}
          persisted={!!item}
          apply={(next) => {
            edit(next);
            mark(true);
            warn('');
            selectRow({});
          }}
          locate={locate}
        />
      )}
      {visible?.form.config.tables.map((table, ti) => {
        const ds = table.dataset,
          fields = visible.form.fields[ds],
          list = rows[ds];
        const space = importSpace(table, rows, !!item);
        const headers = templateParts(visible.form, t)[ti].headers;
        const sheets = visible.form.sheets ?? [];
        const bound = table.columns.some(
          (c) => c.cell && sheets.some((sh) => sh.slots.some((slot) => slot.anchor === c.cell)),
        );
        const canvas = !!(bound && inPlace[ds] && list.length);
        const index = Math.min(positions[ds] ?? 0, list.length - 1);
        function movement(i: number) {
          if (!editable || table.single || list.length < 2) return null;
          return ([-1, 1] as const).map((delta) => {
            const label = delta < 0 ? t('上移', 'Move up') : t('下移', 'Move down');
            return (
              <button
                type="button"
                key={delta}
                className={btn + ' inline-flex items-center justify-center align-middle'}
                title={label}
                disabled={!list[i + delta]}
                aria-label={label + ' ' + (i + 1)}
                onClick={() => {
                  selectRow((prev) => ({ ...prev, [ds]: i + delta }));
                  replace(table, moveEntry(list, i, delta));
                }}
              >
                {delta < 0 ? (
                  <ArrowUp size={15} aria-hidden />
                ) : (
                  <ArrowDown size={15} aria-hidden />
                )}
              </button>
            );
          });
        }
        function control(i: number, j: number) {
          const row = list[i],
            c = table.columns[j];
          const f = fields[c.field],
            value = String(row.values[c.field] ?? ''),
            locked = !editable || !!c.region || !!c.formula || c.field === table.link?.detail;
          const common = {
            className: input + ' w-full min-w-32',
            'aria-invalid': (issue?.ti === ti && issue.i === i && issue.j === j) || undefined,
            id: 'entry-' + [ti + 1, i + 1, j + 1].join('-'),
            'aria-label': fieldLabel(f, t) + ' ' + (i + 1),
            value,
            disabled: !editable || (locked && (!!c.choices || f.type === 'boolean')),
            readOnly: locked,
            onChange: (e: React.ChangeEvent<HTMLSelectElement | HTMLInputElement>) =>
              replace(
                table,
                list.map((x) =>
                  x === row ? { ...x, values: { ...x.values, [c.field]: e.target.value } } : x,
                ),
              ),
          };
          return (
            <div
              className="p-1 focus:ring-2"
              tabIndex={-1}
              key={c.field}
              onPaste={(e) => {
                const data = e.clipboardData.getData('text/plain');
                if (
                  !locked &&
                  (/[\t\n]/.test(data) || ((f.type === 'boolean' || !!f.options) && data))
                ) {
                  e.preventDefault();
                  insert(
                    table,
                    data
                      .replace(/\r/g, '')
                      .replace(/\n$/, '')
                      .split('\n')
                      .map((s) => s.split('\t')),
                    i,
                    j,
                  );
                }
              }}
            >
              <label
                htmlFor={common.id}
                className={canvas ? 'mb-1 block' : 'mb-1 block text-slate-600 md:hidden'}
              >
                {fieldLabel(f, t)}
                {c.required && <span className="text-red-700"> *</span>}
              </label>
              {c.choices || f.type === 'boolean' ? (
                <select {...common}>
                  <option value="" />
                  {value && !(c.choices ?? ['true', 'false']).includes(value) && (
                    <option disabled value={value}>
                      {t('值无效，请重选', 'Invalid value, choose again')}
                    </option>
                  )}
                  {(c.choices ?? ['true', 'false']).map((x) => (
                    <option value={x} key={x}>
                      {entryLabel(x, f, t)}
                    </option>
                  ))}
                </select>
              ) : (
                <Input
                  {...common}
                  type={
                    f.type === 'date'
                      ? 'date'
                      : ['decimal', 'integer'].includes(f.type)
                        ? 'number'
                        : 'text'
                  }
                  inputMode={
                    f.type === 'decimal' ? 'decimal' : f.type === 'integer' ? 'numeric' : undefined
                  }
                  onFocus={(e) => {
                    if (window.matchMedia('(pointer: coarse)').matches)
                      e.currentTarget.scrollIntoView({ block: 'center' });
                  }}
                  step={f.type === 'integer' ? 1 : 'any'}
                />
              )}
              {['integer', 'decimal'].includes(f.type) && value.length > 10 && (
                <span
                  data-testid="entry-exact"
                  className="block max-w-full text-sm font-medium break-all whitespace-normal tabular-nums"
                >
                  {value}
                </span>
              )}
            </div>
          );
        }
        return (
          <section className="space-y-2" key={ds} id={'entry-area-' + ti} tabIndex={-1}>
            <h3 className="font-medium">
              {table.title}{' '}
              <small>
                {' '}
                · {list.length} {t('行', 'rows')}
              </small>
            </h3>
            {bound && list.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={btn}
                  aria-pressed={canvas}
                  onClick={() => layout((prev) => ({ ...prev, [ds]: !canvas }))}
                >
                  {canvas
                    ? t('切换到明细表', 'Show table')
                    : t('按原位填报', 'Use template layout')}
                </button>
                {canvas && !table.single && (
                  <>
                    <label>
                      {t('当前记录', 'Current record')}{' '}
                      <select
                        className={input}
                        value={index}
                        onChange={(e) => selectRow({ ...positions, [ds]: Number(e.target.value) })}
                      >
                        {list.map((row, i) => (
                          <option value={i} key={row.key}>
                            {i + 1} / {list.length}
                          </option>
                        ))}
                      </select>
                    </label>
                    {movement(index)}
                    {editable && (
                      <button
                        type="button"
                        className={btn}
                        onClick={() =>
                          replace(
                            table,
                            list.filter((_, i) => i !== index),
                          )
                        }
                      >
                        {t('删行', 'Remove row')}
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
            {canvas ? (
              <EntryCanvas table={table} sheets={sheets} control={(j) => control(index, j)} />
            ) : (
              <div className="overflow-auto">
                <table className="w-full text-sm max-md:block">
                  <thead className="max-md:sr-only">
                    <tr className="bg-slate-100 text-left">
                      <th>#</th>
                      {table.columns.map((c, j) => (
                        <th className="p-2 whitespace-nowrap" key={c.field}>
                          {headers[j]}
                          {c.required ? ' *' : ''}
                          {c.formula ? ' ƒ' : ''}
                        </th>
                      ))}
                      <th />
                    </tr>
                  </thead>
                  <tbody className="max-md:block max-md:space-y-3">
                    {list.map((row, i) => (
                      <tr
                        key={row.key}
                        id={'entry-row-' + (ti + 1) + '-' + (i + 1)}
                        tabIndex={-1}
                        className="focus:ring-2 focus:ring-red-500 focus:ring-inset max-md:block max-md:rounded-lg max-md:border max-md:bg-slate-50 max-md:p-2 max-md:[&_td]:block"
                      >
                        <td className="max-md:font-semibold">
                          <span className="md:hidden">{t('明细', 'Row')} </span>
                          {i + 1}
                        </td>
                        {table.columns.map((c, j) => (
                          <td key={c.field}>{control(i, j)}</td>
                        ))}
                        <td className="whitespace-nowrap">
                          {movement(i)}
                          {editable && !table.single && (
                            <button
                              type="button"
                              className={btn + ' whitespace-nowrap'}
                              onClick={() =>
                                replace(
                                  table,
                                  list.filter((x) => x !== row),
                                )
                              }
                            >
                              {t('删行', 'Remove row')}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {editable && (
              <div className="flex flex-wrap items-center gap-3 text-xs">
                {!table.single && (
                  <button
                    type="button"
                    className={btn}
                    disabled={list.length >= space.limit}
                    onClick={() => {
                      selectRow({ ...positions, [ds]: list.length });
                      replace(table, [...list, fresh(table)]);
                    }}
                  >
                    {t('新增明细行', 'Add detail row')}
                  </button>
                )}
                <label>
                  {t('Excel 导入', 'Import Excel')}{' '}
                  <input
                    type="file"
                    accept=".xlsx"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      wait(true);
                      try {
                        const { start, capacity } = space;
                        const data = await readEntries(
                          file,
                          headers,
                          capacity,
                          alternateHeaders(visible.form, ti),
                        );
                        insert(table, data, start, 0);
                      } catch (error) {
                        if (error instanceof EntryImportError) {
                          const details = {
                            HEADER: t('表头应为', 'Expected header'),
                            FORMULA: t('请将公式转换为值', 'Replace the formula with its value'),
                            MERGE: t('请取消合并单元格', 'Unmerge the cells'),
                            ADDRESS: t(
                              '行号或单元格地址不连续或重复',
                              'Missing or duplicate row or cell address',
                            ),
                            CAPACITY: t('本表剩余可导入行数', 'Remaining import rows'),
                            COLUMN: t('超出填报列范围', 'Extra column'),
                            VALUE: t(
                              '单元格类型或长度不符合要求',
                              'Unsupported cell type or length',
                            ),
                            EMPTY: t('缺少表头或数据行', 'Missing header or data row'),
                          };
                          warn(
                            [
                              table.title,
                              error.sheet + '!' + error.cell,
                              details[error.reason],
                              error.expected,
                              t('未导入任何行', 'No rows imported'),
                            ]
                              .filter(Boolean)
                              .join(' · '),
                          );
                          return;
                        }
                        warn(
                          t(
                            '请按表头顺序导入纯值工作簿，日期使用年-月-日文本。',
                            'Use matching headers and values only. Enter dates as ISO text.',
                          ),
                        );
                      } finally {
                        wait(false);
                      }
                    }}
                  />
                </label>
                <span>
                  {t(
                    '第一张工作表 · 首行为表头 · 仅导入值 · 剩余可导入行数',
                    'First sheet · Header in row 1 · Values only · Remaining import rows',
                  )}{' '}
                  {space.capacity}
                </span>
              </div>
            )}
          </section>
        );
      })}
      {view && (
        <details>
          <summary>
            {t('填报记录', 'Entry history')} · {view.history.length}
          </summary>
          {view.history.map((e, i) => (
            <p key={i}>
              {new Date(e.time).toLocaleString()} · {labels[e.action]} · v{e.revision}
            </p>
          ))}
        </details>
      )}
    </fieldset>
  );
}

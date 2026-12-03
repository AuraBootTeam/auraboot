import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ContactRound, Folder, FolderOpen, Network, Plus } from 'lucide-react';
import { useAuth } from '~/contexts/AuthContext';
import { useI18n } from '~/contexts/I18nContext';
import { StatusDot } from '~/framework/meta/runtime/renderers/statusTone';
import { del, put } from '~/shared/services/http-client';
import { internalRequest } from '~/shared/services/http-client/internal-api';
import { organizationService, type DepartmentTreeNode } from '~/shared/services/organizationService';
import { ResultHelper, type Result } from '~/utils/type';
import { Button, buttonVariants } from '~/ui/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '~/ui/ui/dialog';

const PAGE_SIZE = 20;
const ROOT = 'all';
const UNASSIGNED = 'unassigned';
const EMPLOYEE = 'org_employee';
const POSITION = 'org_position';
const DEPARTMENT = 'org_department';

type Row = Record<string, unknown>;
type Rows = { records: Row[]; total: number };
type Filter = { fieldName: string; operator: 'EQ' | 'IS_NULL'; value?: string };

function dataOf<T>(response: Result<T>): T {
  if (!ResultHelper.isSuccess(response) || response.data == null) throw new Error('Invalid organization response');
  return response.data;
}

async function queryRows(model: string, page: number, size: number, filters: Filter[] = [], keyword?: string) {
  const result = dataOf(await internalRequest('get', '/api/dynamic/{pageKey}/list', {
    path: { pageKey: model },
    query: { pageNum: page, pageSize: size, filters: filters.length ? JSON.stringify(filters) : undefined, keyword },
  }));
  return { records: result.records ?? [], total: Number(result.total ?? 0) } as Rows;
}

function text(row: Row | null, field: string): string {
  const value = row?.[field];
  return typeof value === 'string' ? value : '';
}

function flatten(nodes: DepartmentTreeNode[], ancestors: string[] = []): (DepartmentTreeNode & { depth: number; path: string })[] {
  return nodes.flatMap(node => {
    const names = [...ancestors, node.name];
    return [{ ...node, depth: ancestors.length, path: names.join(' / ') }, ...flatten(node.children, names)];
  });
}

function totalEmployees(node: DepartmentTreeNode): number {
  return node.employeeCount + node.children.reduce((sum, child) => sum + totalEmployees(child), 0);
}

function route(model: string, action: 'view' | 'edit', pid: string) {
  return `/p/${model}/${action}/${encodeURIComponent(pid)}`;
}

function createRoute(model: string, field?: string, value?: string) {
  const defaults = field && value ? '?' + new URLSearchParams({ [`dv.${field}`]: value }) : '';
  return `/p/${model}/new${defaults}`;
}

export function OrganizationDirectory() {
  const { locale } = useI18n();
  const { hasPermission } = useAuth();
  const chinese = locale.startsWith('zh');
  const l = (zh: string, en: string) => chinese ? zh : en;
  const canManage = hasPermission('org.hr.manage');
  const canReadEmployees = hasPermission('model.org_employee.read');
  const canReadPositions = hasPermission('model.org_position.read');
  const [params, setParams] = useSearchParams();
  const department = params.get('department') || ROOT;
  const view = department !== UNASSIGNED && params.get('view') === 'positions' && canReadPositions
    ? 'positions' : 'people';
  const position = params.get('position');
  const page = Math.max(1, Number.parseInt(params.get('page') ?? '1', 10) || 1);
  const [summary, setSummary] = useState<{ tree: DepartmentTreeNode[]; departments: number; employees: number; unassigned: number }>();
  const [slice, setSlice] = useState<{ rows: Rows; department: Row | null; position: Row | null; counts: Record<string, number> }>();
  const [summaryError, setSummaryError] = useState(false);
  const [listError, setListError] = useState(false);
  const [version, setVersion] = useState(0);
  const [dialog, setDialog] = useState<'transfer' | 'remove' | 'assign' | null>(null);
  const [candidate, setCandidate] = useState('');
  const [destination, setDestination] = useState('');
  const [search, setSearch] = useState('');
  const [choices, setChoices] = useState<Row[]>([]);
  const [pending, setPending] = useState(false);
  const [writeError, setWriteError] = useState(false);
  const [notice, setNotice] = useState('');

  function navigateDepartment(next: string, nextView = view, nextPosition?: string, nextPage = 1) {
    const state = new URLSearchParams();
    if (next !== ROOT) state.set('department', next);
    if (nextView === 'positions' && next !== UNASSIGNED) state.set('view', nextView);
    if (nextPosition) state.set('position', nextPosition);
    if (nextPage > 1) state.set('page', String(nextPage));
    setParams(state);
  }

  useEffect(() => {
    let current = true;
    setSummaryError(false);
    const employeeCounts = canReadEmployees
      ? Promise.all([queryRows(EMPLOYEE, 1, 1), queryRows(EMPLOYEE, 1, 1, [{ fieldName: 'org_emp_dept_id', operator: 'IS_NULL' }])])
      : Promise.resolve(null);
    void Promise.all([organizationService.getDepartmentTree(), queryRows(DEPARTMENT, 1, 1), employeeCounts])
      .then(([tree, departments, counts]) => {
        if (!current) return;
        setSummary({
          tree: dataOf(tree), departments: departments.total,
          employees: counts?.[0].total ?? 0, unassigned: counts?.[1].total ?? 0,
        });
      })
      .catch(() => { if (current) setSummaryError(true); });
    return () => { current = false; };
  }, [canReadEmployees, version]);

  useEffect(() => {
    let current = true;
    setSlice(undefined);
    setListError(false);
    const specific = department !== ROOT && department !== UNASSIGNED;
    const departmentRequest = specific
      ? internalRequest('get', '/api/dynamic/{pageKey}/{recordPid}', {
          path: { pageKey: DEPARTMENT, recordPid: department },
        }).then(dataOf)
      : Promise.resolve(null);
    const positionRequest = view === 'positions' && position
      ? internalRequest('get', '/api/dynamic/{pageKey}/{recordPid}', {
          path: { pageKey: POSITION, recordPid: position },
        }).then(dataOf)
      : Promise.resolve(null);
    const displayingPositions = view === 'positions' && !position;
    const model = displayingPositions ? POSITION : EMPLOYEE;
    const departmentField = displayingPositions ? 'org_pos_dept_id' : 'org_emp_dept_id';
    const filters: Filter[] = specific
      ? [{ fieldName: departmentField, operator: 'EQ', value: department }]
      : department === UNASSIGNED ? [{ fieldName: departmentField, operator: 'IS_NULL' }] : [];
    if (position && view === 'positions') filters.push({ fieldName: 'org_emp_position_id', operator: 'EQ', value: position });
    const rowsRequest = displayingPositions || canReadEmployees
      ? queryRows(model, page, PAGE_SIZE, filters)
      : Promise.resolve({ records: [], total: 0 });
    void Promise.all([departmentRequest, positionRequest, rowsRequest]).then(async ([details, activePosition, rows]) => {
      const counts = displayingPositions && canReadEmployees ? await Promise.all(rows.records.map(async row => {
        const pid = text(row, 'pid');
        const count = await queryRows(EMPLOYEE, 1, 1, [{ fieldName: 'org_emp_position_id', operator: 'EQ', value: pid }]);
        return [pid, count.total] as const;
      })) : [];
      if (current) setSlice({ rows, department: details, position: activePosition, counts: Object.fromEntries(counts) });
    }).catch(() => { if (current) setListError(true); });
    return () => { current = false; };
  }, [department, view, position, page, canReadEmployees, version]);

  const findCandidates = useCallback(async (keyword: string) => {
    const rows = await queryRows(EMPLOYEE, 1, PAGE_SIZE, [], keyword);
    return rows.records.filter(row => text(row, 'org_emp_dept_id') !== department && text(row, 'org_emp_type') !== 'ai');
  }, [department]);

  useEffect(() => {
    if (dialog !== 'transfer') return;
    let current = true;
    setChoices([]);
    setCandidate('');
    setWriteError(false);
    void findCandidates(search).then(rows => { if (current) setChoices(rows); })
      .catch(() => { if (current) setWriteError(true); });
    return () => { current = false; };
  }, [dialog, findCandidates, search]);

  async function changeAssignment() {
    if (!dialog || !candidate || pending || (dialog === 'assign' && !destination)) return;
    setPending(true);
    setWriteError(false);
    try {
      const endpoint = `/api/org/employees/${encodeURIComponent(candidate)}`;
      const result = dialog === 'remove'
        ? await del(`${endpoint}/department`)
        : await put(`${endpoint}/transfer`, { newDeptPid: dialog === 'assign' ? destination : department });
      if (!ResultHelper.isSuccess(result)) throw new Error('Organization assignment rejected');
      setNotice(dialog === 'remove' ? l('人员已移出部门', 'Employee is now unassigned')
        : dialog === 'assign' ? l('部门已分配', 'Department assigned')
        : l('人员已调入当前部门', 'Employee moved into this department'));
      setDialog(null);
      if (dialog === 'assign' && page > 1 && slice?.rows.records.length === 1) {
        navigateDepartment(UNASSIGNED, 'people', undefined, page - 1);
      }
      setVersion(value => value + 1);
    } catch {
      setWriteError(true);
    } finally {
      setPending(false);
    }
  }

  const tree = flatten(summary?.tree ?? []);
  const selected = tree.find(node => node.pid === department);
  const unassigned = department === UNASSIGNED;
  const unassignedLabel = l('未分配人员', 'Unassigned personnel');
  const specific = department !== ROOT && !unassigned;
  const heading = text(slice?.department ?? null, 'org_dept_name') || selected?.name ||
    (unassigned ? unassignedLabel : l('全部部门', 'All departments'));
  const assignmentName = text(slice?.rows.records.find(row => text(row, 'pid') === candidate) ?? null, 'org_emp_name');
  const posList = view === 'positions' && !position;
  const detailMissing = !summary || !slice;
  const error = summaryError || listError;

  function actionLink(href: string, label: string, primary = false) {
    return <Link to={href} className={buttonVariants({ variant: primary ? 'default' : 'outline', size: 'sm' })}>{label}</Link>;
  }

  return (
    <div className="max-w-7xl space-y-3" data-testid="organization-directory">
      {summary && <p className="text-text-2 text-sm tabular-nums" aria-label={l('全组织统计', 'Organization totals')}>
        {l(`${summary.departments} 个部门`, `Departments: ${summary.departments}`)}
        {canReadEmployees && l(` · ${summary.employees} 名人员`, ` · Personnel: ${summary.employees}`)}
      </p>}
      {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
      {error && <div role="alert" className="flex items-center gap-3 text-sm">
        {l('无法加载组织数据。', 'Could not load the organization.')}
        <Button variant="outline" size="sm" onClick={() => setVersion(value => value + 1)}>{l('重试','Retry')}</Button>
      </div>}
      <div className="border-border bg-panel shadow-card grid overflow-hidden rounded-card border lg:grid-cols-[15rem_minmax(0,1fr)]">
        <aside className="bg-subtle border-border border-b p-3 lg:border-b-0 lg:border-e" aria-label={l('部门树','Department tree')}>
          <h2 className="mb-2 px-2 py-1 text-sm font-semibold">{l('部门','Departments')}</h2>
          <div className="flex flex-col gap-1">
            <Button variant="ghost" size="sm" className="justify-start aria-pressed:bg-accent-weak aria-pressed:text-accent"
              aria-pressed={department === ROOT} onClick={() => navigateDepartment(ROOT)}><Network aria-hidden className="size-4" />{l('全部部门','All departments')}</Button>
            {tree.map(node => {
              const active = node.pid === department;
              const FolderIcon = active ? FolderOpen : Folder;
              return <Button key={node.pid} variant="ghost" size="sm"
                className="h-auto justify-start gap-2 whitespace-normal py-2 text-start font-normal aria-pressed:bg-accent-weak aria-pressed:font-medium aria-pressed:text-accent"
                style={{ paddingInlineStart: 8 + Math.min(node.depth, 5) * 14 }}
                aria-pressed={active} onClick={() => navigateDepartment(node.pid)}>
                <FolderIcon aria-hidden className="size-4 shrink-0" /><span className="min-w-0 break-words">{node.name}</span>
                {canReadEmployees && <span className="text-text-2 ms-auto shrink-0 text-xs tabular-nums">{node.employeeCount}</span>}
              </Button>;
            })}
            {canReadEmployees && <div className="mt-2 border-t pt-2">
              <Button variant="ghost" size="sm" className="w-full justify-start aria-pressed:bg-accent-weak aria-pressed:text-accent"
                aria-pressed={unassigned} onClick={() => navigateDepartment(UNASSIGNED)}>
                <ContactRound aria-hidden className="size-4" />{unassignedLabel}
                {summary && <span aria-hidden className="text-text-2 ms-auto text-xs tabular-nums">{summary.unassigned}</span>}
              </Button>
            </div>}
          </div>
        </aside>
        <section className="min-w-0" aria-label={heading}>
          <div className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
            <div>
              <h2 className="text-xl font-semibold tracking-tight">{heading}</h2>
              {unassigned && slice && <p className="text-text-2 mt-1 text-sm tabular-nums">
                {l(`${slice.rows.total} 人`, `Personnel: ${slice.rows.total}`)}
              </p>}
              {selected && canReadEmployees && <p className="text-text-2 mt-1 text-sm tabular-nums">
                {l(`直属 ${selected.employeeCount} 人 · 含下级 ${totalEmployees(selected)} 人`,
                    `${selected.employeeCount} direct · ${totalEmployees(selected)} including subdepartments`)}
              </p>}
              {slice?.department && <p className="text-text-2 mt-1 text-xs">
                {l('上级部门','Parent department')} {tree.find(node => node.pid === selected?.parentPid)?.name || '—'}
                {' · '}{l('负责人','Manager')} {text(slice.department,'org_dept_manager_id_display') || '—'}
              </p>}
            </div>
            {canManage && <div className="flex flex-wrap items-center gap-2">
              {specific && slice?.department && actionLink(route(DEPARTMENT, 'edit', department), l('编辑部门','Edit department'))}
              {department === ROOT && actionLink(createRoute(DEPARTMENT), l('新建部门','New department'), true)}
              {specific && view === 'positions' && actionLink(createRoute(POSITION,'org_pos_dept_id',department), l('新建职位','New position'), true)}
              {specific && view === 'people' && <Button size="sm" onClick={() => {
                setCandidate(''); setSearch(''); setWriteError(false); setDialog('transfer');
              }}><Plus aria-hidden className="size-4" />{l('添加人员','Add personnel')}</Button>}
            </div>}
          </div>
          {!unassigned && <div className="flex gap-4 border-b px-5" role="group" aria-label={l('部门视图','Department views')}>
            {canReadEmployees && <Button variant="ghost" size="sm" className="rounded-none border-b-2 border-transparent px-1 aria-pressed:border-accent aria-pressed:text-accent" aria-pressed={view === 'people'} onClick={() => navigateDepartment(department,'people')}>{l('部门人员','Personnel')}</Button>}
            {canReadPositions && <Button variant="ghost" size="sm" className="rounded-none border-b-2 border-transparent px-1 aria-pressed:border-accent aria-pressed:text-accent" aria-pressed={view === 'positions'} onClick={() => navigateDepartment(department,'positions')}>{l('部门职位','Positions')}</Button>}
          </div>}
          {position && view === 'positions' && <div className="flex items-center justify-between gap-2 px-4 py-2">
            <h3 className="font-semibold">{text(slice?.position ?? null,'org_pos_name')}</h3>
            <Button variant="ghost" size="sm" onClick={() => navigateDepartment(department,'positions')}>{l('返回职位列表','Back to positions')}</Button>
          </div>}
          {!error && detailMissing && <p className="p-4 text-sm text-muted-foreground" role="status">{l('加载中…','Loading…')}</p>}
          {!error && slice && (!(posList || canReadEmployees) ? <p className="p-4 text-sm text-muted-foreground">{l('没有查看人员的权限。','You do not have permission to view personnel.')}</p> :
            slice.rows.records.length === 0 ? <div className="grid justify-items-center gap-2 border-t px-5 py-10 text-center">
              <span className="bg-subtle text-text-2 grid size-10 place-items-center rounded-control">
                <FolderOpen aria-hidden className="size-5" />
              </span>
              <p className="text-text-2 text-sm">{unassigned ? l('暂无未分配人员。','No unassigned personnel.')
                : posList ? l('当前部门暂无职位。','This department has no positions.') : l('当前范围暂无人员。','No personnel in this scope.')}</p>
            </div> :
            <div className="overflow-x-auto">
              <table className={`w-full text-start text-sm ${unassigned ? 'min-w-[24rem] sm:table-fixed' : 'min-w-[30rem]'}`}>
                {unassigned && <colgroup><col className="sm:w-[42%]" /><col className="sm:w-[24%]" /><col /></colgroup>}
                <thead className="bg-subtle text-text-2 text-xs">
                  <tr>
                    <th scope="col" className="px-5 py-2 text-start">{posList ? l('职位','Position') : l('姓名 / 工号','Name / employee code')}</th>
                    {!unassigned && <th scope="col" className="px-3 py-2 text-start">{posList ? l('任职人数','Headcount') : l('职位','Position')}</th>}
                    {!posList && <th scope="col" className="px-3 py-2 text-start">{unassigned ? l('登录账号','Login account') : l('账号 / 服务身份','Account / service identity')}</th>}
                    <th scope="col" className="px-3 py-2 text-start">{l('操作','Actions')}</th>
                  </tr>
                </thead>
                <tbody>{slice.rows.records.map(row => {
                  const pid = text(row,'pid');
                  const kind = text(row,'org_emp_type');
                  const ai = kind === 'ai';
                  const linked = Boolean(text(row,'org_emp_member_id'));
                  const identity = ai ? l('服务身份','Service identity') : linked
                    ? l('已关联','Linked') : l('未开通','Not provisioned');
                  const name = text(row, posList ? 'org_pos_name' : 'org_emp_name');
                  return <tr key={pid} className="hover:bg-subtle border-t">
                    <td className="px-5 py-3">
                      {posList ? <span className="font-medium">{name}</span> : <div className="flex items-center gap-2.5">
                        <span aria-hidden className="bg-accent-weak text-accent grid size-8 shrink-0 place-items-center rounded-control text-xs font-medium">{Array.from(name)[0]}</span>
                        <div className="min-w-0">
                          <span className="block break-words font-medium">{name}</span>
                          <span className="text-text-2 mt-0.5 block break-words text-xs">{[text(row,'org_emp_code'),
                            ai ? l('数字员工','Digital employee') : kind === 'external' ? l('外部人员','External') : ''].filter(Boolean).join(' · ')}</span>
                        </div>
                      </div>}
                    </td>
                    {!unassigned && <td className="px-3 py-3">{posList ? (slice.counts[pid] ?? '—') : text(row,'org_emp_position_id_display') || '—'}</td>}
                    {!posList && <td className="px-3 py-3">
                      <StatusDot tone={ai ? 'blue' : linked ? 'green' : 'gray'} label={identity} />
                    </td>}
                    <td className="px-3 py-2"><div className="flex flex-wrap items-center gap-2">
                      {posList ? <>
                        {canReadEmployees && <Button variant="link" size="sm" onClick={() => navigateDepartment(department,view,pid)}>{l('查看任职人员','View assignees')}</Button>}
                        {canManage && actionLink(route(POSITION,'edit',pid),l('编辑职位','Edit position'))}
                      </> : <>
                        {unassigned && canManage && !ai && <Button size="sm" variant="outline" onClick={() => {
                          setCandidate(pid); setDestination(''); setWriteError(false); setDialog('assign');
                        }}>{l('分配部门','Assign department')}</Button>}
                        <Link className={`whitespace-nowrap text-sm hover:underline ${unassigned && canManage && !ai ? 'text-text-2' : 'text-accent'}`} to={route(EMPLOYEE,'view',pid)}>{l('查看档案','View record')}</Link>
                        {specific && canManage && !ai && <Button variant="ghost" size="sm" onClick={() => {
                          setCandidate(pid); setWriteError(false); setDialog('remove');
                        }}>{l('移出部门','Remove from department')}</Button>}
                      </>}
                    </div></td>
                  </tr>;
                })}</tbody>
              </table>
            </div>)}
          {slice && slice.rows.total > PAGE_SIZE && <div className="flex items-center justify-end gap-2 border-t p-3">
            <Button size="sm" variant="outline" disabled={page === 1} onClick={() => navigateDepartment(department,view,position ?? undefined,page - 1)}>{l('上一页','Previous')}</Button>
            <span className="text-sm">{page} / {Math.ceil(slice.rows.total / PAGE_SIZE)}</span>
            <Button size="sm" variant="outline" disabled={page * PAGE_SIZE >= slice.rows.total} onClick={() => navigateDepartment(department,view,position ?? undefined,page + 1)}>{l('下一页','Next')}</Button>
          </div>}
        </section>
      </div>
      <Dialog open={Boolean(dialog)} onOpenChange={open => { if (!open && !pending) setDialog(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{dialog === 'transfer' ? l('添加人员','Add personnel')
              : dialog === 'assign' ? l('分配部门','Assign department') : l('移出部门','Remove from department')}</DialogTitle>
            <DialogDescription>{dialog === 'transfer' ? heading : dialog === 'assign' ? assignmentName
              : l('移出后人员档案和登录资格继续保留。','The personnel record and login access are retained.')}</DialogDescription>
          </DialogHeader>
          {dialog === 'assign' && <label className="block text-sm">
            {l('目标部门','Target department')}
            <select className="mt-1 block w-full rounded-md border bg-background p-2" value={destination} disabled={pending}
              onChange={event => setDestination(event.target.value)}>
              <option value="">{tree.length ? l('选择部门','Select department') : l('请先新建部门','Create a department first')}</option>
              {tree.map(node => <option key={node.pid} value={node.pid}>{node.path}</option>)}
            </select>
          </label>}
          {dialog === 'transfer' && <div className="space-y-3">
            <label className="block text-sm">
              {l('按姓名或工号搜索','Search by name or code')}
              <input type="search" value={search} onChange={event => setSearch(event.target.value)} className="mt-1 block w-full rounded-md border bg-background p-2" />
            </label>
            <label className="block text-sm">
              {l('选择已有人员','Choose an employee')}
              <select className="mt-1 block w-full rounded-md border bg-background p-2" value={candidate} onChange={event => setCandidate(event.target.value)}>
                <option value="">{l('请选择','Select')}</option>
                {choices.map(row => <option key={text(row,'pid')} value={text(row,'pid')}>{text(row,'org_emp_name')} · {text(row,'org_emp_code')}</option>)}
              </select>
            </label>
          </div>}
          {writeError && <p role="alert" className="text-sm text-destructive">{l('无法完成操作，请核对权限和选中人员后重试。','Could not complete the action. Verify permissions and the selected employee.')}</p>}
          <DialogFooter>
            <Button variant="outline" disabled={pending} onClick={() => setDialog(null)}>{l('取消','Cancel')}</Button>
            {dialog === 'transfer' && actionLink(createRoute(EMPLOYEE,'org_emp_dept_id',department),l('新建人员','New employee'))}
            <Button disabled={pending || !candidate || (dialog === 'assign' && !destination)} variant={dialog === 'remove' ? 'destructive' : 'default'} onClick={() => void changeAssignment()}>
              {dialog === 'transfer' ? l('确认调入','Confirm transfer')
                : dialog === 'assign' ? l('确认分配','Confirm assignment') : l('确认移出','Confirm removal')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

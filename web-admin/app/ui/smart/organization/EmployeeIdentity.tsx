import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { ArrowRight, Bot, ContactRound, KeyRound } from 'lucide-react';
import { useAuth } from '~/contexts/AuthContext';
import { useI18n } from '~/contexts/I18nContext';
import { StatusDot } from '~/framework/meta/runtime/renderers/statusTone';
import { useActionHandler } from '~/framework/meta/hooks/useActionHandler';
import type { SchemaRuntime } from '~/framework/meta/runtime/schema-runtime';
import type { ButtonConfig } from '~/framework/meta/schemas/types';
import { get } from '~/shared/services/http-client';
import { ResultHelper } from '~/utils/type';
import { Button, buttonVariants } from '~/ui/ui/button';

type IdentityRecord = {
  pid?: string;
  org_emp_name?: string;
  org_emp_code?: string;
  org_emp_type?: string;
  org_emp_member_id?: string;
};

export function EmployeeIdentity({ block, runtime }: {
  block?: { props?: { record?: IdentityRecord; openAccountAction?: ButtonConfig } };
  runtime?: SchemaRuntime;
}) {
  const { locale, t } = useI18n();
  const { hasPermission, token } = useAuth();
  const l = (zh: string, en: string) => locale.startsWith('zh') ? zh : en;
  const source = block?.props?.record;
  const [updated, setUpdated] = useState<IdentityRecord | null>(null);
  const employee = updated?.pid && updated.pid === source?.pid ? updated : source;
  const employeePid = employee?.pid;
  const memberPid = employee?.org_emp_member_id;
  const digital = employee?.org_emp_type === 'ai';
  const canReadAgent = hasPermission('acp.runtime.manage');
  const [agent, setAgent] = useState<{ employeePid: string; pid: string } | null>(null);
  const action = block?.props?.openAccountAction;
  const navigate = useNavigate();
  const { handleAction, loading } = useActionHandler({
    runtime,
    navigate,
    tableName: 'org_employee',
    locale,
    t,
    token: token ?? undefined,
    context: {
      record: employee,
      loadData: async () => {
        if (!employeePid) return;
        const result = await get<IdentityRecord>(`/api/dynamic/org_employee/${encodeURIComponent(employeePid)}`);
        if (ResultHelper.isSuccess(result) && result.data?.pid === employeePid) {
          setUpdated(result.data);
        }
      },
    },
  });

  useEffect(() => {
    if (!digital || !employeePid || !canReadAgent) return;
    let active = true;
    void get<{ pid: string }>(`/api/agent/definitions/by-employee/${encodeURIComponent(employeePid)}`)
      .then(result => {
        if (active && ResultHelper.isSuccess(result) && result.data?.pid) {
          setAgent({ employeePid, pid: result.data.pid });
        }
      }).catch(() => { if (active) setAgent(null); });
    return () => { active = false; };
  }, [canReadAgent, digital, employeePid]);

  if (!employee) return null;
  const link = digital && canReadAgent && agent && agent.employeePid === employeePid
    ? `/p/c/ai_colleague_detail?agentPid=${encodeURIComponent(agent.pid)}`
    : !digital && memberPid && hasPermission('model.tenant_member.read')
      ? `/organization/members/${encodeURIComponent(memberPid)}`
      : null;
  const Mark = digital ? Bot : ContactRound;
  const kind = digital ? l('数字员工','Digital employee') : employee.org_emp_type === 'external'
    ? l('外部人员','External') : l('真人','Human');

  return (
    <section className="bg-panel shadow-card rounded-card grid overflow-hidden border sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" data-testid="employee-identity">
      <div className="flex min-w-0 items-center gap-4 p-5">
        <span className="bg-accent-weak text-accent grid size-12 shrink-0 place-items-center rounded-control">
          <Mark aria-hidden className="size-6" />
        </span>
        <div className="min-w-0">
          <h2 className="text-text break-words text-xl font-semibold">{employee.org_emp_name || l('人员档案','Personnel record')}</h2>
          <p className="text-text-2 mt-1 text-sm">{[employee.org_emp_code,kind].filter(Boolean).join(' · ')}</p>
        </div>
      </div>
      <div className="bg-subtle flex flex-wrap items-center justify-between gap-4 border-t px-5 py-4 sm:border-s sm:border-t-0">
        <div className="space-y-1">
          <h3 className="text-text text-sm font-semibold">{digital ? l('服务身份','Service identity') : l('登录账号','Login account')}</h3>
          <StatusDot tone={digital ? 'blue' : memberPid ? 'green' : 'amber'}
            label={digital ? l('用于执行、授权和审计','Used for execution, authorization, and audit')
              : memberPid ? l('已关联登录账号','Linked to a login account') : l('未开通','Not provisioned')} />
        </div>
        {link && <Link to={link} state={digital ? undefined : { personnelRecord: employeePid }}
          className={buttonVariants({ variant: digital ? 'outline' : 'default', size:'sm' })}>
          <ArrowRight aria-hidden className="size-4" />{digital ? l('查看 Agent','View Agent') : l('查看账号','View account')}
        </Link>}
        {employeePid && !memberPid && !digital && action?.permissionCode && hasPermission(action.permissionCode) &&
          <Button size="sm" type="button" disabled={loading} onClick={() => void handleAction(action, employee)}>
            <KeyRound aria-hidden className="size-4" />{l('开通账号','Open account')}
          </Button>}
      </div>
    </section>
  );
}

import { Link, Navigate } from 'react-router';
import { useI18n } from '~/contexts/I18nContext';
import { useRootLoaderData } from '~/root-data';

type Menu = { path?: string; submenu?: Menu[] };
const processes = '/p/bpm_process_management';

export function hasProcessEntry(menus: Menu[]): boolean {
  return menus.some((menu) => menu.path === processes || hasProcessEntry(menu.submenu ?? []));
}

export default function FlowDesigner() {
  const data = useRootLoaderData();
  const { locale } = useI18n();
  if (hasProcessEntry(data?.menus ?? [])) return <Navigate replace to={processes} />;
  const zh = locale.startsWith('zh');
  return (
    <main className="flex min-h-[65vh] items-center justify-center p-6">
      <section className="max-w-lg rounded-xl border bg-background p-8 shadow-sm">
        <p className="text-sm text-muted-foreground">Aura BPM</p>
        <h1 className="mt-2 text-xl font-semibold">{zh ? '当前工作区无法访问流程设计' : 'Process design is unavailable in this workspace'}</h1>
        <p className="my-4 text-sm leading-6 text-muted-foreground">
          {zh ? '流程设计、审批与时限管理由 Aura BPM 提供。请联系管理员确认应用已安装，并为你的角色开放流程管理。' : 'Aura BPM provides process design, approvals and deadlines. Ask your administrator to check the installation and your process management access.'}
        </p>
        <Link className="text-sm text-primary underline" to="/home">{zh ? '返回工作台' : 'Back to workspace'}</Link>
      </section>
    </main>
  );
}

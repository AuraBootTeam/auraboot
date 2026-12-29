import {
  Building2,
  ClipboardList,
  ListChecks,
  Receipt,
  UserRound,
  ChartColumn,
  CalendarDays,
  Layers,
  Database,
  Workflow,
  FolderKanban,
} from 'lucide-react';
import { hasIcon, resolveIcon } from '~/utils/icon-resolver';

const symbols = [
  [/费用|账单|报价|发票|\b(?:costs?|fees?|invoices?|quotes?)\b/i, Receipt],
  [/负责人|成员|员工|联系人|\b(?:owners?|members?|agents?|contacts?)\b/i, UserRound],
  [/明细|子项|\b(?:lines?|details?)\b/i, ListChecks],
  [/工单|事项|任务|\b(?:tickets?|tasks?)\b/i, ClipboardList],
  [/客户|企业|\b(?:clients?|customers?|accounts?)\b/i, Building2],
  [/看板|项目|\b(?:projects?|kanban)\b/i, FolderKanban],
  [/驾驶舱|报表|分析|\b(?:dashboards?|analytics|reports?)\b/i, ChartColumn],
  [/日历|排期|\bcalendar\b/i, CalendarDays],
  [/审批|流程|\b(?:approvals?|workflows?)\b/i, Workflow],
  [/模型|数据源|\b(?:models?|sources?)\b/i, Database],
  [/模块|应用|\b(?:modules?|apps?)\b/i, Layers],
] as const;

export function sidebarSymbol(icon: string | null | undefined, label: string, size: number) {
  if (typeof icon === 'string' && hasIcon(icon)) return resolveIcon(icon, label, size);
  const SymbolIcon = symbols.find(([pattern]) => pattern.test(label))?.[1];
  if (!SymbolIcon) return resolveIcon(icon, label, size);
  return <SymbolIcon size={size} strokeWidth={1.75} aria-hidden="true" data-nav-symbol="" />;
}

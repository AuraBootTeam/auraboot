/**
 * ListPageHeader — Extracted header section from ListPageContent.
 *
 * Contains the page title, ViewSelector, and ToolbarActionGroup (which
 * replaces the flat button rendering + ToolbarMoreMenu).
 */

import React from 'react';
import { Download, TableProperties } from 'lucide-react';
import { useI18n } from '~/contexts/I18nContext';
import type { ButtonConfig } from '~/framework/meta/schemas/types';
import type { ToolbarActionConfig, SavedView, ViewType } from '~/framework/smart/types/savedView';
import { ViewSelector } from '~/framework/smart/components/view/ViewSelector';
import { ToolbarActionGroup } from './ToolbarActionGroup';
import { ViewModeSwitcher } from './ViewModeSwitcher';
import { deriveTestId } from '~/framework/meta/rendering/utils/deriveTestId';

export interface ListPageHeaderProps {
  workspace?: boolean;
  resultCount?: number;
  description?: string;
  /** Page title (already localized) */
  title: string;
  /** Model code for test IDs and export */
  modelCode: string;
  /** SavedView state */
  savedViews: SavedView[];
  currentView: SavedView | null;
  viewsLoading: boolean;
  activeViewType: ViewType;
  onSelectView: (pid: string) => void;
  onSelectDefaultView: () => void;
  onCreateView: (viewType?: ViewType) => void;
  onManageViews: () => void;
  onViewTypeChange: (vt: ViewType) => void;
  enableMultiView?: boolean;
  availableViewTypes?: ViewType[];
  /** Action buttons from DSL toolbar/form-buttons block */
  buttons: ButtonConfig[];
  /** Toolbar action config from SavedView */
  toolbarActions?: ToolbarActionConfig[];
  /** Callbacks */
  onAction: (button: ButtonConfig) => void;
  onToolbarConfigChange: (config: ToolbarActionConfig[]) => void;
  resolveLabel: (button: ButtonConfig) => string;
  t?: (key: string, params?: Record<string, unknown>, fallback?: string) => string;
  evaluateVisible: (button: ButtonConfig) => boolean;
  evaluateDisabled?: (button: ButtonConfig) => boolean;
  onImport: () => void;
  onExport: (format: 'xlsx' | 'csv') => void;
  /** Current filter conditions for export */
  exportFilters?: Array<{ field: string; operator: string; value: unknown }>;
  /** Whether this is a tenant member page (shows Invite button) */
  isTenantMemberPage?: boolean;
  onInvite?: () => void;
  onImportMembers?: () => void;
  hideSavedViews?: boolean;
  hideBuiltInImport?: boolean;
  hideBuiltInExport?: boolean;
  hideBuiltInPrint?: boolean;
}

export const ListPageHeader: React.FC<ListPageHeaderProps> = ({
  title,
  workspace = false,
  resultCount,
  description,
  modelCode,
  savedViews,
  currentView,
  viewsLoading,
  activeViewType,
  onSelectView,
  onSelectDefaultView,
  onCreateView,
  onManageViews,
  onViewTypeChange,
  enableMultiView,
  availableViewTypes = ['table'],
  buttons,
  toolbarActions,
  onAction,
  onToolbarConfigChange,
  resolveLabel,
  t: providedT,
  evaluateVisible,
  evaluateDisabled,
  onImport,
  onExport,
  exportFilters,
  isTenantMemberPage,
  onInvite,
  onImportMembers,
  hideSavedViews,
  hideBuiltInImport,
  hideBuiltInExport,
  hideBuiltInPrint,
}) => {
  const { t: contextT } = useI18n();
  const t = providedT ?? contextT;
  return (
    <div data-list-heading={workspace ? undefined : "standard"} className="mb-6 bg-transparent pt-1">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <div>
            <h2 className={`text-text flex min-w-0 items-center gap-3 text-2xl font-semibold tracking-tight break-words`}>
              {!workspace && <span className="bg-accent-weak text-accent hidden size-10 shrink-0 items-center justify-center rounded-xl sm:flex"><TableProperties className="size-5" aria-hidden /></span>}
              <span className="min-w-0 wrap-anywhere">{title}</span>
            </h2>
            {description && <p className="text-text-2 mt-2 text-xs">{description}</p>}
          </div>
          {resultCount != null && Number.isFinite(resultCount) && resultCount >= 0 && (
            <span className="bg-accent-weak text-accent rounded-full px-2.5 py-1 text-xs font-semibold tabular-nums">
              {resultCount}
            </span>
          )}
          {!hideSavedViews && (
            <ViewSelector
              views={savedViews}
              currentView={currentView}
              onSelectView={onSelectView}
              onSelectDefaultView={onSelectDefaultView}
              onCreateView={onCreateView}
              onManageViews={onManageViews}
              loading={viewsLoading}
              activeViewType={activeViewType}
              onViewTypeChange={onViewTypeChange}
            />
          )}
          {enableMultiView && (
            <ViewModeSwitcher
              activeType={activeViewType}
              availableTypes={availableViewTypes}
              onChange={onViewTypeChange}
            />
          )}
        </div>
        <div
          className="print-hide flex flex-wrap items-center gap-2 lg:justify-end"
          data-print="hide"
          data-testid={deriveTestId('list', modelCode, 'toolbar')}
        >
          {isTenantMemberPage && onInvite && (
            <button
              type="button"
              data-testid="invite-section"
              onClick={onInvite}
              className="rounded-control inline-flex h-9 items-center gap-1.5 bg-emerald-600 px-3.5 text-sm font-medium text-white shadow-sm transition-colors duration-150 hover:bg-emerald-700"
            >
              {t('member.invite')}
            </button>
          )}
          {isTenantMemberPage && onImportMembers && (
            <button
              type="button"
              data-testid="member-import-entry"
              onClick={onImportMembers}
              className="rounded-control bg-accent hover:bg-accent-hover inline-flex h-9 items-center gap-1.5 px-3.5 text-sm font-medium text-white shadow-sm transition-colors duration-150"
            >
              {t('member.import')}
            </button>
          )}
          {workspace && !hideBuiltInExport && (
            <button
              type="button"
              onClick={() => onExport('xlsx')}
              data-testid="workspace-export"
              className="border-border-strong text-text-2 inline-flex h-9 items-center gap-2 rounded-md border bg-white px-3 text-xs"
            >
              <Download className="h-3.5 w-3.5" />
              {t('action.export', undefined, 'Export')}
            </button>
          )}
          <ToolbarActionGroup
            buttons={buttons}
            toolbarActions={toolbarActions}
            onAction={onAction}
            onConfigChange={onToolbarConfigChange}
            resolveLabel={resolveLabel}
            t={t}
            evaluateVisible={evaluateVisible}
            evaluateDisabled={evaluateDisabled}
            onImport={onImport}
            onExport={onExport}
            modelCode={modelCode}
            filters={exportFilters}
            hideBuiltInImport={hideBuiltInImport ?? isTenantMemberPage}
            hideBuiltInExport={workspace || hideBuiltInExport}
            hideBuiltInPrint={hideBuiltInPrint}
          />
        </div>
      </div>
    </div>
  );
};

export default ListPageHeader;

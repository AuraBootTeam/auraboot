/**
 * Dashboard Viewer
 * Read-only rendering of a dashboard - used outside the designer (e.g., Reports Overview).
 * Supports chart linkage and drill-down but no editing, dragging, or resizing.
 */

import { widgetContainerStyle } from '../utils/widgetAppearance';
import React, { useCallback, useRef, useMemo, useState, useEffect } from 'react';
import GridLayout from 'react-grid-layout/legacy';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import { renderWidget } from './WidgetRenderer';
import { normalizeChartType } from '~/framework/smart/charts/SharedChartFactory';
import type { Widget, LayoutConfig } from '../types';
import type { Layout } from '~/framework/smart/types/dashboard';
import type { DrillDownConfig, FilterConfig } from '~/framework/smart/types/chart';
import { ChartWidgetWrapper } from '~/framework/smart/components/dashboard/ChartWidgetWrapper';
import { ExportPdfButton } from '~/framework/smart/components/data-tools/ExportPdfButton';
import { DashboardExportExcel } from './DashboardExportExcel';
import { useI18n } from '~/contexts/I18nContext';
import { DESIGNER_I18N, resolveDesignerText } from '~/shared/designer/designerI18n';
import { deriveTestId } from '~/framework/meta/rendering/utils/deriveTestId';
import { getLocalizedText } from '~/framework/meta/runtime/expression/i18n-renderer';
import { buildDrillDownTarget, type DrillDownPayload } from '../utils/drillDownNavigation';

import { createDashboardUsageId } from '../utils/usageId';
import { DashboardQueryContext } from '~/framework/smart/hooks/DashboardQueryContext';

// Ensure this plugin's workbench widgets are registered before resolution.
// The plugin entry registers them, but the async plugin boot evaluates that
// entry in the browser after the first render — so the server-rendered home
// page stayed "Unknown widget" until something else re-rendered it.
import '~/plugins/core-dashboard';

type LinkageFiltersMap = Record<string, FilterConfig[]>;

export interface DashboardViewerProps {
  surface?: (
    render: (widget: Widget, filters?: Record<string, string>) => React.ReactNode,
  ) => React.ReactNode;
  screen?: {
    dimensions?: Record<string, string>;
    value: string;
    multiple?: string[];
    emit: (value: string, keys?: string[]) => void;
  };
  reportLink?: {
    multiple?: string[];
    group: string;
    field: string;
    value: string;
    emit: (value: string, keys?: string[]) => void;
  };
  /** Saved analytics dashboard identity; queries are resolved on the server. */
  dashboardPid?: string;
  widgets: Widget[];
  layoutConfig: LayoutConfig;
  className?: string;
  /** Dashboard title for export file names */
  title?: string;
  /** Show export toolbar */
  showExport?: boolean;
  /**
   * When true, suppress the per-widget action menu (kebab) that
   * ChartWidgetWrapper renders. Used by informational pages like the
   * workbench /home where raw CSV/JSON export per widget adds clutter
   * without value. Business dashboards leave this false.
   */
  hideWidgetActions?: boolean;
}

export const DashboardViewer: React.FC<DashboardViewerProps> = ({
  reportLink,
  surface,
  screen,
  widgets,
  dashboardPid,
  layoutConfig,
  className = '',
  title = 'dashboard',
  showExport = false,
  hideWidgetActions = false,
}) => {
  const { locale, t } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const visit = useMemo(
    () => ({ dashboardPid, usageId: createDashboardUsageId() }),
    [dashboardPid],
  );
  const [containerWidth, setContainerWidth] = useState(1200);
  const [linkageFilters, setLinkageFilters] = useState<LinkageFiltersMap>({});

  const handleLinkageEmit = useCallback(
    (groupId: string, filters: FilterConfig[]) => {
      if (reportLink?.group === groupId) {
        const f = filters.find(
          (f) => f.field === reportLink.field && (f.operator === 'eq' || f.operator === 'in'),
        );
        if (f?.operator === 'in' && Array.isArray(f.value))
          reportLink.emit(String(f.value.length), f.value.map(String));
        else if (f || !filters.length) reportLink.emit(String(f?.value ?? ''));
      }
      setLinkageFilters((prev) => ({
        ...prev,
        [groupId]: filters,
      }));
    },
    [reportLink],
  );
  const group = reportLink?.group,
    field = reportLink?.field,
    value = reportLink?.value,
    multiple = reportLink?.multiple;
  const effective = useMemo(() => {
    if (!group || !field) return linkageFilters;
    const rest = (linkageFilters[group] ?? []).filter((f) => f.field !== field);
    return {
      ...linkageFilters,
      [group]: multiple?.length
        ? [...rest, { field, operator: 'in' as const, value: multiple }]
        : value
          ? [...rest, { field, operator: 'eq' as const, value }]
          : rest,
    };
  }, [group, field, value, multiple, linkageFilters]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const nextWidth = Math.max(0, Math.floor(entry.contentRect.width - 32));
        setContainerWidth((currentWidth) =>
          Math.abs(currentWidth - nextWidth) <= 1 ? currentWidth : nextWidth,
        );
      }
    });

    resizeObserver.observe(container);
    return () => resizeObserver.disconnect();
  }, []);

  // Keep authored desktop geometry; stack narrow viewers in reading order.
  const singleColumn = containerWidth < 640;
  const layout = useMemo(
    () =>
      widgets.map(
        (widget): Layout => ({
          i: widget.id,
          x: widget.x,
          y: widget.y,
          w: widget.w,
          h: widget.h,
          minW: widget.minW,
          minH: widget.minH,
          maxW: widget.maxW,
          maxH: widget.maxH,
          static: true,
        }),
      ),
    [widgets],
  );

  const renderViewerWidget = (
    widget: Widget,
    autoHeight = false,
    dimensions?: Record<string, string>,
  ) => {
    const linkageConfig = widget.config.linkage;
    const drillDownConfig = widget.config.drillDown;
    const cardDrillDownEnabled = Array.isArray(widget.config.cards)
      ? widget.config.cards.some(
          (card) => (card as { drillDown?: DrillDownConfig }).drillDown?.enabled,
        )
      : false;
    const groupId = linkageConfig?.groupId || 'default';
    const widgetTitle = getLocalizedText(widget.config.title, locale, t);

    const key = linkageConfig?.emitField;
    const linked = screen && groupId === 'screen' && key;
    const widgetLinkageFilters: FilterConfig[] | undefined = linked
      ? screen.multiple?.length
        ? [{ field: key, operator: 'in', value: screen.multiple }]
        : screen.value
          ? [{ field: key, operator: 'eq', value: screen.value }]
          : []
      : linkageConfig?.receiveFilter
        ? effective[groupId]
        : undefined;

    const chartElement = renderWidget({
      widget,
      autoHeight,
      linkageFilters:
        dimensions && Object.keys(dimensions).length
          ? [
              ...(widgetLinkageFilters ?? []),
              ...Object.entries(dimensions).map(([field, value]) => ({
                field,
                value,
                operator: 'eq' as const,
              })),
            ]
          : widgetLinkageFilters,
      onLinkageEmit: linkageConfig?.emitFilter
        ? (filters: FilterConfig[]) => {
            if (!linked) return handleLinkageEmit(groupId, filters);
            const match = filters.find((f) => f.field === key);
            if (!filters.length) screen.emit('');
            else if (match?.operator === 'eq') screen.emit(String(match.value ?? ''));
            else if (match?.operator === 'in' && Array.isArray(match.value))
              screen.emit(String(match.value.length), match.value.map(String));
          }
        : undefined,
      onDrillDown:
        drillDownConfig?.enabled || cardDrillDownEnabled
          ? (payload: DrillDownPayload) => {
              const activeDrillDownConfig = Array.isArray(payload) ? drillDownConfig : payload;
              if (!activeDrillDownConfig) return;
              const target = buildDrillDownTarget(
                activeDrillDownConfig,
                Array.isArray(payload) ? payload : [],
              );
              if (target) {
                window.location.href = target;
              }
            }
          : undefined,
    });

    return (
      <DashboardQueryContext.Provider
        value={
          visit.dashboardPid
            ? { ...visit, dashboardPid: visit.dashboardPid, widgetId: widget.id }
            : null
        }
      >
        <ChartWidgetWrapper
          autoHeight={autoHeight}
          title={widgetTitle}
          dataSource={
            widget.config
              .dataSource as unknown as import('~/framework/smart/types/chart').ChartDataSource
          }
          linkageFilters={
            widgetLinkageFilters as unknown as import('~/framework/smart/types/chart').FilterConfig[]
          }
          enableExport={!hideWidgetActions}
        >
          {chartElement}
        </ChartWidgetWrapper>
      </DashboardQueryContext.Provider>
    );
  };

  if (surface) return <>{surface((w, filters) => renderViewerWidget(w, false, filters))}</>;
  if (widgets.length === 0) {
    return (
      <div className={`flex h-64 flex-col items-center justify-center text-gray-400 ${className}`}>
        <svg className="mb-3 h-12 w-12" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={1.5}
            d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 013 19.875v-6.75zM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V8.625zM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V4.125z"
          />
        </svg>
        <p className="text-sm">{resolveDesignerText(DESIGNER_I18N.viewer.noData, locale)}</p>
        <p className="mt-1 text-xs text-gray-300">
          {resolveDesignerText(DESIGNER_I18N.viewer.configureHint, locale)}
        </p>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={`overflow-auto ${className}`}
      data-testid={deriveTestId('dashboard', title.replace(/\s+/g, '_'), 'container')}
    >
      {showExport && widgets.length > 0 && (
        <div
          className="mb-3 flex items-center justify-end gap-2"
          data-testid="viewer-export-toolbar"
        >
          <ExportPdfButton targetRef={containerRef} fileName={title} orientation="landscape" />
          <DashboardExportExcel widgets={widgets} fileName={title} />
        </div>
      )}
      {singleColumn ? (
        <div className="grid grid-cols-1" style={{ gap: layoutConfig.gap }}>
          {[...widgets]
            .sort((a, b) => a.y - b.y || a.x - b.x)
            .map((widget) => {
              // A stacked shortcut grid can need several rows even if the desktop card only needs one.
              const kind = normalizeChartType(widget.type);
              const autoHeight = kind === 'number-card' || kind === 'shortcuts';
              const authoredHeight =
                widget.h * layoutConfig.rowHeight + (widget.h - 1) * layoutConfig.gap;
              return (
                <div
                  key={widget.id}
                  data-testid={`dashboard-block-${widget.id}`}
                  style={autoHeight ? undefined : { height: authoredHeight }}
                >
                  <div
                    style={widgetContainerStyle(widget.config)}
                    className={`${autoHeight ? 'h-auto' : 'h-full'} overflow-hidden rounded-[24px] border border-slate-200/80 bg-white/92 shadow-[0_12px_34px_rgba(15,23,42,0.08)] backdrop-blur-sm dark:border-gray-700/80 dark:bg-gray-900/92 dark:shadow-[0_12px_34px_rgba(0,0,0,0.35)]`}
                  >
                    {renderViewerWidget(widget, autoHeight)}
                  </div>
                </div>
              );
            })}
        </div>
      ) : (
        <GridLayout
          className="layout"
          layout={layout}
          cols={layoutConfig.columns}
          rowHeight={layoutConfig.rowHeight}
          width={containerWidth}
          margin={[layoutConfig.gap, layoutConfig.gap]}
          containerPadding={[0, 0]}
          isDraggable={false}
          isResizable={false}
          resizeHandles={[]}
          compactType={layoutConfig.compactType ?? 'vertical'}
          useCSSTransforms
        >
          {widgets.map((widget) => (
            <div key={widget.id} data-testid={`dashboard-block-${widget.id}`}>
              <div
                style={widgetContainerStyle(widget.config)}
                className="h-full overflow-hidden rounded-[24px] border border-slate-200/80 bg-white/92 shadow-[0_12px_34px_rgba(15,23,42,0.08)] backdrop-blur-sm dark:border-gray-700/80 dark:bg-gray-900/92 dark:shadow-[0_12px_34px_rgba(0,0,0,0.35)]"
              >
                {renderViewerWidget(widget)}
              </div>
            </div>
          ))}
        </GridLayout>
      )}
    </div>
  );
};

export default DashboardViewer;

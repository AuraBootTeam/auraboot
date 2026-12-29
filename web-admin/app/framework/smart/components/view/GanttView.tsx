/**
 * GanttView Component
 *
 * Adapter that bridges SavedView's ViewConfig to gantt-task-react.
 * Reads gantt configuration from ViewConfig and renders the Gantt chart.
 */

import { useI18n } from '~/contexts/I18nContext';
import React, { useMemo, useCallback, useState, useEffect, useRef } from 'react';
import { Gantt, ViewMode, type Task as GanttTask } from 'gantt-task-react';
import 'gantt-task-react/dist/index.css';
import type { ViewConfig } from '~/framework/smart/types/savedView';
import type { FilterConfig } from '~/framework/smart/types/chart';
import { dynamicService } from '~/shared/services/dynamicService';
import { fetchResult } from '~/shared/services/http-client/HttpClient';
import { DataLimitBanner, ViewDiagnostics, ViewEmptyState } from './shared';
import { cn } from '~/utils/cn';
import { getLegacyCompatibleRecordPid } from '~/framework/meta/utils/publicRecordId';

/**
 * Props for GanttView component
 */
export interface GanttViewProps {
  /** View configuration containing gantt settings */
  viewConfig?: ViewConfig;
  /** Model code for data fetching */
  modelCode: string;
  /** Callback when a task (record) is clicked */
  onTaskClick?: (recordPid: string) => void;
  /** Callback when a task date is changed via drag */
  onTaskDateChange?: (recordPid: string, start: string, end: string) => void;
  /** Callback when task progress is changed */
  onTaskProgressChange?: (recordPid: string, progress: number) => void;
  /** Callback to open current view configuration */
  onOpenViewConfig?: () => void;
  /** Callback to switch back to table view */
  onSwitchToTableView?: () => void;
  /** External filter conditions */
  linkageFilters?: FilterConfig[];
  /** Custom CSS class */
  className?: string;
}

type GanttViewMode = 'Day' | 'Week' | 'Month';

const VIEW_MODE_MAP: Record<GanttViewMode, ViewMode> = {
  Day: ViewMode.Day,
  Week: ViewMode.Week,
  Month: ViewMode.Month,
};

interface GanttDataDiagnostics {
  totalRecords: number;
  validRecords: number;
  missingStartOnly: number;
  missingEndOnly: number;
  missingBoth: number;
  invalidDateRecords: number;
}

type GanttIssueReason = 'missing_both' | 'missing_start' | 'missing_end' | 'invalid_date';

interface GanttIssueRecord {
  recordPid: string;
  title: string;
  reason: GanttIssueReason;
  startValue: unknown;
  endValue: unknown;
}

/**
 * GanttView - Bridges SavedView ViewConfig to gantt-task-react
 */
// Reserve most of the frozen list for the record name. Keep row heights
// identical to the SVG timeline so long labels cannot shift later rows.
const taskGrid = 'grid grid-cols-[minmax(0,1fr)_105px_105px] items-center border-b border-border';
const TaskHeader: NonNullable<React.ComponentProps<typeof Gantt>['TaskListHeader']> = ({
  headerHeight, rowWidth, fontFamily, fontSize,
}) => {
  const { locale } = useI18n();
  const labels = locale.startsWith('zh') ? ['任务名称', '开始日期', '完成日期'] : ['Task', 'Start', 'End'];
  return (
    <div className={cn(taskGrid, 'bg-subtle font-medium text-text-2')}
      style={{ height: headerHeight, width: `calc(3 * ${rowWidth})`, fontFamily, fontSize }}>
      {labels.map(label => <span className="px-3" key={label}>{label}</span>)}
    </div>
  );
};

const TaskRows: NonNullable<React.ComponentProps<typeof Gantt>['TaskListTable']> = ({
  tasks, rowWidth, rowHeight, fontFamily, fontSize, selectedTaskId, setSelectedTask, locale,
}) => {
  const date = useMemo(() => new Intl.DateTimeFormat(locale, {
    year: 'numeric', month: '2-digit', day: '2-digit',
  }), [locale]);
  return (
    <div style={{ width: `calc(3 * ${rowWidth})`, fontFamily, fontSize }}>
      {tasks.map(task => (
        <button key={task.id} type="button" title={task.name} onClick={() => setSelectedTask(task.id)}
          aria-pressed={selectedTaskId === task.id}
          className={cn(taskGrid, 'w-full text-left hover:bg-subtle', selectedTaskId === task.id && 'bg-accent-weak text-accent')}
          style={{ height: rowHeight }}>
          <span className="line-clamp-2 px-3 text-[13px] leading-4 font-medium">{task.name}</span>
          {[task.start, task.end].map((value, i) => (
            <span className="whitespace-nowrap px-2 text-xs tabular-nums text-text-2" key={i}>{date.format(value)}</span>
          ))}
        </button>
      ))}
    </div>
  );
};

export const GanttView: React.FC<GanttViewProps> = ({
  viewConfig,
  modelCode,
  onTaskClick,
  onTaskDateChange,
  onTaskProgressChange,
  onOpenViewConfig,
  onSwitchToTableView,
  linkageFilters,
  className,
}) => {
  const { locale } = useI18n();
  const zh = locale.startsWith('zh');
  const [tasks, setTasks] = useState<GanttTask[]>([]);
  const [taskRecordPidMap, setTaskRecordPidMap] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [criticalPathIds, setCriticalPathIds] = useState<Set<string>>(new Set());
  const [diagnostics, setDiagnostics] = useState<GanttDataDiagnostics>({
    totalRecords: 0,
    validRecords: 0,
    missingStartOnly: 0,
    missingEndOnly: 0,
    missingBoth: 0,
    invalidDateRecords: 0,
  });
  const [issueRecords, setIssueRecords] = useState<GanttIssueRecord[]>([]);
  const [apiTotal, setApiTotal] = useState(0);
  const [viewMode, setViewMode] = useState<GanttViewMode>(
    (viewConfig?.ganttDefaultView as GanttViewMode) || 'Day',
  );
  const abortRef = useRef<AbortController | null>(null);

  const startDateField = viewConfig?.ganttStartDateField;
  const endDateField = viewConfig?.ganttEndDateField;
  const titleField = viewConfig?.ganttTitleField || 'name';
  const progressField = viewConfig?.ganttProgressField;
  const dependencyField = viewConfig?.ganttDependencyField;

  // Fetch records and convert to Gantt tasks
  const fetchTasks = useCallback(async () => {
    if (!startDateField || !endDateField) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);

    try {
      const result = await dynamicService.findByPage(modelCode, {
        countMode: 'exact',
        pageNum: 1,
        pageSize: 500,
      });

      if (controller.signal.aborted) return;

      setApiTotal(result.total ?? result.records.length);

      const nextDiagnostics: GanttDataDiagnostics = {
        totalRecords: result.records.length,
        validRecords: 0,
        missingStartOnly: 0,
        missingEndOnly: 0,
        missingBoth: 0,
        invalidDateRecords: 0,
      };
      const nextIssues: GanttIssueRecord[] = [];

      const ganttTasks: GanttTask[] = [];
      const nextTaskRecordPidMap: Record<string, string> = {};
      for (const record of result.records) {
        const startRaw = record[startDateField];
        const endRaw = record[endDateField];
        const hasStart = startRaw != null && startRaw !== '';
        const hasEnd = endRaw != null && endRaw !== '';
        const titleVal = String(
          record[titleField] ?? record['name'] ?? record['pid'] ?? 'Untitled',
        );
        const recordPid = getLegacyCompatibleRecordPid(record) || '';
        nextTaskRecordPidMap[recordPid] = recordPid;

        if (!hasStart && !hasEnd) {
          nextDiagnostics.missingBoth += 1;
          nextIssues.push({
            recordPid: recordPid,
            title: titleVal,
            reason: 'missing_both',
            startValue: startRaw,
            endValue: endRaw,
          });
          continue;
        }
        if (!hasStart) {
          nextDiagnostics.missingStartOnly += 1;
          nextIssues.push({
            recordPid: recordPid,
            title: titleVal,
            reason: 'missing_start',
            startValue: startRaw,
            endValue: endRaw,
          });
          continue;
        }
        if (!hasEnd) {
          nextDiagnostics.missingEndOnly += 1;
          nextIssues.push({
            recordPid: recordPid,
            title: titleVal,
            reason: 'missing_end',
            startValue: startRaw,
            endValue: endRaw,
          });
          continue;
        }

        const startVal = new Date(String(startRaw));
        const endVal = new Date(String(endRaw));
        if (isNaN(startVal.getTime()) || isNaN(endVal.getTime())) {
          nextDiagnostics.invalidDateRecords += 1;
          nextIssues.push({
            recordPid: recordPid,
            title: titleVal,
            reason: 'invalid_date',
            startValue: startRaw,
            endValue: endRaw,
          });
          continue;
        }

        const progressVal = progressField
          ? Math.max(0, Math.min(100, Number(record[progressField]) || 0))
          : 0;

        // Parse dependencies (comma-separated IDs)
        const deps: string[] = [];
        if (dependencyField && record[dependencyField]) {
          const depValue = record[dependencyField];
          if (Array.isArray(depValue)) {
            deps.push(...depValue.map(String));
          } else if (typeof depValue === 'string') {
            deps.push(
              ...depValue
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
            );
          }
        }

        const isCritical = criticalPathIds.has(recordPid);
        nextDiagnostics.validRecords += 1;

        ganttTasks.push({
          id: recordPid,
          name: titleVal,
          type: 'task',
          start: startVal,
          end: endVal < startVal ? startVal : endVal,
          progress: progressVal,
          dependencies: deps.length > 0 ? deps : [],
          isDisabled: false,
          styles: isCritical
            ? {
                progressColor: '#DC2626',
                progressSelectedColor: '#B91C1C',
                backgroundColor: '#FCA5A5',
                backgroundSelectedColor: '#F87171',
              }
            : {
                progressColor: '#3B82F6',
                progressSelectedColor: '#2563EB',
                backgroundColor: '#93C5FD',
                backgroundSelectedColor: '#60A5FA',
              },
        });
      }

      setDiagnostics(nextDiagnostics);
      setIssueRecords(nextIssues);
      setTasks(ganttTasks);
      setTaskRecordPidMap(nextTaskRecordPidMap);
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : 'Failed to fetch gantt data');
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [
    modelCode,
    startDateField,
    endDateField,
    titleField,
    progressField,
    dependencyField,
    criticalPathIds,
  ]);

  // Fetch critical path data when dependency field is configured
  const fetchCriticalPath = useCallback(async () => {
    if (!dependencyField) return;
    try {
      const result = await fetchResult<{
        criticalPathNodeIds: string[];
        scheduleMap: Record<string, Record<string, number>>;
        totalDuration: number;
      }>('/meta/schedule/critical-path', {
        params: {
          modelCode,
          projectId: '',
          dependencyField,
        },
      });
      if (result.code === '0' && result.data?.criticalPathNodeIds) {
        setCriticalPathIds(new Set(result.data.criticalPathNodeIds));
      }
    } catch (error) {
      // CPM is non-critical — silently degrade to no highlighting
      console.warn('[GanttView] previously-silent catch', error);
    }
  }, [modelCode, dependencyField]);

  useEffect(() => {
    fetchTasks();
    if (dependencyField) {
      fetchCriticalPath();
    }
    return () => {
      abortRef.current?.abort();
    };
  }, [fetchTasks, dependencyField, fetchCriticalPath, linkageFilters]);

  // Handle task click
  const handleTaskClick = useCallback(
    (task: GanttTask) => {
      const pid = taskRecordPidMap[task.id] || task.id;
      onTaskClick?.(pid);
    },
    [onTaskClick, taskRecordPidMap],
  );

  // Handle date change via drag
  const handleDateChange = useCallback(
    async (task: GanttTask) => {
      if (!startDateField || !endDateField) return;

      try {
        const startStr = task.start.toISOString().split('T')[0];
        const endStr = task.end.toISOString().split('T')[0];

        const updateData: Record<string, unknown> = {
          [startDateField]: startStr,
          [endDateField]: endStr,
        };

        await dynamicService.update(modelCode, task.id, updateData);

        // Update local state
        setTasks((prev) =>
          prev.map((t) => (t.id === task.id ? { ...t, start: task.start, end: task.end } : t)),
        );

        onTaskDateChange?.(task.id, startStr, endStr);
      } catch {
        // Revert on error by refetching
        fetchTasks();
      }
    },
    [modelCode, startDateField, endDateField, onTaskDateChange, fetchTasks],
  );

  // Handle progress change via drag
  const handleProgressChange = useCallback(
    async (task: GanttTask) => {
      if (!progressField) return;

      try {
        await dynamicService.update(modelCode, task.id, {
          [progressField]: Math.round(task.progress),
        });

        setTasks((prev) =>
          prev.map((t) => (t.id === task.id ? { ...t, progress: task.progress } : t)),
        );

        onTaskProgressChange?.(task.id, Math.round(task.progress));
      } catch {
        fetchTasks();
      }
    },
    [modelCode, progressField, onTaskProgressChange, fetchTasks],
  );

  // Reserve the task list before fitting the visible calendar to its actual span.
  const frame = useRef<HTMLDivElement>(null);
  const [frameWidth, setFrameWidth] = useState(0);
  useEffect(() => {
    const element = frame.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => setFrameWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [tasks, loading]);

  const columnWidth = useMemo(() => {
    if (viewMode !== 'Month' || !tasks.length || !frameWidth) return viewMode === 'Week' ? 92 : viewMode === 'Month' ? 300 : 65;
    const month = (date: Date) => date.getFullYear() * 12 + date.getMonth();
    const first = Math.min(...tasks.map(task => month(task.start)));
    const last = Math.max(...tasks.map(task => month(task.end)));
    const available = frameWidth - 3 * 155 - 20;
    return Math.max(88, Math.min(300, Math.floor(available / (last - first + 1))));
  }, [viewMode, tasks, frameWidth]);

  const period = useMemo(() => {
    if (!tasks.length) return '';
    const format = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric' });
    const start = Math.min(...tasks.map(task => task.start.getTime()));
    const end = Math.max(...tasks.map(task => task.end.getTime()));
    return format.formatRange(start, end);
  }, [tasks, locale]);

  // No required fields configured
  if (!startDateField || !endDateField) {
    return (
      <ViewEmptyState
        variant="not-configured"
        title="甘特图未配置"
        description="请配置开始日期字段和结束日期字段后再显示甘特图。"
        onConfigure={onOpenViewConfig}
        onSwitchToTableView={onSwitchToTableView}
        className={className}
      />
    );
  }

  if (error) {
    return (
      <ViewEmptyState
        variant="error"
        title="Failed to load gantt data"
        error={error}
        onRetry={fetchTasks}
        className={className}
      />
    );
  }

  return (
    <div className={cn('rounded-card border border-border bg-panel text-text', className)}>
      <DataLimitBanner
        fetchedCount={diagnostics.totalRecords}
        totalCount={apiTotal}
        onSwitchToTableView={onSwitchToTableView}
        className="mx-4 mt-2"
      />

      {/* Toolbar */}
      <div className="flex items-center flex-wrap justify-between gap-3 border-b border-border bg-subtle px-4 py-3 tabular-nums">
        <div className="flex flex-wrap items-center gap-3" data-testid="gantt-view-status">
          {period && <span className="text-sm font-semibold text-text">{period}</span>}
          <span className="text-sm font-medium text-text-2">
            {diagnostics.validRecords !== diagnostics.totalRecords
              ? `${diagnostics.validRecords}/${diagnostics.totalRecords}`
              : tasks.length} {zh ? '个任务' : 'tasks'}
          </span>
          {criticalPathIds.size > 0 && (
            <span className="flex items-center gap-1 text-xs text-red-600">
              <span className="inline-block h-3 w-3 rounded bg-red-400" />
              {zh ? '关键路径' : 'Critical path'} ({criticalPathIds.size})
            </span>
          )}
          {loading && (
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-blue-200 border-t-blue-600" />
          )}
        </div>
        <div className="flex items-center gap-1">
          {(['Day', 'Week', 'Month'] as GanttViewMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setViewMode(mode)}
              className={cn(
                'rounded-md px-3 py-1 text-xs transition-colors',
                viewMode === mode
                  ? 'bg-blue-100 font-medium text-blue-700'
                  : 'text-text-2 hover:bg-subtle',
              )}
            >
              {zh ? { Day: '日', Week: '周', Month: '月' }[mode] : mode}
            </button>
          ))}
        </div>
      </div>

      {startDateField === endDateField && (
        <div
          data-testid="gantt-config-warning"
          className="mx-4 mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800"
        >
          甘特图配置提醒：开始日期字段和结束日期字段都使用
          <span className="font-semibold"> {startDateField}</span>。通常需要选择两个不同字段。
        </div>
      )}

      {/* Gantt Chart */}
      <div className="record-gantt overflow-x-auto bg-white text-gray-900" ref={frame}>
        {tasks.length > 0 ? (
          <Gantt
            tasks={tasks}
            viewMode={VIEW_MODE_MAP[viewMode]}
            onDateChange={handleDateChange}
            onProgressChange={progressField ? handleProgressChange : undefined}
            onClick={handleTaskClick}
            onDoubleClick={handleTaskClick}
            preStepsCount={viewMode === 'Month' ? 0 : 1}
            columnWidth={columnWidth}
            listCellWidth="155px"
            ganttHeight={tasks.length > 12 ? 12 * 44 : 0}
            rowHeight={44}
            barCornerRadius={6}
            barFill={55}
            barBackgroundColor="#5274cc"
            barProgressColor="#2c4fa7"
            barBackgroundSelectedColor="#4765b3"
            barProgressSelectedColor="#193477"
            fontSize="13px"
            todayColor="rgba(59, 130, 246, 0.06)"
            TaskListHeader={TaskHeader}
            TaskListTable={TaskRows}
            locale={locale}
          />
        ) : !loading ? (
          <ViewDiagnostics
            totalRecords={diagnostics.totalRecords}
            validRecords={diagnostics.validRecords}
            categories={[
              { key: 'missing_both', label: '缺少开始和结束日期', count: diagnostics.missingBoth },
              {
                key: 'missing_start',
                label: '缺少开始日期',
                count: diagnostics.missingStartOnly,
              },
              { key: 'missing_end', label: '缺少结束日期', count: diagnostics.missingEndOnly },
              {
                key: 'invalid_date',
                label: '日期值无效',
                count: diagnostics.invalidDateRecords,
              },
            ]}
            issues={issueRecords.map((ir) => ({
              recordPid: ir.recordPid,
              title: ir.title,
              reason: ir.reason,
              details: { startValue: ir.startValue, endValue: ir.endValue },
            }))}
            fieldMapping={{ 开始日期: startDateField!, 结束日期: endDateField! }}
            onRecordClick={onTaskClick}
            onOpenViewConfig={onOpenViewConfig}
            onSwitchToTableView={onSwitchToTableView}
            onRefresh={fetchTasks}
          />
        ) : null}
      </div>
    </div>
  );
};

export default GanttView;

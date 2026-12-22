/**
 * Dashboard Designer Store
 * Zustand store for dashboard state management
 */

import { create } from 'zustand';
import { getLocalizedText } from '~/framework/meta/runtime/expression/i18n-renderer';
import { widgetText } from '../widgets/widgetText';
import { immer } from 'zustand/middleware/immer';
import { subscribeWithSelector } from 'zustand/middleware';
import type {
  Dashboard,
  Widget,
  WidgetConfig,
  LayoutConfig,
  DashboardScope,
  ValidationResult,
  ValidationError,
} from '../types';
import { dashboardService } from '../services/dashboardService';
import { parseDashboardDocument } from '../utils/dashboardDocument';
import { aggregateModelField, hasAggregateModel } from '~/framework/smart/utils/aggregateModel';

/**
 * Generate unique widget ID using crypto.randomUUID for collision resistance
 */
function generateWidgetId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `widget_${crypto.randomUUID()}`;
  }
  return `widget_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

/**
 * Default layout configuration
 */
const DEFAULT_LAYOUT_CONFIG: LayoutConfig = {
  columns: 12,
  rowHeight: 100,
  gap: 16,
  compactType: 'vertical',
};

interface DashboardStore {
  // Dashboard data
  dashboard: Dashboard | null;
  widgets: Widget[];
  layoutConfig: LayoutConfig;

  // Selection state
  selectedWidgetId: string | null;

  // UI state
  isDirty: boolean;
  isSaving: boolean;
  isLoading: boolean;

  // Monotonic counter bumped by every content mutation. A dashboard fetch that
  // started before a mutation is OLDER than the on-screen state and must not
  // replace it when it lands (widgets would visibly vanish mid-authoring).
  mutationGeneration: number;

  // Undo/Redo history
  history: Widget[][];
  historyIndex: number;

  // Validation
  validationResult: ValidationResult | null;

  // Actions - Dashboard
  loadDashboard: (pid: string) => Promise<void>;
  createDashboard: (title: string, scope?: DashboardScope) => void;
  importDocument: (text: string) => void;
  updateDashboardMeta: (meta: {
    title?: string;
    description?: string;
    scope?: DashboardScope;
    teamId?: string;
  }) => void;
  saveDashboard: () => Promise<void>;
  publishDashboard: () => Promise<void>;
  unpublishDashboard: () => Promise<void>;

  // Actions - Widgets
  addWidget: (widget: Omit<Widget, 'id'>) => string;
  updateWidget: (widgetId: string, updates: Partial<Widget>) => void;
  updateWidgetConfig: (widgetId: string, config: Partial<WidgetConfig>) => void;
  deleteWidget: (widgetId: string) => void;
  duplicateWidget: (widgetId: string) => string;

  // Actions - Layout
  updateLayout: (widgets: Widget[]) => void;
  updateLayoutConfig: (config: Partial<LayoutConfig>) => void;

  // Actions - Selection
  selectWidget: (widgetId: string | null) => void;

  // Actions - History
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;

  // Actions - Validation
  validate: (locale?: string) => ValidationResult;

  // Actions - State
  setDirty: (dirty: boolean) => void;
  reset: () => void;

  // Utilities
  getWidgetById: (widgetId: string) => Widget | undefined;
}

// In-flight dashboard loads keyed by pid: concurrent loadDashboard calls share
// one fetch instead of racing two responses into the same widgets array. The
// entry records the generation the fetch started under — once that generation
// is superseded (reset, local edits) the response is guaranteed to be dropped,
// so the entry must stop being handed out and a new caller refetches for real.
const loadDashboardInFlight = new Map<string, { promise: Promise<void>; generation: number }>();

const initialState = {
  dashboard: null as Dashboard | null,
  widgets: [] as Widget[],
  layoutConfig: { ...DEFAULT_LAYOUT_CONFIG },
  selectedWidgetId: null as string | null,
  isDirty: false,
  isSaving: false,
  isLoading: false,
  mutationGeneration: 0,
  history: [] as Widget[][],
  historyIndex: -1,
  validationResult: null as ValidationResult | null,
};

export const useDashboardStore = create<DashboardStore>()(
  subscribeWithSelector(
    immer((set, get) => ({
      ...initialState,

      // ==================== Dashboard Actions ====================

      loadDashboard: async (pid: string) => {
        // Concurrent loads for the same dashboard (double effect invocation,
        // remounts) must share one fetch: a later response would otherwise
        // clobber widgets saved by actions that ran between the two responses.
        const inFlight = loadDashboardInFlight.get(pid);
        if (inFlight) {
          if (inFlight.generation === get().mutationGeneration) return inFlight.promise;
          // The generation moved on (remount reset, local edits): the shared
          // response is already sentenced to the stale check. Drop the entry
          // and fall through to a real fetch under the current generation.
          loadDashboardInFlight.delete(pid);
        }

        const requestedGeneration = get().mutationGeneration;
        set((state) => {
          state.isLoading = true;
        });

        // The finally below compares against `load` itself so a stale load can
        // never evict a newer entry for the same pid; the definite-assignment
        // assertion is safe because finally only runs once the promise exists.
        let load!: Promise<void>;
        load = (async () => {
          try {
            const dashboard = await dashboardService.findByPid(pid);
            set((state) => {
              // The response is older than what is on screen when local content
              // mutated during the fetch or the designer moved to another
              // dashboard: applying it would visibly wipe unsaved user changes.
              const stale =
                state.mutationGeneration !== requestedGeneration ||
                (state.dashboard !== null && state.dashboard.pid !== pid);
              if (stale) {
                state.isLoading = false;
                return;
              }
              state.dashboard = dashboard;
              state.widgets = dashboard.widgets || [];
              state.layoutConfig = dashboard.layoutConfig || { ...DEFAULT_LAYOUT_CONFIG };
              state.isDirty = false;
              state.isLoading = false;
              state.selectedWidgetId = null;
              state.history = [dashboard.widgets || []];
              state.historyIndex = 0;
            });
          } catch (error) {
            set((state) => {
              state.isLoading = false;
            });
            throw error;
          } finally {
            const entry = loadDashboardInFlight.get(pid);
            if (entry && entry.promise === load) loadDashboardInFlight.delete(pid);
          }
        })();
        loadDashboardInFlight.set(pid, { promise: load, generation: requestedGeneration });
        return load;
      },

      createDashboard: (title: string, scope: DashboardScope = 'personal') => {
        set((state) => {
          state.dashboard = {
            title,
            scope,
            teamId: undefined,
            status: 'draft',
            layoutConfig: { ...DEFAULT_LAYOUT_CONFIG },
            widgets: [],
          };
          state.widgets = [];
          state.layoutConfig = { ...DEFAULT_LAYOUT_CONFIG };
          state.isDirty = true;
          state.selectedWidgetId = null;
          state.history = [[]];
          state.historyIndex = 0;
        });
      },

      importDocument: (text: string) => {
        const { dashboard: draft } = parseDashboardDocument(text);
        set((state) => {
          state.dashboard = { ...draft, scope: 'personal', status: 'draft' };
          state.widgets = draft.widgets;
          state.layoutConfig = draft.layoutConfig;
          state.selectedWidgetId = null;
          state.isDirty = true;
          state.mutationGeneration += 1;
          state.validationResult = null;
          state.history = [JSON.parse(JSON.stringify(draft.widgets))];
          state.historyIndex = 0;
        });
      },

      updateDashboardMeta: (meta: {
        title?: string;
        description?: string;
        scope?: DashboardScope;
        teamId?: string;
      }) => {
        set((state) => {
          if (state.dashboard) {
            if (meta.title !== undefined) state.dashboard.title = meta.title;
            if (meta.description !== undefined) state.dashboard.description = meta.description;
            if (meta.scope !== undefined) state.dashboard.scope = meta.scope;
            if (meta.teamId !== undefined) state.dashboard.teamId = meta.teamId || undefined;
            state.isDirty = true;
          }
        });
      },

      saveDashboard: async () => {
        const state = get();
        if (!state.dashboard) return;

        set((s) => {
          s.isSaving = true;
        });

        try {
          const dashboardData = {
            ...state.dashboard,
            widgets: state.widgets,
            layoutConfig: state.layoutConfig,
          };

          let savedDashboard: Dashboard;
          if (state.dashboard.pid) {
            savedDashboard = await dashboardService.update(state.dashboard.pid, dashboardData);
          } else {
            savedDashboard = await dashboardService.create(dashboardData);
          }

          set((s) => {
            s.dashboard = savedDashboard;
            if (s.layoutConfig.screen && savedDashboard.layoutConfig?.screen) {
              s.layoutConfig.screen.revision = savedDashboard.layoutConfig.screen.revision;
            }
            s.isDirty = false;
            s.isSaving = false;
          });
        } catch (error) {
          set((s) => {
            s.isSaving = false;
          });
          throw error;
        }
      },

      publishDashboard: async () => {
        const state = get();
        if (!state.dashboard?.pid) return;

        const published = await dashboardService.publish(state.dashboard.pid);
        set((s) => {
          if (s.dashboard) {
            s.dashboard.status = published.status;
          }
        });
      },

      unpublishDashboard: async () => {
        const state = get();
        if (!state.dashboard?.pid) return;

        const unpublished = await dashboardService.unpublish(state.dashboard.pid);
        set((s) => {
          if (s.dashboard) {
            s.dashboard.status = unpublished.status;
          }
        });
      },

      // ==================== Widget Actions ====================

      addWidget: (widgetData: Omit<Widget, 'id'>) => {
        const widgetId = generateWidgetId();
        const widget: Widget = {
          ...widgetData,
          id: widgetId,
        };

        set((state) => {
          state.widgets.push(widget);
          state.isDirty = true;
          state.mutationGeneration += 1;
          state.selectedWidgetId = widgetId;

          // Add to history (deep copy to prevent shared references)
          state.history = state.history.slice(0, state.historyIndex + 1);
          state.history.push(JSON.parse(JSON.stringify(state.widgets)));
          state.historyIndex = state.history.length - 1;
        });

        return widgetId;
      },

      updateWidget: (widgetId: string, updates: Partial<Widget>) => {
        set((state) => {
          const index = state.widgets.findIndex((w) => w.id === widgetId);
          if (index !== -1) {
            state.widgets[index] = { ...state.widgets[index], ...updates };
            state.isDirty = true;
            state.mutationGeneration += 1;

            // Add to history (deep copy to prevent shared references)
            state.history = state.history.slice(0, state.historyIndex + 1);
            state.history.push(JSON.parse(JSON.stringify(state.widgets)));
            state.historyIndex = state.history.length - 1;
          }
        });
      },

      updateWidgetConfig: (widgetId: string, configUpdates: Partial<WidgetConfig>) => {
        set((state) => {
          const widget = state.widgets.find((w) => w.id === widgetId);
          if (widget) {
            widget.config = { ...widget.config, ...configUpdates };
            state.isDirty = true;
            state.mutationGeneration += 1;

            // Add to history (deep copy to prevent shared references)
            state.history = state.history.slice(0, state.historyIndex + 1);
            state.history.push(JSON.parse(JSON.stringify(state.widgets)));
            state.historyIndex = state.history.length - 1;
          }
        });
      },

      deleteWidget: (widgetId: string) => {
        set((state) => {
          state.widgets = state.widgets.filter((w) => w.id !== widgetId);
          if (state.selectedWidgetId === widgetId) {
            state.selectedWidgetId = null;
          }
          state.isDirty = true;
          state.mutationGeneration += 1;

          // Add to history (deep copy to prevent shared references)
          state.history = state.history.slice(0, state.historyIndex + 1);
          state.history.push(JSON.parse(JSON.stringify(state.widgets)));
          state.historyIndex = state.history.length - 1;
        });
      },

      duplicateWidget: (widgetId: string) => {
        const state = get();
        const widget = state.widgets.find((w) => w.id === widgetId);
        if (!widget) return '';

        const newWidgetId = generateWidgetId();
        const newWidget: Widget = {
          ...widget,
          id: newWidgetId,
          x: widget.x + 1,
          y: widget.y + 1,
          config: {
            ...widget.config,
            title:
              typeof widget.config.title === 'string'
                ? `${widget.config.title} (${widgetText('panel.copySuffix')['zh-CN']})`
                : Object.fromEntries(
                    Object.entries(widget.config.title).map(([locale, title]) => [
                      locale,
                      `${title} (${getLocalizedText(widgetText('panel.copySuffix'), locale)})`,
                    ]),
                  ),
          },
        };

        set((s) => {
          s.widgets.push(newWidget);
          s.selectedWidgetId = newWidgetId;
          s.isDirty = true;
          s.mutationGeneration += 1;

          // Add to history (deep copy to prevent shared references)
          s.history = s.history.slice(0, s.historyIndex + 1);
          s.history.push(JSON.parse(JSON.stringify(s.widgets)));
          s.historyIndex = s.history.length - 1;
        });

        return newWidgetId;
      },

      // ==================== Layout Actions ====================

      updateLayout: (widgets: Widget[]) => {
        const positions = new Map(widgets.map((widget) => [widget.id, widget]));
        const changed = get().widgets.some((widget) => {
          const next = positions.get(widget.id);
          return (
            next &&
            (widget.x !== next.x ||
              widget.y !== next.y ||
              widget.w !== next.w ||
              widget.h !== next.h)
          );
        });
        // GridLayout also emits on mount. An unchanged layout is not an edit
        // and must not disable publishing immediately after a successful save.
        if (!changed) return;
        set((state) => {
          state.widgets = state.widgets.map((widget) => {
            const next = positions.get(widget.id);
            // A delayed layout callback only owns geometry, never newer config.
            return next ? { ...widget, x: next.x, y: next.y, w: next.w, h: next.h } : widget;
          });
          state.isDirty = true;
          state.mutationGeneration += 1;

          // Add to history so layout changes can be undone
          state.history = state.history.slice(0, state.historyIndex + 1);
          state.history.push(JSON.parse(JSON.stringify(state.widgets)));
          state.historyIndex = state.history.length - 1;
        });
      },

      updateLayoutConfig: (config: Partial<LayoutConfig>) => {
        set((state) => {
          state.layoutConfig = { ...state.layoutConfig, ...config };
          state.isDirty = true;
          state.mutationGeneration += 1;
        });
      },

      // ==================== Selection Actions ====================

      selectWidget: (widgetId: string | null) => {
        set((state) => {
          state.selectedWidgetId = widgetId;
        });
      },

      // ==================== History Actions ====================

      undo: () => {
        set((state) => {
          if (state.historyIndex > 0) {
            state.historyIndex -= 1;
            state.widgets = JSON.parse(JSON.stringify(state.history[state.historyIndex]));
            state.isDirty = true;
            state.mutationGeneration += 1;
          }
        });
      },

      redo: () => {
        set((state) => {
          if (state.historyIndex < state.history.length - 1) {
            state.historyIndex += 1;
            state.widgets = JSON.parse(JSON.stringify(state.history[state.historyIndex]));
            state.isDirty = true;
            state.mutationGeneration += 1;
          }
        });
      },

      canUndo: () => {
        return get().historyIndex > 0;
      },

      canRedo: () => {
        const state = get();
        return state.historyIndex < state.history.length - 1;
      },

      // ==================== Validation Actions ====================

      validate: (locale?: string) => {
        const state = get();
        const errors: ValidationError[] = [];

        // Check dashboard title
        if (!state.dashboard?.title) {
          errors.push({
            message: '请输入仪表盘标题',
            type: 'error',
          });
        }
        if (state.dashboard?.scope === 'team' && !state.dashboard?.teamId) {
          errors.push({
            field: 'teamId',
            message: '团队可见范围必须选择团队',
            type: 'error',
          });
        }

        // Check each widget
        state.widgets.forEach((widget) => {
          const title = getLocalizedText(widget.config.title, locale).trim();
          const label = title || widget.type;
          const en = locale?.startsWith('en');
          // Check widget title
          if (!title) {
            errors.push({
              widgetId: widget.id,
              field: 'title',
              message: en ? 'Widget title is missing' : '组件缺少标题',
              type: 'warning',
            });
          }

          // Check data source
          // SmartTableChart also supports dynamic model rows without a chart data source.
          const hasModelTableSource =
            widget.type === 'smart-table-chart' &&
            typeof widget.config.modelCode === 'string' &&
            widget.config.modelCode.trim().length > 0 &&
            Array.isArray(widget.config.table?.columns) &&
            widget.config.table.columns.length > 0;
          if (!widget.config.dataSource && !hasModelTableSource) {
            errors.push({
              widgetId: widget.id,
              field: 'dataSource',
              message: en ? 'Select a data source for “' + label + '”' : '组件 “' + label + '” 缺少数据源配置',
              type: 'error',
            });
          } else if (widget.config.dataSource) {
            const ds = widget.config.dataSource;
            if (ds.type === 'aggregate') {
              if (!hasAggregateModel(ds)) {
                errors.push({
                  widgetId: widget.id,
                  field: `dataSource.${aggregateModelField(ds)}`,
                  message: en ? 'Select a model for “' + label + '”' : '组件 “' + label + '” 缺少模型配置',
                  type: 'error',
                });
              }
            } else if (ds.type === 'namedQuery') {
              if (!ds.queryCode) {
                errors.push({
                  widgetId: widget.id,
                  field: 'dataSource.queryCode',
                  message: en ? 'Select a query for “' + label + '”' : '组件 “' + label + '” 缺少查询配置',
                  type: 'error',
                });
              }
            }
          }
        });

        const result: ValidationResult = {
          valid: errors.filter((e) => e.type === 'error').length === 0,
          errors,
        };

        set((s) => {
          s.validationResult = result;
        });

        return result;
      },

      // ==================== State Actions ====================

      setDirty: (dirty: boolean) => {
        set((state) => {
          state.isDirty = dirty;
        });
      },

      reset: () => {
        // Mutate the draft instead of returning a replacement object: under the
        // immer middleware a returned value diverges from the set(initialState)
        // semantics and broke palette adds after an unmount reset (verified by
        // bisect). The generation must only move forward so a fetch that started
        // before the reset lands as stale — capture the successor BEFORE the
        // initialState assign overwrites it, otherwise the counter snaps back
        // to 1 and a pre-reset load would compare equal again.
        set((state) => {
          const nextGeneration = state.mutationGeneration + 1;
          Object.assign(state, initialState);
          state.mutationGeneration = nextGeneration;
        });
      },

      // ==================== Utilities ====================

      getWidgetById: (widgetId: string) => {
        return get().widgets.find((w) => w.id === widgetId);
      },
    })),
  ),
);

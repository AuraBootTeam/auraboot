/**
 * FiltersBlockRenderer - 过滤器块渲染器
 */

import React from 'react';
import { getLocalizedText } from '~/routes/_shared/dynamic-route-utils';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { TimeWindowFilter } from './TimeWindowFilter';
import type { BlockConfig } from '~/framework/meta/schemas/types';
import type { SchemaRuntime } from '~/framework/meta/runtime/schema-runtime';
import { FieldRenderer } from '~/framework/meta/rendering/FieldRenderer';
import { useI18n } from '~/contexts/I18nContext';
import {
  executeSimpleWorkbenchAction,
  writeRuntimeState,
  useRuntimeStateSubscription,
} from './workbenchBlockUtils';
import { evaluateCondition } from '~/framework/meta/runtime/expression/evaluator';

const PersonalFilterViews = React.lazy(() =>
  import('./PersonalFilterViews').then(module => ({ default: module.PersonalFilterViews })),
);

export interface FiltersBlockRendererProps {
  block: BlockConfig;
  runtime: SchemaRuntime;
}

export const FiltersBlockRenderer: React.FC<FiltersBlockRendererProps> = ({ block, runtime }) => {
  useRuntimeStateSubscription(runtime);
  const windowConfig = (block as any).props?.timeWindow;
  if (windowConfig) return <TimeWindowFilter config={windowConfig} runtime={runtime} />;
  return <FieldFiltersBlockRenderer block={block} runtime={runtime} />;
};

const FieldFiltersBlockRenderer: React.FC<FiltersBlockRendererProps> = ({ block, runtime }) => {
  const { t } = useI18n();
  const fields = block.fields || [];
  const density = (block as any).density || 'default';
  const compact = density === 'compact';
  const hasDates = fields.some(field =>
    ['date', 'datetime'].includes(String(field.dataType)) ||
    ['SmartDatePicker', 'SmartDateTimePicker'].includes(String(field.component)),
  );
  // URL filter sync (P1-01 URL筛选): with `urlSync: true`, the declared filter
  // fields are restored from the URL query on mount and written back to the URL
  // (replace, no history spam) on search/reset, so filtered views are deep-linkable.
  const urlSyncEnabled = (block as any).urlSync === true;
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { hash } = useLocation();
  const visibleFields = fields.filter(
    (field) =>
      runtime.getStateManager().getFieldMeta(runtime.getScopeId(), field.field)?.hidden !== true &&
      (!field.visibleWhen || evaluateCondition(field.visibleWhen, runtime.getContext())),
  );

  const [expanded, setExpanded] = React.useState(false);
  const compactDates = compact && hasDates;
  const collapsible = compactDates && visibleFields.length > 4;
  const context = collapsible ? runtime.getContext() : null;
  const extraCount = collapsible
    ? visibleFields.slice(2).filter(field => {
        const value = context?.form?.[field.field];
        return value != null && String(value).trim() !== '';
      }).length
    : 0;

  const executeFilterHandler = async (handler: unknown) => {
    if (!handler) return;
    if (typeof handler === 'string') {
      await runtime.executeHandler(handler, {});
      return;
    }
    await executeSimpleWorkbenchAction(runtime, handler);
  };

  // 处理搜索
  const handleSearch = async () => {
    if (block.onSearch) {
      try {
        await executeFilterHandler(block.onSearch);
        if (urlSyncEnabled) {
          const form = ((runtime.getContext() as any).form ?? {}) as Record<string, any>;
          writeUrl(form);
        }
      } catch (err) {
        console.error('Search handler failed:', err);
      }
    }
  };

  // 处理重置
  const handleReset = async () => {
    if (block.resetFieldsOnReset === true) {
      for (const field of fields) {
        const value = null;
        runtime.getStateManager().updateField(runtime.getScopeId(), field.field, value);
        const bound = (field as { bindState?: string }).bindState;
        if (bound) writeRuntimeState(runtime, bound, value);
      }
    }
    if (block.onReset) {
      try {
        await executeFilterHandler(block.onReset);
        if (urlSyncEnabled) writeUrl({});
      } catch (err) {
        console.error('Reset handler failed:', err);
      }
    }
  };

  const writeUrl = (values: Record<string, any>) => {
    if (!urlSyncEnabled) return;
    const next = new URLSearchParams();
    for (const field of fields) {
      const value = values[field.field];
      if (value !== undefined && value !== null && String(value).trim() !== '') {
        next.set(field.field, String(value));
      }
    }
    setSearchParams(next, { replace: true });
    void navigate;
    void hash;
  };

  // On mount: seed declared fields from the URL query once and restore the
  // filtered view through the declared search handler.
  // A linked workspace may already be querying with these filters. Reflect that
  // state without issuing a second search or replacing a draft on re-render.
  const initialStateKey = block.props?.initialStateKey;
  React.useEffect(() => {
    if (urlSyncEnabled || typeof initialStateKey !== 'string' || !initialStateKey) return;
    const manager = runtime.getStateManager();
    const scope = runtime.getScopeId();
    const source = manager.getScope(scope)?.state?.[initialStateKey];
    if (!source || typeof source !== 'object' || Array.isArray(source)) return;
    for (const { field } of fields) {
      if (!Object.prototype.hasOwnProperty.call(source, field)) continue;
      const value = source[field];
      if (typeof value !== 'string' && typeof value !== 'boolean' && !Number.isFinite(value)) continue;
      if (manager.getFieldValue(scope, field) === undefined) manager.updateField(scope, field, value);
    }
  }, [runtime, initialStateKey, urlSyncEnabled, fields]);

  // Client navigation can initialise the form after the query binding.
  // Restore a missing field only while the binding still matches the deep link.
  React.useEffect(() => {
    if (!urlSyncEnabled) return;
    const manager = runtime.getStateManager();
    const scope = runtime.getScopeId();
    for (const field of fields) {
      const bound = (field as { bindState?: string }).bindState;
      const value = searchParams.get(field.field);
      if (bound && value && manager.getFieldValue(scope, field.field) === undefined &&
          manager.getScope(scope)?.state?.[bound] === value) {
        manager.updateField(scope, field.field, value);
      }
    }
  });

  const seededRef = React.useRef(false);
  React.useEffect(() => {
    if (!urlSyncEnabled || seededRef.current) return;
    seededRef.current = true;
    const seeded: Record<string, any> = {};
    for (const field of fields) {
      const value = searchParams.get(field.field);
      if (value !== null && value.trim() !== '') {
        runtime.getStateManager().updateField(runtime.getScopeId(), field.field, value);
        // Restore the same query binding as an operator entering the value.
        const bound = (field as { bindState?: string }).bindState;
        if (bound) writeRuntimeState(runtime, bound, value);
        seeded[field.field] = value;
      }
    }
    if (Object.keys(seeded).length > 0 && block.onSearch) {
      void executeFilterHandler(block.onSearch).catch((err) => {
        console.error('URL filter restore failed:', err);
      });
    }
    // Run once per mount; fields/searchParams are stable for the seeded restore.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      className={
        compact
          ? 'filters-block rounded-control border-border bg-panel border px-4 py-1.5'
          : 'filters-block border-border bg-subtle border-b px-6 py-4'
      }
      data-density={density}
    >
      {block.props?.personalViews && (
        <React.Suspense fallback={null}>
          <PersonalFilterViews
            runtime={runtime}
            config={block.props.personalViews}
            fields={visibleFields}
            search={handleSearch}
          />
        </React.Suspense>
      )}
      <div
        className={
          compact
            ? compactDates
              ? 'flex flex-col gap-3'
              : 'flex flex-col gap-3 lg:flex-row lg:items-end'
            : undefined
        }
      >
        <div
          className={
            compact
              ? hasDates
                ? 'grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-3'
                : 'grid min-w-0 flex-1 grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4'
              : 'grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'
          }
        >
          {visibleFields.map((field, index) => (
            <div
              key={field.field}
              className={collapsible && !expanded && index >= 2 ? 'hidden md:block' : undefined}
              data-authoring-node-id={(field as any).id || field.field}
            >
              <FieldRenderer field={field} runtime={runtime} />
            </div>
          ))}
        </div>
        <div
          className={
            compact ? 'flex shrink-0 justify-end gap-2' : 'mt-4 flex justify-end space-x-2'
          }
        >
          {collapsible && (
            <button
              type="button"
              className="text-accent mr-auto min-h-11 text-sm font-medium md:hidden"
              aria-expanded={expanded}
              onClick={() => setExpanded(open => !open)}
              data-testid="filter-btn-expand"
            >
              {getLocalizedText(
                expanded
                  ? { 'zh-CN': '收起筛选', en: 'Fewer filters' }
                  : { 'zh-CN': '更多筛选', en: 'More filters' },
                context?.locale || 'zh-CN',
                t,
              )}
              {extraCount > 0 && ' (' + extraCount + ')'}
            </button>
          )}
          <button
            onClick={handleReset}
            data-testid="filter-btn-reset"
            className="rounded-control border-border-strong bg-panel text-text-2 hover:bg-subtle border px-4 py-2"
          >
            {t('action.reset') !== 'action.reset' ? t('action.reset') : 'Reset'}
          </button>
          <button
            onClick={handleSearch}
            data-testid="filter-btn-search"
            className="rounded-control bg-accent hover:bg-accent-hover px-4 py-2 text-white"
          >
            {t('action.search') !== 'action.search' ? t('action.search') : 'Search'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default FiltersBlockRenderer;

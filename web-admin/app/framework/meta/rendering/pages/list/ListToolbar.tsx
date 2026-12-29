/**
 * ListToolbar — Unified toolbar for list pages.
 *
 * Layout: [SearchInput] | [Sort popover trigger] [Fields btn] ... [QuickFilters] [RowHeightSelector]
 * Below:  <FilterChipBar .../>
 */
import React, { useCallback } from 'react';
import { PlusIcon, UserIcon, CalendarDaysIcon, ClockIcon } from '@heroicons/react/24/outline';
import { RowHeightSelector } from '~/framework/smart/components/view/RowHeightSelector';
import { FilterChipBar } from '~/framework/smart/components/view/FilterChipBar';
import type { SortConfig, ViewFilterConfig, RowHeight } from '~/framework/smart/types/savedView';
import { SortPopover, type SortableColumn } from './SortPopover';
import { useI18n } from '~/contexts/I18nContext';
import type { QuickFilterPresetKey } from './quickFilterPresets';
import type { QuickFilterChip } from './quickFilterChips';

const presetIcons = new Map([
  ['my_records', UserIcon],
  ['created_today', CalendarDaysIcon],
  ['modified_this_week', ClockIcon],
]);

type QuickFilterKey = QuickFilterPresetKey;

export interface ListToolbarProps {
  workspace?: boolean;
  inlineFilters?: React.ReactNode;
  /** Current keyword search value */
  keyword?: string;
  bindSearchInput?: React.Ref<HTMLInputElement>;
  /** Localized search guidance supplied by the table configuration. */
  searchPlaceholder?: string;
  onKeywordChange: (keyword: string) => void;
  onSearch: () => void;

  /** Quick filters: the assembled chip row (filter presets + pinned views). */
  chips: QuickFilterChip[];
  /** Active filter-preset key (drives preset chip active state). */
  activeQuickFilter: QuickFilterKey | null;
  /** Currently selected SavedView pid (drives view chip active state). */
  currentViewPid?: string | null;
  /** Activate a chip: apply a filter preset or switch to a view. */
  onActivateChip: (chip: QuickFilterChip) => void;
  /** Save the active system preset as a personal SavedView. */
  onSaveActivePreset?: () => void;

  /** Sort */
  activeSorts: SortConfig[];
  onSortsChange: (sorts: SortConfig[]) => void;
  sortableColumns: SortableColumn[];

  /** Row height */
  rowHeight?: RowHeight;
  onRowHeightChange: (height: RowHeight) => void;

  /** Column settings */
  onColumnSettingsOpen: () => void;
  columnSettingsLoading?: boolean;
  /** Open current-view self-service analysis. */
  onAnalysisOpen?: () => void;

  /** Filter chip bar */
  chipFilters: ViewFilterConfig[];
  onChipFiltersChange: (filters: ViewFilterConfig[]) => void;
  fieldMetadata: Array<{
    fieldCode: string;
    label: string;
    fieldType: string;
    dictCode?: string;
  }>;
  onAddFilter: (e?: React.MouseEvent) => void;
  onChipClick: (idx: number, e: React.MouseEvent) => void;
  onClearAll: () => void;

  /** Filter form toggle */
  filterFormVisible?: boolean;
  onFilterFormToggle?: () => void;
  /** Whether a filter block exists in DSL */
  hasFilterBlock?: boolean;
  /** Resolve a filter's value to a localized label (e.g. dict code → label). */
  resolveChipValueLabel?: (filter: ViewFilterConfig) => string | undefined;
  hideSearch?: boolean;
  hideQuickFilters?: boolean;
  hideSort?: boolean;
  hideColumnSettings?: boolean;
  hideRowHeight?: boolean;
  hideFilterChips?: boolean;
}

export function ListToolbar({
  workspace = false,
  inlineFilters,
  keyword,
  bindSearchInput,
  searchPlaceholder,
  onKeywordChange,
  onSearch,
  chips,
  activeQuickFilter,
  currentViewPid,
  onActivateChip,
  onSaveActivePreset,
  activeSorts,
  onSortsChange,
  sortableColumns,
  rowHeight,
  onRowHeightChange,
  onColumnSettingsOpen,
  columnSettingsLoading = false,
  onAnalysisOpen,
  chipFilters,
  onChipFiltersChange,
  fieldMetadata,
  onAddFilter,
  onChipClick,
  onClearAll,
  filterFormVisible,
  onFilterFormToggle,
  hasFilterBlock,
  resolveChipValueLabel,
  hideSearch,
  hideQuickFilters,
  hideSort,
  hideColumnSettings,
  hideRowHeight,
  hideFilterChips,
}: ListToolbarProps) {
  const { t, locale } = useI18n();
  const [toolsOpen, setToolsOpen] = React.useState(false);
  const toolsId = React.useId();
  const collapsible = !workspace && !inlineFilters && Boolean(
    !hideSort || !hideColumnSettings || onAnalysisOpen || !hideFilterChips ||
    !hideRowHeight || (hasFilterBlock && onFilterFormToggle),
  );
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') onSearch();
    },
    [onSearch],
  );

  const savePresetLabel = t(
    'common.saved_view_save_preset_to_personal',
    undefined,
    'Save preset as my view',
  );
  const showInlineControls =
    !hideSort ||
    !hideColumnSettings ||
    Boolean(hasFilterBlock && onFilterFormToggle) ||
    !hideFilterChips ||
    !hideQuickFilters ||
    !hideRowHeight;

  return (
    <>
      {/* Main toolbar row */}
      <div
        className={`print-hide border-border bg-panel flex flex-wrap ${inlineFilters ? 'items-end' : 'items-center'} gap-2 border-b px-4 py-3 sm:px-6 ${workspace ? '[&>div:first-child]:sm:mr-auto' : ''}`}
        data-print="hide"
        data-testid="list-toolbar"
        data-list-tools={workspace ? 'workspace' : 'standard'}
      >
        {/* Search input */}
        {!hideSearch && <div data-compact-search={collapsible || undefined} className="relative min-w-0 flex-1 basis-full sm:flex-none sm:basis-auto" style={workspace ? { marginInlineEnd: 'auto' } : undefined}>
          <input
            type="text"
            ref={bindSearchInput}
            value={keyword}
            onChange={(e) => onKeywordChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={searchPlaceholder || t('common.search', undefined, 'Search') + '...'}
            className="rounded-control border-border bg-subtle text-text-2 focus:bg-panel focus-visible:shadow-focus h-9 w-full border pr-3 pl-9 text-sm placeholder-gray-400 focus:outline-none sm:w-[clamp(10rem,14vw,17.5rem)]"
            aria-label={searchPlaceholder || t('common.search', undefined, 'Search')}
            data-testid="list-search-input"
          />
          <svg
            className="text-text-3 absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
            />
          </svg>
        </div>}

        {inlineFilters}

        {collapsible && (
          <button
            type="button"
            className="rounded-control border-border text-text-2 h-9 border px-3 text-sm sm:hidden"
            data-testid="mobile-list-tools"
            aria-controls={toolsId}
            aria-expanded={toolsOpen}
            onClick={() => setToolsOpen(open => !open)}
          >
            {locale.startsWith('zh') ? (toolsOpen ? '收起' : '工具') : (toolsOpen ? 'Less' : 'Tools')}
          </button>
        )}
        <div data-secondary-tools={collapsible || undefined} id={toolsId} className="contents" data-tools-open={collapsible ? toolsOpen : undefined}>
        {/* Separator */}
        {!hideSearch && showInlineControls && !workspace && <div className="bg-border mx-1 hidden h-6 w-px sm:block" />}

        {/* Sort popover trigger */}
        {!hideSort && (
          <SortPopover
            locale={locale}
            activeSorts={activeSorts}
            onSortsChange={onSortsChange}
            sortableColumns={sortableColumns}
          >
            <button
              type="button"
              className={`rounded-control flex h-9 items-center gap-1.5 border px-3 text-sm font-medium transition-colors ${
                activeSorts.length > 0
                  ? 'bg-accent-weak text-accent border-accent/30 hover:bg-accent-weak'
                  : 'border-border text-text-2 hover:bg-hover hover:text-text-2'
              }`}
              data-list-action="sort-popover-trigger"
            data-testid="sort-popover-trigger"
            style={workspace ? { order: 3 } : undefined}
            >
              <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M3 4h13M3 8h9m-9 4h6m4 0l4-4m0 0l4 4m-4-4v12"
                />
              </svg>
              {t('common.sort', undefined, 'Sort')}
              {activeSorts.length > 0 && (
                <span className="rounded-pill bg-accent flex h-4 w-4 items-center justify-center text-[10px] font-bold text-white">
                  {activeSorts.length}
                </span>
              )}
            </button>
          </SortPopover>
        )}

        {/* Fields / Column settings button */}
        {!hideColumnSettings && (
          <button
            type="button"
            onClick={onColumnSettingsOpen}
            disabled={columnSettingsLoading}
            aria-busy={columnSettingsLoading}
            className="rounded-control border-border text-text-2 hover:bg-hover hover:text-text-2 flex h-9 items-center gap-1.5 border px-3 text-sm font-medium transition-colors disabled:cursor-wait disabled:opacity-50"
            title={t('common.fields', undefined, 'Fields')}
            data-list-action="column-settings-btn"
            data-testid="column-settings-btn"
            style={workspace ? { order: 4 } : undefined}
          >
            <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"
              />
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
              />
            </svg>
            <span className="tool-description">{t('common.fields', undefined, 'Fields')}</span>
          </button>
        )}

        {onAnalysisOpen && (
          <button
            type="button"
            onClick={onAnalysisOpen}
            className="rounded-control border-border text-text-2 hover:bg-hover hover:text-text-2 flex h-9 items-center gap-1.5 border px-3 text-sm font-medium transition-colors"
            title={t('common.view_analysis', undefined, 'Analyze')}
            data-list-action="view-analysis-open"
            data-testid="view-analysis-open"
          >
            <svg
              className="h-3.5 w-3.5"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              aria-hidden
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M4 19V9m6 10V5m6 14v-7m4 7H2"
              />
            </svg>
            <span className="tool-description">{t('common.view_analysis', undefined, 'Analyze')}</span>
          </button>
        )}

        {/* Filter form toggle button — only shown when a filter block exists */}
        {hasFilterBlock && onFilterFormToggle && (
          <button
            type="button"
            onClick={onFilterFormToggle}
            className={`rounded-control flex h-9 items-center gap-1.5 border px-3 text-sm font-medium transition-colors ${
              filterFormVisible
                ? 'bg-accent-weak text-accent border-accent/30 hover:bg-accent-weak'
                : 'border-border text-text-2 hover:bg-hover hover:text-text-2'
            }`}
            aria-expanded={filterFormVisible}
            data-list-action="filters-toggle"
            data-testid="filters-toggle"
          >
            <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M3 4a1 1 0 011-1h16a1 1 0 011 1v2.586a1 1 0 01-.293.707l-6.414 6.414a1 1 0 00-.293.707V17l-4 4v-6.586a1 1 0 00-.293-.707L3.293 7.293A1 1 0 013 6.586V4z"
              />
            </svg>
            {t('common.filter', undefined, 'Filter')}
            <svg
              className={`h-3 w-3 transition-transform ${filterFormVisible ? 'rotate-180' : ''}`}
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M19 9l-7 7-7-7"
              />
            </svg>
          </button>
        )}

        {/* Add-filter entry point. Lives here rather than in FilterChipBar so an
            unfiltered view does not render an otherwise-empty chip strip. */}
        {!hideFilterChips && (
          <button
            type="button"
            onClick={(e) => onAddFilter(e)}
            className="rounded-control border-border text-text-2 hover:bg-hover hover:text-text-2 flex h-9 items-center gap-1.5 border px-3 text-sm font-medium transition-colors"
            data-list-action="add-filter-btn"
            data-testid="add-filter-btn"
            style={workspace ? { order: 2 } : undefined}
          >
            <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M12 6v12m6-6H6"
              />
            </svg>
            {t('common.add_filter', undefined, 'Add Filter')}
          </button>
        )}

        </div>
        {/* Spacer */}
        {!workspace && <div className="hidden flex-1 sm:block" />}

        {/* Quick filter chips */}
        {!hideQuickFilters && (
          <div
            className="flex min-w-0 max-w-full basis-full flex-wrap items-center gap-1 py-1 sm:flex-nowrap overflow-x-auto sm:basis-auto"
            data-testid="quick-filters"
            data-presets=""
          >
            {chips.map((chip) => {
              const active =
                chip.kind === 'view'
                  ? currentViewPid != null && currentViewPid === chip.viewPid
                  : activeQuickFilter === chip.key;
              const testId =
                chip.kind === 'view'
                  ? `quick-filter-view-${chip.viewPid}`
                  : `quick-filter-${chip.key}`;
              const PresetIcon = chip.kind === 'filter-preset'
                ? presetIcons.get(chip.key)
                : undefined;
              const reactKey = chip.kind === 'view' ? `view-${chip.viewPid}` : `preset-${chip.key}`;
              return (
                <button
                  key={reactKey}
                  type="button"
                  onClick={() => onActivateChip(chip)}
                  data-testid={testId}
                  data-chip-kind={chip.kind}
                  data-preset-active={active ? 'true' : 'false'}
                  aria-pressed={active}
                  className={`rounded-control inline-flex shrink-0 whitespace-nowrap h-8 items-center gap-1.5 px-2 text-xs font-medium transition-colors ${
                    active
                      ? 'bg-accent-weak text-accent ring-accent/30 ring-1'
                      : 'text-text-2 hover:bg-hover hover:text-text'
                  }`}
                >
                  {PresetIcon ? <PresetIcon className="h-4 w-4" aria-hidden /> : chip.icon && <span aria-hidden>{chip.icon}</span>}
                  <span>{chip.label}</span>
                </button>
              );
            })}
            {activeQuickFilter && onSaveActivePreset && (
              <button
                type="button"
                onClick={onSaveActivePreset}
                data-testid="preset-view-save-as-personal"
                aria-label={savePresetLabel}
                title={savePresetLabel}
                className="rounded-control text-text-2 hover:bg-hover hover:text-text focus-visible:shadow-focus inline-flex h-7 w-7 items-center justify-center transition-colors focus:outline-none"
              >
                <PlusIcon className="h-3.5 w-3.5" aria-hidden />
              </button>
            )}
          </div>
        )}

        {/* Row height */}
        {!hideRowHeight && (
          <div className="contents" data-tools-open={collapsible ? toolsOpen : undefined}>
            <RowHeightSelector value={rowHeight} onChange={onRowHeightChange} />
          </div>
        )}
      </div>

      {/* Filter Chip Bar */}
      {!hideFilterChips && (
        <FilterChipBar
          filters={chipFilters}
          sorts={activeSorts}
          fieldMetadata={fieldMetadata}
          onFiltersChange={onChipFiltersChange}
          onSortsChange={onSortsChange}
          onAddFilter={onAddFilter}
          onChipClick={onChipClick}
          onClearAll={onClearAll}
          resolveValueLabel={resolveChipValueLabel}
        />
      )}
    </>
  );
}

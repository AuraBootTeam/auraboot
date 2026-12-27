/**
 * ShortcutsWidget — Workbench widget showing quick action shortcuts.
 *
 * Data source: user favorites from /api/user-engagement API.
 * Falls back to visible menu entries when no favorites are configured.
 */

import { useContext } from 'react';
import { HomeScope } from './HomeScope';
import React, { useEffect, useRef, useState, useCallback } from 'react';
import { useI18n } from '~/contexts/I18nContext';
import {
  listFavorites,
  removeFavorite,
  reorderFavorites,
  type UserEngagement,
} from '~/shared/services/engagementService';
import { AddFavoriteModal } from '~/plugins/core-dashboard/widgets/workbench/AddFavoriteModal';
import { useFittingRows } from '~/plugins/core-dashboard/widgets/workbench/useFittingRows';
import { useRootLoaderData } from '~/root-data';
import { resolveIcon } from '~/utils/icon-resolver';

export interface ShortcutItem {
  label: string;
  description?: string;
  icon: string;
  path: string;
  color?: string;
  engagementId?: UserEngagement['id'];
}

interface ShortcutsWidgetProps {
  title?: string;
  shortcuts?: ShortcutItem[];
  /**
   * Treat authored shortcuts as the user's initial baseline while still
   * allowing menu favorites to replace and reorder that baseline.
   */
  personalizable?: boolean;
  className?: string;
}

const I18N_KEYS = {
  title: 'workbench.shortcuts.title',
  edit: 'workbench.shortcuts.edit',
  done: 'workbench.shortcuts.done',
  customize: 'workbench.shortcuts.customize',
  more: 'workbench.shortcuts.more',
  collapse: 'workbench.shortcuts.collapse',
  addShortcut: 'workbench.shortcuts.add',
  newLead: 'workbench.shortcuts.newLead',
  newAccount: 'workbench.shortcuts.newAccount',
  newOpportunity: 'workbench.shortcuts.newOpportunity',
  taskCenter: 'workbench.shortcuts.taskCenter',
  newContract: 'workbench.shortcuts.newContract',
  reports: 'workbench.shortcuts.reports',
} as const;

interface UiMenuItem {
  icon?: string;
  name?: string;
  nameKey?: string;
  path?: string;
  submenu?: UiMenuItem[];
}

function flattenMenus(items: UiMenuItem[]): UiMenuItem[] {
  return items.flatMap((item) => [item, ...(item.submenu ? flattenMenus(item.submenu) : [])]);
}

function pathMatchesMenu(path: string, menuPath: string): boolean {
  return path === menuPath || path.startsWith(`${menuPath}/`) || path.startsWith(`${menuPath}?`);
}

function mapEngagementToShortcut(e: UserEngagement): ShortcutItem {
  return {
    label: e.targetLabel,
    icon: e.targetContext?.icon || '\u2B50',
    path: e.targetContext?.path || `/${e.targetId}`,
    color: e.targetContext?.color || 'bg-gray-50',
    engagementId: e.id,
  };
}

function renderShortcutIcon(item: ShortcutItem): React.ReactNode {
  const icon = item.icon?.trim();
  if (!icon) return resolveIcon('FileText', item.label, 16);
  if (icon.length <= 2) return icon;
  return resolveIcon(icon, item.label, 16);
}

export function ShortcutsWidget({
  title,
  shortcuts: overrideShortcuts,
  personalizable = false,
  className = '',
}: ShortcutsWidgetProps) {
  const { t } = useI18n();
  const rootData = useRootLoaderData();
  const scope = useContext(HomeScope) ?? rootData;
  const [items, setItems] = useState<ShortcutItem[]>([]);
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [isFromFavorites, setIsFromFavorites] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);

  const displayTitle = title ? t(title) : t(I18N_KEYS.title, undefined, '快捷方式');
  const menuShortcuts = React.useMemo(() => {
    const menus = ((rootData?.menus as UiMenuItem[] | undefined) ?? []);
    return flattenMenus(menus)
      .filter((item) => item.path && item.path.startsWith('/p/'))
      .filter((item) => !item.submenu?.length)
      .map((item) => ({
        label: item.nameKey ? t(item.nameKey, undefined, item.name || item.path || '') : item.name || item.path || '',
        icon: item.icon || '\uD83D\uDCC4',
        path: item.path as string,
        color: 'bg-gray-50',
      }));
  }, [rootData?.menus, t]);

  const visibleMenuPaths = React.useMemo(
    () => new Set(flattenMenus(rootData?.menus ?? [])
      .map(item => item.path)
      .filter((path): path is string => !!path && path.startsWith('/') && !path.startsWith('//'))),
    [rootData?.menus],
  );

  const filterToVisibleMenus = useCallback(
    (shortcuts: ShortcutItem[]) => {
      // Business pages can link to a child record. Tools require their own visible menu.
      // Retain the standalone dashboard fallback when no navigation context is present.
      const local = shortcuts.filter(({ path }) =>
        path.startsWith('/') && !path.startsWith('//') && !path.includes('\\') &&
        !/\s|(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(path));
      if (!rootData?.menus) return local;
      return local.filter((item) =>
        visibleMenuPaths.has(item.path) || [...visibleMenuPaths].some((menuPath) =>
          menuPath.startsWith('/p/') && pathMatchesMenu(item.path, menuPath)),
      );
    },
    [visibleMenuPaths, rootData?.menus],
  );

  const loadFavorites = useCallback(async () => {
    if (overrideShortcuts && !personalizable) {
      setItems(filterToVisibleMenus(overrideShortcuts));
      setIsFromFavorites(false);
      setLoading(false);
      return;
    }

    setLoading(true);
    const favorites = await listFavorites('menu', scope);
    const visibleFavorites = filterToVisibleMenus(favorites.map(mapEngagementToShortcut));
    if (visibleFavorites.length > 0) {
      setItems(visibleFavorites);
      setIsFromFavorites(true);
    } else {
      const baseline = overrideShortcuts ?? menuShortcuts;
      setItems(filterToVisibleMenus(baseline));
      setIsFromFavorites(false);
    }
    setLoading(false);
  }, [filterToVisibleMenus, menuShortcuts, overrideShortcuts, personalizable, scope]);

  useEffect(() => {
    loadFavorites();
  }, [loadFavorites]);

  const handleRemove = useCallback(
    async (engagementId: UserEngagement['id'], e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      await removeFavorite(engagementId);
      setItems((prev) => prev.filter((item) => item.engagementId !== engagementId));
    },
    [],
  );

  const toggleEditing = useCallback(() => {
    setEditing((prev) => !prev);
    setDragIndex(null);
    setDropIndex(null);
  }, []);

  const handleDragStart = useCallback((index: number, e: React.DragEvent) => {
    setDragIndex(index);
    e.dataTransfer.effectAllowed = 'move';
  }, []);

  const handleDragOver = useCallback((index: number, e: React.DragEvent) => {
    e.preventDefault();
    setDropIndex(index);
  }, []);

  const handleDragLeave = useCallback(() => {
    setDropIndex(null);
  }, []);

  const handleDrop = useCallback(
    (index: number, e: React.DragEvent) => {
      e.preventDefault();
      if (dragIndex !== null && dragIndex !== index) {
        const newItems = [...items];
        const [moved] = newItems.splice(dragIndex, 1);
        newItems.splice(index, 0, moved);
        setItems(newItems);
        const ids = newItems
          .map((s) => s.engagementId)
          .filter((id): id is UserEngagement['id'] => id != null);
        if (ids.length > 0) reorderFavorites(ids);
      }
      setDragIndex(null);
      setDropIndex(null);
    },
    [dragIndex, items],
  );

  const handleDragEnd = useCallback(() => {
    setDragIndex(null);
    setDropIndex(null);
  }, []);

  // The list shows whole rows only: as many as fit in the card are shown and the rest sit behind a
  // "More" control.
  const listRef = useRef<HTMLUListElement>(null);
  const fittingRows = useFittingRows(listRef, [items.length, loading]);
  const [expanded, setExpanded] = useState(false);

  // Until the list has been measured (and wherever it cannot be, as in tests without layout) every row is shown.
  // A stacked card grows with its content. Measuring a partial row during
  // a responsive layout change must not permanently collapse that list.
  const autoHeight = className.split(/\s+/).includes('h-auto');
  const visibleItems =
    !autoHeight && !expanded && !editing && fittingRows !== null && items.length > fittingRows
      ? items.slice(0, fittingRows)
      : items;
  const hiddenCount = items.length - visibleItems.length;

  const detailed = items.some(item => item.description);
  const grid = detailed
    ? '[grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr))]'
    : '[grid-template-columns:repeat(auto-fit,minmax(min(100%,8.5rem),1fr))]';
  const cardClass = `rounded-card bg-panel border border-border flex flex-col ${autoHeight ? '' : 'h-full'} ${className}`;

  if (loading) {
    return (
      <div className={cardClass}>
        <div className="flex items-center justify-between px-4 pt-3 pb-2">
          <h2 className="text-sm font-medium text-gray-700 dark:text-gray-200">{displayTitle}</h2>
        </div>
        <ul className="flex-1 px-2 pb-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <li
              key={i}
              className="flex animate-pulse items-center gap-3 rounded-md px-2 py-2"
            >
              <div className="h-8 w-8 rounded-lg bg-gray-100 dark:bg-gray-800" />
              <div className="h-3 w-24 rounded bg-gray-100 dark:bg-gray-800" />
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <div className={cardClass}>
      {/* Header */}
      <div className="flex items-center justify-between px-4 pt-3 pb-2">
        <h2 className="text-sm font-medium text-gray-700 dark:text-gray-200">{displayTitle}</h2>
        <div className="flex items-center gap-3">
          {(hiddenCount > 0 || (expanded && !editing)) && (
            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              aria-expanded={expanded}
              className="text-xs text-gray-400 transition-colors hover:text-blue-500"
              data-testid="shortcuts-more-button"
            >
              {expanded
                ? t(I18N_KEYS.collapse, undefined, '收起')
                : `${t(I18N_KEYS.more, undefined, '更多')} (${hiddenCount})`}
            </button>
          )}
          {isFromFavorites && (
            <button
              type="button"
              onClick={toggleEditing}
              className="text-xs text-gray-400 transition-colors hover:text-blue-500"
            >
              {editing ? t(I18N_KEYS.done, undefined, '完成') : t(I18N_KEYS.edit, undefined, '编辑')}
            </button>
          )}
        </div>
      </div>

      {/* Fill the available width and preserve touch targets as the grid wraps. */}
      <ul ref={listRef} data-testid="shortcuts-list" className={`grid min-h-0 flex-1 content-start gap-2 overflow-y-auto px-3 pb-3 ${grid}`}>
        {visibleItems.map((item, index) => {
          const isDragging = dragIndex === index;
          const isDropTarget =
            dropIndex === index && dragIndex !== null && dragIndex !== index;
          return (
            <li key={item.engagementId || item.path} className="min-w-0 list-none">
              <a
                data-testid="shortcut-row"
                href={item.path}
                draggable={editing}
                onDragStart={editing ? (e) => handleDragStart(index, e) : undefined}
                onDragOver={editing ? (e) => handleDragOver(index, e) : undefined}
                onDragLeave={editing ? handleDragLeave : undefined}
                onDrop={editing ? (e) => handleDrop(index, e) : undefined}
                onDragEnd={editing ? handleDragEnd : undefined}
                className={`group flex items-center gap-2 rounded-lg border border-border bg-subtle px-2 py-2.5 transition-colors hover:border-accent hover:bg-accent-weak ${
                  editing ? (dragIndex !== null ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-pointer'
                } ${isDragging ? 'opacity-50' : ''} ${
                  isDropTarget ? 'ring-1 ring-[#635bff]' : ''
                }`}
              >
                <span
                  data-testid="shortcut-icon"
                  className="w-8 h-8 shrink-0 overflow-hidden rounded-lg bg-accent-weak flex items-center justify-center text-accent text-[14px] font-semibold"
                >
                  {renderShortcutIcon(item)}
                </span>
                <span className="min-w-0 flex-1 text-sm font-medium text-text-1">
                  <span className="block truncate">{item.label}</span>
                  {item.description && (
                    <span className="mt-0.5 block text-xs font-normal leading-5 text-text-2">{item.description}</span>
                  )}
                </span>
                {editing && item.engagementId != null ? (
                  <button
                    type="button"
                    onClick={(e) => handleRemove(item.engagementId!, e)}
                    className="flex h-5 w-5 items-center justify-center rounded-full text-gray-400 transition-colors hover:bg-red-50 hover:text-red-500"
                    aria-label={t(I18N_KEYS.edit, undefined, '编辑')}
                  >
                    &times;
                  </button>
                ) : (
                  <span className="text-gray-400" aria-hidden="true">
                    {'›'}
                  </span>
                )}
              </a>
            </li>
          );
        })}

        {/* Add row in edit mode */}
        {editing && (
          <li className="min-w-0 list-none">
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-[#f6f8fb] dark:hover:bg-gray-800"
              data-testid="shortcuts-add-button"
            >
              <span className="w-8 h-8 rounded-lg border border-dashed border-gray-300 dark:border-gray-700 flex items-center justify-center text-gray-400 text-[14px]">
                +
              </span>
              <span className="text-[13px] font-medium text-gray-400">
                {t(I18N_KEYS.addShortcut, undefined, '添加快捷方式')}
              </span>
            </button>
          </li>
        )}
      </ul>

      {/* Customize hint when showing defaults — clicking opens the modal */}
      {!isFromFavorites && !editing && (!overrideShortcuts || personalizable) && (
        <div className="px-4 pb-3 pt-1 text-center">
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="text-[11px] text-gray-400 transition-colors hover:text-blue-400"
            data-testid="shortcuts-customize-button"
          >
            {t(I18N_KEYS.customize, undefined, '自定义')}
          </button>
        </div>
      )}

      {/* Add Favorite Modal */}
      <AddFavoriteModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onChanged={loadFavorites}
      />
    </div>
  );
}

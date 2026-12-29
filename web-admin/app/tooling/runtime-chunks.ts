// Small, frequently co-loaded icons otherwise become one shared chunk per icon.
// Keep the rest of the catalog (including alias groups) behind dynamic imports.
const shellIcons = new Set([
  'layout-dashboard', 'package-check', 'send',
  'folder-kanban', 'hash', 'link', 'palette', 'server',
  'cloud', 'git-merge', 'id-card', 'list-tree', 'panel-left-close', 'puzzle', 'refresh-cw', 'settings',
  'activity', 'bell', 'book-open', 'building', 'chart-no-axes-column-increasing',
  'chevron-down', 'chevron-right', 'circle-play', 'clock', 'code', 'cpu', 'database',
  'file-question-mark', 'file-text', 'globe', 'grid-3x3', 'languages', 'list',
  'loader-circle', 'panel-left-open', 'panels-top-left', 'plus', 'rocket', 'search',
  'shield', 'shield-check', 'star', 'trending-up', 'user', 'user-round', 'users', 'wrench', 'x',
]);

const shellOutline = new Set([
  'BuildingOffice2Icon', 'MoonIcon', 'TableCellsIcon',
  'ArrowRightIcon', 'Bars3Icon', 'BellIcon', 'CheckCircleIcon', 'ChevronDownIcon',
  'ChevronRightIcon', 'ClipboardDocumentCheckIcon', 'ClockIcon', 'Cog6ToothIcon',
  'CogIcon', 'EnvelopeOpenIcon', 'ExclamationTriangleIcon', 'GlobeAltIcon', 'InboxIcon',
  'InformationCircleIcon', 'PlusIcon', 'PowerIcon', 'SparklesIcon', 'SunIcon', 'TrashIcon', 'XMarkIcon',
]);

const editorIcons = new Set([
  'earth', 'lock', 'calendar-days', 'chevron-left', 'rotate-ccw-key',
  'check', 'circle-alert', 'circle-check', 'circle-x', 'clock-3', 'eye', 'file-pen-line',
  'git-compare', 'git-pull-request', 'key-round', 'layers', 'lock-keyhole', 'mouse-pointer-2',
  'panel-left', 'panel-right', 'save', 'triangle-alert',
]);

// These modules share the root lifetime. Keep route implementations and
// optional dialog hosts outside the group, even when they share a directory.
export function shellChunk(id: string) {
  if (/\/app\/(?:contexts\/(?:Auth|Theme|I18n|Toast|Timezone|TenantTheme|ConfirmDialog|DslRegistry|ApplicationCapabilities)Context|shared\/layout\/workspaceShell|framework\/meta\/rendering\/pages\/detail\/Detail(?:Presentation|SourceRefresh)Context)\.tsx?$/.test(id))
    return 'shell-contexts';
  if (/\/app\/(?:home-messages|home-wire|root-data|config\/branding|shared\/observability\/(?:routeRequestDiagnostics|clientErrorReporter))\.ts$/.test(id))
    return 'shell-document';
  if (/\/app\/(?:shared\/services\/(?:session|listRevalidation|namedQueryChanges|recordReplay|inboxService)|shared\/pda\/(?:operationScope|pdaOperationScope|notificationTarget)|framework\/meta\/listScope)\.ts$/.test(id))
    return 'shell-services';
}

export function runtimeChunk(id: string) {
  if (/\/app\/ui\/(?:ui\/(?:input|textarea)\.tsx|smart\/form\/domProps\.ts)$/.test(id))
    return 'text-primitives';
  if (/\/app\/framework\/meta\/rendering\/(?:NativeFormWizard|DslFormFill)Context\.tsx$/.test(id))
    return 'form-contexts';
  if (/\/app\/ui\/ui\/field-(styles|base|control|action-button|action-group)\.tsx$/.test(id)) {
    return 'field-controls';
  }
  if (!id.includes('/lucide-react/') && !id.includes('/@heroicons/')) return;
  const name = id.slice(id.lastIndexOf('/') + 1).replace(/\.m?js$/, '');
  if (id.includes('/lucide-react/dist/esm/icons/')) {
    if (shellIcons.has(name)) return 'shell-icons';
    if (editorIcons.has(name)) return 'editor-icons';
  }
  if (id.includes('/@heroicons/react/24/outline/esm/') && shellOutline.has(name)) {
    return 'shell-outline';
  }
}

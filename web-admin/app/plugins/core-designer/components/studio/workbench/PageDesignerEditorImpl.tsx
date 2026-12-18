import { StudioFormPresentationProvider } from './StudioFormPresentation';
import { resolveFormPresentation } from '~/framework/meta/rendering/pages/formPage/formPresentation';
import type { FormPresentation } from '~/framework/meta/rendering/pages/formPage/formPresentation';
/**
 * Page Designer Editor — Implementation
 *
 * Extracted from the route file so it can be React.lazy()-loaded,
 * keeping the entire Studio workbench out of the initial bundle.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useToastContext } from '~/contexts/ToastContext';
import { useParams, useNavigate } from 'react-router';
import { DesignerRouter } from '~/plugins/core-designer/components/studio/workbench/designers';
import { DesignerToolbar } from '~/plugins/core-designer/components/studio/workbench/components/toolbar';
import { AiPagePanel } from '~/plugins/core-designer/components/studio/components/AiPagePanel';
import type { MergeMode } from '~/plugins/core-designer/components/studio/components/ai-page-prompt';
import {
  SettingsPanel,
  ShortcutHelpPanel,
  VersionHistoryPanel,
  PreviewModal,
} from '~/plugins/core-designer/components/studio/workbench/panels';
import type { AllSettings } from '~/plugins/core-designer/components/studio/workbench/panels/settings/types';
import { useToolbarState } from '~/plugins/core-designer/components/studio/hooks/workbench/useToolbarState';
import { usePageSchemaHistory } from '~/plugins/core-designer/components/studio/hooks/usePageSchemaHistory';
import { useDesignerShortcuts } from '~/plugins/core-designer/components/studio/hooks/shortcuts/useDesignerShortcuts';
import { pageManagerService } from '~/plugins/core-designer/components/studio/services/page-manager';
import type { PageMeta } from '~/plugins/core-designer/components/studio/services/page-manager';
import {
  resolveLocalizedText,
  type UnifiedPageSchema,
} from '~/plugins/core-designer/components/studio/domain/dsl/types';
import { DEVICE_PRESETS } from '~/plugins/core-designer/components/studio/workbench/canvas/devices/presets';
import { initRegistry } from '~/plugins/core-designer/components/studio/registry';
import { useI18n } from '~/contexts/I18nContext';

// Populate WidgetRegistry + BlockRegistry on first import so the
// schema-driven WidgetSpecificPanel (08c195f0) and block palette have
// definitions to render. `initRegistry` is idempotent — subsequent calls
// are no-ops, so it is safe to invoke at module-load time.
initRegistry();

const PAGE_SCHEMA_EXPORT_VERSION = '4.0.0';

function sanitizeExportFilePart(value: string | undefined | null): string {
  const cleaned = (value || 'page')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'page';
}

export function parseImportedPageSchema(raw: unknown): UnifiedPageSchema {
  if (!raw || typeof raw !== 'object') {
    throw new Error('导入文件不是有效 JSON 对象');
  }

  const root = raw as Record<string, unknown>;
  const candidate = (root.schema ?? root.pageSchema ?? root) as Record<string, unknown> | null;
  if (!candidate || typeof candidate !== 'object') {
    throw new Error('导入文件缺少页面 Schema');
  }

  if (![2, 4].includes(Number(candidate.schemaVersion))) {
    throw new Error('Unsupported Page Schema version; expected v2 or v4');
  }

  if (!['list', 'form', 'detail'].includes(String(candidate.kind))) {
    throw new Error('导入文件的页面类型无效');
  }

  if (!candidate.layout || typeof candidate.layout !== 'object') {
    throw new Error('导入文件缺少页面布局');
  }

  if (!Array.isArray(candidate.blocks)) {
    throw new Error('导入文件缺少区块列表');
  }

  return {
    ...(candidate as Partial<UnifiedPageSchema>),
    schemaVersion: 2,
    kind: candidate.kind as UnifiedPageSchema['kind'],
    layout: candidate.layout as UnifiedPageSchema['layout'],
    blocks: candidate.blocks as UnifiedPageSchema['blocks'],
    id: typeof candidate.id === 'string' ? candidate.id : '',
  };
}

/**
 * Pure helpers for the Settings ↔ Schema ↔ Settings bridge.
 *
 * The contract (GAP-261): `enableMultiView` lives as a FLAT key on
 * `schema.extension` — never nested under `render` or any other sub-object.
 * These helpers are the single write / read path; the component's
 * `handleSettingsChange` and `initialSettings` delegate here so drift is
 * locked in by the unit test
 * `__tests__/PageDesignerEditorImpl.test.tsx`.
 */
export function applySettingsToSchema(
  schema: UnifiedPageSchema,
  settings: { page: { enableMultiView: boolean; formPresentation?: FormPresentation } },
): UnifiedPageSchema {
  return {
    ...schema,
    extension: {
      ...schema.extension,
      enableMultiView: settings.page.enableMultiView,
      ...(settings.page.formPresentation ? { formPresentation: settings.page.formPresentation } : {}),
    },
  };
}

export function readEnableMultiView(schema: UnifiedPageSchema | null | undefined): boolean {
  return schema?.extension?.enableMultiView === true;
}

export function hasUnboundReport(schema: UnifiedPageSchema) {
  return schema.blocks.some((block) => block.blockType === 'report-embed' && !block.props?.reportPid);
}

function normalizeDesignerError(message?: string): string {
  if (!message) return '页面加载失败';
  if (message === 'Page ID is required') return '缺少页面 ID';
  if (message === 'Page not found') return '页面不存在';
  if (message === 'Page not found after rollback') return '回滚后未找到页面';
  if (message === 'Failed to load page') return '页面加载失败';
  return message;
}

/**
 * Page Designer Editor — full implementation with toolbar, canvas, and panels.
 */
export default function PageDesignerEditorImpl() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [meta, setMeta] = useState<PageMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aiPanelOpen, setAiPanelOpen] = useState(false);
  const { showSuccessToast, showErrorToast } = useToastContext();
  const { locale } = useI18n();
  const schemaImportInputRef = useRef<HTMLInputElement | null>(null);

  // UnifiedPageSchema V2 state
  const [schema, setSchema] = useState<UnifiedPageSchema | null>(null);

  // DSL history for undo/redo — initialized with a placeholder, updated once schema loads
  const dslHistory = usePageSchemaHistory(
    schema || {
      schemaVersion: 2 as const,
      id: '',
      kind: 'list' as const,
      modelCode: '',
      layout: { type: 'grid' as const, cols: 12 },
      blocks: [],
    },
  );

  // Load page data
  useEffect(() => {
    if (!id) {
      setError('缺少页面 ID');
      setLoading(false);
      return;
    }

    // Ensure localStorage data is loaded on client side
    pageManagerService.ensureLoaded();

    pageManagerService
      .getPage(id)
      .then((result) => {
        if (!result) {
          setError('页面不存在');
          return;
        }
        setMeta(result.meta);
        setSchema(result.schema);
        dslHistory.resetHistory(result.schema); // reset history so undo cannot reach placeholder
      })
      .catch((err: unknown) => {
        console.error('Failed to load page:', err);
        const message = err instanceof Error ? err.message : '页面加载失败';
        setError(normalizeDesignerError(message));
      })
      .finally(() => {
        setLoading(false);
      });
  }, [id]);

  // Ref for debounced auto-save timer
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestSchemaRef = useRef<UnifiedPageSchema | null>(null);

  // Clean up debounce timer on unmount
  useEffect(() => {
    return () => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
      }
    };
  }, []);

  const checkBindings = useCallback((value: UnifiedPageSchema) => {
    if (!hasUnboundReport(value)) return true;
    showErrorToast(locale === 'zh-CN' ? '请先配置关联报表并应用关联' : 'Apply the report bindings first');
    return false;
  }, [locale, showErrorToast]);

  const handleSave = useCallback(async () => {
    // Use latestSchemaRef for the most current schema (avoids stale closure from debounced auto-save)
    const currentSchema = latestSchemaRef.current || schema;
    if (!id || !currentSchema || !checkBindings(currentSchema)) return false as const;

    await pageManagerService.updatePageSchema(id, currentSchema);
  }, [id, schema, checkBindings]);

  const handlePublish = useCallback(async () => {
    const currentSchema = latestSchemaRef.current || schema;
    if (!id || !currentSchema || !checkBindings(currentSchema)) return false as const;

    // First save the current schema
    await pageManagerService.updatePageSchema(id, currentSchema);

    // Then publish the page
    const updatedMeta = await pageManagerService.publishPage(id);
    if (updatedMeta) {
      setMeta(updatedMeta);
      showSuccessToast('页面已发布');
    }
  }, [id, schema, showSuccessToast, checkBindings]);

  // Toolbar state
  const { state: toolbarState, actions: toolbarActions } = useToolbarState({
    pageMeta: meta || undefined,
    onSave: handleSave,
    onPublish: handlePublish,
  });

  // Debounced auto-save — fires 2 seconds after the last schema change.
  // Defined after toolbarActions so the save callback is always current.
  const scheduleAutoSave = useCallback(() => {
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
    }
    autoSaveTimerRef.current = setTimeout(() => {
      if (latestSchemaRef.current && hasUnboundReport(latestSchemaRef.current)) return;
      toolbarActions.save().catch(() => {
        // Auto-save failure is non-fatal — user can still manually save
      });
    }, 2000);
  }, [toolbarActions]);

  // Schema change handler — also pushes to history and schedules auto-save
  const handleSchemaChange = useCallback(
    (newSchema: UnifiedPageSchema) => {
      setSchema(newSchema);
      latestSchemaRef.current = newSchema;
      dslHistory.pushState(newSchema);
      toolbarActions.markUnsaved();
      scheduleAutoSave();
    },
    [toolbarActions, dslHistory, scheduleAutoSave],
  );

  // Undo handler
  const handleUndo = useCallback(() => {
    const prev = dslHistory.undo();
    if (prev) {
      setSchema(prev);
      latestSchemaRef.current = prev;
      toolbarActions.markUnsaved();
    }
  }, [dslHistory, toolbarActions]);

  // Redo handler
  const handleRedo = useCallback(() => {
    const next = dslHistory.redo();
    if (next) {
      setSchema(next);
      latestSchemaRef.current = next;
      toolbarActions.markUnsaved();
    }
  }, [dslHistory, toolbarActions]);

  // Settings -> schema sync handler
  // NOTE: enableMultiView is persisted as a flat key on `extension` per the DSL
  // contract (see dsl-schema.generated.json, plugins/test-fixtures/config/pages.json,
  // and docs/use-cases/crm.md). Do NOT nest it under `render`.
  const handleSettingsChange = useCallback(
    (settings: AllSettings) => {
      if (!schema) return;
      handleSchemaChange(applySettingsToSchema(schema, settings));
    },
    [schema, handleSchemaChange],
  );

  // Schema save handler (called by DesignerRouter sub-components on explicit save)
  const handleSchemaSave = useCallback(
    async (newSchema: UnifiedPageSchema) => {
      if (!id || !checkBindings(newSchema)) return;
      await pageManagerService.updatePageSchema(id, newSchema);
      toolbarActions.markSaved();
    },
    [id, toolbarActions, checkBindings],
  );

  const handleBack = useCallback(() => {
    navigate('/page-designer');
  }, [navigate]);

  const handleExportSchema = useCallback(() => {
    const currentSchema = latestSchemaRef.current || schema;
    if (!currentSchema) {
      showErrorToast('没有可导出的页面配置');
      return;
    }

    const pageKey = meta?.pageKey || currentSchema.pageKey || id || 'page';
    const payload = {
      exportVersion: PAGE_SCHEMA_EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      metadata: meta
        ? {
            id: meta.id,
            pageKey: meta.pageKey,
            title: meta.title,
            description: meta.description,
            kind: meta.kind,
            modelCode: meta.viewModelCode || currentSchema.modelCode,
            version: meta.version,
            status: meta.status,
            createdAt: meta.createdAt,
            updatedAt: meta.updatedAt,
            tags: meta.tags,
          }
        : undefined,
      schema: {
        ...currentSchema,
        schemaVersion: 4,
        id: currentSchema.id || meta?.id || id || '',
        pageKey,
      },
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${sanitizeExportFilePart(pageKey)}.page.json`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
    showSuccessToast('页面配置已导出');
  }, [id, meta, schema, showErrorToast, showSuccessToast]);

  const handleImportSchemaClick = useCallback(() => {
    schemaImportInputRef.current?.click();
  }, []);

  const handleImportSchemaFile = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;

      try {
        const text = await file.text();
        const imported = parseImportedPageSchema(JSON.parse(text));
        const currentIdentitySchema: UnifiedPageSchema = {
          ...imported,
          id: schema?.id || meta?.id || id || imported.id,
          pageKey: schema?.pageKey || meta?.pageKey || imported.pageKey,
          modelCode: imported.modelCode || schema?.modelCode || meta?.viewModelCode,
        };
        handleSchemaChange(currentIdentitySchema);
        showSuccessToast('页面配置已导入，请保存后生效');
      } catch (error) {
        const message = error instanceof Error ? error.message : '导入失败';
        showErrorToast(message);
      }
    },
    [handleSchemaChange, id, meta, schema, showErrorToast, showSuccessToast],
  );

  // Reload page data after rollback
  const handleRollbackSuccess = useCallback(async () => {
    if (!id) return;
    const result = await pageManagerService.getPage(id);
    if (result) {
      setMeta(result.meta);
      setSchema(result.schema);
      latestSchemaRef.current = result.schema;
      dslHistory.resetHistory(result.schema); // reset history so undo cannot reach pre-rollback state
    } else {
      setError('回滚后未找到页面');
    }
  }, [id, dslHistory]);

  // Shared AI merge handler — used by both toolbar (legacy dialog) and AI panel
  const handleAiGenerated = useCallback(
    (generated: {
      kind: UnifiedPageSchema['kind'];
      blocks: UnifiedPageSchema['blocks'];
      layout: UnifiedPageSchema['layout'];
      schemaVersion: 2;
      mergeMode?: MergeMode;
    }) => {
      const mergeMode: MergeMode = generated.mergeMode || 'replace';
      const existingBlocks = schema?.blocks ?? [];
      const mergedBlocks =
        mergeMode === 'append' ? [...existingBlocks, ...generated.blocks] : generated.blocks;

      const aiSchema: UnifiedPageSchema = {
        ...(schema || {}),
        schemaVersion: 2 as const,
        id: meta?.id || '',
        kind: (generated.kind as UnifiedPageSchema['kind']) || 'list',
        modelCode: schema?.modelCode || meta?.viewModelCode || '',
        blocks: mergedBlocks,
        layout: generated.layout,
      };
      handleSchemaChange(aiSchema);
      showSuccessToast(
        mergeMode === 'append'
          ? `已向画布追加 ${generated.blocks.length} 个区块`
          : 'AI 已生成页面结构',
      );
    },
    [schema, meta, handleSchemaChange, showSuccessToast],
  );

  // Keyboard shortcuts — must be called before any early returns (React hooks rule)
  useDesignerShortcuts({
    onSave: handleSave,
    onUndo: handleUndo,
    onRedo: handleRedo,
    onZoomIn: toolbarActions.zoomIn,
    onZoomOut: toolbarActions.zoomOut,
    onZoomReset: toolbarActions.zoomReset,
  });

  // Loading state
  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-gray-50">
        <div className="flex flex-col items-center gap-4">
          <div className="h-12 w-12 animate-spin rounded-full border-4 border-blue-600 border-t-transparent" />
          <p className="text-gray-600">正在加载页面...</p>
        </div>
      </div>
    );
  }

  // Error state
  if (error) {
    return (
      <div
        className="flex h-screen items-center justify-center bg-gray-50"
        data-testid="error-state"
      >
        <div className="flex max-w-md flex-col items-center gap-4 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-red-100">
            <svg
              className="h-8 w-8 text-red-600"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
              />
            </svg>
          </div>
          <h2 className="text-xl font-semibold text-gray-900">{error}</h2>
          <p className="text-gray-500">目标页面不存在，或当前环境暂时无法完成加载。</p>
          <button
            onClick={handleBack}
            className="rounded-lg bg-blue-600 px-4 py-2 text-white transition-colors hover:bg-blue-700"
          >
            返回页面列表
          </button>
        </div>
      </div>
    );
  }

  // Toolbar uses simple type IDs ('desktop', 'laptop', 'tablet', 'mobile').
  // Find the first preset whose id or type matches — type match is the fallback
  // when the toolbar passes a category name instead of a specific preset id.
  const deviceWidth = toolbarState.currentDevice
    ? (DEVICE_PRESETS.find(
        (p) => p.id === toolbarState.currentDevice || p.type === toolbarState.currentDevice,
      )?.width ?? null)
    : null;
  const localizedMeta = meta
    ? {
        ...meta,
        title: resolveLocalizedText(schema?.title, locale) || meta.title,
      }
    : undefined;

  return (
    <StudioFormPresentationProvider schema={schema}>
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-gray-50"
      data-testid="page-designer-editor"
    >
      {/* Toolbar */}
      <DesignerToolbar
        pageMeta={localizedMeta}
        hasUnsavedChanges={toolbarState.hasUnsavedChanges}
        canUndo={dslHistory.canUndo}
        canRedo={dslHistory.canRedo}
        zoomLevel={toolbarState.zoomLevel}
        currentDevice={toolbarState.currentDevice}
        autoSaveEnabled={toolbarState.autoSaveEnabled}
        lastSavedAt={toolbarState.lastSavedAt}
        isSaving={toolbarState.isSaving}
        isPublishing={toolbarState.isPublishing}
        onBack={handleBack}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onClear={toolbarActions.clear}
        onZoomIn={toolbarActions.zoomIn}
        onZoomOut={toolbarActions.zoomOut}
        onZoomReset={toolbarActions.zoomReset}
        onZoomChange={toolbarActions.setZoomLevel}
        onDeviceChange={toolbarActions.setDevice}
        onVersionHistory={toolbarActions.toggleVersionHistory}
        onImport={handleImportSchemaClick}
        onExport={handleExportSchema}
        onPreview={toolbarActions.togglePreview}
        onSave={() => toolbarActions.save()}
        onPublish={() => toolbarActions.publish()}
        onSettings={toolbarActions.toggleSettings}
        onPageCreated={(pid) => navigate(`/page-designer/${pid}`)}
        onShortcutHelp={toolbarActions.toggleShortcuts}
        aiPanelOpen={aiPanelOpen}
        onToggleAiPanel={() => setAiPanelOpen((prev) => !prev)}
        onAiGenerated={handleAiGenerated}
      />

      <input
        ref={schemaImportInputRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        data-testid="page-schema-import-input"
        onChange={handleImportSchemaFile}
      />

      {/* Designer + AI Panel */}
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
          {schema && (
            <DesignerRouter
              schema={schema}
              onSchemaChange={handleSchemaChange}
              onSave={handleSchemaSave}
              modelCode={schema.modelCode || meta?.viewModelCode}
              isCustomApiMode={schema.extension?.customApi != null}
              deviceWidth={deviceWidth}
            />
          )}
        </div>

        {/* AI Side Panel */}
        <AiPagePanel
          open={aiPanelOpen}
          onToggle={() => setAiPanelOpen(false)}
          onGenerated={handleAiGenerated}
          pageId={id || ''}
          modelCode={schema?.modelCode || meta?.viewModelCode}
          currentBlocks={schema?.blocks}
          schemaVersion={schema?.schemaVersion}
        />
      </div>

      {/* Settings Panel */}
      <SettingsPanel
        pageKind={schema?.kind}
        isOpen={toolbarState.showSettings}
        onClose={toolbarActions.toggleSettings}
        initialSettings={{
          page: { enableMultiView: readEnableMultiView(schema), ...(schema?.kind === 'form' ? { formPresentation: resolveFormPresentation(schema.extension) } : {}) },
        }}
        onSettingsChange={handleSettingsChange}
      />

      {/* Shortcuts Help Panel */}
      <ShortcutHelpPanel
        isOpen={toolbarState.showShortcuts}
        onClose={toolbarActions.toggleShortcuts}
      />

      {/* Version History Panel */}
      <VersionHistoryPanel
        isOpen={toolbarState.showVersionHistory}
        onClose={toolbarActions.toggleVersionHistory}
        pagePid={id!}
        pageTitle={meta?.title}
        onRollbackSuccess={handleRollbackSuccess}
      />

      {/* Preview Modal */}
      {schema && (
        <PreviewModal
          isOpen={toolbarState.showPreview}
          onClose={toolbarActions.togglePreview}
          schema={schema}
          pageTitle={meta?.title}
        />
      )}
    </div>
    </StudioFormPresentationProvider>
  );
}

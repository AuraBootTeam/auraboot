import { StudioFormPresentationContext } from '../StudioFormPresentation';
/**
 * Blocks Designer
 *
 * Unified designer for list/form/detail pages using V2 flat UnifiedPageSchema.blocks.
 * Unified designer for list/form/detail pages (replaced legacy AreasDesigner, Task 4.4).
 *
 * Layout:
 *   Left sidebar  — BlockLibrary (palette filtered by schema.kind)
 *   Center canvas — Flat sortable list of schema.blocks
 *   Right sidebar — BlockPropertyPanel for selected block
 */

import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import {
  DndContext,
  DragOverlay,
  pointerWithin,
  useSensor,
  useSensors,
  PointerSensor,
  KeyboardSensor,
  type DragStartEvent,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import {
  resolveLocalizedText,
  parseFieldShorthand,
  serializeFieldOverride,
} from '~/plugins/core-designer/components/studio/domain/dsl/types';
import type {
  UnifiedPageSchema,
  DslBlock,
  BlockType,
  DslFieldRef,
  DslFieldOverride,
} from '~/plugins/core-designer/components/studio/domain/dsl/types';
import { BlockLibrary } from './areas/BlockLibrary';
import { FieldLibraryPanel } from '../panels/fields/FieldLibraryPanel';
import { BlockPropertyPanel } from './areas/BlockPropertyPanel';
import { BlockDragPreview } from './areas/BlockDragPreview';
import { SortableBlock } from './areas/SortableBlock';
import { DRAG_TYPES } from '~/plugins/core-designer/components/studio/workbench/constants';
import { useApiSchemaDetection } from '~/plugins/core-designer/components/studio/hooks/fields/useApiSchemaDetection';
import { useI18n } from '~/contexts/I18nContext';

export interface BlocksDesignerProps {
  schema: UnifiedPageSchema;
  onSchemaChange: (schema: UnifiedPageSchema) => void;
  onSave?: (schema: UnifiedPageSchema) => Promise<void>;
  modelCode?: string;
  readonly?: boolean;
  previewMode?: boolean;
  isCustomApiMode?: boolean;
}

/**
 * Left panel tab types
 */
type LeftPanelTab = 'fields' | 'blocks' | 'outline';

/**
 * Selected field info structure
 */
interface SelectedFieldInfo {
  blockId: string;
  fieldIndex: number;
  fieldRef: DslFieldRef;
}

function createDefaultBlock(blockType: BlockType, idPrefix = 'block'): DslBlock {
  const newBlock: DslBlock = {
    id: `${idPrefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    blockType,
    span: blockType === 'table' ? 12 : undefined,
  };

  switch (blockType) {
    case 'filters':
      newBlock.fields = [];
      newBlock.actions = ['search', 'reset'];
      break;
    case 'form-section':
    case 'detail-section':
      newBlock.title = { 'zh-CN': '区段标题', 'en-US': 'Section Title' };
      newBlock.fields = [];
      break;
    case 'table':
      newBlock.columns = [];
      newBlock.dataSource = 'tableData';
      break;
    case 'toolbar':
    case 'form-buttons':
      newBlock.buttons = [];
      break;
    case 'tabs':
      newBlock.title = { 'zh-CN': '标签页', 'en-US': 'Tabs' };
      newBlock.tabs = [
        {
          key: 'all',
          label: { 'en-US': 'All', 'zh-CN': '全部' },
          filter: null,
        },
      ];
      break;
    case 'report-embed':
      newBlock.props = { bindings: {} };
      break;
    case 'custom':
      newBlock.title = { 'zh-CN': '自定义区块', 'en-US': 'Custom Block' };
      newBlock.component = 'decision-field-impact';
      newBlock.props = {};
      break;
    case 'text':
      newBlock.title = { 'en-US': 'Text', 'zh-CN': '文本内容' };
      newBlock.props = { content: '' };
      break;
  }

  return newBlock;
}

export const BlocksDesigner: React.FC<BlocksDesignerProps> = ({
  schema,
  onSchemaChange,
  onSave,
  modelCode,
  readonly = false,
  previewMode = false,
  isCustomApiMode,
}) => {
  const { presentation } = React.useContext(StudioFormPresentationContext);
  const { locale } = useI18n();
  const l = useCallback(
    (zh: string, en: string) => (locale === 'zh-CN' ? zh : en),
    [locale],
  );

  // API schema detection for custom API mode
  const apiDataSource = isCustomApiMode ? (schema as any).dataSource : undefined;
  const apiDetection = useApiSchemaDetection(isCustomApiMode ? apiDataSource : undefined);

  // Auto-detect on mount for GET APIs
  useEffect(() => {
    if (
      isCustomApiMode &&
      apiDataSource?.endpoint &&
      (!apiDataSource.method || apiDataSource.method === 'get')
    ) {
      apiDetection.detect();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- detect is stable (useCallback with endpoint dep)
  }, [isCustomApiMode, apiDataSource?.endpoint]);

  // State
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [selectedFieldInfo, setSelectedFieldInfo] = useState<SelectedFieldInfo | null>(null);
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [draggedBlockType, setDraggedBlockType] = useState<BlockType | null>(null);
  const [leftPanelTab, setLeftPanelTab] = useState<LeftPanelTab>('fields');

  // Drag state for visual feedback
  const [draggedBlock, setDraggedBlock] = useState<DslBlock | null>(null);
  const [draggedFieldName, setDraggedFieldName] = useState<string | null>(null);
  const latestSchemaRef = useRef<UnifiedPageSchema>(schema);
  const lastTabDropRef = useRef<{ signature: string; at: number } | null>(null);

  useEffect(() => {
    latestSchemaRef.current = schema;
  }, [schema]);

  const commitSchema = useCallback(
    (nextSchema: UnifiedPageSchema) => {
      latestSchemaRef.current = nextSchema;
      onSchemaChange(nextSchema);
    },
    [onSchemaChange],
  );

  // Configure sensors with activation constraint (8px movement before drag starts)
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 8 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  // Flat blocks array from V2 schema
  const blocks = useMemo(() => schema.blocks ?? [], [schema.blocks]);

  // Find selected block
  const selectedBlock = useMemo(
    () => (selectedBlockId ? (blocks.find((b) => b.id === selectedBlockId) ?? null) : null),
    [selectedBlockId, blocks],
  );

  const resolvedSelectedFieldInfo = useMemo(() => {
    if (!selectedFieldInfo) return null;
    const block = blocks.find((b) => b.id === selectedFieldInfo.blockId);
    const fieldRef = block?.fields?.[selectedFieldInfo.fieldIndex];
    if (!fieldRef) return null;
    return { ...selectedFieldInfo, fieldRef };
  }, [blocks, selectedFieldInfo]);

  // Block IDs for SortableContext
  const blockIds = useMemo(() => blocks.map((b) => b.id), [blocks]);

  // ── Core block mutation helpers ────────────────────────────────────────────

  const addBlock = useCallback(
    (blockType: BlockType) => {
      if (readonly) return;

      const newBlock = createDefaultBlock(blockType);

      const currentSchema = latestSchemaRef.current;
      const currentBlocks = currentSchema.blocks ?? [];
      commitSchema({ ...currentSchema, blocks: [...currentBlocks, newBlock] });
      setSelectedBlockId(newBlock.id);
    },
    [commitSchema, readonly],
  );

  const appendBlockToTab = useCallback(
    (parentBlockId: string, tabKey: string, blockType: BlockType) => {
      if (readonly) return;

      const signature = `${parentBlockId}:${tabKey}:${blockType}`;
      const now = Date.now();
      const lastDrop = lastTabDropRef.current;
      if (lastDrop?.signature === signature && now - lastDrop.at < 250) return;
      lastTabDropRef.current = { signature, at: now };

      const currentSchema = latestSchemaRef.current;
      const currentBlocks = currentSchema.blocks ?? [];
      const parentIndex = currentBlocks.findIndex((block) => block.id === parentBlockId);
      const parentBlock = currentBlocks[parentIndex];
      if (!parentBlock || parentBlock.blockType !== 'tabs') return;

      const nextChildBlock = createDefaultBlock(blockType, 'tab_child');
      const nextTabs = (parentBlock.tabs ?? []).map((tab) =>
        tab.key === tabKey
          ? {
              ...tab,
              blocks: [...(Array.isArray(tab.blocks) ? tab.blocks : []), nextChildBlock],
            }
          : tab,
      );
      const nextBlocks = [...currentBlocks];
      nextBlocks[parentIndex] = { ...parentBlock, tabs: nextTabs };

      commitSchema({ ...currentSchema, blocks: nextBlocks });
      setSelectedBlockId(parentBlockId);
      setSelectedFieldInfo(null);
    },
    [commitSchema, readonly],
  );

  const removeBlock = useCallback(
    (id: string) => {
      if (readonly) return;
      const currentSchema = latestSchemaRef.current;
      const currentBlocks = currentSchema.blocks ?? [];
      commitSchema({ ...currentSchema, blocks: currentBlocks.filter((b) => b.id !== id) });
      if (selectedBlockId === id) {
        setSelectedBlockId(null);
        setSelectedFieldInfo(null);
      }
    },
    [commitSchema, readonly, selectedBlockId],
  );

  const updateBlock = useCallback(
    (id: string, patch: Partial<DslBlock>) => {
      if (readonly) return;
      const currentSchema = latestSchemaRef.current;
      const currentBlocks = currentSchema.blocks ?? [];
      commitSchema({
        ...currentSchema,
        blocks: currentBlocks.map((b) => (b.id === id ? { ...b, ...patch } : b)),
      });
    },
    [commitSchema, readonly],
  );

  const reorderBlocks = useCallback(
    (activeId: string, overId: string) => {
      if (readonly || activeId === overId) return;
      const currentSchema = latestSchemaRef.current;
      const currentBlocks = currentSchema.blocks ?? [];
      const oldIndex = currentBlocks.findIndex((b) => b.id === activeId);
      const newIndex = currentBlocks.findIndex((b) => b.id === overId);
      if (oldIndex === -1 || newIndex === -1) return;
      commitSchema({ ...currentSchema, blocks: arrayMove(currentBlocks, oldIndex, newIndex) });
    },
    [commitSchema, readonly],
  );

  // ── Field mutation helpers ─────────────────────────────────────────────────

  const handleFieldDropToBlock = useCallback(
    (blockId: string, fieldCode: string, targetType: 'fields' | 'columns') => {
      if (readonly) return;
      const currentSchema = latestSchemaRef.current;
      const currentBlocks = currentSchema.blocks ?? [];
      const blockIdx = currentBlocks.findIndex((b) => b.id === blockId);
      if (blockIdx === -1) return;

      const block = { ...currentBlocks[blockIdx] };

      if (targetType === 'fields') {
        const current = block.fields || [];
        if (current.some(field => parseFieldShorthand(field).field === fieldCode)) return;
        block.fields = [...current, fieldCode];
      } else {
        const current = block.columns || [];
        const exists = current.some((col) =>
          typeof col === 'string' ? col === fieldCode : col.field === fieldCode,
        );
        if (!exists) block.columns = [...current, fieldCode];
      }

      const newBlocks = [...currentBlocks];
      newBlocks[blockIdx] = block;
      commitSchema({ ...currentSchema, blocks: newBlocks });
    },
    [commitSchema, readonly],
  );

  const handleFieldReorder = useCallback(
    (blockId: string, oldIndex: number, newIndex: number) => {
      if (readonly || oldIndex === newIndex) return;
      const currentSchema = latestSchemaRef.current;
      const currentBlocks = currentSchema.blocks ?? [];
      const blockIdx = currentBlocks.findIndex((b) => b.id === blockId);
      if (blockIdx === -1) return;

      const block = { ...currentBlocks[blockIdx] };
      const fields = block.fields || [];
      if (oldIndex >= fields.length || newIndex >= fields.length) return;

      block.fields = arrayMove(fields, oldIndex, newIndex);
      const newBlocks = [...currentBlocks];
      newBlocks[blockIdx] = block;
      commitSchema({ ...currentSchema, blocks: newBlocks });
    },
    [commitSchema, readonly],
  );

  const handleFieldUpdate = useCallback(
    (blockId: string, fieldIndex: number, updates: Partial<DslFieldOverride>) => {
      if (readonly) return;
      const currentSchema = latestSchemaRef.current;
      const currentBlocks = currentSchema.blocks ?? [];
      const blockIdx = currentBlocks.findIndex((b) => b.id === blockId);
      if (blockIdx === -1) return;

      const block = { ...currentBlocks[blockIdx] };
      const fields = [...(block.fields || [])];

      if (fieldIndex < fields.length) {
        const existing = parseFieldShorthand(fields[fieldIndex]);
        const merged = { ...existing, ...updates };
        fields[fieldIndex] = serializeFieldOverride(merged);
        block.fields = fields;

        if (
          selectedFieldInfo?.blockId === blockId &&
          selectedFieldInfo?.fieldIndex === fieldIndex
        ) {
          setSelectedFieldInfo({ blockId, fieldIndex, fieldRef: fields[fieldIndex] });
        }
      }

      const newBlocks = [...currentBlocks];
      newBlocks[blockIdx] = block;
      commitSchema({ ...currentSchema, blocks: newBlocks });
    },
    [commitSchema, readonly, selectedFieldInfo],
  );

  // ── Selection handlers ─────────────────────────────────────────────────────

  const handleBlockSelect = useCallback((blockId: string) => {
    setSelectedBlockId(blockId);
    setSelectedFieldInfo(null);
  }, []);

  const handleFieldSelect = useCallback(
    (blockId: string, fieldIndex: number, fieldRef: DslFieldRef) => {
      setSelectedBlockId(blockId);
      setSelectedFieldInfo({ blockId, fieldIndex, fieldRef });
    },
    [],
  );

  const handleFieldDeselect = useCallback(() => setSelectedFieldInfo(null), []);

  // ── DnD handlers ───────────────────────────────────────────────────────────

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      const { active } = event;
      setActiveDragId(active.id as string);

      if (typeof active.id === 'string' && active.id.startsWith('library:')) {
        setDraggedBlockType(active.id.replace('library:', '') as BlockType);
      }
      if (active.data.current?.type === 'block') {
        const block = blocks.find((b) => b.id === active.data.current?.blockId);
        if (block) setDraggedBlock(block);
      }
      if (active.data.current?.type === 'block-field') {
        setDraggedFieldName(active.data.current.fieldName || null);
      }
    },
    [blocks],
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      setActiveDragId(null);
      setDraggedBlockType(null);
      setDraggedBlock(null);
      setDraggedFieldName(null);

      if (!over) return;

      const activeId = String(active.id);
      const overId = String(over.id);

      // ── Field reorder within a block ──
      if (active.data.current?.type === 'block-field') {
        const activeMatch = activeId.match(/^(.+):field:(.+)$/);
        const overMatch = overId.match(/^(.+):field:(.+)$/);

        if (activeMatch && overMatch && activeMatch[1] === overMatch[1] && activeId !== overId) {
          const blockId = activeMatch[1];
          const block = blocks.find((b) => b.id === blockId);
          if (block?.fields) {
            const activeKey = activeMatch[2];
            const overKey = overMatch[2];
            const findIdx = (key: string) =>
              block.fields!.findIndex((f, idx) =>
                typeof f === 'string'
                  ? f.split('|')[0] === key || String(idx) === key
                  : f.field === key || String(idx) === key,
              );
            const oldIndex = findIdx(activeKey);
            const newIndex = findIdx(overKey);
            if (oldIndex !== -1 && newIndex !== -1 && oldIndex !== newIndex) {
              handleFieldReorder(blockId, oldIndex, newIndex);
            }
          }
        }
        return;
      }

      // ── Drop from block library ──
      if (activeId.startsWith('library:')) {
        const blockType = activeId.replace('library:', '') as BlockType;
        if (overId.startsWith('tab-child-drop:')) {
          const [, parentBlockId, ...encodedTabKeyParts] = overId.split(':');
          const tabKey = decodeURIComponent(encodedTabKeyParts.join(':'));
          if (parentBlockId && tabKey) {
            appendBlockToTab(parentBlockId, tabKey, blockType);
          }
          return;
        }
        if (
          overId === 'blocks-canvas' ||
          overId.startsWith('block-drop:') ||
          blocks.some((b) => b.id === overId)
        ) {
          addBlock(blockType);
        }
        return;
      }

      // ── Block reorder ──
      const isBlockDrag =
        active.data.current?.type === 'block' || blocks.some((b) => b.id === activeId);
      if (isBlockDrag) {
        let targetId = overId;
        if (overId.startsWith('block-drop:')) targetId = overId.split(':')[1];
        reorderBlocks(activeId, targetId);
        return;
      }

      // ── Field palette drop onto a block ──
      if (active.data.current?.type === DRAG_TYPES.PALETTE_ITEM) {
        const fieldCode = active.data.current.component?.props?.name;
        if (!fieldCode) return;

        if (overId.startsWith('block-drop:')) {
          const parts = overId.split(':');
          const blockId = parts[1];
          const targetTypeStr = parts[2];
          if (blockId && (targetTypeStr === 'fields' || targetTypeStr === 'columns')) {
            handleFieldDropToBlock(blockId, fieldCode, targetTypeStr);
          }
        } else if (overId.startsWith('fields-drop:')) {
          handleFieldDropToBlock(overId.replace('fields-drop:', ''), fieldCode, 'fields');
        } else if (overId.startsWith('columns-drop:')) {
          handleFieldDropToBlock(overId.replace('columns-drop:', ''), fieldCode, 'columns');
        }
      }
    },
    [blocks, addBlock, appendBlockToTab, reorderBlocks, handleFieldDropToBlock, handleFieldReorder],
  );

  // ── Render ─────────────────────────────────────────────────────────────────

  const kindLabel =
    schema.kind === 'list'
      ? l('列表页', 'List Page')
      : schema.kind === 'form'
        ? l('表单页', 'Form Page')
        : l('详情页', 'Detail Page');

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
    >
      <div className="flex h-full flex-1 overflow-hidden">
        {/* Left Panel */}
        {!previewMode && (
          <div className="flex w-64 flex-col border-r border-gray-200 bg-white">
            <div className="flex border-t border-b border-gray-200">
              <button
                onClick={() => setLeftPanelTab('fields')}
                data-testid="designer-tab-fields"
                className={`flex-1 px-2 py-2 text-xs font-medium transition-colors ${
                  leftPanelTab === 'fields'
                    ? 'border-b-2 border-blue-600 bg-blue-50 text-blue-600'
                    : 'text-gray-600 hover:bg-gray-50 hover:text-gray-800'
                }`}
              >
                {l('字段', 'Fields')}
              </button>
              <button
                onClick={() => setLeftPanelTab('blocks')}
                data-testid="designer-tab-blocks"
                className={`flex-1 px-2 py-2 text-xs font-medium transition-colors ${
                  leftPanelTab === 'blocks'
                    ? 'border-b-2 border-blue-600 bg-blue-50 text-blue-600'
                    : 'text-gray-600 hover:bg-gray-50 hover:text-gray-800'
                }`}
              >
                {l('区块', 'Blocks')}
              </button>
              <button
                onClick={() => setLeftPanelTab('outline')}
                data-testid="designer-tab-outline"
                className={`flex-1 px-2 py-2 text-xs font-medium transition-colors ${
                  leftPanelTab === 'outline'
                    ? 'border-b-2 border-blue-600 bg-blue-50 text-blue-600'
                    : 'text-gray-600 hover:bg-gray-50 hover:text-gray-800'
                }`}
              >
                {l('大纲', 'Outline')}
              </button>
            </div>

            <div className="flex-1 overflow-hidden">
              {leftPanelTab === 'fields' && (
                <FieldLibraryPanel modelCode={modelCode || schema.modelCode} onAddComponent={component => {
                  const fieldCode = component.props?.name;
                  const target = selectedBlock?.blockType === 'form-section' ? selectedBlock
                    : blocks.find(block => block.blockType === 'form-section');
                  if (typeof fieldCode === 'string' && target) handleFieldDropToBlock(target.id, fieldCode, 'fields');
                }} />
              )}
              {leftPanelTab === 'blocks' && (
                <BlockLibrary pageKind={schema.kind} readonly={readonly} onAddBlock={addBlock} />
              )}
              {leftPanelTab === 'outline' && (
                <div className="overflow-auto p-3">
                  {blocks.length === 0 ? (
                    <p className="py-4 text-center text-xs text-gray-400">
                      {l('暂无区块', 'No blocks yet')}
                    </p>
                  ) : (
                    <ul className="space-y-1">
                      {blocks.map((block) => (
                        <li key={block.id}>
                          <button
                            onClick={() => handleBlockSelect(block.id)}
                            data-testid={`designer-outline-block-${block.id}`}
                            data-block-id={block.id}
                            data-block-type={block.blockType}
                            className={`w-full rounded px-2 py-1.5 text-left text-xs transition-colors ${
                              selectedBlockId === block.id
                                ? 'bg-blue-50 font-medium text-blue-700'
                                : 'text-gray-600 hover:bg-gray-50'
                            }`}
                          >
                            {resolveLocalizedText(block.title, locale) || block.blockType}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Center: Blocks Canvas */}
        <div className="flex-1 overflow-auto bg-gray-50" data-testid="designer-canvas">
          <div className={`mx-auto w-full space-y-4 p-6 ${schema.kind === 'form' ? presentation.width === 'comfortable' ? 'max-w-4xl' : presentation.width === 'wide' ? 'max-w-6xl' : '' : ''}`}>
            {/* Page header */}
            <div className="rounded-lg border border-gray-200 bg-white p-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-lg font-medium text-gray-900">{resolveLocalizedText(schema.title, locale) || kindLabel}</h2>
                  <p className="text-sm text-gray-500">
                    {kindLabel} — {schema.modelCode}
                  </p>
                </div>
                {onSave && !readonly && (
                  <button
                    onClick={() => onSave(schema)}
                    className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700"
                  >
                    {l('保存', 'Save')}
                  </button>
                )}
              </div>
            </div>

            {/* Flat blocks canvas */}
            <div id="blocks-canvas" className="min-h-[200px] rounded-lg" data-testid="blocks-canvas">
              {blocks.length === 0 ? (
                <div className="flex min-h-[200px] flex-col items-center justify-center rounded-lg border-2 border-dashed border-gray-300 bg-white">
                  <svg
                    className="mb-3 h-10 w-10 text-gray-300"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={1.5}
                      d="M12 6v6m0 0v6m0-6h6m-6 0H6"
                    />
                  </svg>
                  <p className="text-sm font-medium text-gray-400">
                    {l('从左侧面板拖拽区块', 'Drag blocks from the left panel')}
                  </p>
                  <p className="mt-1 text-xs text-gray-300">
                    {l('或切换到区块标签添加', 'or switch to the Blocks tab to add')}
                  </p>
                </div>
              ) : (
                <SortableContext items={blockIds} strategy={verticalListSortingStrategy}>
                  <div className="space-y-3 pl-8">
                    {blocks.map((block) => (
                      <SortableBlock
                        key={block.id}
                        block={block}
                        isSelected={selectedBlockId === block.id}
                        selectedFieldInfo={
                          resolvedSelectedFieldInfo?.blockId === block.id
                            ? resolvedSelectedFieldInfo
                            : null
                        }
                        onSelect={() => handleBlockSelect(block.id)}
                        onDelete={() => removeBlock(block.id)}
                        onFieldReorder={handleFieldReorder}
                        onFieldSelect={handleFieldSelect}
                        readonly={readonly}
                      />
                    ))}
                  </div>
                </SortableContext>
              )}
            </div>

            {/* Add block shortcut */}
            {!readonly && leftPanelTab !== 'blocks' && (
              <button
                onClick={() => setLeftPanelTab('blocks')}
                className="w-full rounded-lg border-2 border-dashed border-gray-200 py-3 text-sm text-gray-400 transition-colors hover:border-blue-300 hover:text-blue-500"
              >
                {l('+ 添加区块（打开区块面板）', '+ Add Block (open Blocks panel)')}
              </button>
            )}
          </div>
        </div>

        {/* Right Panel: Block Properties */}
        {!previewMode && (
          <div
            className="w-80 overflow-hidden border-l border-gray-200 bg-white"
            data-testid="designer-properties-panel"
          >
            <BlockPropertyPanel
              block={selectedBlock}
              modelCode={modelCode || schema.modelCode}
              selectedFieldInfo={resolvedSelectedFieldInfo}
              onChange={(updates) => {
                if (selectedBlockId) updateBlock(selectedBlockId, updates);
              }}
              onFieldChange={handleFieldUpdate}
              onFieldDeselect={handleFieldDeselect}
              readonly={readonly}
              isCustomApiMode={isCustomApiMode}
              dataSource={apiDataSource}
              activeLibraryBlockType={draggedBlockType}
              onDropLibraryBlockToTab={appendBlockToTab}
              onDataSourceChange={(ds) => {
                commitSchema({ ...latestSchemaRef.current, dataSource: ds } as any);
              }}
              onTestDetect={() => apiDetection.detect()}
              testStatus={{
                connected: apiDetection.connected,
                recordCount: apiDetection.recordCount,
                error: apiDetection.error,
              }}
            />
          </div>
        )}
      </div>

      {/* Drag overlay */}
      <DragOverlay dropAnimation={{ duration: 200, easing: 'cubic-bezier(0.18, 0.67, 0.6, 1.22)' }}>
        {activeDragId && draggedBlockType && <BlockDragPreview blockType={draggedBlockType} />}
        {draggedBlock && (
          <div className="max-w-[300px] min-w-[200px] rounded-lg border-2 border-blue-400 bg-white px-4 py-3 shadow-2xl">
            <div className="flex items-center gap-2">
              <svg className="h-4 w-4 text-blue-500" viewBox="0 0 24 24" fill="currentColor">
                <circle cx="9" cy="5" r="1.5" />
                <circle cx="15" cy="5" r="1.5" />
                <circle cx="9" cy="12" r="1.5" />
                <circle cx="15" cy="12" r="1.5" />
                <circle cx="9" cy="19" r="1.5" />
                <circle cx="15" cy="19" r="1.5" />
              </svg>
              <span className="truncate text-sm font-medium text-gray-700">
                {resolveLocalizedText(draggedBlock.title, locale) || draggedBlock.blockType}
              </span>
            </div>
            <div className="mt-1 truncate text-xs text-gray-400">{draggedBlock.blockType}</div>
          </div>
        )}
        {draggedFieldName && !draggedBlock && (
          <div className="min-w-[120px] rounded-lg border-2 border-blue-400 bg-white px-3 py-2 shadow-2xl">
            <div className="flex items-center gap-2">
              <svg className="h-3 w-3 text-blue-500" viewBox="0 0 24 24" fill="currentColor">
                <circle cx="9" cy="7" r="1.5" />
                <circle cx="15" cy="7" r="1.5" />
                <circle cx="9" cy="12" r="1.5" />
                <circle cx="15" cy="12" r="1.5" />
                <circle cx="9" cy="17" r="1.5" />
                <circle cx="15" cy="17" r="1.5" />
              </svg>
              <span className="text-sm text-gray-700">{draggedFieldName}</span>
            </div>
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
};

export default BlocksDesigner;

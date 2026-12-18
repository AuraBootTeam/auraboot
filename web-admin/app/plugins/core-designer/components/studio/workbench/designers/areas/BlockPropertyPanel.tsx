/**
 * Block Property Panel
 *
 * Right panel for editing block properties.
 * Shows different editors based on block type.
 * When a field is selected, shows field property editor instead.
 */

import React, { useState, useEffect } from 'react';
import type {
  BlockType,
  DslBlock,
  DslFieldRef,
  DslFieldOverride,
} from '~/plugins/core-designer/components/studio/domain/dsl/types';
import { FieldsEditor } from './editors/FieldsEditor';
import { ColumnsEditor } from './editors/ColumnsEditor';
import { ActionsEditor } from './editors/ActionsEditor';
import { BlockSettingsEditor } from './editors/BlockSettingsEditor';
import { FieldPropertyEditor } from './editors/FieldPropertyEditor';
import { DataSourceEditor } from './editors/DataSourceEditor';
import { TabFilterEditor } from './editors/TabFilterEditor';
import { viewModelService } from '~/plugins/core-designer/components/studio/services/viewmodel/ViewModelService';
import { get } from '~/shared/services/http-client';
import { ModelReportBindings } from '~/plugins/core-designer/components/unified-designer/inspector/ReportBindings';
import { useI18n } from '~/contexts/I18nContext';

/**
 * Selected field info structure
 */
interface SelectedFieldInfo {
  blockId: string;
  fieldIndex: number;
  fieldRef: DslFieldRef;
}

export interface BlockPropertyPanelProps {
  block: DslBlock | null;
  modelCode?: string;
  selectedFieldInfo?: SelectedFieldInfo | null;
  onChange: (updates: Partial<DslBlock>) => void;
  onFieldChange?: (blockId: string, fieldIndex: number, updates: Partial<DslFieldOverride>) => void;
  onFieldDeselect?: () => void;
  readonly?: boolean;
  /** CUSTOM API mode props */
  isCustomApiMode?: boolean;
  dataSource?: Record<string, unknown>;
  onDataSourceChange?: (ds: Record<string, unknown>) => void;
  onTestDetect?: () => void;
  testStatus?: { connected: boolean; recordCount: number | null; error: string | null };
  activeLibraryBlockType?: BlockType | null;
  onDropLibraryBlockToTab?: (parentBlockId: string, tabKey: string, blockType: BlockType) => void;
}

/**
 * Block type info
 */
const BLOCK_INFO: Record<string, { name: string; icon: string }> = {
  'filters': { name: 'Filter Form', icon: '🔍' },
  'report-embed': { name: 'Related Report', icon: '▥' },
  'form-section': { name: 'Form Section', icon: '📝' },
  'detail-section': { name: 'Detail Section', icon: '📄' },
  'form-buttons': { name: 'Form Buttons', icon: '✅' },
  'toolbar': { name: 'Toolbar Buttons', icon: '🔘' },
  'selection-info': { name: 'Selection Info', icon: '☑️' },
  'tabs': { name: 'Tabs', icon: 'TAB' },
  'table': { name: 'Data Table', icon: '📊' },
  'stat-card': { name: 'Stat Card', icon: '📈' },
  'metric-strip': { name: 'Metric Strip', icon: 'KPI' },
  'stage-rail': { name: 'Stage Rail', icon: 'STG' },
  'record-inspector': { name: 'Record Inspector', icon: 'ROW' },
  'candidate-list': { name: 'Candidate List', icon: 'ALT' },
  'workbench-action-bar': { name: 'Workbench Action Bar', icon: 'ACT' },
  'evidence-panel': { name: 'Evidence Panel', icon: 'EV' },
  'gerber-viewer': { name: 'Gerber Viewer', icon: 'PCB' },
  'artifact-timeline': { name: 'Artifact Timeline', icon: 'TL' },
  'review-drawer': { name: 'Review Drawer', icon: 'REV' },
  'chart-card': { name: 'Chart Card', icon: '📉' },
  text: { name: 'Text Content', icon: '📃' },
};

const BLOCK_INFO_ZH: Record<string, string> = {
  filters: '筛选表单',
  'report-embed': '关联报表',
  'form-section': '表单区段',
  'detail-section': '详情区段',
  'form-buttons': '表单按钮',
  toolbar: '工具栏按钮',
  'selection-info': '选择信息',
  tabs: '标签页',
  table: '数据表格',
  'stat-card': '统计卡片',
  'metric-strip': '指标条',
  'stage-rail': '销售阶段轨道',
  'record-inspector': '记录检查器',
  'candidate-list': '候选列表',
  'workbench-action-bar': '工作台操作栏',
  'evidence-panel': '证据面板',
  'gerber-viewer': 'Gerber视图',
  'artifact-timeline': '产物时间线',
  'review-drawer': '复核浮层',
  'chart-card': '图表卡片',
  text: '文本内容',
};

export const BlockPropertyPanel: React.FC<BlockPropertyPanelProps> = ({
  block,
  modelCode,
  selectedFieldInfo,
  onChange,
  onFieldChange,
  onFieldDeselect,
  readonly,
  isCustomApiMode,
  dataSource,
  onDataSourceChange,
  onTestDetect,
  testStatus,
  activeLibraryBlockType,
  onDropLibraryBlockToTab,
}) => {
  const { locale } = useI18n();
  // Resolve field dataType from model metadata
  const [fieldDataType, setFieldDataType] = useState<string>('string');
  useEffect(() => {
    if (!selectedFieldInfo || !modelCode) {
      setFieldDataType('string');
      return;
    }
    const fieldCode =
      typeof selectedFieldInfo.fieldRef === 'string'
        ? selectedFieldInfo.fieldRef.split('|')[0]
        : selectedFieldInfo.fieldRef.field;

    let cancelled = false;
    // Try ViewModel resolved-fields first (works for VIEW models).
    // For physical models, /api/meta/view-models/{code}/resolved-fields returns
    // a 4xx Business error ("Model is not a VIEW type") which throws in the
    // shared `get` wrapper. The previous catch-arm fallback hit
    // /api/meta/models/code/{code}/fields which does NOT exist (404), so
    // dataType permanently degraded to 'string' and the widget dropdown only
    // ever exposed the STRING bucket — masking entire dataType buckets
    // (integer/decimal/enum/date/datetime/boolean/file/text) in the
    // FieldPropertyEditor.
    //
    // The correct physical-model chain:
    //   1) /api/meta/models/code/{code}        → MetaModelDTO with pid
    //   2) /api/meta/models/{pid}/fields       → fields[] with logical dataType
    //
    // This must run on BOTH then() (view-model returned but field absent) and
    // catch() (physical model that 4xx'd the view-model probe).
    const resolvePhysicalDataType = async (): Promise<void> => {
      try {
        const modelRes = await get<{ pid?: string }>(
          `/api/meta/models/code/${modelCode}`,
        );
        if (cancelled) return;
        const modelPid = modelRes?.data?.pid;
        if (!modelPid) return;
        const res = await get<Array<{ code: string; dataType?: string }>>(
          `/api/meta/models/${modelPid}/fields`,
        );
        if (cancelled) return;
        const list = Array.isArray(res?.data) ? res.data : [];
        const phys = list.find((f) => f.code === fieldCode);
        if (phys?.dataType) setFieldDataType(phys.dataType);
      } catch (error) {
        // Physical lookup also failed — keep the 'string' default.
 console.warn('[BlockPropertyPanel] previously-silent catch', error);      }
    };

    viewModelService
      .getResolvedFields(modelCode)
      .then((fields) => {
        if (cancelled) return;
        const match = fields.find((f) => f.code === fieldCode);
        if (match?.dataType) {
          setFieldDataType(match.dataType);
          return;
        }
        return resolvePhysicalDataType();
      })
      .catch(() => {
        if (cancelled) return;
        // view-model probe rejected (typically physical model 4xx) — try the
        // physical-model chain instead of silently falling back to 'string'.
        setFieldDataType('string');
        void resolvePhysicalDataType();
      });
    return () => {
      cancelled = true;
    };
  }, [selectedFieldInfo, modelCode]);

  // If a field is selected, show field property editor
  if (selectedFieldInfo && block) {
    return (
      <FieldPropertyEditor
        fieldRef={selectedFieldInfo.fieldRef}
        blockType={block.blockType}
        dataType={fieldDataType}
        onChange={(updates) => {
          onFieldChange?.(selectedFieldInfo.blockId, selectedFieldInfo.fieldIndex, updates);
        }}
        onClose={() => onFieldDeselect?.()}
        readonly={readonly}
      />
    );
  }

  if (!block) {
    return <EmptyState />;
  }

  const info = BLOCK_INFO[block.blockType] || { name: block.blockType, icon: '📦' };
  const blockName = locale === 'zh-CN' ? (BLOCK_INFO_ZH[block.blockType] || info.name) : info.name;

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="border-b border-gray-200 px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="text-xl">{info.icon}</span>
          <div>
            <h3 className="text-sm font-medium text-gray-900">{blockName}</h3>
            <p className="font-mono text-xs text-gray-400">{block.id}</p>
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-auto">
        {/* DataSource editor for CUSTOM API mode (page-level, above block settings) */}
        {isCustomApiMode && onDataSourceChange && (
          <EditorSection titleZh="数据源" titleEn="Data Source">
            <DataSourceEditor
              dataSource={(dataSource || {}) as any}
              onChange={onDataSourceChange as any}
              onTestDetect={onTestDetect}
              testStatus={testStatus}
              readonly={readonly}
            />
          </EditorSection>
        )}

        <BlockEditors
          block={block}
          modelCode={modelCode}
          onChange={onChange}
          readonly={readonly}
          activeLibraryBlockType={activeLibraryBlockType}
          onDropLibraryBlockToTab={onDropLibraryBlockToTab}
        />
      </div>
    </div>
  );
};

/**
 * Empty state when no block is selected
 */
const EmptyState: React.FC = () => {
  const { locale } = useI18n();
  const l = (zh: string, en: string) => (locale === 'zh-CN' ? zh : en);
  return (
    <div className="flex h-full items-center justify-center p-6" data-testid="properties-empty">
      <div className="text-center text-gray-400">
        <svg
          className="mx-auto mb-3 h-12 w-12 text-gray-300"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={1.5}
            d="M15 15l-2 5L9 9l11 4-5 2zm0 0l5 5M7.188 2.239l.777 2.897M5.136 7.965l-2.898-.777M13.95 4.05l-2.122 2.122m-5.657 5.656l-2.12 2.122"
          />
        </svg>
        <p className="text-sm">{l('选择一个区块', 'Select a block')}</p>
        <p className="mt-1 text-xs">{l('以编辑它的属性', 'to edit its properties')}</p>
      </div>
    </div>
  );
};

/**
 * Render appropriate editors based on block type
 */
interface BlockEditorsProps {
  block: DslBlock;
  modelCode?: string;
  onChange: (updates: Partial<DslBlock>) => void;
  readonly?: boolean;
  activeLibraryBlockType?: BlockType | null;
  onDropLibraryBlockToTab?: (parentBlockId: string, tabKey: string, blockType: BlockType) => void;
}

const BlockEditors: React.FC<BlockEditorsProps> = ({
  block,
  modelCode,
  onChange,
  readonly,
  activeLibraryBlockType,
  onDropLibraryBlockToTab,
}) => {
  const sections: React.ReactNode[] = [];
  const { locale } = useI18n();
  const l = (zh: string, en: string) => (locale === 'zh-CN' ? zh : en);

  if (block.blockType === 'report-embed') {
    sections.push(
      <fieldset key={block.id} disabled={readonly} className="min-w-0 p-3">
        <ModelReportBindings
          modelCode={modelCode}
          locale={locale}
          config={block.props}
          apply={(props) => onChange({ props })}
        />
      </fieldset>,
    );
  }

  // Basic settings for all blocks
  sections.push(
    <EditorSection key="settings" titleZh="设置" titleEn="Settings">
      <BlockSettingsEditor block={block} onChange={onChange} readonly={readonly} />
    </EditorSection>,
  );

  // Fields editor for filters, form-section, detail-section
  if (
    block.blockType === 'filters' ||
    block.blockType === 'form-section' ||
    block.blockType === 'detail-section'
  ) {
    sections.push(
      <EditorSection
        key="fields"
        titleZh="字段"
        titleEn="Fields"
        hint={l('从左侧面板拖拽字段', 'Drag fields from left panel')}
      >
        <FieldsEditor
          fields={block.fields || []}
          modelCode={modelCode}
          blockId={block.id}
          onChange={(fields) => onChange({ fields })}
          readonly={readonly}
          showAdvanced={block.blockType === 'filters'}
        />
      </EditorSection>,
    );
  }

  // Columns editor for table
  if (block.blockType === 'table') {
    sections.push(
      <EditorSection
        key="columns"
        titleZh="列"
        titleEn="Columns"
        hint={l('从左侧面板拖拽字段', 'Drag fields from left panel')}
      >
        <ColumnsEditor
          columns={block.columns || []}
          modelCode={modelCode}
          blockId={block.id}
          onChange={(columns) => onChange({ columns })}
          readonly={readonly}
        />
      </EditorSection>,
    );
  }

  // Tab filter editor for tabs blocks
  if ((block as any).blockType === 'tabs') {
    sections.push(
      <EditorSection key="tabs" titleZh="标签页" titleEn="Tabs">
        <TabFilterEditor
          tabs={(block as any).tabs || []}
          onChange={(tabs) => onChange({ tabs } as any)}
          blockId={block.id}
          activeLibraryBlockType={activeLibraryBlockType}
          onDropLibraryBlockToTab={onDropLibraryBlockToTab}
          readonly={readonly}
        />
      </EditorSection>,
    );
  }

  // Actions editor for buttons blocks
  if (
    block.blockType === 'toolbar' ||
    block.blockType === 'form-buttons' ||
    block.blockType === 'filters'
  ) {
    sections.push(
      <EditorSection key="actions" titleZh="操作" titleEn="Actions">
        <ActionsEditor
          buttons={block.buttons || []}
          actions={block.actions || []}
          onChange={(buttons, actions) => onChange({ buttons, actions })}
          readonly={readonly}
          showQuickActions={block.blockType !== 'toolbar'}
        />
      </EditorSection>,
    );
  }

  return <div className="divide-y divide-gray-100">{sections}</div>;
};

/**
 * Editor section wrapper
 */
interface EditorSectionProps {
  titleZh: string;
  titleEn: string;
  hint?: string;
  children: React.ReactNode;
}

const EditorSection: React.FC<EditorSectionProps> = ({ titleZh, titleEn, hint, children }) => {
  const { locale } = useI18n();
  const title = locale === 'zh-CN' ? titleZh : titleEn;
  return (
    <div className="p-4">
      <div className="mb-3 flex items-center justify-between">
        <h4 className="text-xs font-semibold tracking-wider text-gray-500 uppercase">{title}</h4>
        {hint && <span className="text-[10px] text-blue-500">{hint}</span>}
      </div>
      {children}
    </div>
  );
};

export default BlockPropertyPanel;

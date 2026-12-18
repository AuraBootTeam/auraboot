/**
 * Block Preview
 *
 * Renders a preview of a DSL block based on its type.
 * Supports field drop when dragging fields from the field library.
 */

import React from 'react';
import {
  resolveLocalizedText,
  type DslBlock,
  type DslFieldRef,
} from '~/plugins/core-designer/components/studio/domain/dsl/types';
import { FilterFormPreview } from './FilterFormPreview';
import { DataTablePreview } from './DataTablePreview';
import { FormSectionPreview } from './FormSectionPreview';
import { ToolbarPreview } from './ToolbarPreview';
import { useBlockDropZone } from '../hooks/useBlockDropZone';
import { useI18n } from '~/contexts/I18nContext';

/**
 * Selected field info structure
 */
interface SelectedFieldInfo {
  blockId: string;
  fieldIndex: number;
  fieldRef: DslFieldRef;
}

export interface BlockPreviewProps {
  block: DslBlock;
  isSelected: boolean;
  selectedFieldInfo?: SelectedFieldInfo | null;
  onClick: () => void;
  onDelete: () => void;
  onFieldReorder?: (blockId: string, oldIndex: number, newIndex: number) => void;
  onFieldSelect?: (blockId: string, fieldIndex: number, fieldRef: DslFieldRef) => void;
  readonly?: boolean;
}

export const BlockPreview: React.FC<BlockPreviewProps> = ({
  block,
  isSelected,
  selectedFieldInfo,
  onClick,
  onDelete,
  onFieldReorder,
  onFieldSelect,
  readonly,
}) => {
  const { locale } = useI18n();
  const l = (zh: string, en: string) => (locale === 'zh-CN' ? zh : en);
  const { setNodeRef, showDropIndicator, dropLabel, canAcceptFields } = useBlockDropZone({
    block,
    disabled: readonly,
  });

  return (
    <div
      ref={setNodeRef}
      onClick={onClick}
      className={`group relative rounded-lg border-2 transition-all ${
        showDropIndicator
          ? 'border-green-500 bg-green-50/50 ring-2 ring-green-200'
          : isSelected
            ? 'border-blue-500 ring-2 ring-blue-100'
            : 'border-gray-200 hover:border-blue-300'
      }`}
    >
      {/* Block content based on type */}
      <BlockContent
        block={block}
        selectedFieldInfo={selectedFieldInfo}
        onFieldReorder={onFieldReorder}
        onFieldSelect={onFieldSelect}
        readonly={readonly}
      />

      {/* Field drop indicator overlay */}
      {showDropIndicator && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg bg-green-50/80">
          <div className="flex items-center gap-2 font-medium text-green-700">
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M12 6v6m0 0v6m0-6h6m-6 0H6"
              />
            </svg>
            <span>{dropLabel}</span>
          </div>
        </div>
      )}

      {/* Selection overlay with actions */}
      {isSelected && !readonly && (
        <div className="absolute top-2 right-2 flex items-center gap-1">
          <button
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
            className="rounded bg-red-500 p-1.5 text-white transition-colors hover:bg-red-600"
            data-testid="block-delete"
            title={l('删除', 'Delete')}
          >
            <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>
      )}

      {/* Block type badge */}
      <div className="absolute bottom-2 left-2 flex items-center gap-2">
        <span className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-[10px] text-gray-400">
          {block.blockType}
        </span>
        {canAcceptFields && !showDropIndicator && (
          <span className="text-[10px] text-gray-400 opacity-0 transition-opacity group-hover:opacity-100">
            {l('拖拽字段到此处', 'Drop fields here')}
          </span>
        )}
      </div>
    </div>
  );
};

/**
 * Render block content based on type
 */
const BlockContent: React.FC<{
  block: DslBlock;
  selectedFieldInfo?: SelectedFieldInfo | null;
  onFieldReorder?: (blockId: string, oldIndex: number, newIndex: number) => void;
  onFieldSelect?: (blockId: string, fieldIndex: number, fieldRef: DslFieldRef) => void;
  readonly?: boolean;
}> = ({ block, selectedFieldInfo, onFieldReorder, onFieldSelect, readonly }) => {
  const { locale } = useI18n();
  switch (block.blockType) {
    case 'report-embed':
      return (
        <div className="rounded-md bg-slate-50 p-4" data-testid="report-embed-preview">
          <strong>{String(block.props?.reportTitle || (locale === 'zh-CN' ? '选择已发布报表' : 'Choose a published report'))}</strong>
          <p>{locale === 'zh-CN' ? '已映射参数' : 'Mapped inputs'} · {Object.keys(block.props?.bindings ?? {}).length}</p>
        </div>
      );
    case 'filters':
      return (
        <FilterFormPreview
          block={block}
          selectedFieldIndex={selectedFieldInfo?.fieldIndex}
          onFieldReorder={onFieldReorder}
          onFieldSelect={onFieldSelect}
          readonly={readonly}
        />
      );

    case 'table':
      return <DataTablePreview block={block} />;

    case 'form-section':
    case 'detail-section':
      return (
        <FormSectionPreview
          block={block}
          selectedFieldIndex={selectedFieldInfo?.fieldIndex}
          onFieldReorder={onFieldReorder}
          onFieldSelect={onFieldSelect}
          readonly={readonly}
        />
      );

    case 'toolbar':
    case 'form-buttons':
      return <ToolbarPreview block={block} />;

    case 'selection-info':
      return <SelectionInfoPreview block={block} />;

    case 'stat-card':
      return <StatCardPreview block={block} />;

    case 'metric-strip':
      return <MetricStripPreview block={block} />;

    case 'stage-rail':
      return <StageRailPreview block={block} />;

    case 'record-inspector':
      return <RecordInspectorPreview block={block} />;

    case 'candidate-list':
      return <CandidateListPreview block={block} />;

    case 'workbench-action-bar':
      return <WorkbenchActionBarPreview block={block} />;

    case 'evidence-panel':
      return <EvidencePanelPreview block={block} />;

    case 'gerber-viewer':
      return <GerberViewerPreview block={block} />;

    case 'artifact-timeline':
      return <ArtifactTimelinePreview block={block} />;

    case 'review-drawer':
      return <ReviewDrawerPreview block={block} />;

    case 'chart-card':
      return <ChartCardPreview block={block} />;

    case 'text':
      return <TextPreview block={block} />;

    default:
      return <GenericPreview block={block} />;
  }
};

const StageRailPreview: React.FC<{ block: DslBlock }> = ({ block }) => {
  const stages = Array.isArray((block as any).stages) ? (block as any).stages : [];
  const visibleStages = stages.length > 0 ? stages.slice(0, 5) : [
    { value: 'discovery', label: 'Discovery' },
    { value: 'qualification', label: 'Qualification' },
    { value: 'proposal', label: 'Proposal' },
  ];
  return (
    <div className="bg-white p-4" data-testid="stage-rail-preview">
      <div className="mb-3 text-sm font-medium text-gray-700">
        {resolveLocalizedText(block.title) || 'Stage rail'}
      </div>
      <div className="flex items-center gap-2 overflow-hidden">
        {visibleStages.map((stage: any, index: number) => (
          <React.Fragment key={String(stage.value || index)}>
            {index > 0 ? <div className="h-px min-w-4 flex-1 bg-gray-300" /> : null}
            <div className="min-w-0 rounded-full border border-gray-300 bg-gray-50 px-3 py-1 text-xs text-gray-700">
              {resolveLocalizedText(stage.label) || String(stage.value || `Stage ${index + 1}`)}
            </div>
          </React.Fragment>
        ))}
      </div>
    </div>
  );
};

/**
 * Selection info preview
 */
const SelectionInfoPreview: React.FC<{ block: DslBlock }> = ({ block: _block }) => {
  const { locale } = useI18n();
  const l = (zh: string, en: string) => (locale === 'zh-CN' ? zh : en);
  return (
    <div className="bg-blue-50 p-3">
      <div className="flex items-center gap-2 text-blue-700">
        <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
          />
        </svg>
        <span className="text-sm">{l('已选择 0 项', '0 selected')}</span>
        <button className="ml-2 text-xs text-blue-600 hover:underline">
          {l('清除', 'Clear')}
        </button>
      </div>
    </div>
  );
};

/**
 * Stat card preview
 */
const StatCardPreview: React.FC<{ block: DslBlock }> = ({ block }) => {
  const { locale } = useI18n();
  const l = (zh: string, en: string) => (locale === 'zh-CN' ? zh : en);
  return (
    <div className="bg-gradient-to-br from-blue-50 to-white p-4">
      <div className="mb-1 text-xs text-gray-500">
        {resolveLocalizedText(block.title, locale) || l('统计指标', 'Metric')}
      </div>
      <div className="text-2xl font-semibold text-gray-900">--</div>
      <div className="mt-1 text-xs text-green-600">+0%</div>
    </div>
  );
};

/**
 * Metric strip preview
 */
const MetricStripPreview: React.FC<{ block: DslBlock }> = ({ block }) => {
  const { locale } = useI18n();
  return (
    <div className="p-3">
      <div className="mb-2 text-sm font-medium text-gray-900">
        {resolveLocalizedText(block.title, locale) || 'Metric Strip'}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {['Total', 'Pending', 'Risk'].map((label) => (
          <div key={label} className="rounded border border-gray-200 bg-white p-2">
            <div className="text-[10px] text-gray-500">{label}</div>
            <div className="mt-1 text-lg font-semibold text-gray-900">--</div>
          </div>
        ))}
      </div>
    </div>
  );
};

/**
 * Record inspector preview
 */
const RecordInspectorPreview: React.FC<{ block: DslBlock }> = ({ block }) => {
  const { locale } = useI18n();
  return (
    <div className="p-3">
      <div className="mb-2 text-sm font-medium text-gray-900">
        {resolveLocalizedText(block.title, locale) || 'Record Inspector'}
      </div>
      <div className="rounded border border-blue-100 bg-blue-50 p-3">
        <div className="h-2 w-2/3 rounded bg-blue-200" />
        <div className="mt-2 h-2 w-1/2 rounded bg-blue-100" />
        <div className="mt-3 grid grid-cols-2 gap-2">
          <div className="h-8 rounded bg-white" />
          <div className="h-8 rounded bg-white" />
        </div>
      </div>
    </div>
  );
};

/**
 * Candidate list preview
 */
const CandidateListPreview: React.FC<{ block: DslBlock }> = ({ block }) => {
  const { locale } = useI18n();
  return (
    <div className="p-3">
      <div className="mb-2 text-sm font-medium text-gray-900">
        {resolveLocalizedText(block.title, locale) || 'Candidate List'}
      </div>
      <div className="space-y-2">
        {[0, 1, 2].map((index) => (
          <div
            key={index}
            className={`rounded border p-2 ${
              index === 0 ? 'border-blue-300 bg-blue-50' : 'border-gray-200 bg-white'
            }`}
          >
            <div className="h-2 w-2/3 rounded bg-gray-300" />
            <div className="mt-2 h-2 w-1/2 rounded bg-gray-100" />
          </div>
        ))}
      </div>
    </div>
  );
};

/**
 * Workbench action bar preview
 */
const WorkbenchActionBarPreview: React.FC<{ block: DslBlock }> = ({ block }) => {
  const { locale } = useI18n();
  return (
    <div className="p-3">
      <div className="mb-2 text-sm font-medium text-gray-900">
        {resolveLocalizedText(block.title, locale) || 'Workbench Action Bar'}
      </div>
      <div className="flex justify-end gap-2 rounded border border-gray-200 bg-white p-2">
        <div className="h-8 w-20 rounded bg-gray-100" />
        <div className="h-8 w-24 rounded bg-blue-500" />
      </div>
    </div>
  );
};

/**
 * Evidence panel preview
 */
const EvidencePanelPreview: React.FC<{ block: DslBlock }> = ({ block }) => {
  const { locale } = useI18n();
  return (
    <div className="p-3">
      <div className="mb-2 text-sm font-medium text-gray-900">
        {resolveLocalizedText(block.title, locale) || 'Evidence Panel'}
      </div>
      <div className="space-y-2 rounded border border-gray-200 bg-white p-3">
        <div className="h-2 w-1/3 rounded bg-gray-300" />
        <div className="rounded bg-gray-50 p-2">
          <div className="h-2 w-2/3 rounded bg-gray-200" />
          <div className="mt-2 h-2 w-1/2 rounded bg-gray-100" />
        </div>
      </div>
    </div>
  );
};

/**
 * Gerber viewer preview
 */
const GerberViewerPreview: React.FC<{ block: DslBlock }> = ({ block }) => {
  const { locale } = useI18n();
  return (
    <div className="p-3">
      <div className="mb-2 text-sm font-medium text-gray-900">
        {resolveLocalizedText(block.title, locale) || 'Gerber Viewer'}
      </div>
      <div className="space-y-2 rounded border border-gray-200 bg-white p-3">
        <div className="grid grid-cols-4 gap-2">
          {[0, 1, 2, 3].map((index) => (
            <div key={index} className="h-8 rounded border border-gray-100 bg-gray-50" />
          ))}
        </div>
        <div className="relative aspect-[16/5] overflow-hidden rounded border border-gray-300 bg-slate-900">
          <div className="absolute inset-3 rounded bg-emerald-700/70" />
          <div className="absolute left-[18%] top-[38%] h-2 w-2 rounded-full bg-sky-300 ring-2 ring-white" />
          <div className="absolute left-[62%] top-[54%] h-2 w-2 rounded-full bg-amber-400 ring-2 ring-white" />
          <div className="absolute left-[80%] top-[24%] h-2 w-2 rounded-full bg-rose-400 ring-2 ring-white" />
        </div>
      </div>
    </div>
  );
};

/**
 * Artifact timeline preview
 */
const ArtifactTimelinePreview: React.FC<{ block: DslBlock }> = ({ block }) => {
  const { locale } = useI18n();
  return (
    <div className="p-3">
      <div className="mb-2 text-sm font-medium text-gray-900">
        {resolveLocalizedText(block.title, locale) || 'Artifact Timeline'}
      </div>
      <div className="space-y-2 rounded border border-gray-200 bg-white p-3">
        {[0, 1].map((index) => (
          <div key={index} className="grid grid-cols-[auto_1fr_auto] items-start gap-2">
            <div className="mt-1 h-2 w-2 rounded-full bg-blue-400" />
            <div>
              <div className="h-2 w-2/3 rounded bg-gray-300" />
              <div className="mt-2 h-2 w-1/2 rounded bg-gray-100" />
            </div>
            <div className="h-5 w-10 rounded bg-blue-50" />
          </div>
        ))}
      </div>
    </div>
  );
};

/**
 * Review drawer preview
 */
const ReviewDrawerPreview: React.FC<{ block: DslBlock }> = ({ block }) => {
  const { locale } = useI18n();
  return (
    <div className="p-3">
      <div className="mb-2 text-sm font-medium text-gray-900">
        {resolveLocalizedText(block.title, locale) || 'Review Drawer'}
      </div>
      <div className="overflow-hidden rounded border border-blue-200 bg-white shadow-sm">
        <div className="bg-blue-600 px-3 py-2 text-xs font-semibold text-white">
          Row 5 · LED1 · Review
        </div>
        <div className="flex gap-2 border-b border-gray-100 px-3 py-2">
          <div className="h-5 w-16 rounded bg-blue-50" />
          <div className="h-5 w-14 rounded bg-emerald-50" />
          <div className="h-5 w-20 rounded bg-violet-50" />
        </div>
        <div className="grid grid-cols-[90px_1fr]">
          <div className="space-y-2 border-r border-gray-100 bg-gray-50 p-2">
            <div className="h-6 rounded bg-blue-100" />
            <div className="h-6 rounded bg-gray-100" />
            <div className="h-6 rounded bg-gray-100" />
          </div>
          <div className="grid grid-cols-2 gap-2 p-2">
            <div className="h-24 rounded border border-gray-100 bg-gray-50" />
            <div className="h-24 rounded border border-blue-100 bg-blue-50" />
          </div>
        </div>
      </div>
    </div>
  );
};

/**
 * Chart card preview
 */
const ChartCardPreview: React.FC<{ block: DslBlock }> = ({ block }) => {
  const { locale } = useI18n();
  const l = (zh: string, en: string) => (locale === 'zh-CN' ? zh : en);
  return (
    <div className="p-4">
      <div className="mb-3 text-sm font-medium text-gray-900">
        {resolveLocalizedText(block.title, locale) || l('图表', 'Chart')}
      </div>
      <div className="flex h-24 items-center justify-center rounded bg-gray-100">
        <svg
          className="h-8 w-8 text-gray-300"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"
          />
        </svg>
      </div>
    </div>
  );
};

/**
 * Text preview
 */
const TextPreview: React.FC<{ block: DslBlock }> = ({ block }) => {
  const { locale } = useI18n();
  const l = (zh: string, en: string) => (locale === 'zh-CN' ? zh : en);
  return (
    <div className="p-4">
      <div className="text-sm text-gray-600">
        {(block.props as any)?.content || l('文本内容...', 'Text content...')}
      </div>
    </div>
  );
};

/**
 * Generic fallback preview
 */
const GenericPreview: React.FC<{ block: DslBlock }> = ({ block }) => {
  return (
    <div className="bg-gray-50 p-4">
      <div className="flex items-center gap-2 text-gray-500">
        <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4"
          />
        </svg>
        <span className="text-sm">{block.blockType}</span>
      </div>
    </div>
  );
};

export default BlockPreview;

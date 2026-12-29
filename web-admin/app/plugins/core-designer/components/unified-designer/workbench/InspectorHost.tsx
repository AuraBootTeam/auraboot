import React from 'react';
import { Copy } from 'lucide-react';
import { useI18n } from '~/contexts/I18nContext';
import { DESIGNER_I18N, resolveDesignerText } from '~/shared/designer';
import type { DslBlockV3, ModelFieldDefinition } from '../types';
import { SchemaInspector } from '../inspector/SchemaInspector';

interface InspectorHostProps {
  formPage?: boolean;
  selectedBlock: DslBlockV3 | null;
  modelFields: ModelFieldDefinition[];
  editablePropertyPaths?: string[];
  canDuplicateBlock?: boolean;
  onDuplicateBlock?: () => void;
  onChange: (path: string, value: unknown) => void;
}

export function InspectorHost({
  formPage,
  selectedBlock,
  modelFields,
  editablePropertyPaths,
  canDuplicateBlock = false,
  onDuplicateBlock,
  onChange,
}: InspectorHostProps) {
  const { locale } = useI18n();
  return (
    <aside
      className="flex h-[420px] min-h-0 w-full min-w-0 shrink-0 flex-col border-t border-slate-200 bg-white lg:h-auto lg:w-[304px] lg:border-t-0 lg:border-l xl:w-[340px]"
      data-testid="unified-inspector-host"
    >
      <SchemaInspector
        formPage={formPage}
        actions={
          selectedBlock ? (
            <button
              type="button"
              data-testid="designer-duplicate-block"
              title={resolveDesignerText(DESIGNER_I18N.unified.duplicateBlockHint, locale)}
              disabled={!canDuplicateBlock}
              onClick={onDuplicateBlock}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:border-blue-300 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              {resolveDesignerText(DESIGNER_I18N.unified.duplicateBlock, locale)}
            </button>
          ) : null
        }
        block={selectedBlock}
        modelFields={modelFields}
        editablePropertyPaths={editablePropertyPaths}
        onChange={onChange}
      />
    </aside>
  );
}

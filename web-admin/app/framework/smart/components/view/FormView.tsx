/**
 * FormView — Data collection form view (GAP-120)
 *
 * Renders a standalone form for data collection, based on model field definitions.
 * Users can submit data which triggers a CREATE command on the model.
 *
 * ViewConfig fields:
 * - formFields: string[] — field codes to include (empty = all fields)
 * - formTitle: string — custom form title
 * - formDescription: string — description text shown above form
 * - formSubmitLabel: string — custom submit button text
 * - formSuccessMessage: string — message shown after successful submission
 */

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useI18n } from '~/contexts/I18nContext';
import { fetchResult } from '~/shared/services/http-client';
import { ResultHelper } from '~/utils/type';
import type { ViewConfig } from '~/framework/smart/types/savedView';
import type { FieldConfig } from '~/framework/meta/schemas/types';
import { createExpressionContext } from '~/framework/meta/runtime/expression/context';
import { ControlledFieldRenderer } from '~/framework/meta/rendering/ControlledFieldRenderer';
import { ViewEmptyState } from './shared';

interface FormViewProps {
  viewConfig?: ViewConfig;
  modelCode: string;
  onSubmitSuccess?: (recordPid: string) => void;
  onOpenViewConfig?: () => void;
  className?: string;
}

interface FieldMeta {
  code: string;
  columnName: string;
  displayName: string;
  dataType: string;
  required: boolean;
  dictCode?: string;
  referenceModelCode?: string;
  referenceDisplayField?: string;
  component?: string;
}

function fieldMetaToFieldConfig(field: FieldMeta): FieldConfig {
  const config: FieldConfig = {
    field: field.code,
    label: field.displayName,
    required: field.required,
    dictCode: field.dictCode,
    layout: { colSpan: 12 },
  };
  (config as any).dataType = field.dataType;
  if (field.referenceModelCode) {
    config.props = {
      refTarget: {
        targetModel: field.referenceModelCode,
        targetField: field.referenceDisplayField || 'name',
      },
    };
  }
  if (field.component) {
    config.component = field.component;
  }
  return config;
}

export const FormView: React.FC<FormViewProps> = ({
  viewConfig,
  modelCode,
  onSubmitSuccess,
  onOpenViewConfig,
  className,
}) => {
  const [fields, setFields] = useState<FieldMeta[]>([]);
  const [formData, setFormData] = useState<Record<string, any>>({});
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { locale } = useI18n();
  const zh = locale.startsWith('zh');
  const formFields = viewConfig?.formFields;
  const formTitle = viewConfig?.formTitle || (zh ? '提交' : 'Submit');
  const formDescription = viewConfig?.formDescription;
  const submitLabel = viewConfig?.formSubmitLabel || (zh ? '提交' : 'Submit');
  const successMessage =
    viewConfig?.formSuccessMessage || (zh ? '已提交，记录已保存。' : 'Thank you! Your submission has been received.');

  // Fetch model field metadata
  useEffect(() => {
    if (!modelCode) {
      setLoading(false);
      return;
    }
    const slug = modelCode;
    setLoading(true);
    setError(null);
    fetchResult<any>(`/api/dynamic/${slug}/field-meta`)
      .then((result) => {
        if (!ResultHelper.isSuccess(result) || !Array.isArray(result.data)) {
          throw new Error(result.message || 'Unable to load form field metadata');
        }
        {
          let fieldDefs: FieldMeta[] = result.data.map((f: any) => ({
            code: f.code,
            columnName: f.columnName || f.code,
            displayName: f.displayName || f.uiSchema?.label || f.extension?.displayName || f.code,
            dataType: f.dataType || 'string',
            required: f.required || false,
            dictCode: f.dictCode,
            referenceModelCode: f.referenceModelCode || f.refTarget?.targetModel ||
              f.refTarget?.targetEntity || f.extension?.referenceModelCode,
            referenceDisplayField:
              f.referenceDisplayField || f.refTarget?.displayField || f.refTarget?.targetField ||
              f.extension?.refTarget?.displayField,
            component: f.extension?.renderComponent ||
              (['date', 'datetime', 'timestamp'].includes(f.dataType) ? 'SmartDatePicker' : undefined),
          }));

          // Filter to configured fields if specified
          if (formFields && formFields.length > 0) {
            const allowedSet = new Set(formFields);
            fieldDefs = fieldDefs.filter((f) => allowedSet.has(f.code));
            // Sort by formFields order
            fieldDefs.sort((a, b) => formFields.indexOf(a.code) - formFields.indexOf(b.code));
          }

          // Exclude system/auto fields
          const systemFields = new Set([
            'id',
            'pid',
            'tenant_id',
            'created_at',
            'updated_at',
            'created_by',
            'updated_by',
            'deleted_flag',
          ]);
          fieldDefs = fieldDefs.filter((f) => !systemFields.has(f.code));

          setFields(fieldDefs);
        }
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [modelCode, formFields]);

  const handleFieldChange = useCallback((fieldCode: string, value: any) => {
    setFormData((prev) => ({ ...prev, [fieldCode]: value }));
  }, []);

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setSubmitting(true);
      setError(null);

      try {
        // Find the CREATE command for this model
        const slug = modelCode;
        const result = await fetchResult<any>(`/api/dynamic/${slug}`, {
          method: 'post',
          params: formData,
        });

        if (ResultHelper.isSuccess(result)) {
          setSubmitted(true);
          const newId = result.data?.pid || result.data?.id;
          if (newId) onSubmitSuccess?.(String(newId));
        } else {
          setError(result.message || result.desc || (zh ? '提交失败' : 'Submission failed'));
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Submission failed');
      } finally {
        setSubmitting(false);
      }
    },
    [modelCode, formData, onSubmitSuccess, zh],
  );

  const handleReset = useCallback(() => {
    setFormData({});
    setSubmitted(false);
    setError(null);
  }, []);

  const expressionContext = useMemo(
    () => createExpressionContext({ form: formData, locale }),
    [formData, locale],
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center p-12">
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-blue-500 border-t-transparent" />
      </div>
    );
  }

  if (error && fields.length === 0) {
    return <ViewEmptyState variant="error" error={error} className={className} />;
  }

  if (fields.length === 0) {
    return (
      <ViewEmptyState
        variant="not-configured"
        title="表单视图未配置"
        description="当前模型没有可用于表单的字段。"
        onConfigure={onOpenViewConfig}
        className={className}
      />
    );
  }

  // Success state
  if (submitted) {
    return (
      <div className={`mx-auto max-w-lg p-8 ${className || ''}`} data-testid="form-view-success">
        <div className="rounded-lg border border-green-200 bg-green-50 p-6 text-center">
          <svg
            className="mx-auto mb-3 h-12 w-12 text-green-500"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
          <h3 className="mb-2 text-lg font-medium text-green-800">{successMessage}</h3>
          <button
            type="button"
            onClick={handleReset}
            className="mt-4 rounded-md bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700"
            data-testid="form-view-submit-another"
          >
            {zh ? '继续登记' : 'Submit Another'}
          </button>
        </div>
      </div>
    );
  }

  const multiple = fields.length > 4;
  return (
    <div
      className={`@container mx-auto w-full min-w-0 ${multiple ? 'max-w-5xl' : 'max-w-xl'} ${className || ''}`}
      data-testid="form-view"
    >
      <form onSubmit={handleSubmit} className="record-surface border border-border bg-panel">
        <header className="border-b border-border bg-subtle rounded-t-card-lg px-4 py-4 @lg:px-6">
          <h2 className="text-base font-semibold text-text-1" data-testid="form-view-title">
            {formTitle}
          </h2>
          {formDescription && <p className="mt-1 text-sm text-text-2">{formDescription}</p>}
        </header>
        <div className={`grid grid-cols-1 gap-x-6 gap-y-4 p-4 @lg:p-6 ${multiple ? '@2xl:grid-cols-2' : ''}`}>
          {fields.map((field) => {
            const wide = ['text', 'longtext', 'richtext', 'json'].includes(field.dataType) ||
              ['SmartTextArea', 'SmartRichText', 'SmartFileUpload'].includes(field.component || '');
            return (
              <div key={field.code} className={wide ? 'col-span-full min-w-0' : 'min-w-0'}>
                <ControlledFieldRenderer
                  field={fieldMetaToFieldConfig(field)}
                  value={formData[field.code]}
                  onChange={(v) => handleFieldChange(field.code, v)}
                  context={expressionContext}
                />
              </div>
            );
          })}
        </div>
        <footer className="flex flex-wrap items-center justify-end gap-3 border-t border-border px-4 py-3 @lg:px-6">
          {error && (
            <div role="alert" className="mr-auto text-sm text-red-600" data-testid="form-view-error">
              {error}
            </div>
          )}
          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-blue-600 px-5 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 @sm:w-auto"
            data-testid="form-view-submit"
          >
            {submitting ? (zh ? '提交中…' : 'Submitting...') : submitLabel}
          </button>
        </footer>
      </form>
    </div>
  );
};

export default FormView;

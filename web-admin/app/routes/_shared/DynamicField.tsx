import React from 'react';
import { dateDisplay } from '~/ui/smart/datetime/dateDisplay';
import { sanitizeHtml } from '~/framework/meta/utils/sanitizeHtml';
import { resolveDictionaryTone, StatusDot } from '~/framework/meta/runtime/renderers/statusTone';
import { MemberPicker } from '~/ui/smart/picker/MemberPicker';
import { ReadonlyFileReference } from '~/ui/smart/display/ReadonlyFileReference';
import { attachmentDownloadUrl } from '~/ui/smart/display/FileAttachmentField';
import { getLocalizedText, type FieldConfig } from './dynamic-route-utils';

function parseMemberPickerValue(value: unknown, multiple: boolean): string | string[] | undefined {
  if (value == null || value === '') return undefined;

  if (Array.isArray(value)) {
    const ids = value.map((item) => String(item ?? '').trim()).filter(Boolean);
    return multiple ? ids : ids[0];
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;

    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          const ids = parsed.map((item) => String(item ?? '').trim()).filter(Boolean);
          return multiple ? ids : ids[0];
        }
      } catch (error) {
        // Ignore malformed persisted payloads and fall back to raw string display.
 console.warn('[dynamic-route-utils] previously-silent catch', error);      }
    }

    return multiple ? [trimmed] : trimmed;
  }

  const normalized = String(value).trim();
  if (!normalized) return undefined;
  return multiple ? [normalized] : normalized;
}

function parseReadonlyValueList(value: unknown, multiple = false): string[] {
  const parsed = parseMemberPickerValue(value, multiple);
  if (Array.isArray(parsed)) return parsed;
  return parsed ? [parsed] : [];
}

function formatAddressValue(value: unknown): string {
  if (value == null || value === '') return '-';

  let address = value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return '-';
    if (trimmed.startsWith('{')) {
      try {
        address = JSON.parse(trimmed);
      } catch {
        return trimmed;
      }
    } else {
      return trimmed;
    }
  }

  if (address && typeof address === 'object' && !Array.isArray(address)) {
    const data = address as Record<string, unknown>;
    const parts = [data.province, data.city, data.district, data.street, data.detail, data.address]
      .map((part) => String(part ?? '').trim())
      .filter(Boolean);
    return parts.length > 0 ? parts.join(' ') : '-';
  }

  return String(address).trim() || '-';
}

function formatJsonValue(value: unknown): string | null {
  if (value == null || value === '') return null;

  let jsonValue = value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    try {
      jsonValue = JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }

  try {
    return JSON.stringify(jsonValue, null, 2);
  } catch {
    return String(value);
  }
}

function isJsonFieldCode(fieldCode: string): boolean {
  return /(^|_)json$/i.test(fieldCode.trim());
}

const readonlyTextClass = 'py-1 text-sm font-normal text-text';

interface DynamicFieldProps {
  field: FieldConfig;
  value: any;
  displayValue?: any;
  onChange: (value: any) => void;
  readOnly?: boolean;
  locale?: string;
  getDictItems?: (
    code: string,
  ) => Array<{ value: string; label: string; extension?: Record<string, any> }>;
}

function findDictItemByValue(
  items: Array<{ value: string; label: string; extension?: Record<string, any> }>,
  value: unknown,
): { value: string; label: string; extension?: Record<string, any> } | undefined {
  const exact = items.find((item) => String(item.value) === String(value));
  if (exact) return exact;
  const normalized = String(value ?? '')
    .trim()
    .toLowerCase();
  if (!normalized) return undefined;
  return items.find(
    (item) =>
      String(item.value ?? '')
        .trim()
        .toLowerCase() === normalized,
  );
}

function getReferenceModel(field: FieldConfig): string {
  const refTarget = {
    ...(field.props?.refTarget || {}),
    ...(field.refTarget || {}),
  };
  return String(
    refTarget.targetModel ||
      refTarget.modelCode ||
      field.referenceModelCode ||
      field.props?.referenceModelCode ||
      '',
  ).toLowerCase();
}

/**
 * Field code on the referenced record that should be shown as its display name.
 * Mirrors RuntimeFieldRenderer's `displayField || labelField || targetField` precedence
 * so authored DSL (`refTarget.displayField` / `refTarget.targetField`) renders consistently
 * in editable pickers and read-only detail views. Unlike the model code this is a column
 * name, so it must NOT be lowercased.
 */
function getReferenceDisplayField(field: FieldConfig): string | undefined {
  const refTarget = {
    ...(field.props?.refTarget || {}),
    ...(field.refTarget || {}),
  };
  const candidate = refTarget.displayField || refTarget.labelField || refTarget.targetField;
  return candidate ? String(candidate) : undefined;
}

const REFERENCE_DISPLAY_CANDIDATE_FIELDS = ['name', 'title', 'displayName', 'label', 'code'];

function pickReferenceLabel(
  record: Record<string, unknown>,
  displayField: string | undefined,
): string | undefined {
  if (displayField && record[displayField] != null && record[displayField] !== '') {
    return String(record[displayField]);
  }
  for (const key of REFERENCE_DISPLAY_CANDIDATE_FIELDS) {
    if (record[key] != null && record[key] !== '') {
      return String(record[key]);
    }
  }
  return undefined;
}

function normalizeReadonlyDisplayValue(value: unknown, multiple?: boolean): string | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  if (Array.isArray(value)) {
    const labels = value
      .map((item) => normalizeReadonlyDisplayValue(item, multiple))
      .filter((item): item is string => Boolean(item));
    return labels.length > 0 ? labels.join('、') : undefined;
  }
  if (typeof value === 'object') {
    const direct = value as Record<string, unknown>;
    const candidate =
      direct.label ?? direct.displayName ?? direct.name ?? direct.title ?? direct.value;
    return normalizeReadonlyDisplayValue(candidate, multiple);
  }
  if (multiple && typeof value === 'string' && value.includes(',')) {
    const labels = value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    return labels.length > 0 ? labels.join('、') : undefined;
  }
  const text = String(value).trim();
  return text || undefined;
}

type ReferenceLabelResult = { label: string } | { error: 'forbidden' | 'unavailable' | 'unnamed' };

async function resolveReferenceLabel(
  model: string,
  id: string,
  displayField: string | undefined,
): Promise<ReferenceLabelResult> {
  // Resolve within the mounted reader; never reuse data from another identity or display field.
  try {
    const response = await fetch(`/api/dynamic/${model}/${encodeURIComponent(id)}`);
    if (!response.ok) return { error: response.status === 403 ? 'forbidden' : 'unavailable' };
    const body = await response.json();
    if (String(body?.code) !== '0' || !body?.data) return { error: 'unavailable' };
    const label = pickReferenceLabel(body.data as Record<string, unknown>, displayField);
    return label ? { label } : { error: 'unnamed' };
  } catch {
    // A failed read stays visible and retryable; it must not expose the internal reference.
    return { error: 'unavailable' };
  }
}

const ReadonlyReferenceValue: React.FC<{
  value: unknown;
  model: string;
  displayField?: string;
  multiple?: boolean;
  locale: string;
}> = ({ value, model, displayField, multiple = false, locale }) => {
  const ids = React.useMemo(() => parseReadonlyValueList(value, multiple), [value, multiple]);
  const idsKey = JSON.stringify(ids);
  const requestKey = JSON.stringify([model, displayField, idsKey]);
  const [retry, setRetry] = React.useState(0);
  const [result, setResult] = React.useState<{ key: string; values: ReferenceLabelResult[] }>();

  React.useEffect(() => {
    let active = true;
    setResult(undefined);
    Promise.all(ids.map((id) => resolveReferenceLabel(model, id, displayField))).then((values) => {
      if (active) setResult({ key: requestKey, values });
    });
    return () => {
      active = false;
    };
  }, [ids, idsKey, model, displayField, requestKey, retry]);

  if (ids.length === 0) return <span className="py-1 text-sm text-gray-400">&mdash;</span>;
  if (!result || result.key !== requestKey) {
    return (
      <div
        className="py-1"
        aria-label={getLocalizedText({ 'zh-CN': '正在读取来源', en: 'Loading source' }, locale)}
        data-testid="reference-readonly-loading"
      >
        <div className="h-4 w-24 animate-pulse rounded bg-gray-200/80" />
      </div>
    );
  }

  const errors = result.values.filter(
    (item): item is { error: 'forbidden' | 'unavailable' | 'unnamed' } => 'error' in item,
  );
  const labels = result.values
    .filter((item): item is { label: string } => 'label' in item)
    .map((item) => item.label);
  const message = errors.some((item) => item.error === 'forbidden')
    ? {
        'zh-CN': '无权读取来源，请联系负责人确认访问权限。',
        en: 'Source access denied. Ask the owner to review your permissions.',
      }
    : errors.some((item) => item.error === 'unnamed')
      ? {
          'zh-CN': '来源缺少业务名称，请联系负责人补全。',
          en: 'Source has no business label. Ask the owner to complete it.',
        }
      : {
          'zh-CN': '来源暂时无法读取，请重试或联系负责人。',
          en: 'Source is unavailable. Retry or contact the owner.',
        };
  return (
    <div
      className="py-1 text-sm"
      data-testid={errors.length ? 'reference-readonly-error' : 'reference-readonly'}
    >
      {labels.length > 0 && <span className="text-gray-900">{labels.join('、')}</span>}
      {errors.length > 0 && (
        <div role="status" className="text-gray-600">
          <span>{getLocalizedText(message, locale)}</span>
          <button
            type="button"
            className="ml-2 text-blue-600 underline"
            onClick={() => setRetry((previous) => previous + 1)}
          >
            {getLocalizedText({ 'zh-CN': '重试', en: 'Retry' }, locale)}
          </button>
        </div>
      )}
    </div>
  );
};

const ReadonlyOrganizationValue: React.FC<{ value: unknown; multiple?: boolean }> = ({
  value,
  multiple = false,
}) => {
  const ids = React.useMemo(() => parseReadonlyValueList(value, multiple), [value, multiple]);
  const [labels, setLabels] = React.useState<string[]>([]);
  const [resolved, setResolved] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    if (ids.length === 0) {
      setLabels([]);
      setResolved(true);
      return () => {
        active = false;
      };
    }

    setResolved(false);
    Promise.all(
      ids.map(async (id) => {
        try {
          const resp = await fetch(`/api/dynamic/org_department/${encodeURIComponent(id)}`);
          if (!resp.ok) return id;
          const body = await resp.json();
          const record = body?.data ?? {};
          return String(
            record.org_dept_name ||
              record.name ||
              record.displayName ||
              record.org_dept_code ||
              record.code ||
              id,
          );
        } catch {
          return id;
        }
      }),
    ).then((nextLabels) => {
      if (!active) return;
      setLabels(nextLabels.filter(Boolean));
      setResolved(true);
    });

    return () => {
      active = false;
    };
  }, [ids.join('|')]);

  if (ids.length === 0 || (resolved && labels.length === 0)) {
    return <span className="py-1 text-sm text-gray-400">&mdash;</span>;
  }

  return <div className="py-1 text-sm text-gray-900">{resolved ? labels.join('、') : ''}</div>;
};

/**
 * DynamicField - Legacy field renderer for dynamic pages
 * Supports common field types with read-only mode
 */
export const DynamicField: React.FC<DynamicFieldProps> = ({
  field,
  value,
  displayValue,
  onChange,
  readOnly = false,
  locale = 'zh-CN',
  getDictItems,
}) => {
  const label =
    typeof field.label === 'string'
      ? field.label
      : getLocalizedText(field.label, locale) || field.field;

  const isRequired = field.validation?.some((v) => v.type === 'required');
  const componentType = field.component?.toLowerCase() || 'smartinput';
  const effectiveDictCode =
    field.dictCode ||
    (typeof field.props?.dictCode === 'string' && field.props.dictCode.trim()
      ? field.props.dictCode
      : undefined);

  // Common input classes
  const inputClasses = `w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500 ${
    readOnly ? 'bg-gray-50 cursor-not-allowed' : ''
  }`;

  const renderField = () => {
    // Read-only display
    if (readOnly) {
      const referenceModel = getReferenceModel(field);
      const isUserSelect =
        componentType === 'userselect' ||
        componentType === 'smartuserselect' ||
        (componentType === 'reference' && referenceModel === 'sys_user');
      const isOrganizationSelect =
        componentType === 'organizationselect' ||
        componentType === 'smartorganizationselect' ||
        (componentType === 'reference' && referenceModel === 'org_department');
      const isReferenceComponent =
        componentType === 'reference' ||
        componentType === 'referenceselect' ||
        componentType === 'smartreference' ||
        componentType === 'relationfield' ||
        componentType === 'relationselect';
      const resolvedDisplayValue = normalizeReadonlyDisplayValue(
        displayValue,
        Boolean(field.props?.multiple),
      );
      if (
        resolvedDisplayValue &&
        (isUserSelect || isOrganizationSelect || isReferenceComponent || referenceModel)
      ) {
        return <div className="py-1 text-sm text-gray-900">{resolvedDisplayValue}</div>;
      }

      if (componentType === 'memberpicker' || isUserSelect) {
        const memberValue = parseMemberPickerValue(value, Boolean(field.props?.multiple));
        return (
          <MemberPicker
            value={memberValue}
            multiple={Boolean(field.props?.multiple)}
            readOnly
            className="py-1"
          />
        );
      }

      if (isOrganizationSelect) {
        return (
          <ReadonlyOrganizationValue value={value} multiple={Boolean(field.props?.multiple)} />
        );
      }

      // Generic reference field — resolve the target record's display name instead of
      // leaking the raw ULID. sys_user / org_department are handled by their dedicated
      // renderers above; this covers every other refTarget.targetModel / referenceModelCode.
      if (
        (isReferenceComponent || (referenceModel && !effectiveDictCode)) &&
        referenceModel &&
        value != null &&
        value !== ''
      ) {
        return (
          <ReadonlyReferenceValue
            value={value}
            model={referenceModel}
            displayField={getReferenceDisplayField(field)}
            locale={locale}
            multiple={Boolean(field.props?.multiple)}
          />
        );
      }

      if (componentType === 'addressfield') {
        const formattedAddressValue = formatAddressValue(value);
        return (
          <div className="py-1 text-sm text-gray-900">
            {formattedAddressValue === '-' ? (
              <span className="text-gray-400">&mdash;</span>
            ) : (
              formattedAddressValue
            )}
          </div>
        );
      }

      if (['jsonviewer', 'json', 'jsonb'].includes(componentType) || isJsonFieldCode(field.field)) {
        const formattedJson = formatJsonValue(value);
        if (!formattedJson) {
          return <span className="py-1 text-sm text-gray-400">&mdash;</span>;
        }
        return (
          <pre
            data-testid={`readonly-json-${field.field}`}
            className="max-h-80 overflow-auto rounded-md border border-slate-200 bg-slate-50 p-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-slate-900"
          >
            {formattedJson}
          </pre>
        );
      }

      // 1. Dict field with color tag
      if (effectiveDictCode && getDictItems) {
        const items = getDictItems(effectiveDictCode);
        const values = parseReadonlyValueList(value, Boolean(field.props?.multiple));
        const labels = values
          .map((currentValue) => findDictItemByValue(items, currentValue)?.label)
          .filter((currentLabel): currentLabel is string => Boolean(currentLabel));
        if (labels.length > 1 || (labels.length === 1 && values.length > 1)) {
          return <div className={readonlyTextClass}>{labels.join('、')}</div>;
        }
        const item = findDictItemByValue(items, value);
        if (item) {
          // §3 / §1.3: dict-coded status renders as 色点 + 文字, not a filled pill.
          return (
            <div className={readonlyTextClass}>
              <StatusDot
                tone={resolveDictionaryTone(effectiveDictCode, item.value, item.extension?.color)}
                label={item.label}
              />
            </div>
          );
        }
      }

      // 2. Boolean as visual toggle
      if (['smartswitch', 'switch', 'smartcheckbox', 'checkbox'].includes(componentType)) {
        return (
          <div
            className={`relative inline-flex h-6 w-11 items-center rounded-full ${value ? 'bg-blue-600' : 'bg-gray-200'}`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${value ? 'translate-x-6' : 'translate-x-1'}`}
            />
          </div>
        );
      }

      // 3. Progress bar
      if (['progress', 'progressfield'].includes(componentType)) {
        const pct = Number(value) || 0;
        return (
          <div className="flex items-center gap-2">
            <div className="h-2 flex-1 rounded-full bg-gray-200">
              <div
                className="h-2 rounded-full bg-blue-600"
                style={{ width: `${Math.min(pct, 100)}%` }}
              />
            </div>
            <span className="text-sm text-gray-600">{pct}%</span>
          </div>
        );
      }

      // 4. Rating stars
      if (['rating', 'ratingfield'].includes(componentType)) {
        const stars = Number(value) || 0;
        return (
          <div className="flex gap-0.5">
            {[1, 2, 3, 4, 5].map((i) => (
              <svg
                key={i}
                className={`h-5 w-5 ${i <= stars ? 'text-yellow-400' : 'text-gray-300'}`}
                fill="currentColor"
                viewBox="0 0 20 20"
              >
                <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
              </svg>
            ))}
          </div>
        );
      }

      // 5. Color picker - show color swatch
      if (['colorpicker', 'color_picker', 'color'].includes(componentType) && value) {
        return (
          <div className="flex items-center gap-2 py-1">
            <div
              className="h-6 w-6 rounded border border-gray-300"
              style={{ backgroundColor: String(value) }}
            />
            <span className="text-sm text-gray-700">{String(value)}</span>
          </div>
        );
      }

      // 6. Rich text - render HTML content
      if (['richtext', 'richtexteditor', 'rich_text'].includes(componentType) && value) {
        return (
          <div
            className="prose prose-sm max-w-none rounded-md border border-gray-200 bg-gray-50 p-3 text-gray-900"
            data-rendered-field={field.field}
            dangerouslySetInnerHTML={{ __html: sanitizeHtml(String(value)) }}
          />
        );
      }

      // 7. File attachment - render download links
      if (['fileattachment', 'file_attachment', 'attachment'].includes(componentType)) {
        if (typeof value === 'string' && value.trim() && !value.trim().startsWith('[')) {
          return <ReadonlyFileReference fileId={value} locale={locale} />;
        }
        let files: Array<{ name: string; url: string; size?: number }> = [];
        try {
          files = typeof value === 'string' ? JSON.parse(value) : Array.isArray(value) ? value : [];
        } catch (error) {
          /* ignore parse errors */
 console.warn('[dynamic-route-utils] previously-silent catch', error);        }
        if (files.length === 0) {
          return <span className="py-1 text-sm text-gray-400">&mdash;</span>;
        }
        return (
          <div className="space-y-1 py-1">
            {files.map((f, i) => (
              <a
                key={i}
                href={typeof f.url === 'string' ? attachmentDownloadUrl(f.url) || undefined : undefined}
                aria-disabled={typeof f.url !== 'string' || !attachmentDownloadUrl(f.url)}
                download={f.name}
                target="_self"
                rel="noopener noreferrer"
                className="flex items-center gap-2 text-sm text-blue-600 hover:underline"
              >
                <svg
                  className="h-4 w-4 flex-shrink-0"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13"
                  />
                </svg>
                {f.name}
                {f.size
                  ? ` (${f.size < 1024 ? f.size + ' B' : f.size < 1048576 ? (f.size / 1024).toFixed(1) + ' KB' : (f.size / 1048576).toFixed(1) + ' MB'})`
                  : ''}
              </a>
            ))}
          </div>
        );
      }

      // 8. Date/time formatting, options lookup, null handling
      let formattedDisplayValue = value;
      const options = field.props?.options || [];

      if (
        ['money', 'smartmoneyinput', 'number', 'smartnumber', 'smartnumberinput'].includes(
          componentType,
        ) &&
        value !== null &&
        value !== undefined &&
        value !== '' &&
        Number.isFinite(Number(value))
      ) {
        formattedDisplayValue = new Intl.NumberFormat(locale, {
          maximumFractionDigits: Number(field.props?.precision ?? 8),
        }).format(Number(value));
      } else if (['smartdate', 'date'].includes(componentType) && value) {
        // A calendar date has no time zone. Parsing ISO midnight shifts it a day west of UTC.
        formattedDisplayValue = dateDisplay(String(value), field.props?.format ?? 'yyyy-MM-dd')
          || new Date(value).toLocaleDateString(locale);
      } else if (['smartdatetime', 'datetime'].includes(componentType) && value) {
        formattedDisplayValue = new Date(value).toLocaleString(locale);
      } else if (options.length > 0) {
        const matchedOption = options.find((opt: any) => String(opt?.value) === String(value));
        if (matchedOption) {
          formattedDisplayValue =
            typeof matchedOption.label === 'string'
              ? matchedOption.label
              : getLocalizedText(matchedOption.label, locale) || matchedOption.value;
        }
      } else if (value === null || value === undefined) {
        formattedDisplayValue = '-';
      }

      // 9. URL detection - render as clickable link
      if (
        formattedDisplayValue &&
        typeof formattedDisplayValue === 'string' &&
        /^https?:\/\/.+/i.test(formattedDisplayValue)
      ) {
        return (
          <div className="py-1 text-sm">
            <a
              href={formattedDisplayValue}
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-600 hover:text-blue-800 hover:underline"
            >
              {formattedDisplayValue}
            </a>
          </div>
        );
      }

      // 10. Email detection - render as mailto link
      if (
        formattedDisplayValue &&
        typeof formattedDisplayValue === 'string' &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formattedDisplayValue)
      ) {
        return (
          <div className="py-1 text-sm">
            <a
              href={`mailto:${formattedDisplayValue}`}
              className="text-blue-600 hover:text-blue-800 hover:underline"
            >
              {formattedDisplayValue}
            </a>
          </div>
        );
      }

      // 11. Object / jsonb values would stringify to "[object Object]" — render
      // formatted JSON instead (e.g. cr_cd_metadata spec_table on detail pages).
      // Unwraps the { type:'jsonb', value:'<json string>' } envelope some APIs return.
      if (formattedDisplayValue != null && typeof formattedDisplayValue === 'object') {
        const envelope =
          !Array.isArray(formattedDisplayValue) &&
          typeof (formattedDisplayValue as { value?: unknown }).value === 'string' &&
          ['json', 'jsonb'].includes(
            String((formattedDisplayValue as { type?: unknown }).type ?? '').toLowerCase(),
          )
            ? ((formattedDisplayValue as { value: string }).value as string)
            : null;
        let pretty: string;
        try {
          pretty = JSON.stringify(
            envelope != null ? JSON.parse(envelope) : formattedDisplayValue,
            null,
            2,
          );
        } catch {
          pretty = envelope != null ? envelope : String(formattedDisplayValue);
        }
        return (
          <pre className="max-h-80 overflow-auto rounded-md border border-gray-200 bg-gray-50 p-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-gray-900">
            {pretty}
          </pre>
        );
      }

      return (
        <div className={readonlyTextClass}>
          {formattedDisplayValue === '-' ? (
            <span className="text-text-3">&mdash;</span>
          ) : (
            String(formattedDisplayValue)
          )}
        </div>
      );
    }

    // Editable fields
    switch (componentType) {
      case 'smarttextarea':
      case 'textarea':
        return (
          <textarea
            value={value || ''}
            onChange={(e) => onChange(e.target.value)}
            rows={field.props?.rows || 3}
            className={inputClasses}
            placeholder={field.props?.placeholder}
          />
        );

      case 'smartnumber':
      case 'number':
        return (
          <input
            type="number"
            value={value ?? ''}
            onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}
            className={inputClasses}
            min={field.props?.min}
            max={field.props?.max}
            step={field.props?.step}
            placeholder={field.props?.placeholder}
          />
        );

      case 'smartdate':
      case 'date':
        return (
          <input
            type="date"
            value={value ? value.substring(0, 10) : ''}
            onChange={(e) => onChange(e.target.value)}
            className={inputClasses}
          />
        );

      case 'smartdatetime':
      case 'datetime':
        return (
          <input
            type="datetime-local"
            value={value ? value.substring(0, 16) : ''}
            onChange={(e) => onChange(e.target.value)}
            className={inputClasses}
          />
        );

      case 'smartcheckbox':
      case 'checkbox':
        return (
          <input
            type="checkbox"
            checked={!!value}
            onChange={(e) => onChange(e.target.checked)}
            className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          />
        );

      case 'smartswitch':
      case 'switch':
        return (
          <button
            type="button"
            onClick={() => onChange(!value)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
              value ? 'bg-blue-600' : 'bg-gray-200'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                value ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        );

      case 'smartselect':
      case 'select':
        const options = field.props?.options || [];
        return (
          <select
            value={value || ''}
            onChange={(e) => onChange(e.target.value)}
            className={inputClasses}
          >
            <option value="">{field.props?.placeholder || 'Please select'}</option>
            {options.map((opt: any) => (
              <option key={opt.value} value={opt.value}>
                {typeof opt.label === 'string' ? opt.label : getLocalizedText(opt.label, locale)}
              </option>
            ))}
          </select>
        );

      case 'smartinput':
      case 'text':
      default:
        return (
          <input
            type="text"
            value={value || ''}
            onChange={(e) => onChange(e.target.value)}
            className={inputClasses}
            placeholder={field.props?.placeholder}
            maxLength={field.props?.maxLength}
          />
        );
    }
  };

  return (
    <div className={readOnly ? "min-w-0" : "mb-4"}>
      <label className="text-text-2 mb-1 block text-xs font-medium">
        {label}
        {isRequired && <span className="ml-1 text-red-500">*</span>}
      </label>
      {renderField()}
    </div>
  );
};

import { FieldConfigEditor } from './FieldConfigEditor';
import { amountColumns } from '../utils/amountColumns';
import { hasRequiredRule } from '../utils/fieldRequirement';
import { glyphs, StudioContext } from '../workbench/FormStudio';
import { Braces, Search, SlidersHorizontal } from 'lucide-react';
import { ReportBindings } from './ReportBindings';
import React, { useEffect, useState } from 'react';
import { useI18n } from '~/contexts/I18nContext';
import { get } from '~/shared/services/http-client';
import { DESIGNER_I18N, resolveDesignerText, PropertyFieldRenderer } from '~/shared/designer';
import { getBlockLabel } from '../utils/blockLabel';
import { getByPath } from '../utils/dotPath';
import type { DslBlockV3, ModelFieldDefinition } from '../types';
import { appliesToForm, formJsonKeys, formJsonProjection, mergeFormJson } from './formProperties';
import { getInspectorFields } from './schemas';

/** A selectable model option for `type: 'model'` inspector fields. */
interface ModelOption {
  /** The modelCode persisted into the block (e.g. dataSource.model). */
  value: string;
  /** Human-readable label shown in the dropdown. */
  label: string;
}

interface MetaModelRecord {
  code?: string;
  displayName?: string;
}

interface MetaModelPage {
  records?: MetaModelRecord[];
}

/**
 * Load the published meta-model list once so every `type: 'model'` inspector
 * field can render a real dropdown (modelCode value, displayName label) instead
 * of a free-text box. The list is fetched a single time per inspector mount and
 * shared across all model fields. On failure the dropdown degrades to the
 * manual-entry fallback (the current value is always preserved), so a missing
 * MODEL_READ permission or an offline backend never blocks authoring.
 *
 * GET /api/meta/models returns a MyBatis-Plus page: `data.records[]` (NOT
 * `data.data[]`). Verified against the live OSS backend (2026-06-17).
 */
function useModelOptions(): { options: ModelOption[]; loaded: boolean } {
  const [options, setOptions] = useState<ModelOption[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void get<MetaModelPage>('/api/meta/models', {
      page: 1,
      size: 500,
      currentOnly: 'true',
      status: 'published',
    })
      .then((result) => {
        if (cancelled) return;
        const records = result?.data?.records ?? [];
        const mapped = records
          .filter((record): record is Required<Pick<MetaModelRecord, 'code'>> & MetaModelRecord =>
            Boolean(record.code),
          )
          .map((record) => ({
            value: record.code as string,
            label: record.displayName
              ? `${record.displayName} (${record.code})`
              : (record.code as string),
          }));
        setOptions(mapped);
        setLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { options, loaded };
}

// D2 — rich property controls. The inspector turns a free-text box into a real
// dropdown for fields that bind a registry code: dict / named-query / command /
// permission. Each source is a global list endpoint; the response is unwrapped
// robustly (array | data.records | data.list | data.content) and mapped to
// { value: code, label: name|displayName|description }. Same philosophy as the
// model selector: any fetch failure / missing read permission degrades to the
// manual-entry fallback, so it NEVER blocks authoring. Endpoints verified against
// the OSS controllers (CommandController /api/meta/commands listAll,
// DictController /api/meta/dict, named-queries, /api/permissions) 2026-06-18.
const REMOTE_SOURCES: Record<string, { url: string; params: Record<string, string | number> }> = {
  'dict-select': { url: '/api/meta/dict', params: { page: 1, size: 500 } },
  namedQuery: { url: '/api/meta/named-queries', params: { status: 'published', pageSize: 200 } },
  'command-select': { url: '/api/meta/commands', params: {} },
  // The permission registry is exposed as a tree (module → resource → action);
  // unwrapRemoteRecords flattens the `children` so every code is selectable.
  'permission-select': { url: '/api/permissions/tree', params: {} },
};

/** Remote-select control types that resolve their options from REMOTE_SOURCES. */
const REMOTE_SELECT_TYPES = new Set(Object.keys(REMOTE_SOURCES));

interface RemoteRecord {
  code?: string;
  permissionCode?: string;
  queryCode?: string;
  name?: string;
  displayName?: string;
  description?: string;
  children?: RemoteRecord[];
}

function unwrapRemoteRecords(data: unknown): RemoteRecord[] {
  let list: RemoteRecord[] = [];
  if (Array.isArray(data)) {
    list = data as RemoteRecord[];
  } else if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    const inner = obj.records ?? obj.list ?? obj.content ?? obj.data;
    if (Array.isArray(inner)) list = inner as RemoteRecord[];
  }
  // Flatten any nested `children` (e.g. the permission tree) so every leaf code
  // surfaces; flat lists (no children) pass through unchanged.
  const flat: RemoteRecord[] = [];
  const walk = (records: RemoteRecord[]): void => {
    for (const record of records) {
      flat.push(record);
      if (Array.isArray(record.children)) walk(record.children);
    }
  };
  walk(list);
  return flat;
}

function mapRemoteOption(record: RemoteRecord): ModelOption | null {
  const value = record.code ?? record.permissionCode ?? record.queryCode;
  if (!value) return null;
  const name = record.displayName ?? record.name ?? record.description;
  return { value, label: name ? `${name} (${value})` : value };
}

/**
 * Fetch each needed remote-select source once and return a map keyed by the
 * control type. Only the sources actually present on the current block's fields
 * are fetched (no wasted calls when no remote field is shown).
 */
function useRemoteOptions(neededTypes: string[]): Record<string, ModelOption[]> {
  const [map, setMap] = useState<Record<string, ModelOption[]>>({});
  const key = Array.from(new Set(neededTypes)).sort().join(',');

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    for (const type of key.split(',')) {
      const source = REMOTE_SOURCES[type];
      if (!source) continue;
      void get<unknown>(source.url, source.params)
        .then((result) => {
          if (cancelled) return;
          const options = unwrapRemoteRecords((result as { data?: unknown })?.data)
            .map(mapRemoteOption)
            .filter((option): option is ModelOption => option !== null);
          setMap((prev) => ({ ...prev, [type]: options }));
        })
        .catch(() => {
          // Graceful: leave this source unset → the field renders its manual
          // fallback (the current value is always preserved).
        });
    }
    return () => {
      cancelled = true;
    };
  }, [key]);

  return map;
}

interface SchemaInspectorProps {
  formPage?: boolean;
  actions?: React.ReactNode;
  block: DslBlockV3 | null;
  modelFields?: ModelFieldDefinition[];
  editablePropertyPaths?: string[];
  onChange: (path: string, value: unknown) => void;
}

const INSPECTOR_LABELS: Record<string, Record<string, string>> = DESIGNER_I18N.unified
  .inspectorLabels;

/** Resolve an inspector field/option label, falling back to its English source. */
function resolveInspectorLabel(label: string, locale: string): string {
  const entry = INSPECTOR_LABELS[label];
  return entry ? resolveDesignerText(entry, locale) : label;
}

function propertyGroup(key: string) {
  if (key.startsWith('layout.') || key.startsWith('extension.formPresentation.'))
    return 'propertyLayout';
  if (
    [
      'props.aiLocked',
      'props.permissionCode',
      'props.visibleWhen',
      'props.disabledWhen',
      'props.validationRules',
    ].includes(key)
  )
    return 'propertyRules';
  if (
    [
      'title',
      'field',
      'props.label',
      'props.component',
      'props.required',
      'props.readOnly',
      'props.placeholder',
      'props.helpText',
      'props.description',
      'props.collapsible',
      'props.defaultCollapsed',
    ].includes(key)
  )
    return 'propertyDisplay';
  return 'propertyData';
}

export function SchemaInspector({
  formPage,
  actions,
  block,
  modelFields = [],
  editablePropertyPaths,
  onChange,
}: SchemaInspectorProps) {
  const { locale, t } = useI18n();
  const fields = getInspectorFields(block).filter(field =>
    formPage && block ? appliesToForm(block, field.key) : field.key !== 'props.lineAmount',
  ).filter(
    (field) =>
      editablePropertyPaths === undefined ||
      editablePropertyPaths.some((pointer) => propertyPathAllowed(field.key, pointer)),
  );
  const paths = formPage ? fields.map(field => field.key) : undefined;
  const advancedFields = ADVANCED_JSON_FIELDS.filter(field =>
    !paths || formJsonKeys(paths, field.key).length > 0,
  ).filter(
    (field) =>
      editablePropertyPaths === undefined || editablePropertyPaths.includes(`/${field.key}`),
  );
  const { options: modelOptions } = useModelOptions();
  // D2 — fetch only the remote-select sources this block's fields actually need.
  const remoteOptions = useRemoteOptions(
    fields.filter((field) => REMOTE_SELECT_TYPES.has(field.type)).map((field) => field.type),
  );
  const studio = React.useContext(StudioContext);
  const [category, setCategory] = useState<'content' | 'style' | 'rules'>('content');
  const [activeTab, setActiveTab] = useState<'basic' | 'advanced'>('basic');

  const [query, setQuery] = useState('');
  useEffect(() => {
    setQuery('');
    setCategory('content');
    setActiveTab('basic');
  }, [block?.id]);

  const scroller=React.useRef<HTMLDivElement>(null);
  useEffect(()=>{if(scroller.current)scroller.current.scrollTop=0},[category,activeTab,query]);

  if (!block) {
    return (
      <div className="p-4 text-sm text-slate-500" data-testid="inspector-empty">
        {resolveDesignerText(DESIGNER_I18N.unified.selectBlockHint, locale)}
      </div>
    );
  }

  const copy = DESIGNER_I18N.unified;
  const grouped = Boolean(studio) || ['field', 'form', 'form-section'].includes(block.blockType);
  const groups = grouped
    ? (['propertyDisplay', 'propertyData', 'propertyLayout', 'propertyRules'] as const)
    : ([null] as const);
  const needle = fields.length > 5 ? query.trim().toLowerCase() : '';
  const matches = (field: (typeof fields)[number]) =>
    [field.key, String(field.label), resolveInspectorLabel(String(field.label), locale)].some(
      (text) => text.toLowerCase().includes(needle),
    );
  const zh = locale.startsWith('zh');
  const Glyph = glyphs[String(block.props?.component)] ?? SlidersHorizontal;
  const categories = [
    ['content', zh ? '内容' : 'Content', ['propertyDisplay','propertyData']],
    ['style', zh ? '样式' : 'Style', ['propertyLayout']],
    ['rules', zh ? '规则' : 'Rules', ['propertyRules']],
  ] as const;
  const available = categories.filter(([, , sections]) => fields.some(field =>
    sections.some(section => section === propertyGroup(field.key))));
  const chosen = available.find(([id]) => id === category) ?? available[0];
  const heading = getBlockLabel(block, locale, t, modelFields);
  const component = fields.find((field) => field.key === 'props.component')
    ?.options?.find((option) => option.value === block.props?.component);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-slate-200 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          {studio && <span className="studio-inspector-icon"><Glyph size={19}/></span>}
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold text-slate-900" title={heading}>
              {heading}
            </div>
            <div
              className="mt-0.5 truncate font-mono text-xs text-slate-500"
              title={block.id}
            >
              {component && (
                <span className="mr-2 rounded bg-blue-50 px-1.5 py-0.5 font-sans text-blue-700">
                  {resolveInspectorLabel(String(component.label), locale)}
                </span>
              )}
              <span className={studio ? 'sr-only' : undefined} data-testid="inspector-selected-id">{block.id}</span>
            </div>
          </div>
          {actions}
          {studio && advancedFields.length > 0 && <button type="button" data-testid="inspector-tab-advanced"
            className="studio-json" title={resolveDesignerText(copy.advancedJson,locale)}
            aria-label={resolveDesignerText(copy.advancedJson,locale)} aria-pressed={activeTab==='advanced'}
            onClick={()=>setActiveTab(activeTab==='basic'?'advanced':'basic')}><Braces size={17}/></button>}
        </div>
        {studio ? <div className="studio-categories">
          {available.map(([id, label]) => <button key={id} type="button"
            data-testid={'inspector-tab-'+(id==='content'?'basic':id)}
            aria-pressed={activeTab==='basic' && chosen?.[0]===id}
            onClick={()=>{setActiveTab('basic');setCategory(id);setQuery('')}}>{label}</button>)}
          {activeTab==='advanced' && <strong>JSON</strong>}
        </div> : <div className="mt-3 grid grid-cols-2 rounded-lg bg-slate-100 p-1 text-xs">
          <button
            type="button"
            data-testid="inspector-tab-basic"
            aria-pressed={activeTab === 'basic'}
            onClick={() => setActiveTab('basic')}
            className={`rounded-md px-3 py-1.5 ${
              activeTab === 'basic'
                ? 'bg-white font-semibold text-blue-700 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {resolveDesignerText(DESIGNER_I18N.unified.basic, locale)}
          </button>
          <button
            type="button"
            data-testid="inspector-tab-advanced"
            aria-pressed={activeTab === 'advanced'}
            onClick={() => setActiveTab('advanced')}
            disabled={advancedFields.length === 0}
            className={`rounded-md px-3 py-1.5 ${
              activeTab === 'advanced'
                ? 'bg-white font-semibold text-blue-700 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            } disabled:cursor-not-allowed disabled:text-slate-300`}
          >
            {resolveDesignerText(DESIGNER_I18N.unified.advancedJson, locale)}
          </button>
        </div>}

        {activeTab === 'basic' && fields.length > 5 && (
          <label className="mt-3 flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-2.5 focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-100">
            <Search className="size-4 text-slate-500" aria-hidden="true" />
            <input
              type="search"
              aria-label={resolveDesignerText(copy.propertySearch, locale)}
              placeholder={resolveDesignerText(copy.propertySearch, locale)}
              className="min-w-0 flex-1 bg-transparent py-1.5 text-sm outline-none"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        )}
      </div>
      <div key={block.id} className="flex min-h-0 flex-1 flex-col">
        <div ref={scroller} hidden={activeTab !== 'basic'} className="overflow-auto overscroll-contain">
          {needle && !fields.some(matches) && (
            <div role="status" className="p-5 text-center text-sm text-slate-500">
              {resolveDesignerText(copy.propertyEmpty, locale)}
              <button
                type="button"
                className="mx-auto mt-2 block text-blue-700"
                onClick={() => setQuery('')}
              >
                {resolveDesignerText(copy.propertyReset, locale)}
              </button>
            </div>
          )}
          {(!studio || chosen?.[0]==='content') && block.blockType === 'report-embed' &&
          (!editablePropertyPaths ||
            editablePropertyPaths.some((path) => propertyPathAllowed('props', path))) ? (
            <ReportBindings
              key={block.id}
              locale={locale}
              modelFields={modelFields}
              config={block.props}
              apply={(props) => onChange('props', props)}
            />
          ) : fields.length === 0 ? (
            <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-500">
              {resolveDesignerText(copy.propertyUnavailable, locale)}
            </div>
          ) : null}
          {groups.map((group) => {
            const members = fields.filter((field) => !group || propertyGroup(field.key) === group);
            return (
              <section
                key={group ?? 'all'}
                data-group={group}
                hidden={!members.some(matches) || Boolean(studio && !needle && !chosen?.[2].some(section => section === group))}
                className="space-y-3 border-b border-slate-200 p-4"
              >
                {group && (
                  <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <span className="h-3 w-1 rounded-full bg-blue-500" />
                    {resolveDesignerText(
                      group === 'propertyDisplay' && block.blockType !== 'field' ? copy.propertyInfo : copy[group],
                      locale,
                    )}
                  </h3>
                )}
                {members.map((field) => (
                  <div key={field.key} data-setting={field.key} hidden={!matches(field)}>
                    {field.editor ? (
                      <PropertyFieldRenderer
                        key={field.key}
                        schema={field}
                        adapter={{
                          value:
                            getByPath(block as unknown as Record<string, unknown>, field.key) ??
                            field.defaultValue,
                          setValue: (value) => onChange(field.key, value),
                          context: { block, modelFields },
                        }}
                      />
                    ) : (
                      <InspectorField
                        formPage={formPage}
                        key={field.key}
                        block={block}
                        path={field.key}
                        label={resolveInspectorLabel(String(field.label), locale)}
                        type={field.type}
                        defaultValue={field.defaultValue}
                        options={field.options?.map((option) => ({
                          label: resolveInspectorLabel(String(option.label), locale),
                          value: option.value,
                        }))}
                        modelFields={modelFields}
                        modelOptions={modelOptions}
                        remoteOptions={remoteOptions[field.type] ?? []}
                        validation={{
                          required: field.required,
                          min: field.min,
                          max: formPage && field.key === 'layout.span' ? 12 : field.max,
                          pattern: field.pattern,
                        }}
                        locale={locale}
                        onChange={onChange}
                      />
                    )}
                  </div>
                ))}
              </section>
            );
          })}
        </div>
        <div hidden={activeTab !== 'advanced'} className="overflow-auto overscroll-contain p-4">
          <AdvancedJsonInspector
            block={block}
            key={formPage ? JSON.stringify([block.id, block.props?.component, block.props?.pickerDataSource,
              block.props?.dictCode, block.dataSource?.type, block.actionType]) : block.id}
            paths={paths}
            fields={advancedFields}
            locale={locale}
            onChange={onChange}
          />
        </div>
      </div>
    </div>
  );
}

const ADVANCED_JSON_FIELDS: Array<{
  key: 'props' | 'layout' | 'dataSource' | 'extension';
  label: Record<string, string>;
}> = [
  { key: 'props', label: DESIGNER_I18N.unified.jsonProps },
  { key: 'layout', label: DESIGNER_I18N.unified.jsonLayout },
  { key: 'dataSource', label: DESIGNER_I18N.unified.jsonDataSource },
  { key: 'extension', label: DESIGNER_I18N.unified.jsonExtension },
];

function AdvancedJsonInspector({
  paths,
  block,
  fields,
  locale,
  onChange,
}: {
  block: DslBlockV3;
  paths?: string[];
  fields: typeof ADVANCED_JSON_FIELDS;
  locale: string;
  onChange: (path: string, value: unknown) => void;
}) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  const draftValue = (key: (typeof fields)[number]['key']) =>
    drafts[key] ?? stringifyJsonField(paths ? formJsonProjection(paths, key, block[key]) : block[key]);
  const applyDraft = (key: (typeof fields)[number]['key']) => {
    const rawValue = draftValue(key).trim();
    const finish = (value?: Record<string, unknown>) => {
      if (paths) {
        const result = mergeFormJson(paths, key, block[key], value);
        const { unsupported } = result;
        if (unsupported.length) {
          const label = locale.startsWith('zh') ? '当前组件不支持的属性' : 'Unsupported properties';
          setErrors(current => ({ ...current, [key]: label + ' · ' + unsupported.join(', ') }));
          return;
        }
        value = result.value;
      }
      setDrafts((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      setErrors((current) => ({ ...current, [key]: '' }));
      onChange(key, value);
    };
    if (!rawValue) {
      finish(undefined);
      return;
    }

    try {
      const parsed = JSON.parse(rawValue);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setErrors((current) => ({
          ...current,
          [key]: resolveDesignerText(DESIGNER_I18N.unified.objectRequired, locale),
        }));
        return;
      }
      finish(parsed);
    } catch {
      setErrors((current) => ({
        ...current,
        [key]: resolveDesignerText(DESIGNER_I18N.unified.invalidJson, locale),
      }));
    }
  };

  return (
    <div className="space-y-4">
      {fields.map((field) => (
        <div key={field.key} className="rounded-md border border-slate-200 bg-white p-3">
          <div className="mb-2 flex items-center justify-between gap-3">
            <label
              htmlFor={`inspector-json-${field.key}`}
              className="text-xs font-medium text-slate-600"
            >
              {resolveDesignerText(field.label, locale)}
            </label>
            <button
              type="button"
              data-testid={`inspector-json-apply-${field.key}`}
              onClick={() => applyDraft(field.key)}
              className="rounded-md border border-slate-200 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              {resolveDesignerText(DESIGNER_I18N.unified.apply, locale)}
            </button>
          </div>
          {paths && (
            <p className="mb-2 break-words text-xs leading-5 text-slate-500" data-testid={`inspector-json-keys-${field.key}`}>
              {formJsonKeys(paths, field.key).join(' · ')}
            </p>
          )}
          <textarea
            id={`inspector-json-${field.key}`}
            data-testid={`inspector-json-${field.key}`}
            aria-invalid={Boolean(errors[field.key])}
            value={draftValue(field.key)}
            onChange={(event) => {
              const nextValue = event.target.value;
              setDrafts((current) => ({ ...current, [field.key]: nextValue }));
              setErrors((current) => ({ ...current, [field.key]: '' }));
            }}
            spellCheck={false}
            className="h-28 w-full resize-y rounded-md border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
          />
          {errors[field.key] ? (
            <div
              className="mt-2 text-xs font-medium text-red-600"
              data-testid={`inspector-json-error-${field.key}`}
            >
              {errors[field.key]}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function propertyPathAllowed(dotPath: string, capabilityPointer: string): boolean {
  const pointer = `/${dotPath.split('.').map(escapePointerSegment).join('/')}`;
  return pointer === capabilityPointer || pointer.startsWith(`${capabilityPointer}/`);
}

function escapePointerSegment(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

function stringifyJsonField(value: unknown): string {
  if (value === undefined || value === null) return '';
  return JSON.stringify(value, null, 2);
}

/**
 * D4 — compute the inline validation message for a text/number inspector field.
 * Returns '' when valid. Optional + empty is valid; required + empty fails. A
 * malformed `pattern` in the schema is ignored (never blocks authoring).
 */
function validateInspectorValue(
  value: unknown,
  type: string,
  validation: { required?: boolean; min?: number; max?: number; pattern?: string } | undefined,
  locale: string,
): string {
  if (!validation) return '';
  const isEmpty = value === undefined || value === null || value === '';
  if (validation.required && isEmpty) {
    return resolveDesignerText(DESIGNER_I18N.unified.validationRequired, locale);
  }
  if (isEmpty) return '';
  if (type === 'number') {
    const num = typeof value === 'number' ? value : Number(value);
    if (Number.isNaN(num)) {
      return resolveDesignerText(DESIGNER_I18N.unified.validationNotNumber, locale);
    }
    if (validation.min !== undefined && num < validation.min) {
      return resolveDesignerText(DESIGNER_I18N.unified.validationMin, locale).replace(
        '{min}',
        String(validation.min),
      );
    }
    if (validation.max !== undefined && num > validation.max) {
      return resolveDesignerText(DESIGNER_I18N.unified.validationMax, locale).replace(
        '{max}',
        String(validation.max),
      );
    }
  }
  if (validation.pattern && typeof value === 'string') {
    try {
      if (!new RegExp(validation.pattern).test(value)) {
        return resolveDesignerText(DESIGNER_I18N.unified.validationPattern, locale);
      }
    } catch (error) {
      // Invalid regex in the schema — ignore rather than block the author.
      console.warn('[SchemaInspector] previously-silent catch', error);
    }
  }
  return '';
}

function InspectorField({
  formPage,
  block,
  path,
  label,
  type,
  defaultValue,
  options,
  modelFields,
  modelOptions,
  remoteOptions,
  validation,
  locale,
  onChange,
}: {
  formPage?: boolean;
  block: DslBlockV3;
  path: string;
  label: string;
  type: string;
  defaultValue?: unknown;
  options?: { label: string; value: string }[];
  modelFields: ModelFieldDefinition[];
  modelOptions: ModelOption[];
  remoteOptions: ModelOption[];
  validation?: { required?: boolean; min?: number; max?: number; pattern?: string };
  locale: string;
  onChange: (path: string, value: unknown) => void;
}) {
  const controlId = React.useId();
  const value =
    block.blockType === 'form-section' &&
    path === 'layout.columns' &&
    typeof block.props?.columns === 'number'
      ? block.props.columns
      : getByPath(block as unknown as Record<string, unknown>, path);
  const id = `inspector-field-${path}`;
  // D4 — inline field validation (required / number bounds / regex format). Only
  // text + number fields are validated; structural types (json/boolean/select/
  // model/remote-select) carry their own affordances.
  const validationError =
    type === 'number' || type === 'text' || type === 'textarea' || type === 'localizedText'
      ? validateInspectorValue(
          type === 'localizedText' ? toInspectorInputValue(value, locale) : value,
          type,
          validation,
          locale,
        )
      : '';
  const jsonValue = type === 'json' ? stringifyJsonField(value) : '';
  const [jsonDraft, setJsonDraft] = useState(jsonValue);
  const [jsonError, setJsonError] = useState('');

  useEffect(() => {
    if (type !== 'json') return;
    setJsonDraft(jsonValue);
    setJsonError('');
  }, [jsonValue, path, type]);

  const applyJsonDraft = () => {
    const rawValue = jsonDraft.trim();
    if (!rawValue) {
      setJsonError('');
      onChange(path, undefined);
      return;
    }

    try {
      const parsed = JSON.parse(rawValue);
      setJsonError('');
      onChange(path, parsed);
    } catch {
      setJsonError(resolveDesignerText(DESIGNER_I18N.unified.invalidJson, locale));
    }
  };

  if (type === 'boolean') {
    const inherited = path === 'props.required' && block.blockType === 'field'
      ? modelFields.find((field) => field.code === block.field)?.required
      : undefined;
    const ruleRequired = path === 'props.required' && block.blockType === 'field' && hasRequiredRule(block);
    const checkedValue = ruleRequired || Boolean(value ?? inherited ?? defaultValue);

    return (
      <label className="flex cursor-pointer items-center justify-between gap-3 rounded-md bg-slate-50 px-3 py-2 text-sm hover:bg-blue-50">
        <span className="font-medium text-slate-700">
          {label}
          {ruleRequired && (
            <span className="block text-xs font-normal text-slate-500">
              {locale.startsWith('zh') ? '由校验规则设置' : 'Set by validation rules'}
            </span>
          )}
        </span>
        <input
          data-testid={id}
          disabled={ruleRequired}
          type="checkbox"
          checked={checkedValue}
          onChange={(event) => onChange(path, event.target.checked)}
          className="h-4 w-4 rounded border-slate-300 text-blue-600"
        />
      </label>
    );
  }

  if (type === 'select') {
    return (
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-slate-600">{label}</span>
        <select
          data-testid={id}
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => onChange(path, event.target.value)}
          className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
        >
          <option value="">{resolveDesignerText(DESIGNER_I18N.unified.unset, locale)}</option>
          {typeof value === 'string' &&
            value &&
            !options?.some((option) => option.value === value) && (
              <option value={value}>{value}</option>
            )}
          {options?.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
    );
  }

  if (REMOTE_SELECT_TYPES.has(type)) {
    // D2 — dict / named-query / command / permission selector. Same shape as the
    // model selector: a dropdown over the live registry plus a manual-entry
    // fallback (so a code not yet in the list — draft / cross-plugin / failed
    // fetch — is never silently dropped).
    const currentValue = typeof value === 'string' ? value : '';
    const hasCurrent =
      currentValue && remoteOptions.some((option) => option.value === currentValue);
    const selectOptions =
      hasCurrent || !currentValue
        ? remoteOptions
        : [{ label: currentValue, value: currentValue }, ...remoteOptions];
    const manualId = `${id}-manual`;

    return (
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-slate-600">{label}</span>
        <select
          data-testid={id}
          value={currentValue}
          onChange={(event) => onChange(path, event.target.value)}
          className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
        >
          <option value="">{resolveDesignerText(DESIGNER_I18N.unified.unset, locale)}</option>
          {selectOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <input
          data-testid={manualId}
          type="text"
          value={currentValue}
          placeholder={resolveDesignerText(DESIGNER_I18N.unified.unset, locale)}
          onChange={(event) => onChange(path, event.target.value)}
          className="mt-1.5 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-500 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
        />
      </label>
    );
  }

  if (type === 'model') {
    const currentValue = typeof value === 'string' ? value : '';
    // Forward-compatible: if the bound modelCode is not in the published list
    // (e.g. a draft/external model, or the list failed to load), surface it as a
    // leading option so the dropdown never silently drops the current binding.
    const hasCurrent = currentValue && modelOptions.some((option) => option.value === currentValue);
    const selectOptions =
      hasCurrent || !currentValue
        ? modelOptions
        : [{ label: currentValue, value: currentValue }, ...modelOptions];
    const manualId = `${id}-manual`;

    return (
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-slate-600">{label}</span>
        <select
          data-testid={id}
          value={currentValue}
          onChange={(event) => onChange(path, event.target.value)}
          className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
        >
          <option value="">{resolveDesignerText(DESIGNER_I18N.unified.unset, locale)}</option>
          {selectOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {/* Manual-entry fallback: an author can still bind a model code that is
            not in the published list (draft / cross-plugin / not yet loaded). */}
        <input
          data-testid={manualId}
          type="text"
          value={currentValue}
          placeholder={resolveDesignerText(DESIGNER_I18N.unified.unset, locale)}
          onChange={(event) => onChange(path, event.target.value)}
          className="mt-1.5 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-500 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
        />
      </label>
    );
  }

  if (type === 'field-select') {
    const currentValue = typeof value === 'string' ? value : '';
    const fieldOptions = createModelFieldOptions(modelFields, currentValue, locale);

    return (
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-slate-600">{label}</span>
        <select
          data-testid={id}
          value={currentValue}
          onChange={(event) => onChange(path, event.target.value)}
          className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
        >
          <option value="">{resolveDesignerText(DESIGNER_I18N.unified.unset, locale)}</option>
          {fieldOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
    );
  }

  if (path==='props.lineAmount') {
    const numeric=amountColumns(block,locale).filter(c=>c.numeric);
    const mapping=(value??{}) as Record<string,string>;
    const zh=locale.startsWith('zh');
    return <div className="space-y-2">
      <strong>{zh?'明细金额计算':'Line totals'}</strong>
      {(['quantity','price'] as const).map(key=><label key={key} className="block">
        {key==='quantity'?(zh?'数量字段':'Quantity'):(zh?'单价字段':'Unit price')}
        <select data-testid={id+'-'+key} className="mt-1 w-full border bg-white p-2"
          value={mapping[key]??''} onChange={e=>{
            const next={...mapping,[key]:e.target.value};
            onChange(path,next.quantity||next.price?next:undefined)
          }}>
          <option value="">{zh?'未设置':'Not set'}</option>
          {numeric.map(c=><option key={c.key} value={c.key} disabled={mapping[key==='quantity'?'price':'quantity']===c.key}>{c.label}</option>)}
        </select>
      </label>)}
      <p className="text-xs text-slate-500">{zh?'选择两个数值字段，按行计算数量 × 单价，保留两位小数后汇总。':'Select two numbers. Each product is rounded to cents before summing.'}</p>
    </div>
  }
  if (type === 'json') {
    const driver = (value as {field?:string}|undefined)?.field;
    return (<>
      {formPage && <FieldConfigEditor component={String(block.props?.component ?? "")} path={path} value={value} locale={locale}
        fields={createModelFieldOptions(modelFields,typeof driver==='string'?driver:'',locale).filter(f=>f.value!==block.field||driver===f.value)}
        onChange={next=>onChange(path,next)} />}
      <details
        className="rounded-md border border-slate-200 bg-white p-3"
        data-testid={`inspector-json-section-${path}`}
      >
        <summary className="cursor-pointer text-xs font-semibold text-slate-600">{label}</summary>
        <div className="mt-3">
          <div className="mb-2 flex items-center justify-between gap-3">
            <label htmlFor={id} className="text-xs font-medium text-slate-600">
              {label}
            </label>
            <button
              type="button"
              data-testid={`inspector-json-field-apply-${path}`}
              onClick={applyJsonDraft}
              className="rounded-md border border-slate-200 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              {resolveDesignerText(DESIGNER_I18N.unified.apply, locale)}
            </button>
          </div>
          <textarea
            id={id}
            data-testid={id}
            value={jsonDraft}
            onChange={(event) => {
              setJsonDraft(event.target.value);
              setJsonError('');
            }}
            spellCheck={false}
            aria-invalid={Boolean(jsonError)}
            className="h-24 w-full resize-y rounded-md border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
          />
          {jsonError ? (
            <div
              className="mt-2 text-xs font-medium text-red-600"
              data-testid={`inspector-json-field-error-${path}`}
            >
              {jsonError}
            </div>
          ) : null}
        </div>
      </details></>
    );
  }

  const InputControl = type === 'textarea' ? 'textarea' : 'input';
  return (
    <div className="block">
      <label htmlFor={controlId} className="mb-1 block text-xs font-medium text-slate-600">
        {label}
        {validation?.required ? <span className="ml-1 text-red-500">*</span> : null}
      </label>
      {formPage && path === 'layout.span' && type === 'number' && (
        <span className="studio-widths">
          {[3, 4, 6, 9, 12].map((n) => (
            <button
              type="button"
              key={n}
              data-testid={`studio-width-${n}`}
              aria-pressed={value === n}
              onClick={() => onChange(path, n)}
            >
              <span aria-hidden="true">
                <i style={{ flex: n }} />
                {n < 12 && <i style={{ flex: 12 - n }} />}
              </span>
              {Math.round((n * 100) / 12)}%
            </button>
          ))}
          {block.blockType === 'field' && (
            <button
              type="button"
              data-testid="studio-width-auto"
              aria-pressed={value == null}
              title={locale.startsWith('zh') ? '跟随分组列数' : 'Inherit section columns'}
              onClick={() => onChange(path, undefined)}
            >
              {locale.startsWith('zh') ? '自动' : 'Auto'}
            </button>
          )}
        </span>
      )}
      <InputControl
        id={controlId}
        placeholder={
          formPage && path === 'layout.span' && block.blockType === 'field'
            ? locale.startsWith('zh')
              ? '跟随分组列数'
              : 'Inherit section columns'
            : undefined
        }
        data-testid={id}
        type={type === 'number' ? 'number' : 'text'}
        min={validation?.min}
        max={validation?.max}
        value={toInspectorInputValue(value, locale)}
        aria-invalid={Boolean(validationError)}
        onChange={(event) =>
          // Editing translated DSL must retain its locale map for backend i18n validation.
          onChange(
            path,
            type === 'number'
              ? event.target.value === ''
                ? undefined
                : Number(event.target.value)
              : type === 'localizedText'
                ? { ...(isLocalizedTextObject(value) ? value : {}), [locale]: event.target.value }
                : isLocalizedTextObject(value)
                  ? { ...value, [locale]: event.target.value }
                  : event.target.value,
          )
        }
        className={`w-full rounded-md border bg-white px-2.5 py-1.5 text-sm text-slate-800 outline-none focus:ring-2 ${
          validationError
            ? 'border-red-400 focus:border-red-500 focus:ring-red-100'
            : 'border-slate-300 focus:border-blue-500 focus:ring-blue-100'
        }`}
      />
      {validationError ? (
        <div
          className="mt-1 text-xs font-medium text-red-600"
          data-testid={`inspector-field-error-${path}`}
        >
          {validationError}
        </div>
      ) : null}
    </div>
  );
}

function toInspectorInputValue(value: unknown, locale: string): string | number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return value;
  if (isLocalizedTextObject(value)) {
    return value[locale] ?? value.en ?? value['zh-CN'] ?? Object.values(value)[0] ?? '';
  }
  if (value === undefined || value === null) return '';
  return String(value);
}

function isLocalizedTextObject(value: unknown): value is Record<string, string> {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.values(value as Record<string, unknown>).every((item) => typeof item === 'string')
  );
}

function createModelFieldOptions(
  modelFields: ModelFieldDefinition[],
  currentValue: string,
  locale: string,
): { label: string; value: string }[] {
  const options = modelFields.map((field) => ({
    label: `${toInspectorInputValue(field.label, locale)} (${field.code})`,
    value: field.code,
  }));

  if (currentValue && !options.some((option) => option.value === currentValue)) {
    return [{ label: currentValue, value: currentValue }, ...options];
  }

  return options;
}

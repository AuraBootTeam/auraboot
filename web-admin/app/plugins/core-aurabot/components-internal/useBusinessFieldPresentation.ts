import { useEffect, useMemo, useState } from 'react';
import { get } from '~/shared/services/http-client';
import { ResultHelper } from '~/utils/type';
import { useI18n } from '~/contexts/I18nContext';
import { useDictCache } from '~/framework/meta/rendering/pages/hooks/useDictCache';

type Field = {
  code: string;
  displayName?: string;
  dictCode?: string;
  options?: Array<{ value: unknown; label?: string }>;
  refTarget?: { targetEntity?: string; targetField?: string; displayField?: string; valueField?: string };
};

function referenceLabel(target: NonNullable<Field['refTarget']>) {
  const display = target.displayField || target.targetField;
  return display === 'pid' || display === 'id' ? '' : display ?? '';
}

/** Read presentation metadata through the caller's normal permission boundary. */
export function useBusinessFieldPresentation(modelCode?: string, records: Record<string, unknown>[] = []) {
  const { locale, t } = useI18n();
  const [fields, setFields] = useState<Field[]>([]);
  const [references, setReferences] = useState<Record<string, string>>({});
  const modelKey = JSON.stringify([modelCode, locale]);
  const [fieldLoad, setFieldLoad] = useState<{key: string; status: 'loading' | 'ready' | 'error'}>({key: '', status: 'loading'});
  const [referenceLoad, setReferenceLoad] = useState<{key: string; status: 'ready' | 'error'}>({key: '', status: 'ready'});
  useEffect(() => {
    let active = true;
    setFields([]);
    setFieldLoad({key: modelKey, status: modelCode ? 'loading' : 'ready'});
    if (modelCode && /^[a-z][a-z0-9_]*$/.test(modelCode)) {
      get<Field[]>(`/api/dynamic/${encodeURIComponent(modelCode)}/field-meta`).then((response) => {
        if (!active) return;
        if (ResultHelper.isSuccess(response) && Array.isArray(response.data)) {
          setFields(response.data);
          setFieldLoad({key: modelKey, status: 'ready'});
        } else setFieldLoad({key: modelKey, status: 'error'});
      }).catch(() => { if (active) setFieldLoad({key: modelKey, status: 'error'}); });
    } else if (modelCode) {
      setFieldLoad({key: modelKey, status: 'error'});
    }
    return () => { active = false; };
  }, [modelCode, locale, modelKey]);
  const byCode = useMemo(() => new Map(fields.map((field) => [field.code, field])), [fields]);
  const dictionaries = useDictCache({ dictCodes: fields.flatMap((field) => field.dictCode ? [field.dictCode] : []) });
  const referenceRequests = new Map<string, { model: string; pid: string; display: string }>();
  // Polymorphic references store the target in a sibling *_model field.
  const polymorphic = new Map<string, string>();
  for (const row of records) {
    for (const field of fields) {
      if (!field.code.endsWith('_model')) continue;
      const model = row[field.code];
      const idField = field.code.replace(/_model$/, '_id');
      const pid = row[idField];
      if (!byCode.has(idField) || typeof model !== 'string' || !/^[a-z][a-z0-9_]*$/.test(model)
          || typeof pid !== 'string' || !/^[0-9A-HJKMNP-TV-Z]{26}$/i.test(pid)) continue;
      const key = `${model}:${pid}:label`;
      polymorphic.set(`${idField}:${pid}:${model}`, key);
      referenceRequests.set(key, { model, pid, display: '' });
    }
  }
  for (const field of fields) {
    const target = field.refTarget;
    if (!target?.targetEntity || (target.valueField && target.valueField !== 'pid')) continue;
    for (const row of records) {
      const value = row[field.code];
      if (row[`${field.code}_display`] != null || typeof value !== 'string' || !/^[0-9A-HJKMNP-TV-Z]{26}$/i.test(value)) continue;
      referenceRequests.set(`${target.targetEntity}:${value}:${referenceLabel(target)}`, {
        model: target.targetEntity, pid: value, display: referenceLabel(target),
      });
    }
  }
  const referenceKey = JSON.stringify([...referenceRequests]);
  const referenceLoadKey = JSON.stringify([referenceKey, locale]);
  useEffect(() => {
    let active = true;
    setReferences({});
    const requests = JSON.parse(referenceKey) as Array<[string, { model: string; pid: string; display: string }]>;
    Promise.all(requests.map(async ([key, target]) => {
      try {
        const response = await get<Record<string, unknown>>(`/api/dynamic/${encodeURIComponent(target.model)}/${encodeURIComponent(target.pid)}`);
        if (!ResultHelper.isSuccess(response) || !response.data) return null;
        const record = response.data;
        const name = Object.keys(record).find(key => /^(?:[a-z0-9_]+_)?(?:name|title)$/.test(key));
        const value = record[target.display || name || ''];
        return typeof value === 'string' && value ? [key, value] : null;
      } catch { return null; }
    })).then((values) => {
      if (active) {
        setReferences(Object.fromEntries(values.filter((value): value is string[] => value !== null)));
        setReferenceLoad({key: referenceLoadKey, status: values.some(value => value === null) ? 'error' : 'ready'});
      }
    });
    return () => { active = false; };
  }, [referenceKey, locale, referenceLoadKey]);
  return {
    status: fieldLoad.key !== modelKey || fieldLoad.status === 'loading' ? 'loading'
      : fieldLoad.status === 'error' ? 'error'
      : referenceLoad.key !== referenceLoadKey ? 'loading' : referenceLoad.status,
    label: (code: string) => byCode.get(code)?.displayName,
    value: (code: string, value: unknown, row: Record<string, unknown>) => {
      if (code.endsWith('_model') && polymorphic.has(`${code.replace(/_model$/, '_id')}:${row[code.replace(/_model$/, '_id')]}:${value}`)) {
        return t(`model.${value}._meta.label`, undefined, locale.startsWith('zh') ? '关联记录' : 'Related record');
      }
      const key = polymorphic.get(`${code}:${value}:${row[code.replace(/_id$/, '_model')]}`);
      if (key) return references[key];
      const field = byCode.get(code);
      const target = field?.refTarget;
      const reference = target && references[`${target.targetEntity}:${value}:${referenceLabel(target)}`];
      if (reference) return reference;
      if (row[`${code}_display`] != null) return String(row[`${code}_display`]);
      if (field?.dictCode) {
        const label = dictionaries.getDictLabel(field.dictCode, String(value));
        if (label) return label;
      }
      const option = Array.isArray(field?.options)
        ? field.options.find((option) => String(option.value) === String(value)) : undefined;
      if (typeof value === 'string' && /^(?:01[0-9A-HJKMNP-TV-Z]{24}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(value)
          && (target || code.endsWith('_id'))) return '—';
      return option?.label ?? value;
    },
  };
}

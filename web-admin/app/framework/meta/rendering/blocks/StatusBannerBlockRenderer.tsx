import React, { useEffect, useMemo, useRef } from 'react';
import type { BlockConfig } from '~/framework/meta/schemas/types';
import type { LocalizedText } from '~/routes/_shared/dynamic-route-utils';
import type { SchemaRuntime } from '~/framework/meta/runtime/schema-runtime';
import { getLocalizedText } from '~/routes/_shared/dynamic-route-utils';
import {
  readDataSourceRecord,
  readDataSourceState,
  readPath,
  formatTemporalValue,
  resolveRuntimeValue,
  useDataSourceSubscription,
  useRuntimeStateSubscription,
} from './workbenchBlockUtils';

export interface StatusBannerBlockRendererProps {
  block: BlockConfig;
  runtime: SchemaRuntime;
}

const toneClass: Record<string, string> = {
  blue: 'border-status-blue bg-status-blue-bg text-status-blue',
  amber: 'border-status-amber bg-status-amber-bg text-status-amber',
  red: 'border-status-red bg-status-red-bg text-status-red',
  green: 'border-status-green bg-status-green-bg text-status-green',
  gray: 'border-status-gray bg-status-gray-bg text-status-gray',
};

const dotClass: Record<string, string> = {
  blue: 'bg-status-blue',
  amber: 'bg-status-amber',
  red: 'bg-status-red',
  green: 'bg-status-green',
  gray: 'bg-status-gray',
};

function readLocalizedMapValue(
  map: unknown,
  key: string,
  locale: string,
  t: (key: string) => string,
): string {
  if (!map || typeof map !== 'object') return '';
  const value = (map as Record<string, unknown>)[key];
  if (!value) return '';
  return typeof value === 'string' ? value : getLocalizedText(value as LocalizedText, locale, t);
}

function interpolateTemplate(template: string, record: Record<string, any>): string {
  return template.replace(/\$\{([^}]+)\}/g, (_match, rawPath) => {
    const path = String(rawPath || '')
      .trim()
      .replace(/^record\./, '');
    const value = readPath(record, path);
    return value === undefined || value === null || value === '' ? '-' : String(value);
  });
}

function mappedValue(
  value: unknown,
  valueMap: unknown,
  locale: string,
  t: (key: string) => string,
): string | null {
  if (!valueMap || typeof valueMap !== 'object') return null;
  const key = value === undefined || value === null || value === '' ? '__empty' : String(value);
  const mapped =
    (valueMap as Record<string, unknown>)[key] ?? (valueMap as Record<string, unknown>).__default;
  if (mapped === undefined || mapped === null) return null;
  return typeof mapped === 'string' ? mapped : getLocalizedText(mapped as LocalizedText, locale, t);
}

function formatSummaryValue(
  value: unknown,
  field: any,
  locale: string,
  t: (key: string) => string,
): string {
  const mapped = mappedValue(value, field?.valueMap, locale, t);
  if (mapped !== null) return mapped;

  const temporal = formatTemporalValue(value, field?.valueType ?? field?.format, locale);
  if (temporal !== null) return temporal;

  const precision = Number(field?.precision);
  const numericValue = typeof value === 'number' ? value : Number(String(value).trim());
  if (
    (field?.valueType === 'currency' || field?.format === 'currency') &&
    Number.isFinite(numericValue)
  ) {
    const fractionDigits =
      Number.isInteger(precision) && precision >= 0 && precision <= 20 ? precision : 2;
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: String(field?.currencyCode || 'CNY').toUpperCase(),
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(numericValue);
  }
  if (
    Number.isInteger(precision) &&
    precision >= 0 &&
    precision <= 20 &&
    Number.isFinite(numericValue)
  ) {
    return new Intl.NumberFormat(locale, {
      maximumFractionDigits: precision,
      useGrouping: false,
    }).format(numericValue);
  }
  return String(value);
}

function localizedAuxValue(value: unknown, locale: string, t: (key: string) => string): string {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value === 'object') return getLocalizedText(value as LocalizedText, locale, t);
  return String(value);
}

function shouldHideSummaryField(field: any): boolean {
  if (field?.hidden === true) return true;
  const fieldName = String(field?.field || field?.key || '')
    .trim()
    .toLowerCase();
  return fieldName === 'pid';
}

function resolveSummaryFieldLink(
  field: any,
  record: Record<string, any>,
  displayValue: string,
): string {
  const linkFields =
    typeof field?.linkField === 'string'
      ? [field.linkField]
      : Array.isArray(field?.linkField)
        ? field.linkField
        : [];
  for (const linkField of linkFields) {
    const value = readPath(record, String(linkField));
    if (value !== undefined && value !== null && value !== '') {
      return String(value);
    }
  }

  const template =
    typeof field?.linkTo === 'string'
      ? field.linkTo
      : typeof field?.href === 'string'
        ? field.href
        : typeof field?.url === 'string'
          ? field.url
          : '';
  if (!template.trim()) return '';

  let hasMissingValue = false;
  const href = template.replace(/\$\{([^}]+)\}/g, (_match: string, rawPath: string) => {
    const path = String(rawPath || '').trim();
    const value = path === 'value' ? displayValue : readPath(record, path.replace(/^record\./, ''));
    if (value === undefined || value === null || value === '') {
      hasMissingValue = true;
      return '';
    }
    return encodeURIComponent(String(value));
  });

  return hasMissingValue ? '' : href;
}

function handleSummaryLinkClick(event: React.MouseEvent<HTMLAnchorElement>, href: string): void {
  if (
    !href.startsWith('/') ||
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }
  event.preventDefault();
  window.location.assign(href);
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

const networkRetryDelays = [1000, 2000, 4000];

function isTransportFailure(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /^(?:network error(?:$|:)|failed to fetch$|networkerror when attempting to fetch resource|load failed$)/i.test(
    message,
  );
}

export const StatusBannerBlockRenderer: React.FC<StatusBannerBlockRendererProps> = ({
  block,
  runtime,
}) => {
  const context = runtime.getContext();
  const locale = context.locale || 'zh-CN';
  const t = context.t || ((key: string) => key);
  const dataSourceId = typeof block.dataSource === 'string' ? block.dataSource : undefined;

  useRuntimeStateSubscription(runtime);
  useDataSourceSubscription(runtime, dataSourceId);
  const dataSourceState = readDataSourceState(runtime, dataSourceId);
  const record =
    resolveRuntimeValue(runtime, (block as any).context) ||
    readDataSourceRecord(runtime, dataSourceId);

  const statusField = String((block as any).statusField || 'status');
  const errorField = String((block as any).errorField || 'errorMessage');
  const status = String(readPath(record, statusField) || '').trim();
  const hideStatuses = useMemo(() => new Set(asStringArray((block as any).hideStatuses)), [block]);
  const failedStatuses = useMemo(
    () => new Set(asStringArray((block as any).failedStatuses)),
    [block],
  );
  const polling = (block as any).poll || {};
  const pollStatuses = useMemo(
    () => new Set(asStringArray(polling.enabledWhenStatuses)),
    [polling],
  );
  const refreshPageStatuses = useMemo(
    () => new Set(asStringArray(polling.refreshPageWhenStatuses)),
    [polling],
  );
  const reloadDataSources = asStringArray(polling.reload);
  const revisionField = String(polling.revisionField || '').trim();
  const revisionValue = revisionField ? readPath(record, revisionField) : undefined;
  const revisionKey =
    revisionValue === undefined || revisionValue === null || revisionValue === ''
      ? ''
      : String(revisionValue);
  const reloadOnRevisionChange = asStringArray(polling.reloadOnRevisionChange);
  const reloadOnStatusChange = asStringArray(polling.reloadOnStatusChange);
  const pollIntervalMs = Number(polling.intervalMs || 3000);
  const manager = runtime.getDataSourceManager?.();
  const failure = dataSourceState?.error;
  const disconnected = isTransportFailure(failure);
  const shouldPoll = Boolean(
    !failure && status && pollStatuses.has(status) && reloadDataSources.length > 0,
  );
  // Only replay an existing status poll, never an initial search or a write action.
  const ownPoll =
    dataSourceId && reloadDataSources.length === 1 && reloadDataSources[0] === dataSourceId;
  const queryKey = React.useCallback(() => {
    const config = dataSourceId ? manager?.getConfig?.(dataSourceId) : undefined;
    return JSON.stringify([
      dataSourceId,
      config?.method,
      resolveRuntimeValue(runtime, config?.endpoint),
      resolveRuntimeValue(runtime, config?.params),
    ]);
  }, [dataSourceId, runtime, manager]);
  const scope = ownPoll ? queryKey() : undefined;
  const lastPoll = useRef<string | undefined>(undefined);
  const retries = useRef(0);
  const recovering = disconnected && scope !== undefined && scope === lastPoll.current;
  const retryDelay = recovering ? networkRetryDelays[retries.current] : undefined;

  useEffect(() => {
    if (!disconnected || scope !== lastPoll.current) retries.current = 0;
    if (!shouldPoll && !recovering) lastPoll.current = undefined;
  }, [disconnected, scope, shouldPoll, recovering]);

  useEffect(() => {
    if (!manager || !dataSourceId || retryDelay === undefined || dataSourceState?.loading) return;
    const timer = window.setTimeout(() => {
      const current = manager.getState(dataSourceId);
      if (current?.loading || current?.error !== failure || scope !== queryKey()) return;
      retries.current += 1;
      void manager.reload([dataSourceId]);
    }, retryDelay);
    return () => window.clearTimeout(timer);
  }, [manager, queryKey, dataSourceId, scope, failure, retryDelay, dataSourceState?.loading]);
  // The summary may finish before its first response while the detail parent
  // still contains the earlier phase. Retain that phase until a summary arrives.
  const parentStatus = String(readPath(context.record ?? context.form, statusField) || '').trim();
  const previousStatusRef = useRef(parentStatus || status);
  const previousRevisionRef = useRef(revisionKey);

  useEffect(() => {
    if (!shouldPoll || !manager?.reload) return undefined;
    let cancelled = false;
    let timeoutId: number | undefined;
    const intervalMs = Math.max(1000, pollIntervalMs);

    const scheduleNextPoll = () => {
      if (cancelled) return;
      timeoutId = window.setTimeout(runPoll, intervalMs);
    };

    const runPoll = async () => {
      if (cancelled) return;
      if (scope !== undefined && scope !== queryKey()) return;
      lastPoll.current = scope;
      try {
        await manager.reload(reloadDataSources);
      } finally {
        scheduleNextPoll();
      }
    };

    scheduleNextPoll();
    return () => {
      cancelled = true;
      if (timeoutId !== undefined) {
        window.clearTimeout(timeoutId);
      }
    };
  }, [manager, pollIntervalMs, reloadDataSources.join('|'), shouldPoll, scope, queryKey]);

  useEffect(() => {
    const previousRevision = previousRevisionRef.current;
    previousRevisionRef.current = revisionKey;
    if (
      !manager?.reload ||
      !previousRevision ||
      !revisionKey ||
      previousRevision === revisionKey ||
      reloadOnRevisionChange.length === 0
    ) {
      return;
    }
    void Promise.resolve(manager.reload(reloadOnRevisionChange)).catch(() => undefined);
  }, [manager, reloadOnRevisionChange.join('|'), revisionKey]);

  useEffect(() => {
    if (!status) return;
    const previousStatus = previousStatusRef.current;
    previousStatusRef.current = status;

    if (
      previousStatus &&
      previousStatus !== status &&
      manager?.reload &&
      reloadOnStatusChange.length > 0
    ) {
      void Promise.resolve(manager.reload(reloadOnStatusChange)).catch(() => undefined);
    }

    if (
      previousStatus &&
      previousStatus !== status &&
      pollStatuses.has(previousStatus) &&
      refreshPageStatuses.has(status)
    ) {
      window.location.reload();
    }
  }, [manager, pollStatuses, refreshPageStatuses, reloadOnStatusChange.join('|'), status]);

  if (status && hideStatuses.has(status)) {
    return null;
  }

  if (dataSourceState?.loading && !dataSourceState.data) {
    return (
      <div
        data-testid={`status-banner-${block.id || 'block'}-loading`}
        className="rounded-card border-border bg-panel text-text-2 border p-3 text-sm"
      >
        {t('common.loading') !== 'common.loading' ? t('common.loading') : 'Loading...'}
      </div>
    );
  }

  if (dataSourceState?.error) {
    const message =
      dataSourceState.error instanceof Error
        ? dataSourceState.error.message
        : String(dataSourceState.error);
    return (
      <div
        role="alert"
        data-testid={`status-banner-${block.id || 'block'}-error`}
        className="rounded-card border-status-red bg-status-red-bg text-status-red border p-3 text-sm"
      >
        {disconnected
          ? getLocalizedText(
              retryDelay !== undefined || (recovering && dataSourceState.loading)
                ? {
                    'zh-CN': '网络连接中断，正在自动重试。',
                    en: 'Connection lost. Retrying automatically.',
                  }
                : {
                    'zh-CN': '网络连接中断，请在网络恢复后重新查询。',
                    en: 'Connection lost. Try again when online.',
                  },
              locale,
              t,
            )
          : message}
      </div>
    );
  }

  if (!status) {
    return null;
  }

  const tone =
    readPath((block as any).toneMap, status) ||
    (failedStatuses.has(status) ? 'red' : shouldPoll ? 'blue' : 'amber');
  const title =
    readLocalizedMapValue((block as any).titleMap, status, locale, t) ||
    readLocalizedMapValue((block as any).titleMap, '__default', locale, t) ||
    status;
  const descriptionTemplate =
    readLocalizedMapValue((block as any).descriptionMap, status, locale, t) ||
    readLocalizedMapValue((block as any).descriptionMap, '__default', locale, t) ||
    '';
  const errorMessage = readPath(record, errorField);
  const localizedErrorMessage =
    errorMessage === undefined || errorMessage === null
      ? ''
      : getLocalizedText(String(errorMessage), locale, t);
  const description = interpolateTemplate(
    failedStatuses.has(status) && localizedErrorMessage
      ? localizedErrorMessage
      : descriptionTemplate,
    record,
  );
  const summaryFields = Array.isArray((block as any).summaryFields)
    ? (block as any).summaryFields
    : [];

  return (
    <section
      data-testid={`status-banner-${block.id || 'block'}`}
      className={`rounded-card border p-4 shadow-sm ${toneClass[String(tone)] || toneClass.gray}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span
            className={`rounded-pill mt-1 h-2.5 w-2.5 shrink-0 ${
              dotClass[String(tone)] || dotClass.gray
            } ${shouldPoll ? 'animate-pulse' : ''}`}
          />
          <div className="min-w-0">
            <div className="text-sm font-semibold">{title}</div>
            {description && <div className="mt-1 text-sm opacity-80">{description}</div>}
          </div>
        </div>
        {shouldPoll && (
          <span className="rounded-pill bg-white/70 px-2.5 py-1 text-xs font-medium">
            {getLocalizedText(
              (block as any).autoRefreshLabel || {
                'zh-CN': '自动刷新中',
                en: 'Auto refreshing',
              },
              locale,
              t,
            )}
          </span>
        )}
      </div>
      {summaryFields.length > 0 && (
        <dl className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
          {summaryFields.map((field: any) => {
            const key = String(field.key || field.field || field.label);
            if (shouldHideSummaryField(field)) return null;
            const value = readPath(record, field.field);
            if (value === undefined || value === null || value === '') return null;
            const displayValue = formatSummaryValue(value, field, locale, t);
            const unitValue = field.unitField ? readPath(record, field.unitField) : field.unit;
            const unit = localizedAuxValue(unitValue, locale, t);
            const renderedDisplayValue = unit ? `${displayValue} ${unit}` : displayValue;
            const href = resolveSummaryFieldLink(field, record, displayValue);
            return (
              <div key={key} className="rounded-control min-w-0 bg-white/60 px-3 py-2">
                <dt className="text-xs opacity-70">
                  {getLocalizedText(field.label as LocalizedText, locale, t)}
                </dt>
                <dd
                  className="mt-0.5 min-w-0 text-sm leading-snug font-semibold break-words"
                  title={renderedDisplayValue}
                >
                  {href ? (
                    <a
                      className="text-accent decoration-accent hover:text-accent inline-block max-w-full cursor-pointer break-words underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                      href={href}
                      onClick={(event) => handleSummaryLinkClick(event, href)}
                    >
                      {renderedDisplayValue}
                    </a>
                  ) : (
                    renderedDisplayValue
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
    </section>
  );
};

export default StatusBannerBlockRenderer;

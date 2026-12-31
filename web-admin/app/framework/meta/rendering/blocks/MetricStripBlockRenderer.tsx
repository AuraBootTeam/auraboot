import React from 'react';
import { safeExternalUrl } from './reviewDrawerValues';
import { MetricHistory, metricPoints } from './MetricHistory';
import type { BlockConfig } from '~/framework/meta/schemas/types';
import type { SchemaRuntime } from '~/framework/meta/runtime/schema-runtime';
import { getLocalizedText } from '~/routes/_shared/dynamic-route-utils';
import { resolveIcon, hasIcon } from '~/utils/icon-resolver';
import {
  executeSimpleWorkbenchAction,
  readDataSourceRecord,
  readDataSourceState,
  readPath,
  resolveRuntimeValue,
  useDataSourceSubscription,
  useRuntimeStateSubscription,
} from './workbenchBlockUtils';

export interface MetricStripBlockRendererProps {
  block: BlockConfig;
  runtime: SchemaRuntime;
}

// Design-system semantic tones (§1.3). Cards are white-surfaced (bg-panel) per
// §1.2 "no large tinted fills"; the tone tints only the icon chip and the active
// ring, so the strip reads as a set of quiet metric cards, not color blocks.
interface ToneToken {
  icon: string; // text color for the icon glyph
  iconBg: string; // soft chip background behind the icon
  ring: string; // ring color when the metric is the active filter
}

const toneToken: Record<string, ToneToken> = {
  green: { icon: 'text-status-green', iconBg: 'bg-status-green-bg', ring: 'ring-status-green' },
  amber: { icon: 'text-status-amber', iconBg: 'bg-status-amber-bg', ring: 'ring-status-amber' },
  red: { icon: 'text-status-red', iconBg: 'bg-status-red-bg', ring: 'ring-status-red' },
  blue: { icon: 'text-status-blue', iconBg: 'bg-status-blue-bg', ring: 'ring-status-blue' },
  gray: { icon: 'text-status-gray', iconBg: 'bg-status-gray-bg', ring: 'ring-status-gray' },
  default: { icon: 'text-text-2', iconBg: 'bg-subtle', ring: 'ring-border-strong' },
};

// purple/violet are not among the 5 semantic status colors; fold onto blue so
// existing configs keep a stable hue instead of silently greying out.
const toneAlias: Record<string, string> = { purple: 'blue', violet: 'blue' };

function resolveTone(tone: string): ToneToken {
  const key = toneAlias[tone] || tone;
  return toneToken[key] || toneToken.default;
}

function configuredCardGridClass(columns: number | undefined, compact = false): string {
  if (!columns || columns <= 1) return 'grid-cols-1';
  if (columns === 2) return 'grid-cols-1 sm:grid-cols-2';
  if (columns === 3) return 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3';
  if (columns === 4) return compact ? 'grid-cols-1 min-[360px]:grid-cols-2 xl:grid-cols-4' : 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-4';
  if (columns === 5) return 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5';
  return 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-6';
}

// Trend delta color follows the direction, not the metric tone: up is good
// (green), down is bad (red), flat is neutral — same language as StatCard.
const trendClass: Record<string, string> = {
  up: 'text-status-green',
  down: 'text-status-red',
  flat: 'text-text-2',
};

function mappedMetricValue(
  value: any,
  metric: any,
  locale: string,
  t: (key: string) => string,
): string {
  const valueMap = metric?.valueMap;
  if (valueMap && typeof valueMap === 'object') {
    const keys = [
      value === undefined || value === null || value === '' ? '__empty' : String(value),
      typeof value === 'boolean' ? String(value) : undefined,
    ].filter(Boolean) as string[];
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(valueMap, key)) {
        return getLocalizedText(valueMap[key], locale, t);
      }
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && ('en' in value || 'zh-CN' in value)) return getLocalizedText(value, locale, t);
  if (typeof value === 'boolean') {
    const fallback = value ? { 'zh-CN': '是', en: 'Yes' } : { 'zh-CN': '否', en: 'No' };
    return getLocalizedText(fallback, locale, t);
  }
  if (value === null || value === undefined || value === '') return '-';
  const precision = Number(metric?.precision);
  const numericValue = typeof value === 'number' ? value : Number(String(value).trim());
  if (
    (metric?.valueType === 'currency' || metric?.format === 'currency') &&
    Number.isFinite(numericValue)
  ) {
    const fractionDigits =
      Number.isInteger(precision) && precision >= 0 && precision <= 20 ? precision : 2;
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: String(metric?.currencyCode || 'CNY').toUpperCase(),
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

function renderMetricAuxText(value: any, locale: string, t: (key: string) => string): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'object') return getLocalizedText(value, locale, t);
  return String(value);
}

export const MetricStripBlockRenderer: React.FC<MetricStripBlockRendererProps> = ({
  block,
  runtime,
}) => {
  const context = runtime.getContext();
  const locale = context.locale || 'zh-CN';
  const t = context.t || ((key: string) => key);
  const dataSourceId = typeof block.dataSource === 'string' ? block.dataSource : undefined;
  useDataSourceSubscription(runtime, dataSourceId);
  useRuntimeStateSubscription(runtime);
  const dataSourceState = readDataSourceState(runtime, dataSourceId);
  const record = block.context !== undefined
    ? resolveRuntimeValue(runtime, block.context) ?? {}
    : readDataSourceRecord(runtime, dataSourceId);
  const metrics = Array.isArray((block as any).metrics) ? (block as any).metrics : [];
  const variant = (block as any).variant || 'cards';
  const density = (block as any).density || 'default';
  const compactCards = variant === 'cards' && density === 'compact';
  const overview = variant === 'overview';
  const queue = variant === 'queue';
  const history = block.history;
  const points = history?.field ? metricPoints(readPath(record, history.field)) : [];
  const configuredColumns = Number((block as any).columns);
  const cardColumns =
    Number.isFinite(configuredColumns) && configuredColumns > 0
      ? Math.min(Math.max(Math.floor(configuredColumns), 1), 12)
      : undefined;
  const title = block.title ? getLocalizedText(block.title, locale, t) : '';
  const evaluator = runtime.getEvaluator();

  if (dataSourceState?.error) {
    const message =
      dataSourceState.error instanceof Error
        ? dataSourceState.error.message
        : String(dataSourceState.error);
    return (
      <div
        role="alert"
        data-testid="metric-strip-error"
        className="rounded-control bg-status-red-bg text-status-red border-status-red border p-3 text-sm"
      >
        {message || 'Failed to load metrics'}
      </div>
    );
  }

  if (dataSourceState?.loading && !dataSourceState.data) {
    return (
      <div
        data-testid="metric-strip-loading"
        className="rounded-control border-border bg-panel text-text-2 border p-3 text-sm"
      >
        {t('common.loading') !== 'common.loading' ? t('common.loading') : 'Loading...'}
      </div>
    );
  }

  if (metrics.length === 0) {
    return (
      <div
        className="rounded-control border-border bg-panel text-text-2 border p-3 text-sm"
        data-testid="metric-strip-empty"
      >
        {t('common.noData') !== 'common.noData' ? t('common.noData') : 'No data'}
      </div>
    );
  }

  const metricItems = metrics
    .filter((metric: any) => {
      return !metric.visibleWhen || evaluator.evaluateCondition(metric.visibleWhen, context);
    })
    .map((metric: any) => {
      const key = String(metric.key || metric.valueField || metric.label);
      const label = getLocalizedText(metric.label || key, locale, t);
      const value = metric.valueField ? readPath(record, metric.valueField) : resolveRuntimeValue(runtime, metric.value);
      const unit = metric.unitField ? readPath(record, metric.unitField) : metric.unit;
      const subText = metric.subTextField ? readPath(record, metric.subTextField) : resolveRuntimeValue(runtime, metric.subText);
      const displaySubText = renderMetricAuxText(subText, locale, t);
      const mappedTone = metric.toneMap && Object.prototype.hasOwnProperty.call(metric.toneMap, String(value))
        ? metric.toneMap[String(value)] : undefined;
      const tone = mappedTone || metric.tone || 'default';
      const tk = resolveTone(tone);
      const iconName: string | undefined =
        typeof metric.icon === 'string' ? metric.icon : undefined;
      const showIcon = Boolean(iconName && hasIcon(iconName));
      const link = queue && !metric.onClick && metric.linkField
        ? safeExternalUrl(readPath(record, metric.linkField)) : null;
      const clickable = Boolean(metric.onClick || link);
      const active = metric.activeWhen
        ? evaluator.evaluateCondition(metric.activeWhen, context)
        : false;
      const displayValue = mappedMetricValue(value, metric, locale, t);

      const trendRaw = metric.trendField ? readPath(record, metric.trendField) : metric.trend;
      const trend = renderMetricAuxText(trendRaw, locale, t);
      const trendDirection: string = String(
        (metric.trendDirectionField
          ? readPath(record, metric.trendDirectionField)
          : metric.trendDirection) || 'flat',
      );

      if (queue) {
        return (
          <button key={key} type="button" data-testid={`metric-strip-item-${key}`} disabled={!clickable}
            onClick={() => {
              if (link) {
                window.open(link, '_blank', 'noopener,noreferrer');
                return;
              }
              void executeSimpleWorkbenchAction(runtime, metric.onClick).catch(error => console.error('[MetricStrip]', error));
            }}
            className={`flex w-full min-w-0 items-center gap-3 rounded-control px-2 py-2 text-left ${clickable ? 'hover:bg-subtle cursor-pointer' : 'cursor-default'}`}>
            {showIcon && <span aria-hidden="true" className={`rounded-control flex h-8 w-8 shrink-0 items-center justify-center ${tk.iconBg} ${tk.icon}`}>{resolveIcon(iconName, label, 17)}</span>}
            <span className="min-w-0 flex-1">
              <span className="text-text block text-sm font-medium">{label}</span>
              {displaySubText && <span className="text-text-2 block text-xs">{displaySubText}</span>}
            </span>
            <span className={`rounded-pill px-2 py-0.5 text-xs font-semibold tabular-nums ${tk.iconBg} ${tk.icon}`}>{displayValue}</span>
            {clickable && <span aria-hidden="true" className="text-text-3">›</span>}
          </button>
        );
      }
      if (variant === 'chips') {
        return (
          <button
            key={key}
            type="button"
            data-testid={`metric-strip-item-${key}`}
            onClick={() => {
              void executeSimpleWorkbenchAction(runtime, metric.onClick).catch((error) => {
                console.error('[MetricStripBlockRenderer] action failed:', error);
              });
            }}
            disabled={!clickable}
            className={`rounded-pill border-border bg-panel text-text inline-flex min-h-9 items-center gap-2 border px-3 py-1.5 text-sm ${
              active ? `ring-2 ring-offset-1 ${tk.ring}` : ''
            } ${clickable ? 'hover:border-border-strong cursor-pointer' : 'cursor-default'} ${
              metric.align === 'end' ? 'ml-auto' : ''
            }`}
          >
            {showIcon && (
              <span className={tk.icon} aria-hidden="true">
                {resolveIcon(iconName, label, 15)}
              </span>
            )}
            <span className="font-medium">{label}</span>
            <span
              className={`rounded-pill px-2 py-0.5 text-xs font-semibold ${tk.iconBg} ${tk.icon}`}
            >
              {displayValue}
              {unit ? ` ${String(unit)}` : ''}
            </span>
          </button>
        );
      }

      return (
        <button
          key={key}
          type="button"
          data-testid={`metric-strip-item-${key}`}
          onClick={() => {
            void executeSimpleWorkbenchAction(runtime, metric.onClick).catch((error) => {
              console.error('[MetricStripBlockRenderer] action failed:', error);
            });
          }}
          disabled={!clickable}
          aria-description={compactCards && displaySubText ? displaySubText : undefined}
          className={`${overview ? 'min-w-0 bg-panel p-4 text-left' : 'rounded-card border-border bg-panel shadow-card overflow-hidden border text-left transition-shadow'} ${
            overview ? 'min-h-24' : compactCards ? 'h-20 p-3' : 'h-28 p-4'
          } ${
            active ? `ring-2 ring-offset-1 ${tk.ring}` : ''
          } ${clickable ? 'hover:shadow-pop cursor-pointer' : 'cursor-default'}`}
        >
          <div className="flex items-center gap-2">
            {showIcon && (
              <span
                className={`rounded-control inline-flex flex-none items-center justify-center ${
                  compactCards ? 'h-6 w-6' : 'h-7 w-7'
                } ${tk.iconBg} ${tk.icon}`}
                aria-hidden="true"
              >
                {resolveIcon(iconName, label, compactCards ? 14 : 16)}
              </span>
            )}
            <div className="text-text-2 min-w-0 flex-1 truncate text-xs font-medium" title={label}>
              {label}
            </div>
          </div>
          <div
            className={`${compactCards ? 'mt-1' : 'mt-2'} flex min-w-0 items-baseline gap-1.5 overflow-hidden`}
          >
            <span
              className={`text-text min-w-0 truncate font-semibold tabular-nums ${
                overview ? 'text-[17px] leading-6' : compactCards ? 'text-xl leading-6' : 'text-2xl'
              }`}
              data-testid={`metric-strip-value-${key}`}
              title={displayValue}
            >
              {displayValue}
            </span>
            {unit && <span className="text-text-2 flex-shrink-0 text-xs">{getLocalizedText(unit,locale,t)}</span>}
            {trend && (
              <span
                className={`ml-auto flex-shrink-0 text-xs font-medium ${trendClass[trendDirection] || trendClass.flat}`}
                data-testid={`metric-strip-trend-${key}`}
              >
                {trend}
              </span>
            )}
          </div>
          {metric.historyField && <MetricHistory compact points={metricPoints(readPath(record, metric.historyField))} title={label}/>}
          {overview && metric.progressField && (() => {
            const percent = Number(readPath(record, metric.progressField));
            return Number.isFinite(percent) && percent >= 0 && percent <= 100 ? <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="bg-subtle my-2 h-1 max-w-[200px] overflow-hidden rounded"><div className="bg-status-green h-full" style={{width: `${percent}%`}} /></div> : null;
          })()}
          {displaySubText && !compactCards && (
            <div
              className={`text-text-3 mt-0.5 text-xs break-words ${
                compactCards ? 'truncate' : 'line-clamp-2'
              }`}
              data-testid={`metric-strip-subtext-${key}`}
              title={displaySubText}
            >
              {displaySubText}
            </div>
          )}
        </button>
      );
    });

  if (queue) {
    return <section data-testid={`metric-strip-${block.id || 'block'}`}
      className={points.length ? 'grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.8fr)_minmax(280px,1fr)]' : 'min-w-0'}>
      <MetricHistory points={points} title={getLocalizedText(history?.title || '', locale, t)}/>
      <div className="rounded-card border-border bg-panel shadow-card min-w-0 border p-3">
        {title && <h3 className="text-text mb-1 px-2 py-1 text-sm font-semibold">{title}</h3>}
        <div data-testid="metric-strip" className={!points.length && cardColumns === 2
          ? 'grid grid-cols-1 gap-x-6 lg:grid-cols-2' : undefined}>{metricItems}</div>
      </div>
    </section>;
  }
  return (
    <section data-testid={`metric-strip-${block.id || 'block'}`} data-density={density}>
      {title && <h3 className="text-text-2 mb-2 text-sm font-medium">{title}</h3>}
      <div
        className={
          overview
            ? `overflow-hidden rounded-lg border border-border bg-panel grid ${configuredCardGridClass(cardColumns || 3, density === 'compact')}`
            : variant === 'chips'
            ? 'flex flex-wrap gap-2'
            : cardColumns
              ? `grid items-stretch gap-3 ${configuredCardGridClass(cardColumns, compactCards)}`
              : 'grid items-stretch gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6'
        }
        data-testid="metric-strip"
      >
        {metricItems}
      </div>
    </section>
  );
};

export default MetricStripBlockRenderer;

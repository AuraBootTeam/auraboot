/**
 * ComponentLoader - 动态组件加载器
 * 支持动态加载 Smart 组件,带缓存机制
 */

import React, { useState, useEffect, useMemo, type ComponentType } from 'react';
import Display from '~/ui/smart/display/Display';
import type { InitialPage } from '../../hooks/useSchemaLoader';
import type { UnifiedSchema } from '../../schemas/types';

// LRU-style component cache with max size
const MAX_CACHE_SIZE = 100;
const componentCache = new Map<string, ComponentType<any>>();
const nameResolutionCache = new Map<string, string>();

function cacheSet(key: string, value: ComponentType<any>) {
  if (componentCache.size >= MAX_CACHE_SIZE) {
    // Evict oldest entry (first key in insertion order)
    const firstKey = componentCache.keys().next().value;
    if (firstKey !== undefined) {
      componentCache.delete(firstKey);
    }
  }
  componentCache.set(key, value);
}

export function sanitizeRuntimeComponentProps<T extends Record<string, any>>(props: T): Partial<T> {
  if (!Object.prototype.hasOwnProperty.call(props, 'uiSchema')) return props;
  const { uiSchema: _ignored, ...runtimeProps } = props;
  return runtimeProps as Partial<T>;
}

// A cold form can mount hundreds of instances before the first import resolves.
// Share module work only, never instance props, and let a failed load retry.
const pending = new Map<string, Promise<ComponentType<any>>>();

function loadControl(name: string) {
  const active = pending.get(name);
  if (active) return active;
  const request = import('./runtime-component-loaders').then(async ({ getRuntimeComponentEntry }) => {
    const key = resolveComponentName(name, getRuntimeComponentEntry);
    const cached = componentCache.get(key);
    if (cached) return cached;
    const entry = getRuntimeComponentEntry(key) || getRuntimeComponentEntry(key.toLowerCase());
    if (!entry) throw new Error(`Unknown component: ${name} (normalized: ${key})`);
    const module = await entry.loader();
    const component = module[entry.exportName];
    if (!component) throw new Error(`Component ${key} not found in module export ${entry.exportName}`);
    cacheSet(key, component);
    return component;
  }).finally(() => pending.delete(name));
  pending.set(name, request);
  return request;
}

export async function prepareFormControls(schema: UnifiedSchema, initial: InitialPage, signal?: AbortSignal) {
  const fields = initial.settings?.metadata?.fields;
  if (schema.kind !== 'form' || (schema.profile && schema.profile !== 'admin') ||
      !schema.modelCode || initial.page?.modelCode !== schema.modelCode ||
      !Array.isArray(fields) || !fields.length || signal?.aborted) return;

  const { initialFormControls } = await import('./runtime-component-loaders');
  if (signal?.aborted) return;
  const names = initialFormControls(schema.blocks, fields);
  await Promise.allSettled(Array.from(names, name =>
    componentCache.has(nameResolutionCache.get(name) ?? name) ? undefined : loadControl(name),
  ));
}

export interface ComponentLoaderProps {
  componentName: string;
  props?: Record<string, any>;
  fallback?: React.ReactNode;
}

/**
 * ComponentLoader 组件
 */
export const ComponentLoader: React.FC<ComponentLoaderProps> = ({
  componentName,
  props = {},
  fallback = null,
}) => {
  // Keep the same subtree after a pending import resolves, even if a parent
  // re-renders. A live cache lookup here would remount it and drop focus.
  const Ready = useMemo(
    // Plain read-only facts must remain visible if the lazy control registry
    // fails to download after the record has already arrived.
    () => /^(smart)?display$/i.test(componentName)
      ? Display
      : componentCache.get(nameResolutionCache.get(componentName) ?? componentName),
    [componentName],
  );
  if (Ready) return <Ready {...sanitizeRuntimeComponentProps(props)} />;
  return <PendingControl key={componentName} componentName={componentName} props={props} fallback={fallback} />;
};

function PendingControl({ componentName, props = {}, fallback }: ComponentLoaderProps) {
  const [{ component: Component, error }, setResult] = useState<{
    component?: ComponentType<any>;
    error?: Error;
  }>({});

  useEffect(() => {
    let mounted = true;
    loadControl(componentName).then(
      component => { if (mounted) setResult({ component }); },
      err => {
        if (!mounted) return;
        setResult({ error: err instanceof Error ? err : new Error('Failed to load component') });
        console.error(`Failed to load component ${componentName}:`, err);
      },
    );
    return () => { mounted = false; };
  }, [componentName]);

  if (error) {
    return (
      <div className="alert alert-error">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          className="h-6 w-6 shrink-0 stroke-current"
          fill="none"
          viewBox="0 0 24 24"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="2"
            d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z"
          />
        </svg>
        <span>
          Failed to load {componentName}: {error.message}
        </span>
      </div>
    );
  }

  if (!Component) {
    return (
      fallback || (
        <div data-control-loading="" className="flex items-center justify-center p-4">
          <span className="loading loading-spinner loading-sm"></span>
          <span className="text-text-2 ml-2 text-sm">Loading {componentName}...</span>
        </div>
      )
    );
  }

  return <Component {...sanitizeRuntimeComponentProps(props)} />;
}

function resolveComponentName(
  name: string,
  hasRuntimeEntry: typeof import('./runtime-component-loaders').getRuntimeComponentEntry,
): string {
  const cached = nameResolutionCache.get(name);
  if (cached) return cached;

  const normalized = name.trim();
  const compact = normalized.replace(/[-_]/g, '');

  let result = normalized;
  if (hasRuntimeEntry(normalized)) {
    result = normalized;
  } else {
    const lower = normalized.toLowerCase();
    if (hasRuntimeEntry(lower)) {
      result = lower;
    } else if (compact && hasRuntimeEntry(compact)) {
      result = compact;
    } else if (compact && hasRuntimeEntry(compact.toLowerCase())) {
      result = compact.toLowerCase();
    } else {
      const compactLower = compact.toLowerCase();
      const smartName = normalized.startsWith('Smart')
        ? normalized
        : `Smart${normalized.charAt(0).toUpperCase()}${normalized.slice(1)}`;

      if (hasRuntimeEntry(smartName)) {
        result = smartName;
      } else if (compactLower) {
        const compactSmartName = compactLower.startsWith('smart')
          ? compactLower
          : `Smart${compactLower.charAt(0).toUpperCase()}${compactLower.slice(1)}`;
        if (hasRuntimeEntry(compactSmartName)) {
          result = compactSmartName;
        }
      }
    }
  }

  nameResolutionCache.set(name, result);
  return result;
}

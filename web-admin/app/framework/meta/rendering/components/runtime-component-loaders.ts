/**
 * Runtime Smart Component Loaders
 *
 * 根据组件元数据自动生成运行时加载器,避免重复维护映射。
 */

import { COMPONENT_RUNTIME_MANIFEST } from '~/framework/meta/registry/components/ComponentRuntimeManifest';
import type { ComponentRuntimeConfig } from '~/framework/meta/registry/components/ComponentConfig';
import type { BlockConfig } from '~/framework/meta/schemas/types';
import { resolveComponentByFieldMeta } from '../pages/formPage/formFieldMetadata';
import { getKernel } from '~/framework/kernel-runtime';

interface RuntimeEntry {
  loader: () => Promise<Record<string, any>>;
  exportName: string;
  componentName: string;
}

const moduleLoaders: Record<string, () => Promise<Record<string, any>>> = {
  '/app/ui/TimezoneSelect.tsx': () => import('~/ui/TimezoneSelect'),
  ...import.meta.glob([
    '/app/ui/smart/**/*.tsx',
    '!/app/ui/smart/**/__tests__/**',
    '!/app/ui/smart/**/*.{test,spec}.tsx',
  ]),
};

const runtimeEntryMap = new Map<string, RuntimeEntry>();

function registerFromManifest(type: string, runtime: ComponentRuntimeConfig) {
  const loader =
    moduleLoaders[runtime.modulePath] ??
    moduleLoaders[runtime.modulePath.replace('../../../../', '/app/')];
  if (!loader) {
    console.warn(`[RuntimeLoader] 未找到组件模块: ${runtime.modulePath} (type: ${type})`);
    return;
  }

  const exportName = runtime.exportName || runtime.componentName || 'default';
  const componentName = runtime.componentName || exportName || type;

  const entry: RuntimeEntry = {
    loader,
    exportName,
    componentName,
  };

  const aliases = new Set<string>();
  aliases.add(componentName);
  aliases.add(componentName.toLowerCase());
  aliases.add(type);
  aliases.add(type.toLowerCase());

  runtime.aliases?.forEach((alias) => {
    aliases.add(alias);
    aliases.add(alias.toLowerCase());
  });

  aliases.forEach((alias) => {
    if (alias) {
      runtimeEntryMap.set(alias, entry);
    }
  });
}

registerFromManifest('timezone', {
  componentName: 'TimezoneSelect',
  modulePath: '/app/ui/TimezoneSelect.tsx',
  exportName: 'default',
  aliases: ['timezone_select'],
});

Object.entries(COMPONENT_RUNTIME_MANIFEST).forEach(([type, runtime]) => {
  registerFromManifest(type, runtime);
});

export function getRuntimeComponentEntry(name: string): RuntimeEntry | undefined {
  const coreEntry = runtimeEntryMap.get(name);
  if (coreEntry) return coreEntry;
  const contribution = getKernel().contributionRegistry.getComponentLoader(name);
  if (!contribution) return undefined;
  const exportName =
    contribution.exportName || contribution.componentName || 'default';
  return {
    loader: contribution.load as () => Promise<Record<string, any>>,
    exportName,
    componentName: contribution.componentName || exportName || contribution.id,
  };
}

export function listRuntimeComponentNames(): string[] {
  const contributed = getKernel()
    .contributionRegistry.listDiagnostics()
    .filter(
      (diagnostic) =>
        diagnostic.kind === 'component-loader' &&
        diagnostic.status === 'registered',
    )
    .map((diagnostic) => diagnostic.id);
  return [...new Set([...runtimeEntryMap.keys(), ...contributed])];
}

// Only speculate on small built-ins referenced by unconditional form sections.
// Plugin loaders, complex controls and conditionally mounted fields stay lazy.
const basicControls = new Set(['SmartInput', 'SmartNumberInput', 'SmartTextarea', 'SmartSwitch', 'SmartDatePicker']);

export function initialFormControls(
  blocks: BlockConfig[] | undefined,
  fields: { code?: string; dataType?: string; extension?: unknown; dictCode?: string }[],
) {
  const metadata = new Map(fields.map(field => [field.code, field]));
  const controls = new Set<string>();
  for (const block of blocks ?? []) {
    if (block.blockType !== 'form-section' || block.visibleWhen || block.permissionCode) continue;
    for (const field of block.fields ?? []) {
      const meta = metadata.get(field.field);
      if (!meta || field.visibleWhen || meta.dictCode) continue;
      const name = field.component || resolveComponentByFieldMeta(
        field.dataType ?? meta.dataType, meta.extension as Record<string, unknown> | undefined,
      );
      if (name && basicControls.has(name)) controls.add(name);
    }
  }
  return controls;
}

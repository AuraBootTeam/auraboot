import { createRequire } from 'node:module';
import type { Plugin } from 'vite';

const id = 'virtual:auraboot-lucide';
const groupSize = 96;

// Use the installed package as the source of truth, including renamed icons and
// aliases. Keep SVG definitions out of the index used by synchronous hasIcon().
export function lucideCatalog(): Plugin {
  const library = createRequire(import.meta.url)('lucide-react');
  const canonical = new Map(Object.entries(library.icons).map(([key, icon]) => [icon, key]));
  const names = [...canonical.values()].sort();
  const aliases: Record<string, string> = {};
  for (const [key, icon] of Object.entries(library)) {
    const name = canonical.get(icon);
    if (name && key !== name && key !== 'Lucide' + name && key !== name + 'Icon') {
      aliases[key] = name;
    }
  }
  const groups: string[][] = [];
  for (let i = 0; i < names.length; i += groupSize) groups.push(names.slice(i, i + groupSize));
  return {
    name: 'auraboot-lucide-catalog',
    resolveId(source) {
      if (source === id || source.startsWith(id + '/')) return '\0' + source;
    },
    load(source) {
      if (source === '\0' + id) {
        const loaders = groups.map((_, i) => `() => import("${id}/LucideGroup${i}.js")`);
        return `export const aliases = ${JSON.stringify(aliases)};
          export const groups = new Map(${JSON.stringify(names)}.map((key, i) => [key, Math.floor(i / ${groupSize})]));
          export const loaders = [${loaders.join(',')}];`;
      }
      if (!source.startsWith('\0' + id + '/')) return;
      const group = Number(source.match(/LucideGroup(\d+)\.js$/)?.[1]);
      return `export { ${groups[group].join(',')} } from 'lucide-react';`;
    },
  };
}

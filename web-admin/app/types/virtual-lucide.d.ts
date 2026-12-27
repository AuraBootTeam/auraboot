declare module 'virtual:auraboot-lucide' {
  import type { LucideIcon } from 'lucide-react';
  export const aliases: Record<string, string>;
  export const groups: Map<string, number>;
  export const loaders: Array<() => Promise<Record<string, LucideIcon>>>;
}

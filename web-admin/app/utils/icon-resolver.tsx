/**
 * Resolves icon name strings (from menu config / plugin JSON) to Lucide React components.
 *
 * Accepts multiple naming conventions and maps them all to lucide-react:
 * - PascalCase (direct lucide names):        "LayoutDashboard"
 * - Tabler-style prefix:                     "IconWebhook" → "Webhook"
 * - Lucide-style prefix:                     "LucidePuzzle" → "Puzzle"
 * - kebab-case / Ant Design:                 "bar-chart"   → "BarChart"
 * - snake_case:                              "bar_chart"   → "BarChart"
 * - lowercase single word:                   "dashboard"   → "Dashboard" (via alias)
 *
 * No explicit whitelist: any lucide icon name works out of the box. Unknown
 * names fall back to a text abbreviation so plugins never crash on typos.
 */
import React from 'react';
import {
  Activity,
  Bell,
  BookOpen,
  Building,
  ChartNoAxesColumnIncreasing,
  ChevronDown,
  CirclePlay,
  Clock,
  Cloud,
  Code,
  Cpu,
  Database,
  FileQuestionMark,
  FileText,
  FolderKanban,
  GitMerge,
  Globe,
  Grid3x3,
  Hash,
  IdCard,
  Languages,
  LayoutDashboard,
  LayoutGrid,
  Link,
  List,
  ListTree,
  Network,
  PackageCheck,
  Palette,
  PanelLeftClose,
  PanelsTopLeft,
  Puzzle,
  Rocket,
  Search,
  SearchCheck,
  Send,
  Server,
  Settings,
  Settings2,
  Shield,
  ShieldCheck,
  Star,
  TrendingUp,
  User,
  Users,
  Wrench,
} from 'lucide-react';
import { aliases, groups, loaders } from 'virtual:auraboot-lucide';
import type { LucideProps } from 'lucide-react';

type IconComponent = React.ComponentType<LucideProps>;

// Aliases for legacy / non-lucide names used throughout existing plugins and bootstrap.
// Only include entries that cannot be derived by the normalization rules below.
const ALIASES: Record<string, string> = {
  appstore: 'LayoutDashboard',
  apartment: 'Building',
  book: 'BookOpen',
  Dashboard: 'LayoutDashboard',
  dashboard: 'LayoutDashboard',
  global: 'Globe',
  Global: 'Globe',
  layout: 'LayoutDashboard',
  login: 'User',
  partition: 'Network',
  Partition: 'Network',
  setting: 'Settings',
  table: 'List',
  team: 'Users',
  translation: 'Languages',
  Translation: 'Languages',
  thunderbolt: 'TrendingUp',
  tool: 'Wrench',
  'carry-out': 'PackageCheck',
  'clock-circle': 'Clock',
  'deployment-unit': 'GitMerge',
  'file-search': 'FileQuestion',
  field: 'Hash',
  rocket: 'Rocket',
  safety: 'Shield',
  project: 'FolderKanban',
  // Tabler-specific names that do not exist 1:1 in lucide
  IconRobot: 'Cpu',
  IconApi: 'Link',
  IconDashboard: 'LayoutDashboard',
  IconWebhook: 'Link',
  IconPlayerPlay: 'PlayCircle',
};

function toPascalCase(input: string): string {
  return input
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

function stripPrefix(name: string): string {
  if (name.startsWith('Icon') && name.length > 4 && name[4] === name[4].toUpperCase()) {
    return name.slice(4);
  }
  if (name.startsWith('Lucide') && name.length > 6 && name[6] === name[6].toUpperCase()) {
    return name.slice(6);
  }
  return name;
}

// Render the common shell synchronously, including during SSR.
const shell: Record<string, IconComponent> = {
  Activity,
  Bell,
  BookOpen,
  Building,
  ChartNoAxesColumnIncreasing,
  ChevronDown,
  CirclePlay,
  Clock,
  Cloud,
  Code,
  Cpu,
  Database,
  FileQuestionMark,
  FileText,
  FolderKanban,
  GitMerge,
  Globe,
  Grid3x3,
  Hash,
  IdCard,
  Languages,
  LayoutDashboard,
  LayoutGrid,
  Link,
  List,
  ListTree,
  Network,
  PackageCheck,
  Palette,
  PanelLeftClose,
  PanelsTopLeft,
  Puzzle,
  Rocket,
  Search,
  SearchCheck,
  Send,
  Server,
  Settings,
  Settings2,
  Shield,
  ShieldCheck,
  Star,
  TrendingUp,
  User,
  Users,
  Wrench,
};
const deferred = new Map<string, IconComponent>();

function lookup(rawName: string): string | undefined {
  const stripped = stripPrefix(rawName);
  for (const key of [
    ALIASES[rawName],
    rawName,
    stripped,
    toPascalCase(rawName),
    toPascalCase(stripped),
  ]) {
    if (typeof key !== 'string' || !key) continue;
    if (groups.has(key)) return key;
    if (Object.hasOwn(aliases, key)) return aliases[key];
    if (key.endsWith('Icon') && groups.has(key.slice(0, -4))) return key.slice(0, -4);
  }
}

function deferredIcon(name: string): IconComponent {
  const cached = deferred.get(name);
  if (cached) return cached;
  const Icon = React.lazy(async () => {
    try {
      const icons = await loaders[groups.get(name)!]();
      return { default: icons[name] };
    } catch {
      deferred.delete(name);
      return { default: Puzzle };
    }
  });
  deferred.set(name, Icon);
  return Icon;
}

/**
 * Resolve an icon name string to a React element.
 * Returns a Lucide icon if found, otherwise a text abbreviation in a circle.
 */
export function resolveIcon(
  iconName: string | undefined | null,
  menuName: string,
  size: number = 18,
): React.ReactElement {
  if (iconName) {
    const name = lookup(iconName);
    if (name) {
      const Eager = shell[name];
      if (Eager) return <Eager size={size} />;
      const Icon = deferredIcon(name);
      return (
        <React.Suspense
          fallback={
            <span aria-hidden style={{ display: 'inline-block', width: size, height: size }} />
          }
        >
          <Icon size={size} />
        </React.Suspense>
      );
    }
  }

  const char = (menuName || '?').charAt(0).toUpperCase();
  return (
    <span
      className="inline-flex items-center justify-center rounded bg-gray-200 text-xs font-medium text-gray-600 dark:bg-gray-600 dark:text-gray-300"
      style={{ width: size, height: size, fontSize: size * 0.6 }}
    >
      {char}
    </span>
  );
}

/**
 * Check if an icon name resolves to a known component.
 */
export function hasIcon(iconName: string | undefined | null): boolean {
  return !!iconName && !!lookup(iconName);
}

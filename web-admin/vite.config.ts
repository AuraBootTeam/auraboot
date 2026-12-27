import { compressedAssets } from './app/tooling/compressed-assets';
import { runtimeChunk, shellChunk } from './app/tooling/runtime-chunks';
import { lucideCatalog } from './app/tooling/lucide-catalog';
import { reactRouter } from '@react-router/dev/vite';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { defineConfig, normalizePath, type Plugin } from 'vite';
import tsconfigPaths from 'vite-tsconfig-paths';
import istanbul from 'vite-plugin-istanbul';

const e2eCoverageEnabled = process.env.E2E_COVERAGE === '1';
const bffProxyTarget = `http://127.0.0.1:${process.env.BFF_PORT || '3500'}`;
const apiDocsProxyTarget = process.env.PROXY_TARGET || process.env.SPRING_BOOT_URL || 'http://127.0.0.1:6443';
const allowedHosts = process.env.VITE_ALLOWED_HOSTS
  ?.split(',')
  .map((host) => host.trim())
  .filter(Boolean);
const viteCacheKey = (
  process.env.AURA_VITE_CACHE_KEY ||
  process.env.AURA_RUNTIME_NAME ||
  process.env.AURA_WORKSPACE_SLOT ||
  process.env.WEB_PORT ||
  process.env.VITE_PORT ||
  'local'
).replace(/[^a-zA-Z0-9._-]/g, '-');
const viteCacheDir = process.env.AURA_VITE_CACHE_DIR || `.vite/${viteCacheKey}`;
const coreWebAdminRoot = path.resolve(
  process.env.AURA_CORE_WEB_ADMIN_ROOT || process.cwd(),
);
// Resolve ECharts' transitive renderer through one physical path. Otherwise
// dependency optimization can retain both pnpm's symlink and real paths: line
// shapes then fail the canvas painter's `instanceof Path` check and vanish.
const chartRequire = createRequire(path.join(coreWebAdminRoot, 'package.json'));
const zrenderRoot = fs.realpathSync(path.dirname(chartRequire.resolve('zrender/package.json', {
  paths: [path.dirname(chartRequire.resolve('echarts/package.json'))],
})));
// DnD providers and sortable consumers must share one physical module instance.
// Thin compositions otherwise preserve pnpm symlink paths as separate contexts.
const dndSingletonAliases = ['@dnd-kit/core', '@dnd-kit/sortable', '@dnd-kit/utilities'].map((id) => {
  const manifest = fs.realpathSync(chartRequire.resolve(`${id}/package.json`));
  const metadata = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  return { find: new RegExp(`^${id}$`), replacement: normalizePath(
    fs.realpathSync(path.resolve(path.dirname(manifest), metadata.module)),
  ) };
});
const WEB_CONTRIBUTIONS_MODULE = 'virtual:auraboot-web-contributions';
const RESOLVED_WEB_CONTRIBUTIONS_MODULE = `\0${WEB_CONTRIBUTIONS_MODULE}`;
const contributionRoots = (process.env.AURA_WEB_CONTRIBUTION_ROOTS || '')
  .split(path.delimiter)
  .map((root) => root.trim())
  .filter(Boolean)
  .map((root) => path.resolve(root));
const contributionExtensions = [
  '',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.css',
  '.json',
  '/index.ts',
  '/index.tsx',
  '/index.js',
  '/index.jsx',
];

const resolveSourceCandidate = (root: string, relative: string) => {
  // The codebase uses ESM-style `.js` specifiers from TypeScript sources.
  // Vite normally maps those to `.ts`/`.tsx`; external source roots need the
  // same mapping before the tsconfig resolver sees the import.
  const relativeCandidates = [relative];
  if (/\.[cm]?jsx?$/.test(relative)) {
    relativeCandidates.push(relative.replace(/\.[cm]?jsx?$/, ''));
  }
  return relativeCandidates
    .flatMap((candidate) =>
      contributionExtensions.map((extension) =>
        path.join(root, `${candidate}${extension}`),
      ),
    )
    .find(
      (candidate) =>
        fs.existsSync(candidate) && fs.statSync(candidate).isFile(),
    );
};

const webCompositionPlugin: Plugin = {
  name: 'auraboot-web-composition',
  resolveId(id) {
    if (id === WEB_CONTRIBUTIONS_MODULE) {
      return RESOLVED_WEB_CONTRIBUTIONS_MODULE;
    }
    if (!id.startsWith('~/') || contributionRoots.length === 0) return null;
    const relative = id.slice(2);
    const coreCandidate = resolveSourceCandidate(
      path.join(coreWebAdminRoot, 'app'),
      relative,
    );
    // Resolve the core owner explicitly. External contribution files do not
    // share the composition tsconfig's directory, so delegating to a tsconfig
    // plugin makes `~/...` resolution depend on the importer's physical path.
    if (coreCandidate) return normalizePath(coreCandidate);
    const matches = contributionRoots
      .map((root) => resolveSourceCandidate(root, relative))
      .filter((candidate): candidate is string => Boolean(candidate));
    if (matches.length > 1) {
      throw new Error(
        `Enterprise contribution conflict for '${id}': ${matches.join(', ')}`,
      );
    }
    return matches[0] ? normalizePath(matches[0]) : null;
  },
  load(id) {
    if (id !== RESOLVED_WEB_CONTRIBUTIONS_MODULE) return null;
    const configured = process.env.AURA_WEB_CONTRIBUTION_MANIFEST;
    if (!configured) {
      return 'export const ENTERPRISE_PLUGINS = [];';
    }
    const manifestPath = path.resolve(configured);
    if (!fs.existsSync(manifestPath)) {
      throw new Error(
        `AURA_WEB_CONTRIBUTION_MANIFEST does not exist: ${manifestPath}`,
      );
    }
    return `export { ENTERPRISE_PLUGINS } from ${JSON.stringify(
      normalizePath(manifestPath),
    )};`;
  },
};

const e2eCoveragePlugin = e2eCoverageEnabled
  ? (istanbul({
      include: 'app/**/*',
      exclude: ['node_modules', 'tests', 'test-results'],
      extension: ['.js', '.ts', '.tsx'],
      requireEnv: false,
    }) as unknown as Plugin)
  : null;

const webCompositionKey = process.env.AURA_COMPOSITION_KEY;
if (webCompositionKey !== undefined && !/^sha256:[0-9a-f]{64}$/.test(webCompositionKey)) {
  throw new Error('AURA_COMPOSITION_KEY must be an exact SHA-256 identity');
}

export default defineConfig({
  define: {
    // react-draggable reads this optional Node debug flag during pointer gestures.
    'process.env.DRAGGABLE_DEBUG': false,
    __AURA_WEB_COMPOSITION_KEY__: JSON.stringify(webCompositionKey ?? null),
  },
  // node_modules is shared across AuraBoot worktrees, so keeping Vite's
  // optimizer cache there can mix stale React chunks between runtimes.
  cacheDir: viteCacheDir,
  plugins: [
    compressedAssets(),
    lucideCatalog(),
    e2eCoveragePlugin,
    tailwindcss(),
    reactRouter(),
    webCompositionPlugin,
    tsconfigPaths(),
  ].filter((plugin): plugin is Plugin => Boolean(plugin)),
  resolve: {
    dedupe: ['react', 'react-dom', '@dnd-kit/core', '@dnd-kit/sortable', '@dnd-kit/utilities'],
    alias: [{ find: /^@auraboot\/ui(?=\/|$)/, replacement: normalizePath(path.resolve(coreWebAdminRoot, '../packages/ui/src')) }, { find: /^zrender(?=\/|$)/, replacement: normalizePath(zrenderRoot) }, ...dndSingletonAliases],
  },
  server: {
    host: process.env.VITE_HOST || '0.0.0.0',
    port: Number(process.env.VITE_PORT || 5173),
    strictPort: true,
    allowedHosts,
    // Allow browser devtools/extensions to probe source modules in local dev
    // without tripping CORS errors on HEAD/GET requests.
    cors: true,
    fs: {
      allow: ['..', coreWebAdminRoot, ...contributionRoots,
        ...(process.env.AURA_WEB_COMPOSITION_ROOT ? [path.resolve(process.env.AURA_WEB_COMPOSITION_ROOT)] : []),
      ],
    },
    watch: {
      // NOTE: do NOT use bare `**/plugins/**` — that pattern also matches
      // `app/plugins/**` (the entire frontend plugin tree) and silently
      // disables HMR for every frontend plugin file (manifesting as "edits
      // never take effect until dev server restart"). Restrict the backend
      // plugins ignore to absolute / repo-relative paths.
      ignored: [
        '**/platform/**',
        '**/ios/**',
        '**/android/**',
        '**/docs/**',
        '**/tests/**',
        'tests/**',
        './tests/**',
        '**/test-results/**',
        'test-results/**',
        './test-results/**',
        '/plugins/**',
        '../plugins/**',
        '../../plugins/**',
        '**/scripts/**',
        '**/.gradle/**',
        '**/.git/**',
      ],
    },
    proxy: {
      // IM authenticates its own upgrade request; the HTTP BFF has no WS tunnel.
      '^/api/im/ws(?:\\?|$)': {
        target: apiDocsProxyTarget,
        ws: true,
        changeOrigin: true,
      },
      '^/(swagger-ui(?:/|$)|v3/api-docs(?:/|$))': {
        target: apiDocsProxyTarget,
        changeOrigin: true,
      },
      '^/oauth2/token$': {
        target: bffProxyTarget,
        changeOrigin: true,
        xfwd: true,
        secure: false,
      },
      '/api/notifications/stream': {
        target: bffProxyTarget,
        changeOrigin: true,
        // Preserve the browser-facing origin for BFF CSRF validation even
        // though changeOrigin rewrites Host to the internal BFF target.
        xfwd: true,
        secure: false,
        configure: (proxy, _options) => {
          console.log(`🔔 Proxying SSE /api/notifications/stream to BFF server`);
          proxy.on('proxyReq', (proxyReq, _req, _res) => {
            proxyReq.setHeader('Cache-Control', 'no-cache');
            proxyReq.setHeader('Connection', 'keep-alive');
          });
          proxy.on('proxyRes', (proxyRes, _req, _res) => {
            proxyRes.headers['cache-control'] = 'no-cache';
            proxyRes.headers['x-accel-buffering'] = 'no';
          });
        },
      },
      '^/api/': {
        target: bffProxyTarget,
        changeOrigin: true,
        xfwd: true,
        secure: false,
        configure: (_proxy, _options) => {
          console.log(
            `🔗 Proxying /api/* requests to BFF server at ${bffProxyTarget}`,
          );
        },
      },
    },
  },
  optimizeDeps: {
    // Pre-bundle deps pulled by lazy routes (page/report/dashboard designers) so
    // the dev server does not re-optimize mid-navigation — a re-optimization
    // reload aborts in-flight dynamic imports ("Failed to fetch dynamically
    // imported module"), which makes the designer golden suites flaky when run
    // cold/in isolation. Same rationale as the original react-grid-layout entry.
    include: [
      // Shared runtime packages must be ready before the first dynamic page.
      // Discovering these linked workspaces during navigation invalidates vendor
      // URLs and can strand the page on its skeleton with Outdated Optimize Dep.
      '@auraboot/runtime-kernel',
      '@auraboot/track',
      '@auraboot/plugin-sdk',
      '@auraboot/dsl-runtime/shared/services/http-client',
      // Lazy expression and telemetry imports must not trigger a navigation reload.
      '@jsep-plugin/object',
      '@opentelemetry/api',
      '@opentelemetry/core',
      '@opentelemetry/exporter-trace-otlp-http',
      '@opentelemetry/resources',
      '@opentelemetry/sdk-trace-base',
      '@opentelemetry/sdk-trace-web',
      'react',
      'react-dom',
      'react-dom/client',
      'react-router',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'tailwind-merge',
      'react-grid-layout',
      'react-grid-layout/legacy',
      'react-draggable',
      'react-resizable',
      '@xyflow/react',
      'html2canvas',
      'jsbarcode',
      'jspdf',
      // F11 (2026-07-20): echarts is only reached through LAZY chart components,
      // so in dev the first chart render triggered on-demand dep optimization and
      // Vite's "optimized dependencies changed. reloading" — a FULL PAGE RELOAD
      // that wipes React state. User-visible symptom: ask AuraBot for a chart and
      // the whole chat panel disappears mid-answer (live-reproduced; it is also
      // why the chat-bi golden could never see its canvas). Pre-bundling removes
      // the mid-session re-optimization entirely.
      'echarts',
      'echarts-wordcloud',
      'echarts-for-react',
      'zustand',
      'zustand/middleware',
      'zustand/middleware/immer',
      'immer',
      'decimal.js',
      '@dnd-kit/core',
      '@dnd-kit/sortable',
      '@dnd-kit/utilities',
      '@fullcalendar/daygrid',
      '@fullcalendar/interaction',
      '@fullcalendar/list',
      '@fullcalendar/react',
      '@fullcalendar/timegrid',
      '@radix-ui/react-checkbox',
      '@radix-ui/react-dialog',
      '@radix-ui/react-label',
      '@radix-ui/react-popover',
      '@radix-ui/react-select',
      '@radix-ui/react-slot',
      '@radix-ui/react-switch',
      '@tanstack/react-query',
      '@tanstack/react-virtual',
      // F12 (2026-08-24): the all-fields form reaches RichTextEditor lazily. Leaving its direct
      // Tiptap entries to Vite discovery caused "optimized dependencies changed" immediately
      // after the operator started typing, reloading the entire form and discarding local state.
      '@tiptap/extension-link',
      '@tiptap/extension-placeholder',
      '@tiptap/react',
      '@tiptap/starter-kit',
      '@heroicons/react/24/outline',
      '@heroicons/react/24/solid',
      // Lazy editor and Markdown routes must retain stable vendor URLs after startup.
      '@monaco-editor/react',
      'monaco-editor/esm/vs/editor/editor.api.js',
      'monaco-editor/esm/vs/basic-languages/sql/sql.contribution.js',
      'react-markdown',
      'remark-gfm',
      '@messageformat/core',
      'dayjs/plugin/relativeTime',
      'dayjs/plugin/timezone',
      'dayjs/plugin/utc',
      'class-variance-authority',
      'clsx',
      'dompurify',
      'gantt-task-react',
      'lucide-react',
      'papaparse',
      'sonner',
      'xlsx',
      'dayjs',
      'jsep',
      'ajv',
      'zod',
    ],
  },
  build: {
    modulePreload: false,
    target: 'esnext',
    minify: 'esbuild',
    cssCodeSplit: true,
    rollupOptions: {
      output: {
        codeSplitting: {
          groups: [
            // Group shared runtimes first so optional icons never own React.
            { name: 'preload-helper', test: /\0vite\/preload-helper\.js$/, priority: 40 },
            { name: 'react-runtime', test: /\/node_modules\/react\//, priority: 30 },
            {
              name: 'ui-runtime',
              test: /\/(?:app\/utils\/cn\.ts|node_modules\/react-dom\/index\.js)$/,
              priority: 25,
            },
            { name: 'icon-runtime', test: /\/lucide-react\/dist\/esm\/createLucideIcon\.js$/, priority: 20 },
            { name: shellChunk, debugName: 'shell-inputs', priority: 11 },
            { name: runtimeChunk, debugName: 'runtime-controls', priority: 10 },
            {
              debugName: 'vendors',
              name(id) {
                // Isolate heavy vendor libraries into separate chunks
                // so they are only loaded when the consuming route is visited.
                if (id.includes('node_modules/xlsx')) return 'vendor-xlsx';
                if (id.includes('node_modules/jspdf')) return 'vendor-jspdf';
                if (id.includes('node_modules/html2canvas')) return 'vendor-html2canvas';
                if (id.includes('node_modules/recharts') || id.includes('node_modules/d3-')) return 'vendor-charts';
                if (id.includes('node_modules/@dnd-kit')) return 'vendor-dnd-kit';
                if (id.includes('node_modules/reactflow') || id.includes('node_modules/@reactflow')) return 'vendor-reactflow';
                if (id.includes('node_modules/@bpmn-io') || id.includes('node_modules/bpmn-js')) return 'vendor-bpmn';
                if (id.includes('node_modules/@tanstack/react-virtual')) return 'vendor-virtual';
              },
            },
          ],
        },
      },
    },
  },
  // SSR: force-bundle CJS packages that don't work with ESM import
  ssr: {
    noExternal: ['gray-matter', '@mdx-js/mdx', 'remark-gfm', 'rehype-highlight', 'reading-time'],
  },
  logLevel: 'info',
});

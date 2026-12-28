import { extendedResources } from '../dsl/contracts.js';
import chalk from 'chalk';
import { readFileSync, existsSync, realpathSync } from 'fs';
import { resolve as resolvePath, isAbsolute, relative } from 'path';
import { log } from '../utils/logger.js';
import { loadPlugin, countResources } from '../utils/plugin-loader.js';
import { validateStructural } from '../validation/structural.js';
import { validateSemantic } from '../validation/semantic.js';

interface PublishOptions {
  target: string;
  user?: string;
  password?: string;
  yes?: boolean;
  conflictStrategy?: 'overwrite' | 'overwrite_safe' | 'skip' | 'error';
  agentTemplates?: string;
}

/**
 * Publish a plugin to the AuraBoot platform.
 */
export async function publishCommand(dir: string, options: PublishOptions): Promise<void> {
  try {
    const plugin = loadPlugin(dir);
    const resourceCount = countResources(plugin);

    // AURA_API_URL env var overrides the default --target so non-interactive
    // callers (CI, reset-and-init.sh) can retarget without editing the script.
    const envApiUrl = process.env.AURA_API_URL?.trim();
    const target = envApiUrl && envApiUrl.length > 0
      ? envApiUrl.replace(/\/$/, '')
      : options.target;
    options = { ...options, target };

    log.header(`Publishing: ${plugin.manifest.pluginId} v${plugin.manifest.version}`);
    log.dim(`Target: ${options.target}`);
    log.dim(`${resourceCount} resources`);
    log.blank();

    // Step 0: Validate before publish
    log.info('Running pre-publish validation...');
    const structural = validateStructural(plugin);
    if (structural.errorCount > 0) {
      log.error('Structural validation failed:');
      for (const msg of structural.messages.filter(m => m.severity === 'error')) {
        log.error(`  ${msg.message}`);
      }
      log.blank();
      log.error('Fix errors before publishing. Run "aura plugin validate" for full report.');
      process.exit(1);
    }

    const semantic = validateSemantic(plugin);
    if (semantic.errorCount > 0) {
      log.error('Semantic validation failed:');
      for (const msg of semantic.messages.filter(m => m.severity === 'error')) {
        log.error(`  ${msg.message}`);
      }
      log.blank();
      log.error('Fix errors before publishing. Run "aura plugin validate" for full report.');
      process.exit(1);
    }
    log.success('Validation passed');
    log.blank();

    // Step 1: Authenticate (prefer AURA_TOKEN env var to avoid lockouts on
    // repeated publish loops; fall back to email+password login).
    let token = process.env.AURA_TOKEN || '';
    if (token) {
      log.info('Using AURA_TOKEN from environment');
    } else {
      const email = options.user || process.env.AURA_USER || 'admin@auraboot.com';
      const password = options.password || process.env.AURA_PASSWORD || '';

      log.info(`Authenticating as ${email}...`);
      const loginResp = await fetch(`${options.target}/api/auth/login`, {
        method: 'post',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      if (!loginResp.ok) {
        log.error(`Authentication failed: ${loginResp.status}`);
        process.exit(1);
      }

      const loginData = await loginResp.json() as any;
      token = loginData.data?.jwt;
      if (!token) {
        log.error('Failed to get auth token');
        process.exit(1);
      }
      log.success('Authenticated');
    }

    // Step 2: Import using directory-sync API
    // Build the manifest in the extended format
    const manifest = buildExtendedManifest(plugin);
    assertImportable(manifest);

    log.info('Uploading manifest...');
    const importParams = new URLSearchParams({
      conflictStrategy: options.conflictStrategy ?? 'overwrite',
      autoPublishModels: 'true',
      autoPublishFields: 'true',
      autoPublishCommands: 'true',
      autoPublishPages: 'true',
    });
    if (options.agentTemplates) importParams.set('agentTemplateCodes', options.agentTemplates);
    const importResp = await fetch(
      `${options.target}/api/plugins/import/execute-direct?${importParams}`,
      {
        method: 'post',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify(manifest),
      },
    );

    if (!importResp.ok) {
      const errText = await importResp.text();
      log.error(`Import failed: ${importResp.status} — ${errText}`);
      process.exit(1);
    }

    const importResult = await importResp.json() as any;
    const data = importResult.data || importResult;

    if (data.success === false) {
      log.error(`Import failed: ${data.errorMessage || 'Unknown error'}`);
      if (data.errors) {
        for (const err of data.errors) {
          log.error(`  ${err}`);
        }
      }
      process.exit(1);
    }

    // Show results
    log.success('Import complete!');
    if (data.resourceCounts) {
      for (const [type, val] of Object.entries(data.resourceCounts)) {
        if (typeof val === 'object' && val !== null) {
          const parts = Object.entries(val as Record<string, number>)
            .filter(([, n]) => n > 0)
            .map(([action, n]) => `${n} ${action.toLowerCase()}`);
          if (parts.length > 0) log.dim(`${type}: ${parts.join(', ')}`);
        } else {
          log.dim(`${type}: ${val}`);
        }
      }
    }

    // Step 3: Register in Marketplace
    log.blank();
    log.info('Registering in Marketplace...');
    const publishResp = await fetch(`${options.target}/api/marketplace/publish`, {
      method: 'post',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify({
        pluginDir: dir,
        category: inferCategory(plugin.manifest.namespace),
      }),
    });

    if (publishResp.ok) {
      const publishData = await publishResp.json() as any;
      const mpId = publishData.data?.pluginId || plugin.manifest.pluginId;
      log.success('Marketplace registration complete!');
      console.log(chalk.dim(`Marketplace: ${options.target}/marketplace/${encodeURIComponent(mpId)}`));
    } else {
      log.warn(`Marketplace registration failed (${publishResp.status}) — plugin was still imported successfully`);
    }

    log.blank();
    const visitUrl = resolveVisitUrl(options.target, plugin.resourceFiles.get('menus') || []);
    if (visitUrl) {
      console.log(chalk.dim(`Visit: ${visitUrl}`));
    }

  } catch (e) {
    log.error((e as Error).message);
    process.exit(1);
  }
}

export function resolveVisitUrl(target: string, menus: any[]): string | null {
  const firstVisiblePath = menus.find(menu =>
    menu?.visible !== false
    && typeof menu?.path === 'string'
    && menu.path.trim().length > 0,
  )?.path.trim();
  if (!firstVisiblePath) return null;
  const path = firstVisiblePath.startsWith('/') ? firstVisiblePath : `/${firstVisiblePath}`;
  return `${target.replace(/\/$/, '')}${path}`;
}

function inferCategory(namespace: string): string {
  const mapping: Record<string, string> = {
    crm: 'crm', pe_crm: 'crm',
    sl: 'erp', sales: 'erp', pr: 'erp', procurement: 'erp', inv: 'erp', inventory: 'erp', prod: 'erp',
    fin: 'erp', finance: 'finance',
    pm: 'project-management',
    org: 'hr',
    acp: 'ai',
    pcba: 'industry', pcba_sol: 'industry', qo: 'industry', quarry_sol: 'industry',
  };
  return mapping[namespace] || 'utility';
}

/**
 * Inline DRL file content for rules that declare `ruleContentFile`.
 *
 * The backend `/api/plugins/import/execute-direct` endpoint consumes the
 * manifest as-is and does NOT re-resolve file references — so we must read
 * the DRL from disk and inline it into `ruleContent` before submission.
 *
 * Mirrors backend `PluginDirectoryLoader.inlineDrlContent`:
 * - both `ruleContent` and `ruleContentFile` set → reject
 * - path must stay within plugin directory (no `..` escape)
 * - missing file → throw
 */
export function inlineRuleContents(rules: any[], pluginDir: string): any[] {
  const pluginRoot = resolvePath(pluginDir);
  return rules.map((rule) => {
    const relPath: string | undefined = rule.ruleContentFile;
    if (!relPath || !String(relPath).trim()) {
      return rule;
    }
    const hasInline = typeof rule.ruleContent === 'string' && rule.ruleContent.trim().length > 0;
    if (hasInline) {
      throw new Error(
        `Rule '${rule.ruleCode}' declares both ruleContent and ruleContentFile — pick one`
      );
    }
    if (isAbsolute(relPath)) {
      throw new Error(
        `Rule '${rule.ruleCode}' ruleContentFile must be relative to plugin dir: ${relPath}`
      );
    }
    const drlPath = resolvePath(pluginRoot, relPath);
    const rel = relative(pluginRoot, drlPath);
    if (rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error(
        `Rule '${rule.ruleCode}' ruleContentFile escapes plugin directory: ${relPath}`
      );
    }
    if (!existsSync(drlPath)) {
      throw new Error(
        `Rule '${rule.ruleCode}' ruleContentFile not found: ${relPath}`
      );
    }
    const actual = realpathSync(drlPath);
    const location = relative(realpathSync(pluginRoot), actual);
    if (location.startsWith('..') || isAbsolute(location)) throw new Error('Rule file escapes plugin directory');
    const content = readFileSync(actual, 'utf8');
    const { ruleContentFile, ...inline } = rule;
    return { ...inline, ruleContent: content };
  });
}

export function buildExtendedManifest(plugin: ReturnType<typeof loadPlugin>): any {
  const extra: Record<string,any[]> = {};
  for (const [name,file,key] of extendedResources) {
    const alias = name === 'pageContribution' ? 'page-contributions' : name === 'notificationTemplate' ? 'notification-templates' : key;
    const candidates = [...new Set([file,key,alias])].filter(k => plugin.resourceFiles.has(k));
    const inline = (plugin.manifest as any)[key];
    if (new Set([...candidates.map(k => JSON.stringify(plugin.resourceFiles.get(k))), ...(inline?.length ? [JSON.stringify(inline)] : [])]).size > 1) throw new Error('Ambiguous resource sources for ' + key);
    const rows = candidates.length ? plugin.resourceFiles.get(candidates[0]) : inline;
    if (rows) extra[key] = rows;
  }
  const rawRules = extra.rules ?? [];
  const rules = inlineRuleContents(rawRules, plugin.dir);
  return {
    ...plugin.manifest,
    ...extra,
    models: plugin.resourceFiles.get('models') || [],
    fields: plugin.resourceFiles.get('fields') || [],
    modelFieldBindings: plugin.resourceFiles.get('bindings') || [],
    commands: plugin.resourceFiles.get('commands') || [],
    pages: plugin.resourceFiles.get('pages') || [],
    notificationTemplates: extra.notificationTemplates ?? [],
    automations: extra.automations ?? [],
    fieldMasks: extra.fieldMasks ?? [],
    decisionDefinitions: extra.decisionDefinitions ?? [],
    conditionFragments: extra.conditionFragments ?? [],
    eventPolicies: extra.eventPolicies ?? [],
    pageContributions: extra.pageContributions ?? [],
    publicResources: plugin.resourceFiles.get('publicResources') || [],
    publicQueries: plugin.resourceFiles.get('publicQueries') || [],
    permissions: plugin.resourceFiles.get('permissions') || [],
    roles: plugin.resourceFiles.get('roles') || [],
    capabilities: extra.capabilities ?? [],
    menus: plugin.resourceFiles.get('menus') || [],
    dicts: plugin.resourceFiles.get('dicts') || [],
    i18nResources: plugin.resourceFiles.get('i18n') || [],
    namedQueries: plugin.resourceFiles.get('named-queries') || [],
    savedViews: extra.savedViews ?? [],
    bindingRules: plugin.resourceFiles.get('bindingRules') || [],
    dashboards: extra.dashboards ?? [],
    processes: plugin.resourceFiles.get('processes') || [],
    rules,
    slaConfigs: extra.slaConfigs ?? [],
  };
}

// Validate the portable subset before uploading to the direct importer.
export function assertImportable(manifest:any) {
  const rules=new Map<string,any>();
  for(const r of manifest.rules ?? []) {
    if(rules.has(r.ruleCode)) throw new Error('Duplicate rule '+r.ruleCode);
    rules.set(r.ruleCode,r);
  }
  const keys=new Set<string>();
  for(const sla of manifest.slaConfigs ?? []) {
    if(keys.has(sla.slaKey)) throw new Error('Duplicate SLA '+sla.slaKey);
    keys.add(sla.slaKey);
    if(sla.businessCalendar || sla.suspendPolicy || sla.ruleBinding) throw new Error('Use the BPM package importer for '+sla.slaKey);
    const rule=rules.get(sla.deadlineValue);
    const values=sla.deadlineMode==='DURATION' ? [sla.deadlineValue] :
      sla.deadlineMode==='RULE' && rule ? [rule.onMatch,rule.otherwise] : [];
    if(!values.length || values.some(v=>!/^\d+$/.test(v) || Number(v)<1 || Number(v)>5256000))
      throw new Error('Invalid deadline or unresolved minute rule for '+sla.slaKey);
  }
}

import { deliveryTypes as types, impacts, bindingRuleId, capabilityId } from './impact.js';
import { createHash } from 'node:crypto';
import { valid, lt, gt } from 'semver';
import type { Command } from 'commander';
import { resolveBaseUrl, resolveToken } from '../client/auth.js';
import { loadPlugin, type PluginFiles } from '../utils/plugin-loader.js';
import { resolveGraph } from '../validation/dependencies.js';
import { validateStructural } from '../validation/structural.js';
import { validateSemantic } from '../validation/semantic.js';
import { validateGovernance } from '../validation/governance.js';
import { assertImportable, buildExtendedManifest } from './publish.js';
import { localFailure, localReport } from '../output/local-report.js';

export async function connect(opts: any) {
  const origin = resolveBaseUrl(opts.env);
  const url = new URL(origin);
  if (
    origin !== url.origin ||
    (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname))
  )
    throw new Error('Set AURA_API_URL to an HTTPS or loopback origin.');
  if (opts.target && opts.target !== origin) throw new Error('Target differs from configured API origin.');
  const token = resolveToken(opts);
  if (!token || !opts.expectTenant) throw new Error('Provide a session and --expect-tenant.');
  async function request(path: string, body?: object) {
    const response = await fetch(origin + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(60000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    const result = (await response.json()) as any;
    if (
      !response.ok ||
      (result.code != null && String(result.code) !== '0') ||
      result.data?.success === false ||
      result.success === false
    )
      throw new Error(path + ' HTTP ' + response.status + ' trace ' + response.headers.get('x-trace-id'));
    return result.data ?? result;
  }
  const me = await request('/api/auth/me');
  const tenant = String(me.user.tenantId);
  if (!me.user.tenantId || tenant !== opts.expectTenant) throw new Error('Unexpected tenant.');
  return { origin, tenant, request };
}
type Client = Awaited<ReturnType<typeof connect>>;

function canonical(value: any): any {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical(value[key])]),
  );
}
export const digest = (value: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');

function matches(want: any, actual: any): boolean {
  if (want === actual) return true;
  if (Array.isArray(want))
    return (
      Array.isArray(actual) && want.length === actual.length && want.every((v, i) => matches(v, actual[i]))
    );
  return (
    !!want &&
    !!actual &&
    typeof want === 'object' &&
    Object.keys(want).every((k) => matches(want[k], actual[k]))
  );
}

function index(type: string, rows: any[]) {
  const map = new Map<string, any>();
  for (const item of rows) {
    const key = type === 'requires' || type === 'provides' ? capabilityId(item) :
      type === 'binding_rule'
        ? bindingRuleId(item)
        : type === 'model_field_binding'
          ? [item.modelCode, item.fieldCode].join('/')
          : (item.code ??
            item.pageKey ??
            item.slaKey ??
            item.ruleCode ??
            item.processKey ??
            item.queryCode ??
            item.key);
    if (!key || map.has(key)) throw new Error('Ambiguous identity in ' + type);
    map.set(key, item);
  }
  return map;
}
type Change = { type: string; key: string; action: string; fields?: string[]; risks?: string[] };
export function compare(want: any, remote: Record<string, any[]>) {
  const changes: Change[] = [];
  for (const type of ['requires', 'provides']) {
    if (want[type]?.length && !Array.isArray(remote[type]))
      throw new Error('Cannot verify ' + type + ' without a capability export baseline.');
  }
  // Older runtimes import translations but cannot export their baseline.
  // Never turn that gap into an apparent creation or a verified no-op.
  if (want.i18nResources?.length && !Array.isArray(remote.i18n))
    throw new Error('Cannot verify i18nResources without a translation export baseline.');
  for (const row of [...(want.i18nResources ?? []), ...(remote.i18n ?? [])]) {
    if (!row || typeof row.key !== 'string' || !row.key.trim() || row.code != null)
      throw new Error('Cannot verify i18nResources without a unique translation key.');
  }
  for (const [key, items] of Object.entries(want)) {
    if (
      Array.isArray(items) &&
      items.length &&
      !Object.hasOwn(types, key) &&
      !['dependencies', 'requiredPermissions', 'tags'].includes(key)
    )
      throw new Error('Cannot verify ' + key);
  }
  for (const [name, type] of Object.entries(types)) {
    const old = index(type, remote[type] ?? []);
    for (const [key, item] of index(type, want[name] ?? [])) {
      const previous = old.get(key);
      old.delete(key);
      const keys = new Set(Object.keys(item));
      if (type === 'requires') keys.add('optional');
      if (previous) {
        for (const k of [
          'permissions',
          'permissionCode',
          'scopeType',
          'dataScopes',
          'isDefault',
          'constraints',
          'refTarget',
        ]) {
          if (previous[k] != null) keys.add(k);
        }
      }
      const fields = [...keys].filter((k) => {
        if (type === 'requires' && k === 'optional')
          return (item.optional ?? false) !== (previous?.optional ?? false);
        if (type === 'permission' && k === 'module') return false; // not exported by the DTO
        // DTO snapshots include nullable defaults. A removed non-null constraint
        // still changes the field, even if every retained property matches.
        if (type === 'field' && k === 'constraints' && previous?.constraints && item.constraints) {
          for (const [name, value] of Object.entries(previous.constraints)) {
            if (value != null && !Object.hasOwn(item.constraints, name)) return true;
          }
        }
        return !matches(item[k], previous?.[k]);
      });
      if (previous && !fields.length) continue;
      const risks = [];
      if (
        (type === 'role' && item.permissions?.some((p: string) => !previous?.permissions?.includes(p))) ||
        type === 'permission' ||
        (previous && type === 'command' && fields.includes('permissions')) ||
        (type === 'role' && fields.some((f) => /scope|default/i.test(f)))
      )
        risks.push('permission-expansion');
      if (
        (type === 'field' &&
          previous &&
          fields.some((k) => ['constraints', 'dataType', 'columnName', 'refTarget'].includes(k))) ||
        (type === 'model_field_binding' && item.required && !previous?.required)
      )
        risks.push('migration');
      changes.push({ type, key, action: previous ? 'update' : 'create', fields, risks });
    }
    for (const key of old.keys()) changes.push({ type, key, action: 'delete' });
  }
  for (const [type, items] of Object.entries(remote)) {
    if (items?.length && !Object.values(types).includes(type))
      throw new Error('Unsupported exported type ' + type);
  }
  return changes;
}

async function roleDrift(client: Client, roles: any[], desired: any[]) {
  const upgrades: { code: string; rolePid: string; before: string[]; after: string[] }[] = [];
  const drift: string[] = [];
  if (!roles?.length) return { drift, upgrades };
  const permissions = new Map<string, string>();
  function collect(nodes: any[]) {
    for (const p of nodes) {
      permissions.set(p.pid, p.code);
      collect(p.children ?? []);
    }
  }
  collect(await client.request('/api/permissions/tree'));
  const available = [];
  for (let current = 1; ; current++) {
    const page = await client.request('/api/roles?pageSize=100&pageNum=' + current);
    available.push(...page.records);
    if (available.length >= page.total) break;
    if (page.current !== current || !page.records.length) throw new Error('Incomplete role inventory.');
  }
  for (const role of roles) {
    const live = available.find((r) => r.code === role.code);
    const grants: string[] = live
      ? await client.request('/api/roles/' + encodeURIComponent(live.pid) + '/permissions')
      : [];
    if (
      !live ||
      !matches(grants.map((pid) => permissions.get(pid)).sort(), [...(role.permissions ?? [])].sort())
    )
      drift.push(role.code);
    else {
      const next = desired.find((r) => r.code === role.code);
      if (
        Array.isArray(role.permissions) &&
        Array.isArray(next?.permissions) &&
        !matches(role.permissions, next.permissions) &&
        !role.dataScopes &&
        !role.permissionPolicies &&
        !next.dataScopes &&
        !next.permissionPolicies &&
        !live.isSystem &&
        !live.isDefault &&
        live.status === 'active'
      ) {
        upgrades.push({
          code: role.code,
          rolePid: live.pid,
          before: role.permissions,
          after: next.permissions,
        });
      }
    }
  }
  return { drift, upgrades };
}

export function checkVersion(want: any, platform?: string) {
  if (!valid(want.version) || (want.dslVersion ?? 1) !== 1)
    throw new Error('Unsupported plugin or DSL version.');
  const { minPlatformVersion: min, maxPlatformVersion: max } = want;
  if (
    (min || max) &&
    (!platform ||
      !valid(platform) ||
      (min && (!valid(min) || lt(platform, min))) ||
      (max && (!valid(max) || gt(platform, max))))
  )
    throw new Error('Incompatible platform version ' + platform);
}

async function inspect(client: Client, want: any) {
  const { pluginId, version } = want;
  const installed = (await client.request('/api/plugins')).find((p: any) => p.pluginId === pluginId);
  if (installed && installed.namespace !== want.namespace)
    throw new Error('Namespace mismatch for ' + pluginId);
  const remote = installed
    ? await client.request('/api/plugins/resources/export?pluginId=' + encodeURIComponent(pluginId))
    : { i18n: [], requires: [], provides: [] };
  const changes = compare(want, remote);
  const { drift: grants, upgrades } = await roleDrift(client, remote.role, want.roles ?? []);
  const eligible = (c: Change) =>
    c.type === 'role' &&
    c.action === 'update' &&
    matches(['permissions'], c.fields) &&
    upgrades.some((u) => u.code === c.key);
  const blocked =
    changes.some(
      (c) =>
        c.action === 'delete' ||
        (c.risks?.includes('migration') && !!installed) ||
        (installed && c.type === 'role' && c.action === 'update' && !eligible(c)),
    ) ||
    !!grants.length ||
    (!!installed &&
      (installed.status !== 'installed' ||
        !valid(installed.version) ||
        lt(version, installed.version) ||
        (version === installed.version && changes.some((c) => !eligible(c)))));
  const state = Object.fromEntries(
    Object.entries(remote).map(([type, items]) => [
      type,
      [...index(type, items as any[])].sort(([a], [b]) => a.localeCompare(b, 'en')),
    ]),
  );
  return {
    pluginId,
    version,
    installed: installed?.version ?? null,
    changes,
    impacts: impacts(
      Object.fromEntries(Object.entries(types).map(([key, type]) => [key, remote[type]])),
      want,
      changes,
    ),
    grantDrift: grants,
    grantUpgrades: upgrades,
    pluginPid: installed?.pid,
    blocked,
    pending: blocked || !!changes.length || version !== installed?.version,
    desiredDigest: digest(want),
    liveDigest: digest(state),
  };
}

export async function planDelivery(dir: string, options: any) {
  const graph = resolveGraph(loadPlugin(dir), options.dependency ?? []);
  const manifests = graph.map((p: PluginFiles, i) => {
    for (const validate of [validateStructural, validateSemantic, validateGovernance]) {
      const result = validate === validateSemantic ? validateSemantic(p, graph.slice(0, i)) : validate(p);
      if (!result.valid)
        throw new Error(
          p.manifest.pluginId + ': ' + result.messages.find((m) => m.severity === 'error')?.message,
        );
    }
    const expanded = buildExtendedManifest(p);
    assertImportable(expanded);
    for (const [key, items] of p.resourceFiles) {
      if (items.length && key !== 'rules' && !Object.values(expanded).includes(items))
        throw new Error('Unmapped config resource ' + key);
    }
    return expanded;
  });
  const client = await connect(options);
  const platform = manifests.some((m) => m.minPlatformVersion || m.maxPlatformVersion)
    ? (await client.request('/actuator/info')).build.version
    : undefined;
  const steps = [];
  for (const manifest of manifests) {
    checkVersion(manifest, platform);
    steps.push(await inspect(client, manifest));
  }
  const context = { origin: client.origin, tenant: client.tenant, platform, steps };
  const plan = { ...context, planDigest: digest(context), verified: steps.every((s) => !s.pending) };
  return { client, plan, manifests };
}

export async function deliver(mode: string, dir: string, options: any) {
  const name = 'plugin.' + mode;
  try {
    const { client, plan, manifests } = await planDelivery(dir, options);
    if (mode === 'verify' && !plan.verified) {
      process.exitCode = 1;
      return localReport(name, {
        ...plan,
        ok: false,
        errorCount: 1,
        errors: [{ code: 'E-DRIFT', message: 'Target differs from desired state.' }],
      });
    }
    if (mode !== 'apply' || options.dryRun) return localReport(name, plan);
    if (!options.yes || options.approve !== plan.planDigest)
      throw new Error('Recheck plugin plan and pass --yes --approve <planDigest>.');
    if (plan.steps.some((s) => s.blocked))
      throw new Error('Blocked plan. Review deletes, migration, role drift or version conflicts.');
    if (!options.syncRoleGrants && plan.steps.some((s) => s.grantUpgrades.length))
      throw new Error('Review grantUpgrades and explicitly authorize with --sync-role-grants.');
    const applied = [];
    for (const [i, step] of plan.steps.entries()) {
      if (!step.pending) continue;
      if (digest(await inspect(client, manifests[i])) !== digest(step))
        throw new Error('Target changed. Replan.');
      const strategy = step.installed ? 'overwrite_safe' : 'error';
      if (step.installed !== step.version)
        await client.request(
          '/api/plugins/import/execute-direct?autoPublishModels=true&autoPublishFields=true&autoPublishCommands=true&autoPublishPages=true&conflictStrategy=' +
            strategy,
          manifests[i],
        );
      if (step.grantUpgrades.length) {
        const imported = await inspect(client, manifests[i]);
        if (
          imported.blocked ||
          imported.installed !== step.version ||
          imported.pluginPid !== step.pluginPid ||
          digest(imported.grantUpgrades) !== digest(step.grantUpgrades)
        )
          throw new Error('Role baseline changed. Replan.');
        const count = await client.request('/api/plugins/role-grants/upgrade', {
          tenant: client.tenant,
          pluginId: step.pluginId,
          pluginPid: step.pluginPid,
          version: step.version,
          changes: step.grantUpgrades,
        });
        if (count !== step.grantUpgrades.length) throw new Error('Incomplete role upgrade.');
      }
      if ((await inspect(client, manifests[i])).pending)
        throw new Error('Readback mismatch for ' + step.pluginId + '. Run plugin verify before retrying.');
      applied.push(step.pluginId);
    }
    const after = await planDelivery(dir, options);
    if (!after.plan.verified) throw new Error('Final verification failed. Review plugin verify.');
    localReport(name, { ...after.plan, applied });
  } catch (error) {
    localFailure(name, 'E-DELIVERY', error);
  }
}

export function registerDelivery(plugin: Command) {
  plugin
    .command('impact [dir]')
    .description('Trace field, command and permission changes offline')
    .requiredOption('--against <dir>')
    .action((dir, opts) => {
      try {
        const before = buildExtendedManifest(loadPlugin(opts.against));
        const after = buildExtendedManifest(loadPlugin(dir ?? '.'));
        if (!before.pluginId || before.pluginId !== after.pluginId || before.namespace !== after.namespace)
          throw Error('Plugin identity mismatch');
        localReport('plugin.impact', { pluginId: after.pluginId, impacts: impacts(before, after) });
      } catch (e) {
        localFailure('plugin.impact', 'E-IMPACT', e);
      }
    });
  for (const mode of ['plan', 'apply', 'verify'])
    plugin
      .command(mode + ' [dir]')
      .description(mode + ' versioned resources against a pinned tenant')
      .requiredOption('--expect-tenant <id>')
      .option('--target <url>')
      .option('--dependency <dir>', 'Local plugin candidate', (v: string, a: string[]) => [...a, v], [])
      .option('--dry-run')
      .option('--yes')
      .option('--approve <planDigest>')
      .option('--sync-role-grants', 'Authorize reviewed changes to existing plugin-owned roles')
      .action((dir, opts) => deliver(mode, dir ?? '.', { ...plugin.parent!.opts(), ...opts }));
}

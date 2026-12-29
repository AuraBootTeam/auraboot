import { catalog } from '../dsl/contracts.js';
import { resolveTenantContext } from '../mcp/tenant-pin.js';

export async function probeDevelopment(baseUrl: string, token: string | null, expectedTenant?: string) {
  const pin = resolveTenantContext(token);
  const checks: Record<string, number | 'unreachable' | 'no-token'> = {};
  async function read(path: string, authenticated = true) {
    if (authenticated && !token) { checks[path] = 'no-token'; return null; }
    try {
      const res = await fetch(baseUrl + path, {
        headers: authenticated ? { Authorization: 'Bearer ' + token } : {},
        redirect: 'error', signal: AbortSignal.timeout(5000),
      });
      checks[path] = res.status;
      if (!res.ok) return null;
      const body = await res.json();
      return body?.data ?? body;
    } catch { checks[path] = 'unreachable'; return null; }
  }
  const [me, registry, info, health, bootstrap] = await Promise.all([
    read('/api/auth/me'), read('/api/dsl/registry'), read('/actuator/info', false),
    read('/actuator/health', false), read('/api/bootstrap/status', false),
  ]);
  const serverTenant = me?.user?.tenantId;
  const tenant = typeof serverTenant === 'string' || Number.isSafeInteger(serverTenant) ? String(serverTenant) : null;
  const tenantMatches = pin.kind === 'ok' && tenant === String(pin.ctx.tenantId) &&
    (!expectedTenant || tenant === expectedTenant);
  const codes = me?.permissions?.permissionCodes;
  const canImport = Array.isArray(codes) ? codes.includes('plugin.plugin.manage') : null;
  const local = catalog().version.registry;
  const remote = registry?.version ?? null;
  const compatible = remote === null ? null : remote === local && Array.isArray(registry?.enums?.BlockType);
  const platformVersion = info?.build?.version ?? null;
  const ok = health?.status === 'UP' && !!platformVersion && tenantMatches && compatible === true && canImport === true;
  return { ok, baseUrl, checks, platformVersion, systemMode: bootstrap?.mode ?? null,
    authenticated: !!me?.user, tenant, tenantName: me?.user?.tenantName ?? null, tenantMatches,
    permissions: { pluginImport: canImport }, registry: { local, remote, compatible },
    guidance: 'Read-only preflight. Confirm target ownership, tenant and authorization before any write.' };
}

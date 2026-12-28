import { writeReceipt } from '../utils/local-files.js';
import { createReadStream, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Command } from 'commander';
import type { ApiResponse } from '../client/api-client.js';
import { loadPlugin } from '../utils/plugin-loader.js';
import { buildResourceIndex } from '../utils/resource-index.js';
import { validateSemantic } from '../validation/semantic.js';
import { validateStructural } from '../validation/structural.js';
import { mergeResults } from '../validation/types.js';
import { loadDependencies } from '../validation/dependencies.js';
import { localFailure, localReport } from '../output/local-report.js';

const identifier = /^[a-zA-Z][\w.:-]{0,127}$/;
const validId = /^(?:[a-f0-9]{16}|[a-f0-9]{32})$/i;
const folder = () => join(homedir(), '.aura', 'traces');
function reason(status: number) {
  if (status === 401) return 'Refresh the session and check its tenant.';
  if (status === 403) return 'Check meta.command.execute, command grants and data scope.';
  if (status === 409 || status === 412) return 'Read the latest version before retrying.';
  if (status === 422 || status === 400) return 'Check required fields, state, references and validation rules.';
  if (status >= 500) return 'Inspect the failing phase in the backend trace.';
  return undefined;
}
export function recordExecution(code: string, response: ApiResponse) {
  const id = response.traceId;
  if (!id || !validId.test(id) || !identifier.test(code)) return;
  try {
    mkdirSync(folder(), { recursive: true, mode: 0o700 });
    writeReceipt(join(folder(), Buffer.from(id, 'hex').toString('hex') + '.json'), { commandCode: code, status: Number(response.status),
      ok: response.ok === true, at: new Date().toISOString() });
  } catch { console.error('Could not save local trace receipt. Use the server log to inspect the trace ID.'); }
}

export async function trace(id: string, log?: string) {
  if (!validId.test(id)) throw new Error('Expected an X-Trace-Id header (16 or 32 hex digits).');
  const path = join(folder(), id.toLowerCase() + '.json');
  const receipt = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
  let commandCode = identifier.test(receipt?.commandCode) && receipt?.commandCode ? receipt.commandCode : undefined;
  let status = Number(receipt?.status) || undefined;
  let failureCode, phase, matched = 0;
  if (log) {
    const lines = createInterface({ input: createReadStream(log, 'utf8'), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line.includes('[' + id + ',')) continue;
      matched++;
      failureCode ??= line.match(/\b(FIELD_WRITE_DENIED|CAS_VERSION_CONFLICT|PERMISSION_DENIED|VALIDATION_FAILED)\b/)?.[1];
      const code = line.match(/(?:Executing command: |\/api\/meta\/commands\/execute\/)([\w.:-]+)/)?.[1];
      if (code && identifier.test(code)) commandCode = code;
      const failed = line.match(/failed at phase ([a-zA-Z_]{1,48}):/);
      if (failed) phase = failed[1];
      const completed = line.match(/Completed (\d{3})\b/);
      if (completed) status = Number(completed[1]);
    }
    if (!matched) throw new Error('Trace ID not found in the supplied log.');
  } else if (!receipt) throw new Error('No CLI receipt. Pass --log with the authorized backend log for a browser trace.');
  return { traceId: id, commandCode, status, failureCode, failedPhase: phase, matchedLines: matched, guidance: failureCode === 'FIELD_WRITE_DENIED' ? 'Check related record field grants and data scope.' : reason(status ?? 0) };
}

export function diagnose(dir: string, kind: string, key: string, dependencies: string[] = []) {
  const plugin = loadPlugin(dir);
  const idx = buildResourceIndex(plugin);
  const deps = loadDependencies(plugin, dependencies);
  const validation = validateStructural(plugin);
  if (validation.valid) mergeResults(validation, validateSemantic(plugin, deps));
  const pages = idx.raw.pages;
  const refs = (page: any) => {
    const commands = new Set<string>();
    function visit(node: any) {
      if (!node || typeof node !== 'object') return;
      for (const [k, v] of Object.entries(node)) {
        if (['example', 'payload', 'context', 'defaultValue'].includes(k)) continue;
        if (/^(?:command|commandCode|\w+CommandCode)$/.test(k) && typeof v === 'string' && identifier.test(v)) commands.add(v);
        else visit(v);
      }
    }
    visit(page);
    return [...commands];
  };
  const page = pages.find(p => p.pageKey === key);
  const commands = kind === 'page' && page ? refs(page) : [key];
  const available = [idx, ...deps.map(buildResourceIndex)];
  if (kind === 'page' ? !page : !available.some(index => index.commands.has(key))) throw new Error('Unknown ' + kind + ' ' + key);
  const details = commands.map(code => {
    const cmd = available.map(index => index.commands.get(code)).find(Boolean);
    const model = cmd?.modelCode;
    const grants = cmd?.permissions ?? [];
    return { code, resolved: Boolean(cmd), model, type: cmd?.type, inputs: cmd?.inputFields ?? [],
      boundFields: available.flatMap(index => index.bindingsByModel.get(model) ?? []).map(b => b.fieldCode),
      permissions: grants, roles: (plugin.resourceFiles.get('roles') ?? [])
        .filter(role => role.permissions?.some((p: string) => grants.includes(p))).map(role => role.code),
      bindingRules: (plugin.resourceFiles.get('bindingRules') ?? []).filter(r => r.commandCode === code)
        .map(r => ({ type: r.ruleType, targetModel: r.targetModel, targetField: r.targetField })),
      computed: Object.keys(cmd?.computedFields ?? {}), validationRules: cmd?.validation?.rules?.map((r: any) => r.type),
      stateField: cmd?.stateField, fromStates: cmd?.fromStates, toState: cmd?.toState };
  });
  return { validation, data: { kind, key, pages: pages.filter(p => kind === 'page' ? p === page : refs(p).includes(key))
    .map(p => p.pageKey), commands: details, executionGrant: 'meta.command.execute' } };
}

export function registerDiagnostics(program: Command) {
  const group = program.command('diagnose').description('Inspect DSL execution paths offline');
  for (const kind of ['page', 'command']) group.command(kind + ' <code>')
    .option('-d, --dir <path>', 'Plugin directory', '.')
    .option('--dependency <dir>', 'Declared dependency', (d: string, list: string[]) => [...list, d], [])
    .action((key, opts) => {
      try {
        const result = diagnose(opts.dir, kind, key, opts.dependency);
        localReport('diagnose.' + kind, result.data, result.validation);
      } catch (e) { localFailure('diagnose.' + kind, 'E-DIAGNOSE', e); }
    });
  program.command('trace <requestId>').description('Correlate X-Trace-Id with command metadata without emitting payloads')
    .option('--log <file>', 'Authorized local backend log', process.env.AURA_BACKEND_LOG)
    .option('-d, --dir <path>', 'Also resolve the command against a plugin directory')
    .action(async (id, opts) => {
      try {
        const receipt = await trace(id, opts.log);
        const matched = opts.dir && receipt.commandCode ? diagnose(opts.dir, 'command', receipt.commandCode) : null;
        localReport('trace', { ...receipt, diagnosis: matched?.data }, matched?.validation);
      } catch (e) { localFailure('trace', 'E-TRACE', e); }
    });
}

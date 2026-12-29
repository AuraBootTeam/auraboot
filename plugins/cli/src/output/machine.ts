import { fork } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { fileURLToPath } from 'node:url';

// The MCP transport owns stdout for its entire lifetime.
export function machineArgs(args: string[]): boolean {
  let machine = process.env.AURA_AGENT_MODE === '1';
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (arg === '--agent-mode' || arg === '--json' || arg === '--format=json') machine = true;
    else if (arg === '--format') { if (args[++i] === 'json') machine = true; }
    else if (arg === '--token' || arg === '--env') i++;
    else if (!arg.startsWith('-')) positional.push(arg);
  }
  return machine && !(positional[0] === 'mcp' && positional[1] === 'serve');
}

function decode(raw: string) {
  const output = stripVTControlCharacters(raw).trim();
  if (!output) return {};
  try { return JSON.parse(output); } catch {
    const lines = output.split('\n');
    if (lines.length > 1) {
      try { return lines.map(line => JSON.parse(line)); } catch { /* Human progress lines. */ }
    }
    return { text: output };
  }
}

export function envelope(command: string, exit: number, raw: string, diagnostics: string) {
  const body = decode(raw);
  const object = body && typeof body === 'object' && !Array.isArray(body) ? body : { data: body };
  const ok = exit === 0 && object.ok !== false && object.success !== false;
  const detail = stripVTControlCharacters(diagnostics).trim() || object.message || object.error || object.text || 'Command failed';
  const type = /unknown option|missing required|missing argument|too many arguments|invalid argument|requires --/i.test(detail)
    ? 'E-USAGE' : exit === 5 || /HTTP 401|not authenticated/i.test(detail) ? 'E-AUTH'
    : exit === 3 || /forbidden|permission denied/i.test(detail) ? 'E-FORBIDDEN'
    : exit === 4 ? 'E-NOT-FOUND' : /already exists|conflict/i.test(detail) ? 'E-CONFLICT'
    : /fetch failed|ECONN|timeout/i.test(detail) ? 'E-CONNECTION' : 'E-COMMAND';
  const errors = Array.isArray(object.errors) ? object.errors.map((e: any) =>
    typeof e === 'string' ? { code: type, message: e } : { ...e, code: e?.code || type }) : [];
  if (!ok && !errors.length) errors.push({ code: type, message: String(detail) });
  const warnings = Array.isArray(object.warnings) ? object.warnings : [];
  return { ...object, schemaVersion: 1, command, ok, exitCode: ok ? 0 : exit || 1,
    errors, warnings, errorCount: errors.length, warningCount: warnings.length };
}

// Isolate legacy handlers that call process.exit directly. The parent emits a
// single complete document, including when Commander rejects arguments.
export async function runMachine(args: string[]) {
  const entry = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? '../program.ts' : '../program.js', import.meta.url));
  const argv = args;
  const child = fork(entry, ['--agent-mode', ...argv], {
    stdio: ['inherit', 'pipe', 'pipe', 'ipc'], env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined },
  });
  let command = 'aura', out = '', err = '';
  child.on('message', (msg: any) => { if (typeof msg?.command === 'string') command = msg.command; });
  child.stdout!.setEncoding('utf8').on('data', chunk => { out += chunk; });
  child.stderr!.setEncoding('utf8').on('data', chunk => { err += chunk; });
  child.on('error', error => { err += error.message; });
  const code = await new Promise<number>(resolve => child.once('close', status => resolve(status ?? 1)));
  const report = envelope(command, code, out, err);
  if (err) process.stderr.write(err);
  console.log(JSON.stringify(report));
  process.exitCode = report.exitCode;
}

import { requireAgent } from '../../client/agent-capabilities.js';
import { QueryFailedError } from '../../client/dynamic-query.js';
import chalk from 'chalk';
import { ApiClient, EXIT } from '../../client/api-client.js';
import { resolveOutputOptions, printOutput, printDetail, type ColumnDef } from '../../output/formatter.js';

interface RunsOptions {
  token?: string;
  env?: string;
  format?: string;
  agentMode?: boolean;
}

const RUN_COLUMNS: ColumnDef[] = [
  { key: 'pid', header: 'pid' },
  { key: 'agent_code', header: 'agent' },
  {
    key: 'status', header: 'status',
    color: (v) => v === 'completed' ? chalk.green(v) : v === 'failed' ? chalk.red(v) : chalk.yellow(v),
  },
  { key: 'started_at', header: 'started' },
  { key: 'duration_ms', header: 'DURATION(ms)' },
];

export async function runsListCommand(options: RunsOptions): Promise<void> {
  const client = new ApiClient(options);
  await client.requireAuth();
  await requireAgent(client);

  const opts = resolveOutputOptions(options);

  const resp = await client.get('/api/datasource/list', {
    datasourceId: 'nq:acp_recent_runs',
    maxItems: '20',
    format: 'records',
  });

  if (!resp.ok) {
    console.error(chalk.red(`Failed to list runs: ${resp.message}`));
    process.exit(EXIT.FAILURE);
  }

  const records = resp.data?.records || resp.data || [];
  printOutput(records, RUN_COLUMNS, opts);
}

export async function runsShowCommand(runPid: string, options: RunsOptions): Promise<void> {
  const client = new ApiClient(options);
  await client.requireAuth();
  await requireAgent(client);

  const opts = resolveOutputOptions(options);

  const resp = await client.get('/api/datasource/list', {
    datasourceId: 'nq:acp_run_detail',
    pid: runPid,
    format: 'records',
  });

  if (!resp.ok) {
    console.error(chalk.red(`Failed to fetch run: ${resp.message}`));
    process.exit(EXIT.FAILURE);
  }

  const records = resp.data?.records || resp.data || [];
  if (records.length === 0) {
    console.error(chalk.red(`Run not found: ${runPid}`));
    process.exit(EXIT.NOT_FOUND);
  }

  printDetail(records[0], opts);
}

type RunControl = 'progress' | 'pause' | 'instruction' | 'resume';
type Progress = { runPid: string; taskPid: string; state: string; step: number; pauseRequested: boolean };

async function readInstruction(input: NodeJS.ReadableStream): Promise<string> {
  if (input === process.stdin && process.stdin.isTTY) {
    throw new QueryFailedError('Pipe an instruction to this command or redirect a text file.');
  }
  let text = '';
  input.setEncoding('utf8');
  for await (const chunk of input) {
    text += chunk;
    if (text.length > 2002) throw new QueryFailedError('Instructions cannot exceed 2000 characters.');
  }
  const instruction = text.trim();
  if (!instruction || instruction.length > 2000) {
    throw new QueryFailedError('Provide 1 to 2000 characters on standard input.');
  }
  return instruction;
}

export async function runControlCommand(
  action: RunControl, runPid: string, options: RunsOptions, input: NodeJS.ReadableStream = process.stdin,
): Promise<void> {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(runPid)) throw new QueryFailedError('Invalid run ID.');
  const client = new ApiClient(options);
  await client.requireAuth();
  await requireAgent(client);
  const path = '/api/agent/run/' + runPid;
  const progress = await client.get<Progress>(path + '/progress');
  if (!progress.ok || !progress.data?.runPid || !progress.data.state) {
    throw new QueryFailedError(progress.message || 'Run progress unavailable.');
  }
  const current = progress.data;
  const output = resolveOutputOptions(options);
  if (action === 'progress') {
    printDetail(current, output);
    return;
  }
  // Only a read may follow a successor automatically. A delayed instruction must
  // never be applied to a different checkpoint.
  if (current.runPid !== runPid) {
    throw new QueryFailedError('This run has resumed. Check progress and select the active run explicitly.');
  }
  if (action === 'pause' ? current.state !== 'RUNNING' || current.pauseRequested : current.state !== 'WAITING_USER') {
    throw new QueryFailedError('Run is unavailable for this action. Check progress first.');
  }
  const body = action === 'instruction' ? { instruction: await readInstruction(input) } : {};
  const result = await client.post(path + '/' + action, body);
  if (!result.ok) throw new QueryFailedError(result.message || 'Run control failed.');
  printDetail({ runPid, action, accepted: true }, output);
}

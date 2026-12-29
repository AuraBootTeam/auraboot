import { toAgentErrorReport } from '../validation/agent-report.js';
import { createResult, type ValidationResult } from '../validation/types.js';

export function localReport(command: string, data: object, result: ValidationResult = createResult()): void {
  const report = toAgentErrorReport(result);
  console.log(JSON.stringify({ schemaVersion: 1, command, ...report, ...data }));
  if (!report.ok) process.exitCode = 1;
}

export function localFailure(command: string, code: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.log(JSON.stringify({ schemaVersion: 1, command, ok: false, errorCount: 1,
    warningCount: 0, errors: [{ code, message }], warnings: [] }));
  process.exitCode = 1;
}

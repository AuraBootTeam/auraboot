import { resolveCommandErrorMessage } from './commandResponseErrors';

export interface CommandRowIssue {
  list: string;
  rowId: string;
  field: string;
  message: string;
}

function rowIssues(raw: unknown): CommandRowIssue[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 256).flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const { list, rowId, field, message } = item;
    if (![list, rowId, field, message].every((v) => typeof v === 'string' && v.trim() && v.length <= 512)) return [];
    return [{ list, rowId, field, message }];
  });
}

/** Preserve classification for UI recovery without changing request dispatch. */
export class CommandExecutionError extends Error {
  readonly rowIssues: CommandRowIssue[];
  readonly httpStatus?: number;
  readonly code?: string;
  readonly context: { errorCode?: string };
  constructor(message: string, result: unknown) {
    super(message);
    this.name = 'CommandExecutionError';
    const body = result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
    const context =
      body.context && typeof body.context === 'object' && !Array.isArray(body.context)
        ? (body.context as Record<string, unknown>)
        : {};
    this.rowIssues = rowIssues(context.rowIssues);
    this.httpStatus = typeof body.httpStatus === 'number' ? body.httpStatus : undefined;
    this.code =
      typeof body.code === 'string' || typeof body.code === 'number'
        ? String(body.code)
        : undefined;
    this.context = {
      ...(typeof context.errorCode === 'string' ? { errorCode: context.errorCode } : {}),
    };
  }
}
export function commandExecutionError(
  result: unknown,
  command: string,
  t?: (key: string) => string,
  locale?: string,
): CommandExecutionError {
  return new CommandExecutionError(resolveCommandErrorMessage(result, command, t, locale), result);
}

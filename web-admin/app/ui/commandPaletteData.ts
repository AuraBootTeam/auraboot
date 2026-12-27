export interface RecordHit {
  pid: string;
  displayText: string;
  modelCode: string;
  modelName: string;
  path: string;
}

const RECENT_KEY = 'auraboot_recent_searches';
const MAX_RECENT = 8;

function getRecentStorage(): Storage | null {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return null;
  }
  return window.localStorage;
}

export function loadRecent(): string[] {
  const storage = getRecentStorage();
  if (!storage) return [];
  try {
    return JSON.parse(storage.getItem(RECENT_KEY) || '[]');
  } catch {
    storage.removeItem(RECENT_KEY);
    return [];
  }
}

export function saveRecent(items: string[]) {
  const storage = getRecentStorage();
  if (!storage) return;
  storage.setItem(RECENT_KEY, JSON.stringify(items.slice(0, MAX_RECENT)));
}

export function addRecent(keyword: string) {
  const list = loadRecent().filter((k) => k !== keyword);
  list.unshift(keyword);
  saveRecent(list);
}

/** Extract a human-readable display string from a dynamic record */
function extractDisplayText(record: any): string {
  // Try common display field patterns
  const candidates = [
    'name',
    'title',
    'code',
    'display_name',
    'subject',
    // PM patterns
    'pm_prj_name',
    'pm_task_title',
    // Generic patterns with common prefixes
  ];

  for (const key of candidates) {
    if (record[key]) return String(record[key]);
  }

  // Fallback: find first string field that looks like a name
  for (const [key, val] of Object.entries(record)) {
    if (
      typeof val === 'string' &&
      val.length > 0 &&
      val.length < 200 &&
      !key.endsWith('_id') &&
      !key.endsWith('_at') &&
      key !== 'pid' &&
      key !== 'id' &&
      key !== 'tenant_id' &&
      key !== 'created_by' &&
      key !== 'updated_by'
    ) {
      return val;
    }
  }

  return record.pid || 'Unknown';
}

/** Build a public navigation hit without leaking or accepting internal database ids. */
export function toRecordHit(
  record: unknown,
  modelCode: string,
  modelName: string,
): RecordHit | null {
  if (!record || typeof record !== 'object') return null;
  const row = record as Record<string, unknown>;
  if (typeof row.pid !== 'string' || !row.pid.trim()) return null;
  return {
    pid: row.pid,
    displayText: extractDisplayText(row),
    modelCode,
    modelName,
    path: `/p/${modelCode}/view/${encodeURIComponent(row.pid)}`,
  };
}

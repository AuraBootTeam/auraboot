/**
 * Report Designer Service
 * API client for the canonical report-definition store
 */

import { ReportRendererUnavailable } from './exportFailure';
import type { ReportDocument } from '../contract/report';

const REPORT_DEFINITIONS_API = '/api/report-definitions';

interface ApiResponse<T> {
  code: number | string;
  message: string;
  desc?: string;
  context?: { messageKey?: string };
  data: T;
}

interface ReportDefinitionRecord {
  pid: string;
  code?: string;
  title?: string;
  profile?: string;
  status?: string;
  version?: number;
  dsl?: ReportDocument;
}

// Keep internal diagnostics separate from user-visible server messages.
function reportError(response: Partial<ApiResponse<unknown>>, fallback: string) {
  const error = new Error(response.desc || response.message || fallback);
  const key = response.context?.messageKey;
  if (typeof key === 'string' && /^[A-Z_]{2,64}$/.test(key)) error.name = key;
  return error;
}

export async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers,
    },
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw Object.assign(reportError(error, `Request failed: ${response.status}`), {
      status: response.status,
    });
  }

  const result: ApiResponse<T> = await response.json();
  const code = typeof result.code === 'string' ? parseInt(result.code, 10) : result.code;
  if (code !== 0 && code !== 200) {
    throw reportError(result, 'Request failed');
  }

  return result.data;
}

function fromReportDefinition(record: ReportDefinitionRecord): {
  dsl: ReportDocument;
  pid: string;
  code?: string;
  version?: number;
} {
  if (!record.dsl) {
    throw new Error(`Report DSL not found for report-definition: ${record.pid}`);
  }
  return { dsl: record.dsl, pid: record.pid, code: record.code, version: record.version };
}

export const reportDesignerService = {
  async loadByPageKey(
    pageKey: string,
  ): Promise<{ dsl: ReportDocument; pid: string; code?: string; version?: number }> {
    return fromReportDefinition(
      await request<ReportDefinitionRecord>(
        `${REPORT_DEFINITIONS_API}/by-code/${encodeURIComponent(pageKey)}`,
      ),
    );
  },

  async loadByPid(
    pid: string,
  ): Promise<{ dsl: ReportDocument; pid: string; code?: string; version?: number }> {
    return fromReportDefinition(
      await request<ReportDefinitionRecord>(`${REPORT_DEFINITIONS_API}/${encodeURIComponent(pid)}`),
    );
  },

  async save(
    report: ReportDocument,
    target: { code: string } | { pid: string; revision: number },
  ): Promise<ReportDefinitionRecord> {
    const update = 'pid' in target;
    return request<ReportDefinitionRecord>(
      update
        ? REPORT_DEFINITIONS_API + '/' + encodeURIComponent(target.pid)
        : REPORT_DEFINITIONS_API,
      {
        method: update ? 'PUT' : 'POST',
        body: JSON.stringify({
          ...(update ? { revision: target.revision } : { code: target.code }),
          title: report.title,
          dsl: report,
        }),
      },
    );
  },

  /**
   * Export report as PDF via report export endpoint
   */
  async exportPdf(reportPid: string, parameters?: Record<string, unknown>): Promise<Blob> {
    const response = await fetch('/api/reports/export/pdf', {
      method: 'post',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reportPid, parameters, usageId: crypto.randomUUID() }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.desc || error.message || `PDF export failed: ${response.status}`);
    }

    return response.blob();
  },

  /**
   * Export report as Excel via report export endpoint
   */
  async exportExcel(reportPid: string, parameters?: Record<string, unknown>): Promise<Blob> {
    const response = await fetch('/api/reports/export/excel', {
      method: 'post',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reportPid, parameters, usageId: crypto.randomUUID() }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.desc || error.message || `Excel export failed: ${response.status}`);
    }

    return response.blob();
  },

  async exportMarkdown(reportPid: string, parameters?: Record<string, unknown>): Promise<Blob> {
    const response = await fetch('/api/reports/export/markdown', {
      method: 'post',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reportPid, parameters, usageId: crypto.randomUUID() }),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.message || `Markdown export failed: ${response.status}`);
    }
    return response.blob();
  },

  async exportHtml(reportPid: string, parameters?: Record<string, unknown>): Promise<Blob> {
    const response = await fetch('/api/reports/export/html', {
      method: 'post',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reportPid, parameters, usageId: crypto.randomUUID() }),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      if (response.status === 409 && error?.code === 'REPORT_RENDERER_NOT_CONFIGURED') {
        throw new ReportRendererUnavailable('HTML renderer is not configured');
      }
      throw new Error(error.message || `HTML export failed: ${response.status}`);
    }
    return response.blob();
  },

  /**
   * Export report as JSON via report export endpoint
   */
  async exportJson(reportPid: string, parameters?: Record<string, unknown>): Promise<Blob> {
    const response = await fetch('/api/reports/export/json', {
      method: 'post',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reportPid, parameters, usageId: crypto.randomUUID() }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.desc || error.message || `JSON export failed: ${response.status}`);
    }

    return response.blob();
  },
};

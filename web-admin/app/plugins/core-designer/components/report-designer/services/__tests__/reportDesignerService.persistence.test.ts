import { afterEach, describe, expect, it, vi } from 'vitest';
import { reportDesignerService } from '../reportDesignerService';
import type { ReportDocument } from '../../contract/report';
const report = { title: 'Sales', version: '2.1.0' } as ReportDocument;
const pid = 'report-1';
function response(data: unknown) {
  return new Response(JSON.stringify({ code: 0, data }), { status: 200 });
}
afterEach(() => vi.unstubAllGlobals());

describe('canonical report persistence', () => {
  it('updates the saved ID without changing its code or writing a page', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({ pid }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await reportDesignerService.save(report, { pid, revision: 5 })).toEqual({ pid });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/report-definitions/report-1');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual({ title: 'Sales', revision: 5, dsl: report });
  });
  it.each(['network', 'http', 'business'])('rejects a %s save failure', async (mode) => {
    const fetchMock = vi.fn();
    if (mode === 'network') fetchMock.mockRejectedValue(new Error('network'));
    else
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ code: 500, message: 'failed' }), {
          status: mode === 'http' ? 500 : 200,
        }),
      );
    vi.stubGlobal('fetch', fetchMock);
    await expect(reportDesignerService.save(report, { code: 'sales' })).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it.each(['pid', 'code'])('loads the complete DSL by %s from its only store', async (key) => {
    const fetchMock = vi.fn().mockResolvedValue(response({ pid, dsl: report }));
    vi.stubGlobal('fetch', fetchMock);
    const result =
      key === 'pid'
        ? await reportDesignerService.loadByPid(pid)
        : await reportDesignerService.loadByPageKey('sales');
    expect(result).toEqual({ pid, dsl: report });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      key === 'pid' ? '/api/report-definitions/report-1' : '/api/report-definitions/by-code/sales',
      expect.any(Object),
    );
  });
  it.each(['network', 'missing-dsl', 'not-found'])(
    'does not mask %s reads by code',
    async (mode) => {
      const fetchMock = vi.fn();
      if (mode === 'network') fetchMock.mockRejectedValue(new Error('network'));
      else
        fetchMock.mockResolvedValue(
          mode === 'missing-dsl' ? response({ pid }) : new Response('{}', { status: 404 }),
        );
      vi.stubGlobal('fetch', fetchMock);
      await expect(reportDesignerService.loadByPageKey('sales')).rejects.toThrow();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );
});

describe('report text artifacts', () => {
  it.each(['markdown', 'html'] as const)(
    'exports %s with current parameters and a unique receipt',
    async (format) => {
      const fetchMock = vi
        .fn()
        .mockImplementation(async () => new Response('artifact', { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);
      const exporter =
        format === 'markdown'
          ? reportDesignerService.exportMarkdown
          : reportDesignerService.exportHtml;
      await exporter('public-report-pid', { region: 'east' });
      await exporter('public-report-pid', { region: 'east' });
      const first = JSON.parse(fetchMock.mock.calls[0][1].body);
      const second = JSON.parse(fetchMock.mock.calls[1][1].body);
      expect(fetchMock.mock.calls[0][0]).toBe(`/api/reports/export/${format}`);
      expect(first).toEqual({
        reportPid: 'public-report-pid',
        parameters: { region: 'east' },
        usageId: expect.any(String),
      });
      expect(first.usageId).not.toBe(second.usageId);
    },
  );
  it.each(['markdown', 'html'] as const)('rejects permission denial for %s', async (format) => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ message: 'Denied' }), { status: 403 })),
    );
    const exporter =
      format === 'markdown'
        ? reportDesignerService.exportMarkdown
        : reportDesignerService.exportHtml;
    await expect(exporter('report-pid')).rejects.toThrow('Denied');
  });
});

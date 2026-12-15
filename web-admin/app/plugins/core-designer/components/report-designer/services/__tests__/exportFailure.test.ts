import { afterEach, expect, it, vi } from 'vitest';
import { reportDesignerService } from '../reportDesignerService';
import { exportFailureText, ReportRendererUnavailable } from '../exportFailure';

afterEach(() => vi.unstubAllGlobals());

it('identifies the renderer prerequisite only on the dedicated response', async () => {
  for (const status of [409, 403, 502]) {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
      JSON.stringify({code: 'REPORT_RENDERER_NOT_CONFIGURED', message: '/private/log'}), {status},
    )));
    const error = await reportDesignerService.exportHtml('r').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error instanceof ReportRendererUnavailable).toBe(status === 409);
    const copy = exportFailureText(error);
    expect(copy.zh.includes('渲染器')).toBe(status === 409);
    expect(copy.en.includes('Markdown')).toBe(status === 409);
    expect(JSON.stringify(copy)).not.toContain('/private');
  }
});

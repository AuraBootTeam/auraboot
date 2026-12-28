import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { artifactName, parseDownloadTiming, ReaderFile } from './DownloadDiagnostics';
vi.mock('./GridSetup', () => ({
  useLabel: () => (_zh: string, en: string) => en,
  buttonClass: 'link',
}));
const timing =
  'authorize;dur=2.254, connection;dur=0.007, query;dur=0.4, verify;dur=1, recheck;dur=2';
const job = {
  jobId: 'job-id',
  bytes: 3,
  format: 'xlsx',
  checksum: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  revision: 4,
  expiresAt: '2099-12-01T00:00:00Z',
  revoked: false,
  queueMs: 0,
  processingMs: 13,
};
const response = (id = 'job-id', body = 'abc') =>
  new Response(body, {
    headers: { 'Server-Timing': timing + ',secret;desc="hidden-value"', 'X-Report-Job': id },
  });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe('download diagnostics', () => {
  it('requires all stages exactly once', () => {
    expect(parseDownloadTiming(timing)?.connection).toBe(0.007);
    expect(parseDownloadTiming(null)).toBeUndefined();
    expect(parseDownloadTiming(timing + ',query;dur=4')).toBeUndefined();
    expect(parseDownloadTiming(timing.replace('2.254', '-1'))).toBeUndefined();
  });
  for (const [status, text] of [
    [403, 'Access denied'],
    [410, 'File unavailable'],
    [409, 'Job changed'],
  ] as const) {
    it('blocks stale responses ' + status, async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('hidden-value', { status })));
      render(<ReaderFile job={job} />);
      const button = screen.getByTestId('reader-download');
      expect(button.classList.contains('report-reader-primary')).toBe(true);
      fireEvent.click(button);
      await screen.findByText(new RegExp(text));
      expect(button).toBeDisabled();
      expect(document.body.textContent).not.toContain('hidden-value');
    });
  }
  for (const [id, body] of [
    ['other', 'abc'],
    ['job-id', 'abd'],
    ['job-id', 'ab'],
  ]) {
    it('does not save mismatched job, digest or length ' + id + body, async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(id, body)));
      const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      render(<ReaderFile job={job} />);
      fireEvent.click(screen.getByTestId('reader-download'));
      await screen.findByText(/Save blocked/);
      expect(save).not.toHaveBeenCalled();
    });
  }
  it('allows a manual retry of the original file and displays only safe metrics', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(response());
    vi.stubGlobal('fetch', fetcher);
    const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fixture');
    render(<ReaderFile job={job} />);
    const button = screen.getByTestId('reader-download');
    fireEvent.click(button);
    await screen.findByText(/Download interrupted/);
    fireEvent.click(button);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(fetcher.mock.calls.map((c) => c[0])).toEqual(
      Array(2).fill('/api/report-artifacts/job-id/content'),
    );
    fireEvent.click(screen.getByText('Download diagnostics'));
    expect(screen.getByText('Artifact connection').parentElement).toHaveTextContent('0.007 ms');
    expect(document.body.textContent).not.toContain('hidden-value');
  });
});

it('uses the UTF-8 artifact title and rejects unexpected filenames', () => {
  const name = '财务月报_v4_20261227-140000Z_cafee3280452.xlsx';
  const header = (s: string) => "attachment; filename*=UTF-8''" + encodeURIComponent(s);
  expect(artifactName(header(name), job)).toBe(name);
  for (const h of [
    null,
    header('../x.xlsx'),
    header('a.pdf'),
    header('a\nb.xlsx'),
    "attachment; filename*=UTF-8''%ff",
  ])
    expect(artifactName(h, job)).toBe('report-v4-job-id.xlsx');
});

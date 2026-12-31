import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { KnowledgePreview } from '../pages/aurabot/KnowledgePreview';

vi.mock('~/contexts/I18nContext', () => ({
  useI18n: () => ({ locale: 'en-US', t: (_key: string, _values: unknown, fallback: string) => fallback }),
}));

afterEach(() => vi.unstubAllGlobals());

describe('Knowledge preview', () => {
  function setup(response: unknown) {
    const onUpload = vi.fn().mockResolvedValue(true);
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => response });
    vi.stubGlobal('fetch', fetch);
    render(<KnowledgePreview kbPid="kb42" busy={false} onUpload={onUpload} />);
    fireEvent.click(screen.getByText(/Preview text/));
    const file = new File(['some text'], 'test.txt');
    fireEvent.change(screen.getByLabelText('Select a document to preview'), { target: { files: [file] } });
    return { fetch, onUpload, file };
  }

  it('previews without uploading and submits the same file only on confirmation', async () => {
    const { fetch, file, onUpload } = setup({ code: '0', data: {
      text: 'some text', characterCount: 9, chunkCount: 1, chunks: [{ index: 0, content: 'first chunk' }],
    } });
    await screen.findByText('some text');
    expect(fetch.mock.calls[0][0]).toBe('/api/ai/knowledge/kb42/documents/preview');
    expect(fetch.mock.calls[0][1].body.get('file')).toBe(file);
    expect(onUpload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Chunk #0'));
    expect(screen.getByText('first chunk')).toBeVisible();
    fireEvent.click(screen.getByText('Upload this file'));
    await waitFor(() => expect(screen.queryByText('some text')).toBeNull());
    expect(onUpload).toHaveBeenCalledWith([file]);
  });

  it('blocks empty text and discards without uploading', async () => {
    const { onUpload } = setup({ code: '0', data: { text: '', characterCount: 0, chunkCount: 0, chunks: [] } });
    await screen.findByText('No text found.');
    expect(screen.getByText('Upload this file')).toBeDisabled();
    fireEvent.click(screen.getByText('Discard preview'));
    expect(screen.queryByText('Upload this file')).toBeNull();
    expect(onUpload).not.toHaveBeenCalled();
  });

  it('reports parse errors and offers no upload for a failed preview', async () => {
    const { onUpload } = setup({ code: 'error' });
    await screen.findByRole('alert');
    expect(screen.queryByText('Upload this file')).toBeNull();
    expect(onUpload).not.toHaveBeenCalled();
  });
});

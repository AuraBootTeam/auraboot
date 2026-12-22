import { describe, expect, it } from 'vitest';
import { galleryImageUrl } from '../GalleryView';

describe('gallery images', () => {
  it('uses the first image in a native file list, including serialized read-back', () => {
    const value = [{ fileId: 'one', name: 'contract.pdf' }, { fileId: 'two', name: 'photo.PNG' }];
    expect(galleryImageUrl(value)).toBe('/api/file/download/two');
    expect(galleryImageUrl(JSON.stringify(value))).toBe('/api/file/download/two');
  });
  it('does not render invalid JSON, empty attachments or PDFs as images', () => {
    for (const value of ['[]', null, '[broken', [{ name: 'contract.pdf', fileId: 'one' }]]) {
      expect(galleryImageUrl(value)).toBeUndefined();
    }
  });
  it('preserves scalar images', () => {
    expect(galleryImageUrl('/photo.png')).toBe('/photo.png');
  });
});

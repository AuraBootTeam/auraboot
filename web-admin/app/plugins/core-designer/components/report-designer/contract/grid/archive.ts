import type { components } from '~/generated/internal-api/schema';
import type { WorkbookProof } from '../report';
import { request } from '../../services/reportDesignerService';
import { structure, suggest, type SharedMapping } from './workbookProof';
import type { importWorkbook } from './excel';

const api = '/api/report-workbooks';
async function digest(bytes: ArrayBuffer) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((v) => v.toString(16).padStart(2, '0')).join('');
}

export async function planImport(parsed: Awaited<ReturnType<typeof importWorkbook>>, file: File) {
  const template = await digest(new TextEncoder().encode(structure(parsed)).buffer);
  const local = suggest(parsed);
  const shared = local.reuse ? [] : await request<SharedMapping[]>(api + '/mappings/' + template);
  const bytes = await file.arrayBuffer();
  return {
    plan: shared.length ? suggest(parsed, shared) : local,
    shared: shared.length > 0,
    template,
    bytes,
    digest: await digest(bytes),
  };
}

export async function seal(imported: Awaited<ReturnType<typeof planImport>>, proof: WorkbookProof) {
  const bytes = new Uint8Array(imported.bytes);
  let raw = '';
  for (let i = 0; i < bytes.length; i += 16384)
    raw += String.fromCharCode(...bytes.subarray(i, i + 16384));
  const receipt = await request<Required<components['schemas']['Receipt']>>(api, {
    method: 'POST',
    body: JSON.stringify({
      structure: imported.template,
      file: btoa(raw),
      digest: imported.digest,
      proof,
    }),
  });
  if (receipt.digest !== imported.digest) throw Error('WORKBOOK_DIGEST');
  return { ...proof, ...receipt };
}

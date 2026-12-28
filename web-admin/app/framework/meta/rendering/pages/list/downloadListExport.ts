import { ResultHelper } from '~/utils/type';

export async function downloadListExport(
  modelCode: string,
  format: 'xlsx' | 'csv',
  conditions: Array<{ field: string; operator: string; value: unknown }> | undefined,
  scope: 'selected' | 'filtered',
  keyword: string,
  selectedPids?: string[],
) {
  const res = await fetch(`/api/dynamic/${modelCode}/export`, {
    method: 'post',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      scope,
      format: format === 'xlsx' ? 'excel' : 'csv',
      conditions,
      selectedPids,
      keyword: keyword.trim() || undefined,
    }),
  });
  if (!res.ok) throw new Error('Export request failed');
  const data = await res.json();
  if (!ResultHelper.isSuccess(data) || !data.data?.downloadUrl) {
    throw new Error(data.desc || 'Export failed');
  }
  const link = document.createElement('a');
  link.href = data.data.downloadUrl;
  link.download = `${modelCode}_export.${format}`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

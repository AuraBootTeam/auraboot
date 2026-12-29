import { useState } from 'react';
import { useI18n } from '~/contexts/I18nContext';
import type { components } from '~/generated/internal-api/schema';

type Preview = Required<Omit<components['schemas']['TextPreview'], 'chunks'>> & {
  chunks: Required<Pick<components['schemas']['ChunkResult'], 'index' | 'content'>>[];
};

function validPreview(value: components['schemas']['ApiResponseTextPreview']['data']): value is Preview {
  return typeof value?.text === 'string' && typeof value.chunkCount === 'number' &&
    typeof value.characterCount === 'number' && Array.isArray(value.chunks) &&
    value.chunks.every(chunk => typeof chunk.index === 'number' && typeof chunk.content === 'string');
}

function ParsedContent({ content }: { content: string }) {
  if (!content.startsWith('# Sheet: ') || !content.includes('\n[Row ')) {
    return <pre className="whitespace-pre-wrap break-words p-2">{content}</pre>;
  }
  return content.split(/^# Sheet: /m).filter(Boolean).map((sheet, index) => {
    const [name, header, ...lines] = sheet.split('\n');
    return <table key={index} className="w-full whitespace-nowrap text-left text-xs tabular-nums">
      <caption className="py-2 text-left font-medium">{name}</caption>
      <thead className="sticky top-0 bg-gray-100 text-gray-800">
        <tr>{header?.split('\t').map((cell, i) =>
          <th key={i} className="px-2 py-1.5" scope="col">{i === 0 ? '#' : cell}</th>)}</tr>
      </thead>
      <tbody>{lines.filter(Boolean).map((row, i) =>
        <tr key={i} className="border-b">{row.split('\t').map((cell, j) =>
          <td key={j} className="border-r px-2 py-1">
            {j === 0 ? cell.replace(/^\[Row (\d+)\]$/, '$1') : cell}
          </td>)}</tr>)}</tbody>
    </table>;
  });
}

export function KnowledgePreview({ kbPid, busy, onUpload }: {
  kbPid: string;
  busy: boolean;
  onUpload: (files: File[]) => Promise<boolean>;
}) {
  const { t, locale = 'en-US' } = useI18n();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState(false);
  const [item, setItem] = useState<{ file: File; data: Preview }>();
  const label = (key: string, en: string, zh: string) =>
    t('ai.knowledge.preview.' + key, undefined, locale.startsWith('zh') ? zh : en);

  async function preview(file: File) {
    setPending(true);
    setFailure(false);
    setItem(undefined);
    try {
      const body = new FormData();
      body.append('file', file);
      const response = await fetch(`/api/ai/knowledge/${kbPid}/documents/preview`, { method: 'POST', body });
      const result: components['schemas']['ApiResponseTextPreview'] = await response.json();
      if (!response.ok || result.code !== '0' || !validPreview(result.data)) throw new Error('Preview unavailable');
      setItem({ file, data: result.data });
    } catch {
      setFailure(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <details className="mb-4 min-w-0 rounded-lg border p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        {label('title', 'Preview text and chunks before upload', '入库前预览文本与切片')}
      </summary>
      <p className="my-2 text-gray-500">
        {label('hint', 'Up to 10 MiB. Preview includes text only, without image analysis or indexing.',
          '限 10 MiB。仅预览文本，不分析图片，不写入知识库。')}
      </p>
      <label className="inline-flex cursor-pointer rounded border px-3 py-1.5 focus-within:ring-2 focus-within:ring-blue-500">
        {label('file', 'Select a document to preview', '选择待预览文档')}
        <input className="sr-only" type="file" disabled={pending || busy}
          accept=".pdf,.docx,.pptx,.xlsx,.ppt,.xls,.md,.txt,.csv,.html"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void preview(file);
          }} />
      </label>
      {pending && <p role="status">{label('pending', 'Parsing…', '解析中…')}</p>}
      {failure && <p role="alert">{label('failure', 'Check file size and format, then retry.', '请检查文件大小和格式后重试。')}</p>}
      {item && <section className="mt-3 space-y-2">
        <p className="break-all font-medium">{item.file.name} · {item.data.characterCount} {label('chars', 'characters', '字符')}
          {' · '}{item.data.chunkCount} {label('chunks', 'chunks', '个切片')}</p>
        {(item.data.text.length < item.data.characterCount || item.data.chunks.length < item.data.chunkCount) &&
          <p>{label('partial', 'Showing up to 32,000 characters and 50 chunks.', '预览最多展示 32,000 字符和前 50 个切片。')}</p>}
        <div className="max-h-48 overflow-auto rounded border p-2"><ParsedContent content={item.data.text} /></div>
        <div className="max-h-72 overflow-auto">
          {item.data.chunks.map(chunk => <details key={chunk.index}>
            <summary className="cursor-pointer py-1">{label('chunk', 'Chunk', '切片')} #{chunk.index}</summary>
            <div className="overflow-auto"><ParsedContent content={chunk.content} /></div>
          </details>)}
        </div>
        {item.data.chunkCount === 0 && <p role="alert">{label('empty', 'No text found.', '未提取到文本。')}</p>}
        <button type="button" className="rounded bg-blue-600 px-3 py-2 text-white disabled:opacity-50"
          disabled={busy || item.data.chunkCount === 0}
          onClick={() => void onUpload([item.file]).then((ok) => { if (ok) setItem(undefined); })}>
          {label('submit', 'Upload this file', '上传此文件')}
        </button>
        <button type="button" disabled={busy} className="ml-3" onClick={() => setItem(undefined)}>
          {label('cancel', 'Discard preview', '取消预览')}
        </button>
      </section>}
    </details>
  );
}

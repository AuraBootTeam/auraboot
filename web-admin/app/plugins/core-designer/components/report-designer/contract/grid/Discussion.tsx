import { useState } from 'react';
import { request } from '../../services/reportDesignerService';
import { inputClass, buttonClass, useLabel } from './GridSetup';

type Note = { kind: string; page: number; text: string; mine: boolean; created: string };

export function Discussion({ job, page }: { job: string; page: number }) {
  const t = useLabel();
  const [notes, list] = useState<Note[]>(),
    [text, edit] = useState(''),
    [kind, set] = useState('NOTE'),
    [busy, wait] = useState(false),
    [failed, fail] = useState(false);
  async function refresh(post = false) {
    wait(true);
    fail(false);
    try {
      list(
        await request<Note[]>('/api/report-jobs/' + job + '/discussion', {
          method: 'POST',
          cache: 'no-store',
          body: post ? JSON.stringify({ kind, text, page }) : undefined,
        }),
      );
      if (post) edit('');
    } catch {
      list(undefined);
      fail(true);
    } finally {
      wait(false);
    }
  }
  return (
    <details
      data-testid="report-discussion"
      onToggle={(e) => {
        if (e.currentTarget.open) void refresh();
        else list(undefined);
      }}
    >
      <summary>{t('本版批注与结论', 'Version discussion')}</summary>
      <p>
        {t(
          '本版所有读者可见。请勿填写敏感数据。页码按发言时的筛选结果记录。',
          'All readers of this version can see these notes. Omit sensitive data. Pages reflect the original filters.',
        )}
      </p>
      <fieldset disabled={busy} className="flex flex-wrap gap-2">
        <select
          aria-label={t('批注类型', 'Note type')}
          className={inputClass}
          value={kind}
          onChange={(e) => set(e.target.value)}
        >
          <option value="NOTE">{t('批注', 'Note')}</option>
          <option value="CONCLUSION">{t('结论', 'Conclusion')}</option>
        </select>
        <textarea
          aria-label={t('批注内容', 'Note text')}
          className={inputClass}
          maxLength={1000}
          value={text}
          onChange={(e) => edit(e.target.value)}
        />
        <button
          type="button"
          className={buttonClass}
          disabled={!text.trim()}
          onClick={() => void refresh(true)}
        >
          {t('发布到本版', 'Post to version')}
        </button>
        <button type="button" className={buttonClass} onClick={() => void refresh()}>
          {t('刷新批注', 'Refresh notes')}
        </button>
      </fieldset>
      {failed && <p role="alert">{t('无法访问，请核对权限和有效期', 'Check access and expiry')}</p>}
      <ul className="max-h-60 overflow-auto">
        {notes?.map((n, i) => (
          <li className="break-all" key={i}>
            {n.mine && t('我 · ', 'Me · ')}
            {new Date(n.created).toLocaleString()} · P{n.page} ·{' '}
            {n.kind === 'NOTE' ? t('批注', 'Note') : t('结论', 'Conclusion')} · {n.text}
          </li>
        ))}
      </ul>
    </details>
  );
}

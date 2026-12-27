import { useState } from 'react';
import { buttonClass as btn, inputClass as input, useLabel } from './grid/GridSetup';

export function replacements(
  entries: { id: string; text: string; cell?: string }[],
  needle: string,
  substitute: string,
) {
  if (!needle || needle === substitute) return [];
  return entries
    .filter((e) => e.text.includes(needle))
    .map((e) => ({ ...e, after: e.text.split(needle).join(substitute) }));
}
export function FormulaReplace({
  entries,
  locate,
}: {
  entries: { id: string; text: string; cell?: string }[];
  locate: (id: string) => void;
}) {
  const t = useLabel();
  const [needle, find] = useState(''),
    [replacement, write] = useState(''),
    [overrides, read] = useState<Record<string, string>>({});
  const current = entries.map((e) => ({ ...e, text: overrides[e.id] ?? e.text }));
  const changes = replacements(current, needle, replacement);
  if (!entries.length) return null;
  return (
    <div data-testid="formula-replace" className="space-y-2 rounded-lg bg-slate-50 p-2">
      <div className="flex flex-wrap gap-2">
        <input
          aria-label={t('查找公式文本', 'Find formula text')}
          placeholder={t('查找公式文本', 'Find formula text')}
          className={input}
          value={needle}
          maxLength={128}
          onChange={(e) => {
            const form = e.currentTarget.form!;
            read(
              Object.fromEntries(
                entries.map((o) => [
                  o.id,
                  (form.elements.namedItem(o.id) as HTMLInputElement).value,
                ]),
              ),
            );
            find(e.target.value);
          }}
        />
        <input
          aria-label={t('替换为', 'Replace with')}
          placeholder={t('替换为', 'Replace with')}
          className={input}
          value={replacement}
          maxLength={128}
          onChange={(e) => write(e.target.value)}
        />
        <button
          className={btn}
          type="button"
          disabled={!changes.length || changes.some((c) => c.after.length > 4096)}
          onClick={(e) => {
            const form = e.currentTarget.form!;
            const data = new FormData(form);
            const next = replacements(
              entries.map((o) => ({ ...o, text: String(data.get(o.id)) })),
              needle,
              replacement,
            );
            if (JSON.stringify(next) !== JSON.stringify(changes)) {
              read(Object.fromEntries(entries.map((o) => [o.id, String(data.get(o.id))])));
              return;
            }
            for (const c of changes) {
              const field = form.elements.namedItem(c.id) as HTMLInputElement;
              field.value = c.after;
            }
            find('');
            write('');
          }}
        >
          {t('填入试算草稿', 'Stage for trial')} ({changes.length})
        </button>
      </div>
      {needle && (
        <ul className="max-h-48 overflow-auto">
          {changes.map((c) => (
            <li key={c.id} className="flex flex-wrap gap-2 break-all">
              {c.cell && (
                <button type="button" className={btn} onClick={() => locate(c.cell!)}>
                  {t('定位到画布', 'Locate on canvas')}
                </button>
              )}
              <code>{c.text}</code> → <code>{c.after}</code>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

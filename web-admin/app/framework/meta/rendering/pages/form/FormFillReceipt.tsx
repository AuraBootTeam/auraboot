import type { FormFillField, FormFillResult } from '../../formFill';

export function FormFillReceipt({
  receipt,
  fields,
  t,
  onUndo,
  inChat = false,
  onReview,
  currentValues,
  locale = 'en',
}: {
  receipt: FormFillResult;
  fields: FormFillField[];
  onUndo: () => void;
  inChat?: boolean;
  currentValues?: Record<string, unknown>;
  locale?: string;
  onReview?: (code: string, decision: 'accept' | 'keep' | 'revert') => void;
  t: (key: string, params?: Record<string, any>, fallback?: string) => string;
}) {
  const zh = locale.startsWith('zh');
  const labels = new Map(fields.map((field) => [field.code, field.label]));
  const count = Object.keys(receipt.applied).length;
  const reviews = Object.entries(receipt.reviews ?? {});
  const hasAmbiguity = reviews.some(([, review]) => review.status === 'ambiguous');
  const empty = fields.filter(
    (field) =>
      !field.locked && (receipt.values[field.code] == null || receipt.values[field.code] === ''),
  );
  return (
    <div
      role="status"
      data-testid="form-ai-fill-receipt"
      className={
        inChat
          ? 'rounded-control border-border bg-accent-weak mb-4 space-y-2 border p-4 text-sm'
          : 'rounded-control bg-accent-weak mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm'
      }
    >
      <p className="text-text font-medium">
        {count === 0 && hasAmbiguity
          ? t('ai.fill.review_pending')
          : t('ai.fill.review').replace('{count}', String(count))}
      </p>
      {count > 0 && (
        <p className="text-text-2">
          {Object.keys(receipt.applied)
            .map((code) => labels.get(code))
            .join('、')}
        </p>
      )}
      {inChat && (
        <p className="text-text-2">
          {t(
            'aurabot.formFill.draftOnly',
            undefined,
            'Only the draft changed. Existing values are preserved; save from the page after review.',
          )}
        </p>
      )}
      {inChat && empty.length > 0 && (
        <p className="text-text-2" data-testid="chat-form-fill-empty">
          {t('aurabot.formFill.empty', undefined, 'Still empty')}:{' '}
          {empty.map((field) => field.label).join('、')}
        </p>
      )}
      {onReview && !inChat && (receipt.conflicts.length > 0 || count > 0) ? (
        <details className="order-last basis-full rounded-md bg-white p-3" open>
          <summary className="cursor-pointer font-medium">
            {zh ? '逐项核对' : 'Review fields'}
          </summary>
          <div data-testid="form-ai-fill-conflicts" className="mt-2 divide-y">
            {Array.from(new Set([...receipt.conflicts, ...Object.keys(receipt.applied)])).map(
              (code) => {
                const conflict = receipt.conflicts.includes(code);
                const change = receipt.applied[code];
                const unchanged = Object.is(
                  currentValues?.[code],
                  conflict ? receipt.values[code] : change?.after,
                );
                const writable = fields.some((field) => field.code === code && !field.locked);
                if (!writable) return null;
                return (
                  <div key={code} className="flex flex-wrap items-center gap-2 py-2">
                    <strong>{labels.get(code)}</strong>
                    <span className="min-w-0 flex-1 break-words">
                      {String(conflict ? (currentValues?.[code] ?? '—') : (change.before ?? '—'))} →{' '}
                      {String(conflict ? receipt.suggestions[code] : change.after)}
                    </span>
                    {!unchanged && <small>{zh ? '已手动修改' : 'Edited manually'}</small>}
                    {conflict && (
                      <button
                        type="button"
                        className="rounded border px-2 py-1"
                        data-testid={'ai-keep-' + code}
                        onClick={() => onReview(code, 'keep')}
                      >
                        {zh ? '保留原值' : 'Keep current'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="text-accent rounded border px-2 py-1 disabled:opacity-40"
                      disabled={!unchanged}
                      data-testid={(conflict ? 'ai-accept-' : 'ai-revert-') + code}
                      onClick={() => onReview(code, conflict ? 'accept' : 'revert')}
                    >
                      {conflict ? (zh ? '采纳建议' : 'Accept') : zh ? '撤销此项' : 'Revert'}
                    </button>
                  </div>
                );
              },
            )}
          </div>
        </details>
      ) : (
        receipt.conflicts.length > 0 && (
          <p className="text-text-2" data-testid="form-ai-fill-conflicts">
            {t('ai.fill.conflicts')}:
            {receipt.conflicts.map((code) => (
              <span key={code} className="inline-block px-1 break-words">
                {labels.get(code)}：{String(receipt.suggestions[code])}
              </span>
            ))}
          </p>
        )
      )}
      {reviews.length > 0 && (
        <details
          className={
            inChat
              ? 'border-border rounded-control bg-surface border p-3'
              : 'text-accent open:bg-surface open:rounded-control open:order-last open:basis-full open:p-3'
          }
          open={hasAmbiguity && !inChat}
        >
          <summary className="text-text cursor-pointer font-medium">
            {t('ai.fill.evidence_details')}
          </summary>
          <ul className="mt-3 space-y-3" data-testid="form-ai-fill-evidence">
            {reviews.map(([code, review]) => (
              <li
                key={code}
                data-testid={`form-ai-review-${code}`}
                className="space-y-1 break-words"
              >
                <p className="text-text font-medium">
                  {labels.get(code)} ·{' '}
                  {t(review.status === 'ambiguous' ? 'ai.fill.ambiguous' : 'ai.fill.supported')}
                </p>
                {review.status === 'supported' && (
                  <p className="text-text-2">
                    {t('ai.fill.candidate')}：
                    {String(
                      receipt.suggestions[code] ??
                        receipt.applied[code]?.after ??
                        receipt.values[code],
                    )}
                  </p>
                )}
                {review.status === 'ambiguous' && review.reason && (
                  <p className="text-text-2">{t(`ai.fill.reason.${review.reason}`)}</p>
                )}
                <blockquote className="border-border-strong text-text-2 border-l-2 pl-3 whitespace-pre-wrap">
                  {review.quote}
                </blockquote>
              </li>
            ))}
          </ul>
          <p className="text-text-2 mt-3 text-xs">{t('ai.fill.evidence_hint')}</p>
        </details>
      )}
      {receipt.rejected.length > 0 && (
        <p className="text-text-2">
          {t('ai.fill.rejected').replace('{count}', String(receipt.rejected.length))}
        </p>
      )}
      {count > 0 && (
        <button
          type="button"
          data-testid="form-ai-fill-undo"
          onClick={onUndo}
          className={
            inChat
              ? 'rounded-control border-border-strong hover:bg-hover border px-3 py-1.5'
              : 'text-accent hover:bg-hover rounded-control ml-auto shrink-0 px-2 py-1 font-medium'
          }
        >
          {t('ai.fill.undo')}
        </button>
      )}
    </div>
  );
}

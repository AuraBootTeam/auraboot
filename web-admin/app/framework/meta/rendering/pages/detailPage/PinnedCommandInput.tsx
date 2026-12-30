import type { ButtonConfig } from '~/framework/meta/schemas/types';
import { isButtonDisabled } from '~/framework/meta/utils/buttonPermissions';
import { getLocalizedText } from '~/routes/_shared/dynamic-route-utils';
import type { DetailActionButtonsProps } from './DetailActionButtons';
import { canRenderDetailToolbarButton } from './detailLayoutValues';

export function pinnedField(
  button: ButtonConfig,
  allowed: DetailActionButtonsProps['hasPermission'],
  visible: DetailActionButtonsProps['evaluateVisibleWhen'],
) {
  const action = button.action;
  return !!button.pinnedInputField && !('overflow' in button && button.overflow) &&
    typeof action === 'object' && action?.type === 'command' &&
    action.inputFields?.some(f => f.type === 'text' && f.field === button.pinnedInputField) &&
    canRenderDetailToolbarButton(button, allowed) && visible(button.visibleWhen);
}

type Props = Pick<DetailActionButtonsProps, 'recordData' | 'actionLoading' | 'evaluateVisibleWhen' | 'handleAction' | 'locale' | 't'> &
  { button: ButtonConfig; label: string };

export function PinnedCommandInput({ button, recordData, actionLoading, evaluateVisibleWhen, handleAction, locale, t, label }: Props) {
  const action = button.action;
  if (!action || typeof action !== 'object' || action.type !== 'command') return null;
  const field = action.inputFields?.find(f => f.field === button.pinnedInputField);
  if (!field) return null;
  const disabled = isButtonDisabled(button, evaluateVisibleWhen, actionLoading);
  const title = getLocalizedText(field.label || label, locale, t);
  return (
    <form
      data-testid="pinned-command"
      className="print-hide sticky top-0 z-20 mb-4 flex min-w-0 items-center gap-2 rounded-lg border border-accent/30 bg-panel p-3 shadow-sm"
      onSubmit={event => {
        event.preventDefault();
        if (disabled) return;
        const form = event.currentTarget;
        const value = String(new FormData(form).get('scan') ?? '').trim();
        // Never pass scanner input through the expression resolver as a binding.
        if (value.includes('${')) {
          const input = form.elements.namedItem('scan') as HTMLInputElement;
          input.setCustomValidity(locale.startsWith('zh') ? '无法识别扫码内容，请重新扫码' : 'Invalid scan. Scan again.');
          input.reportValidity();
          input.select();
          return;
        }
        const inputFields = action.inputFields?.map(f => f === field && value ? { ...f, defaultValue: value } : f);
        form.reset();
        void handleAction({ ...button, action: { ...action, inputFields } }, recordData);
      }}
    >
      <label className="flex min-w-0 flex-1 items-center gap-2">
        <span className="text-text-2 hidden text-sm font-medium sm:block">{title}</span>
        <input name="scan" onInput={event => event.currentTarget.setCustomValidity('')} aria-label={title} autoComplete="off" disabled={disabled}
          placeholder={getLocalizedText(field.placeholder || title, locale, t)}
          className="border-border bg-subtle text-text focus:border-accent h-11 min-w-0 flex-1 rounded-md border px-3 text-sm" />
      </label>
      <button type="submit" disabled={disabled} data-testid={`toolbar-btn-${button.code}`}
        className="bg-accent h-11 shrink-0 rounded-md px-4 text-sm font-medium text-white disabled:opacity-50">{label}</button>
    </form>
  );
}

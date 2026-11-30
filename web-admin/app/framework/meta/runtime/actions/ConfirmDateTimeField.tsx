import { useRef, useState } from 'react';
import { CalendarDays } from 'lucide-react';
import { useI18n } from '~/contexts/I18nContext';
import { formatInTimezone, parseDateTimeInTimezone } from '~/shared/services/dateTimeFormatService';
import { getLocalizedText } from '~/framework/meta/runtime/expression/i18n-renderer';
import text from './FormDialog.i18n.json';

interface Props {
  id: string;
  field: string;
  label: string;
  value?: string;
  timezone: string;
  required?: boolean;
  invalid: boolean;
  seconds: boolean;
  onChange: (instant: string) => void;
  onEditingChange: (editing: boolean) => void;
}

const inputClass = 'border-border-strong bg-panel text-text focus:ring-accent min-h-10 min-w-0 w-full rounded-control border px-3 py-2 text-sm focus:outline-none focus:ring-2';

export function ConfirmDateTimeField({
  id, field, label, value, timezone, required, invalid, seconds, onChange, onEditingChange,
}: Props) {
  const { locale, t } = useI18n();
  const localize = (entry: keyof typeof text) => getLocalizedText(text[entry], locale, t);
  const [draft, setDraft] = useState<{ date: string; time: string } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const timeFormat = seconds ? 'HH:mm:ss' : 'HH:mm';
  const displayFormat = `YYYY-MM-DD ${timeFormat}`;
  const displayValue = value ? formatInTimezone(value, displayFormat, timezone) : '';
  const instant = draft ? parseDateTimeInTimezone(`${draft.date}T${draft.time}`, timezone) : '';
  const dateIsComplete = draft?.date.length === 10;
  const timeIsComplete = draft?.time.length === timeFormat.length;

  const close = () => {
    setDraft(null);
    onEditingChange(false);
    trigger.current?.focus();
  };

  return (
    <div>
      <button
        ref={trigger}
        id={id}
        data-testid={`form-dialog-field-${field}`}
        type="button"
        aria-label={displayValue ? `${label} · ${displayValue}` : label}
        aria-expanded={draft !== null}
        aria-controls={draft ? `${id}-picker` : undefined}
        aria-invalid={invalid}
        aria-describedby={required ? `${id}-required` : undefined}
        className={`${inputClass} flex items-center justify-between gap-3 text-left tabular-nums ${invalid ? 'border-red-500' : ''}`}
        onClick={() => {
          if (draft) { close(); return; }
          const [date = '', time = ''] = displayValue.split(' ');
          setDraft({ date, time });
          onEditingChange(true);
        }}
      >
        <span className={displayValue ? undefined : 'text-text-3'}>{displayValue || displayFormat}</span>
        <CalendarDays aria-hidden="true" size={16} className="shrink-0" />
      </button>
      {required && <span className="sr-only" id={`${id}-required`}>{localize('dateTimeRequired')}</span>}
      {draft && (
        <div id={`${id}-picker`} className="border-border bg-subtle mt-2 space-y-3 rounded-control border p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="min-w-0 text-sm">
              <label htmlFor={`${id}-date`} className="mb-1 block">{localize('dateTimeDate')}</label>
              <div className="relative">
                <input
                  id={`${id}-date`}
                  data-testid={`form-dialog-date-${field}`}
                  type="text"
                  placeholder="YYYY-MM-DD"
                  className={`${inputClass} pr-11`}
                  value={draft.date}
                  maxLength={10}
                  onChange={(event) => setDraft({ ...draft, date: event.target.value })}
                />
                <div className="focus-within:ring-accent absolute inset-y-1 right-1 flex w-9 items-center justify-center rounded-control focus-within:ring-2">
                  <CalendarDays aria-hidden="true" size={16} />
                  <input
                    type="date"
                    aria-label={localize('dateTimeChooseDate')}
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                    value={draft.date}
                    onClick={(event) => {
                      try {
                        event.currentTarget.showPicker?.();
                      } catch (error) {
                        if (!(error instanceof DOMException) || !['NotAllowedError', 'SecurityError'].includes(error.name)) throw error;
                      }
                    }}
                    onChange={(event) => setDraft({ ...draft, date: event.target.value })}
                  />
                </div>
              </div>
            </div>
            <label className="min-w-0 text-sm">
              <span className="mb-1 block">{localize('dateTimeTime')}</span>
              <input
                data-testid={`form-dialog-time-${field}`}
                type="text"
                className={inputClass}
                placeholder={timeFormat}
                value={draft.time}
                maxLength={timeFormat.length}
                onChange={(event) => setDraft({ ...draft, time: event.target.value })}
              />
            </label>
          </div>
          {dateIsComplete && timeIsComplete && !instant && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">{localize('invalidDateTimeEntry')}</p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {displayValue && (
              <button type="button" onClick={() => { onChange(''); close(); }} className="text-text-2 hover:bg-hover rounded-control px-3 py-2 text-sm">
                {localize('dateTimeClear')}
              </button>
            )}
            <button type="button" onClick={close} className="text-text-2 hover:bg-hover rounded-control px-3 py-2 text-sm">
              {localize('dateTimeCancel')}
            </button>
            <button
              type="button"
              data-testid={`form-dialog-date-confirm-${field}`}
              disabled={!instant || !timeIsComplete}
              onClick={() => { onChange(instant); close(); }}
              className="bg-accent enabled:hover:bg-accent-hover rounded-control px-3 py-2 text-sm text-white disabled:opacity-50"
            >
              {localize('dateTimeConfirm')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

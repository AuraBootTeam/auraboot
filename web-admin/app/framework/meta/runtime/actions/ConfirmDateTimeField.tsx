import { useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import dayjs, { type Dayjs } from 'dayjs';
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

const hours = Array.from({ length: 24 }, (_, value) => String(value).padStart(2, '0'));
const minutes = Array.from({ length: 60 }, (_, value) => String(value).padStart(2, '0'));

interface Draft {
  date: string;
  month: Dayjs;
  hour: string;
  minute: string;
  second: string;
}

export function ConfirmDateTimeField({
  id, field, label, value, timezone, required, invalid, seconds, onChange, onEditingChange,
}: Props) {
  const { locale, t } = useI18n();
  const localize = (entry: keyof typeof text) => getLocalizedText(text[entry], locale, t);
  const [draft, setDraft] = useState<Draft | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const timeFormat = seconds ? 'HH:mm:ss' : 'HH:mm';
  const displayFormat = `YYYY-MM-DD ${timeFormat}`;
  const displayValue = value ? formatInTimezone(value, displayFormat, timezone) : '';
  const timeParts = draft ? [draft.hour, draft.minute, ...(seconds ? [draft.second] : [])] : [];
  const complete = Boolean(draft?.date && timeParts.every(Boolean));
  const instant = draft && complete ? parseDateTimeInTimezone(`${draft.date}T${timeParts.join(':')}`, timezone) : '';
  const monthLabel = draft && new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long' }).format(draft.month.toDate());
  const weekdays = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });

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
          const [hour = '', minute = '', second = ''] = time.split(':');
          const today = formatInTimezone(new Date(), 'YYYY-MM-DD', timezone);
          setDraft({ date, month: dayjs(date || today).startOf('month'), hour, minute, second });
          onEditingChange(true);
        }}
      >
        <span className={displayValue ? undefined : 'text-text-3'}>{displayValue || displayFormat}</span>
        <CalendarDays aria-hidden="true" size={16} className="shrink-0" />
      </button>
      {required && <span className="sr-only" id={`${id}-required`}>{localize('dateTimeRequired')}</span>}
      {draft && (
        <div id={`${id}-picker`} className="border-border bg-subtle text-text mt-2 space-y-3 rounded-control border p-3">
          <div className="grid gap-4 sm:grid-cols-[1.4fr_1fr]">
            <section
              aria-label={localize('dateTimeChooseDate')}
              className="border-border bg-panel text-text rounded-control border p-2"
              data-testid={`form-dialog-calendar-${field}`}
              data-month={draft.month.format('YYYY-MM')}
            >
              <div className="mb-1 flex items-center justify-between text-sm font-medium">
                <button type="button" aria-label={localize('dateTimePreviousMonth')}
                  data-testid={`form-dialog-calendar-prev-${field}`}
                  onClick={() => setDraft({ ...draft, month: draft.month.subtract(1, 'month') })}
                  className="hover:bg-hover focus-visible:ring-accent flex size-8 items-center justify-center rounded-control focus-visible:ring-2">
                  <ChevronLeft size={16} aria-hidden="true" />
                </button>
                <span aria-live="polite">{monthLabel}</span>
                <button type="button" aria-label={localize('dateTimeNextMonth')}
                  data-testid={`form-dialog-calendar-next-${field}`}
                  onClick={() => setDraft({ ...draft, month: draft.month.add(1, 'month') })}
                  className="hover:bg-hover focus-visible:ring-accent flex size-8 items-center justify-center rounded-control focus-visible:ring-2">
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
              </div>
              <div className="grid grid-cols-7 gap-0.5 text-center text-xs">
                {Array.from({ length: 7 }, (_, index) => (
                  <span key={index} className="text-text-2 py-1.5">
                    {weekdays.format(Date.UTC(2026, 0, 5 + index))}
                  </span>
                ))}
                {Array.from({ length: (draft.month.day() + 6) % 7 }, (_, index) => (
                  <span key={`offset-${index}`} aria-hidden="true" />
                ))}
                {Array.from({ length: draft.month.daysInMonth() }, (_, index) => {
                  const date = draft.month.date(index + 1).format('YYYY-MM-DD');
                  const selected = draft.date === date;
                  return (
                    <button key={date} type="button" aria-label={date} aria-pressed={selected}
                      data-testid={`form-dialog-calendar-day-${field}-${date}`}
                      className={`focus-visible:ring-accent min-h-8 rounded-control tabular-nums focus-visible:ring-2 ${selected ? 'bg-accent text-white dark:text-panel' : 'text-text hover:bg-hover'}`}
                      onClick={() => setDraft({ ...draft, date })}>
                      {index + 1}
                    </button>
                  );
                })}
              </div>
            </section>
            <fieldset className="min-w-0 text-sm">
              <legend className="mb-2">{localize('dateTimeTime')}</legend>
              <div className="flex gap-2">
                {(['hour', 'minute', ...(seconds ? ['second' as const] : [])] as const).map((part) => {
                  const caption = localize({ hour: 'dateTimeHour', minute: 'dateTimeMinute', second: 'dateTimeSecond' }[part] as keyof typeof text);
                  return (
                    <label className="min-w-0 flex-1" key={part}>
                      <span className="sr-only">{caption}</span>
                      <select data-testid={`form-dialog-${part}-${field}`}
                        className={`${inputClass} px-2 tabular-nums`}
                        value={draft[part]} onChange={(event) => setDraft({ ...draft, [part]: event.target.value })}>
                        <option value="" disabled>{caption}</option>
                        {(part === 'hour' ? hours : minutes).map((option) => (
                          <option key={option} value={option}>{option}</option>
                        ))}
                      </select>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          </div>
          {complete && !instant && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">{localize('invalidDateTime')}</p>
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
              disabled={!instant}
              onClick={() => { onChange(instant); close(); }}
              className="bg-accent enabled:hover:bg-accent-hover rounded-control px-3 py-2 text-sm text-white dark:text-panel disabled:opacity-50"
            >
              {localize('dateTimeConfirm')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

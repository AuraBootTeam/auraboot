import { useId, useCallback, useRef, useState } from 'react';
import { useSmartText } from '~/utils/i18n';

type Item = { value: string; label: string };

export function SetupChoice({
  label,
  search,
  placeholder,
  value,
  onSelect,
  options,
  disabled,
  className,
}: {
  label: string;
  search: string;
  placeholder: string;
  value: string;
  onSelect: (value: string) => void;
  options: Item[];
  disabled?: boolean;
  className: string;
}) {
  const text = useSmartText();
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  const focusSearch = useCallback((node: HTMLInputElement | null) => node?.focus(), []);
  const term = query.trim().toLowerCase();
  const matches = options.filter((o) => o.label.toLowerCase().includes(term));
  const exact = matches.filter((o) => o.label.toLowerCase() === term);
  const candidate = exact.length === 1 ? exact[0] : matches.length === 1 ? matches[0] : undefined;
  const close = () => {
    setQuery('');
    setSearching(false);
    toggle.current?.focus();
  };
  const choose = (item: Item) => {
    if (!disabled && item.value !== value) onSelect(item.value);
    close();
  };
  return (
    <div className="grid min-w-0 gap-1 self-start">
      <div className="flex items-end gap-2">
        <label className="grid min-w-0 flex-1 gap-1">
          {label}
          <select
            className={className}
            disabled={disabled}
            value={value}
            onChange={(e) => {
              onSelect(e.target.value);
              setQuery('');
              setSearching(false);
            }}
          >
            <option value="">{placeholder}</option>
            {options.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          ref={toggle}
          className="rounded-md border px-2 py-1.5 text-sm text-blue-800 disabled:opacity-40"
          aria-label={search}
          aria-expanded={searching}
          aria-controls={searching ? id : undefined}
          disabled={disabled || !options.length}
          onClick={() => (searching ? close() : setSearching(true))}
        >
          {text({ zh: '查找', en: 'Find' })}
        </button>
      </div>
      {searching && (
        <div
          id={id}
          className="grid min-w-0 gap-1 rounded-md border bg-white p-2"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
              e.stopPropagation();
              e.preventDefault();
              close();
            }
          }}
        >
          <input
            type="search"
            aria-label={search}
            ref={focusSearch}
            className={className}
            value={query}
            disabled={disabled}
            placeholder={search}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
              e.stopPropagation();
              e.preventDefault();
              if (term && candidate) choose(candidate);
            }}
          />
          <span className="text-xs text-slate-600" role="status">
            {text({ zh: matches.length + ' 个匹配项', en: matches.length + ' matches' })}
            {term && candidate
              ? ' · ' + text({ zh: '回车选择', en: 'Enter to select' }) + ' ' + candidate.label
              : ''}
          </span>
          <div className="grid max-h-44 overflow-y-auto">
            {matches.map((o) => (
              <button
                key={o.value}
                type="button"
                disabled={disabled}
                className="rounded px-2 py-1 text-left text-sm hover:bg-blue-50 focus:bg-blue-50"
                onClick={() => choose(o)}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

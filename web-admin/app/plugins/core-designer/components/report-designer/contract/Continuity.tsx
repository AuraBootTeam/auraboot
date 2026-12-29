import {
  createContext,
  useContext,
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from 'react';
import { Maximize2, Minimize2, SlidersHorizontal, X } from 'lucide-react';
import type { Values, Value } from './panel/engine';
import { useLabel } from './grid/GridSetup';
import type { Dataset, Filter } from './report';
import './continuity.css';

export type Condition = { id: string; label: string; value: Value | null; amount?: boolean };
export const Continuity = createContext<{
  conditions: Condition[];
  publish: (conditions: Condition[]) => void;
  grid: (conditions: Condition[]) => void;
} | null>(null);
export function useConditions(items: Condition[], channel: 'publish' | 'grid' = 'publish') {
  const publish = useContext(Continuity)?.[channel];
  const key = JSON.stringify(items);
  useEffect(() => {
    if (!publish) return;
    publish(JSON.parse(key));
    return () => publish([]);
  }, [key, publish]);
}
export function visibleConditions(
  fields: { id: string; label: string }[],
  values: Values,
): Condition[] {
  return fields.flatMap((f) => {
    const v = values[f.id];
    return !v || (Array.isArray(v) && !v.length) ? [] : [{ id: f.id, label: f.label, value: v }];
  });
}
export function scopeFilters(
  conditions: Condition[],
  ds: Pick<Dataset, 'fields'>,
  mapping: Record<number, string> = {},
) {
  const buckets: { field: string; members: string[] }[] = [];
  const filters: Filter[] = [],
    missing: number[] = [];
  const ids = conditions.map(({ id }, index) => mapping[index] ?? id);
  conditions.forEach(({ value, amount }, i) => {
    const field = ds.fields.find((f) => f.id === ids[i]);
    if (
      !field ||
      ids.indexOf(ids[i]) !== i ||
      value === null ||
      (Array.isArray(value) && (!value.length || value.length > 256))
    ) {
      missing.push(i);
      return;
    }
    const add = (operator: Filter['operator'], v: string) =>
      filters.push({
        field: field.id,
        operator,
        value: { kind: 'literal', value: v },
        missing: 'reject',
      });
    if (Array.isArray(value) && value.length > 1) {
      if (
        field.type !== 'string' ||
        value.some((v) => !v || v.length > 256) ||
        buckets.some((b) => b.field === field.id)
      )
        missing.push(i);
      else buckets.push({ field: field.id, members: [...new Set(value)] });
    } else if (typeof value === 'object' && !Array.isArray(value)) {
      if (amount) {
        if (
          !['decimal', 'integer'].includes(field.type) ||
          ![value.start, value.end].every((v) => !v || /^-?\d+(?:\.\d+)?$/.test(v)) ||
          (!value.start && !value.end)
        ) {
          missing.push(i);
          return;
        }
        if (value.start) add('ge', value.start);
        if (value.end) add('le', value.end);
        return;
      }
      if (field.type === 'date' && value.start && value.end) {
        add('ge', value.start);
        add('le', value.end);
      } else missing.push(i);
    } else {
      const v = Array.isArray(value) ? value[0] : value;
      if (field.type === 'string' || (field.type === 'date' && /^\d{4}-\d\d-\d\d$/.test(v)))
        add('eq', v);
      else missing.push(i);
    }
  });
  return { filters, missing, ids, buckets };
}

export function Surface({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const t = useLabel(),
    ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const opener = document.activeElement;
    const dialog = ref.current!;
    dialog.showModal();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      className="report-surface"
      ref={ref}
      onCancel={onClose}
      aria-label={title}
      onClick={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        if (
          e.target === e.currentTarget &&
          (e.clientX < box.left ||
            e.clientX > box.right ||
            e.clientY < box.top ||
            e.clientY > box.bottom)
        )
          onClose();
      }}
    >
      <header>
        <strong>{title}</strong>
        <button type="button" className="ux-tool" aria-label={t('关闭', 'Close')} onClick={onClose}>
          <X size={17} />
        </button>
      </header>
      {children}
    </dialog>
  );
}
export function ReadingTools({
  labels,
  folded,
  fold,
  canFold,
}: {
  labels: string[];
  folded: boolean;
  fold: () => void;
  canFold: boolean;
}) {
  const t = useLabel(),
    [focus, set] = useState(false),
    ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focus) return;
    const host = ref.current?.closest('main');
    host?.setAttribute('data-immersive', 'true');
    const exit = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]') && !e.defaultPrevented)
        set(false);
    };
    window.addEventListener('keydown', exit);
    return () => {
      window.removeEventListener('keydown', exit);
      host?.removeAttribute('data-immersive');
    };
  }, [focus]);
  const Icon = focus ? Minimize2 : Maximize2;
  return (
    <div className="reading-tools" ref={ref}>
      {canFold && (
        <button className="ux-tool" aria-expanded={!folded} onClick={fold}>
          <SlidersHorizontal size={15} />
          {folded ? t('展开条件', 'Show filters') : t('收起条件', 'Hide filters')}
        </button>
      )}
      {folded &&
        labels.map((v, i) => (
          <button key={i} className="ux-chip" onClick={fold}>
            {v}
          </button>
        ))}
      <button className="ux-tool" aria-pressed={focus} onClick={() => set(!focus)}>
        <Icon size={15} />
        {focus ? t('退出沉浸', 'Exit focus') : t('沉浸阅读', 'Focus mode')}
      </button>
    </div>
  );
}

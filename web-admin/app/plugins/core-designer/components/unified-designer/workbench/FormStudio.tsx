import React, { useContext, useRef, useState } from 'react';
import { useDraggable } from '@dnd-kit/core';
import {
  AlignLeft, CalendarDays, CalendarRange, CheckSquare, CircleDot, Clock, Coins,
  Copy, FileText, FolderTree, Gauge, Hash, ListChecks, ListFilter, MapPin,
  Network, Palette, Paperclip, Plus, Search, Sparkles, Star, Timer, ToggleRight,
  Type, Upload, User, Users, Workflow, ChevronDown, PanelLeft, PanelRight,
} from 'lucide-react';
import { useI18n } from '~/contexts/I18nContext';
import { DESIGNER_I18N, resolveDesignerText } from '~/shared/designer';
import { formComponentOptions } from '../registry/InspectorSchemaRegistry';
import './formStudio.css';

const glyphs: Record<string, typeof Type> = {
  input: Type, textarea: AlignLeft, number: Hash, moneyinput: Coins, select: ChevronDown,
  multiselect: ListChecks, checkbox: CheckSquare, radio: CircleDot, switch: ToggleRight,
  progress: Gauge, rating: Star, colorpicker: Palette, date: CalendarDays, daterange: CalendarRange,
  timepicker: Clock, timerangepicker: Timer, treeselect: FolderTree, cascadeselect: Workflow,
  userselect: User, organizationselect: Network, memberpicker: Users, addressfield: MapPin,
  picker: ListFilter, upload: Upload, fileattachment: Paperclip, 'rich-text': FileText, aifield: Sparkles,
};

export function componentName(component: string, locale: string) {
  const option = formComponentOptions.find(item => item.value === component);
  if (!option) return '';
  const labels: Record<string, Record<string, string>> = DESIGNER_I18N.unified.inspectorLabels;
  return labels[option.label] ? resolveDesignerText(labels[option.label], locale) : option.label;
}

export const StudioContext = React.createContext<{
  add?: (component: string, after?: boolean) => void;
  duplicate?: () => void;
  rename?: (name: string) => void;
  toggle: (side: 'left' | 'right') => void;
  left: boolean;
  right: boolean;
} | null>(null);

function Tile({ component }: { component: string }) {
  const { locale } = useI18n();
  const studio = useContext(StudioContext);
  const Icon = glyphs[component] ?? Type;
  const { setNodeRef, attributes, listeners } = useDraggable({
    id: 'form-control-' + component,
    data: { kind: 'palette-block', blockType: 'field', component },
    disabled: !studio?.add,
  });
  return <button type="button" data-testid={'studio-add-' + component}
    ref={setNodeRef} {...attributes} {...listeners} disabled={!studio?.add}
    onClick={() => studio?.add?.(component)}>
    <Icon aria-hidden="true" size={19} strokeWidth={1.7} />
    {componentName(component, locale)}
  </button>;
}

export function ComponentLibrary({ quick = false, close, children }: {
  quick?: boolean;
  close?: () => void;
  children?: (query: string, hasControls: boolean) => React.ReactNode;
}) {
  const { locale } = useI18n();
  const zh = locale.startsWith('zh');
  const studio = useContext(StudioContext);
  const search = useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    if (quick) return;
    const focus = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented ||
        !search.current?.getClientRects().length || !(event.target instanceof Element) ||
        event.target.closest('input, textarea, select, [contenteditable], [role=dialog], [popover]')) return;
      event.preventDefault();
      search.current.focus();
    };
    document.addEventListener('keydown', focus);
    return () => document.removeEventListener('keydown', focus);
  }, [quick]);
  const [query, setQuery] = useState('');
  const matches = formComponentOptions.filter(({ value, label }) =>
    [componentName(value, locale), value, label].some(s => s.toLowerCase().includes(query.trim().toLowerCase())));
  const insert = (value: string) => {
    close?.();
    studio?.add?.(value, true);
  };
  return <div className="studio-library">
    <label><Search size={15} /><input ref={search} type="search" autoFocus={quick}
      placeholder={zh ? '搜索组件' : 'Search controls'} value={query}
      onChange={e => setQuery(e.target.value)}
      onKeyDown={e => {
        if (!quick && e.key === 'Escape' && query) {
          e.preventDefault();
          e.stopPropagation();
          setQuery('');
        }
        if (quick && e.key === 'Enter' && !e.nativeEvent.isComposing && matches.length) {
          e.preventDefault();
          insert(matches[0].value);
        }
      }}/>{!quick && <kbd>/</kbd>}</label>
    {!matches.length && quick && <p>{zh ? '没有匹配的组件' : 'No matching controls'}</p>}
    {quick ? <div className="studio-results">
      {matches.map(({ value }) => <button type="button" key={value} onClick={() => insert(value)}>
        {componentName(value, locale)}<Plus size={14} />
      </button>)}
    </div> : [false, true].map(business => {
      const items = matches.filter(({ value }) =>
        ['userselect','memberpicker','organizationselect','addressfield','picker','aifield','treeselect','cascadeselect'].includes(value) === business);
      return items.length > 0 && <details key={String(business)} open>
        <summary>{business ? (zh ? '业务组件' : 'Business') : (zh ? '基础组件' : 'Basic')} · {items.length}</summary>
        <div className="studio-tiles">{items.map(({ value }) => <Tile key={value} component={value} />)}</div>
      </details>;
    })}
    {children?.(query.trim().toLowerCase(), matches.length > 0)}
  </div>;
}

export function PanelToggle({ side }: { side: 'left' | 'right' }) {
  const studio = useContext(StudioContext);
  const { locale } = useI18n();
  if (!studio) return null;
  const Icon = side === 'left' ? PanelLeft : PanelRight;
  const label = side === 'left' ? (locale.startsWith('zh') ? '组件库' : 'Library') : (locale.startsWith('zh') ? '属性' : 'Inspector');
  return <button type="button" className="studio-panel-toggle" title={label} aria-label={label}
    aria-pressed={studio[side]} onClick={() => studio.toggle(side)}><Icon size={16} /></button>;
}

export function FieldTools({ span }: { span: number }) {
  const studio = useContext(StudioContext);
  const { locale } = useI18n();
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  const zh = locale.startsWith('zh');
  if (!studio) return null;
  return <div data-no-block-drag="true" className="studio-tools" onClick={e => e.stopPropagation()}>
    <span>{span} / 12</span>
    {studio.add && <button type="button" aria-expanded={open} title={zh ? '在后面插入' : 'Insert after'} data-testid="studio-insert-after"
      onClick={e => {
        const rect = e.currentTarget.getBoundingClientRect();
        const menu = pop.current!;
        menu.style.left = Math.max(8, Math.min(innerWidth - 264, rect.left)) + 'px';
        menu.style.top = Math.max(8, rect.bottom + 340 > innerHeight ? rect.top - 338 : rect.bottom + 6) + 'px';
        menu.showPopover();
        setOpen(true);
      }}><Plus size={15}/></button>}
    {studio.duplicate && <button type="button" title={zh ? '复制字段' : 'Duplicate field'} onClick={studio.duplicate}><Copy size={14}/></button>}
    <div popover="auto" className="studio-pop" ref={pop} onToggle={e => setOpen(e.newState === 'open')}>
      {open && <>
        <p className="mb-2 text-xs text-slate-500">{zh ? '在当前字段后插入' : 'Insert after this field'}</p>
        <ComponentLibrary quick close={() => pop.current?.hidePopover()} />
      </>}
    </div>
  </div>;
}

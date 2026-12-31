import React, { useContext, useRef, useState } from 'react';
import { useDraggable } from '@dnd-kit/core';
import {
  Monitor,
  Smartphone,
  Tablet,
  Minus,
  AlignLeft,
  CalendarDays,
  CalendarRange,
  CheckSquare,
  CircleDot,
  Clock,
  Coins,
  Copy,
  FileText,
  FolderTree,
  Gauge,
  Hash,
  ListChecks,
  ListFilter,
  MapPin,
  Network,
  Palette,
  Paperclip,
  Plus,
  Search,
  Sparkles,
  Star,
  Timer,
  ToggleRight,
  Type,
  Upload,
  User,
  Users,
  Workflow,
  ChevronDown,
  PanelLeft,
  PanelRight,
} from 'lucide-react';
import { useI18n } from '~/contexts/I18nContext';
import { DESIGNER_I18N, resolveDesignerText } from '~/shared/designer';
import { formComponentOptions } from '../registry/InspectorSchemaRegistry';
import './formStudio.css';
import './studioSurface.css';

export const glyphs: Record<string, typeof Type> = {
  input: Type,
  textarea: AlignLeft,
  number: Hash,
  moneyinput: Coins,
  select: ChevronDown,
  multiselect: ListChecks,
  checkbox: CheckSquare,
  radio: CircleDot,
  switch: ToggleRight,
  progress: Gauge,
  rating: Star,
  colorpicker: Palette,
  date: CalendarDays,
  daterange: CalendarRange,
  timepicker: Clock,
  timerangepicker: Timer,
  treeselect: FolderTree,
  cascadeselect: Workflow,
  userselect: User,
  organizationselect: Network,
  memberpicker: Users,
  addressfield: MapPin,
  picker: ListFilter,
  upload: Upload,
  fileattachment: Paperclip,
  'rich-text': FileText,
  aifield: Sparkles,
};

export function componentName(component: string, locale: string) {
  const option = formComponentOptions.find((item) => item.value === component);
  if (!option) return '';
  const labels: Record<string, Record<string, string>> = DESIGNER_I18N.unified.inspectorLabels;
  return labels[option.label] ? resolveDesignerText(labels[option.label], locale) : option.label;
}

export const StudioContext = React.createContext<{
  add?: (component: string, after?: boolean) => void;
  duplicate?: () => void;
  rename?: (name: string) => void;
  device?: string;
  changeDevice?: (id: string) => void;
  toggle: (side: 'left' | 'right') => void;
  left: boolean;
  right: boolean;
} | null>(null);

const synonyms: Record<string, string> = {
  organizationselect: '部门 公司 组织架构 department team',
  userselect: '人员 员工 联系人 用户 owner',
  memberpicker: '多人 团队 成员 people',
  picker: '检索 关联 参照 lookup reference',
  addressfield: '省市区 所在地 location',
  input: '短文本 姓名 标题 单行 text',
  textarea: '备注 说明 描述 多行 description',
  number: '数量 整数 小数 numeric',
  moneyinput: '单价 币种 价格 费用 currency price',
  upload: '上传 发票 文件 图片 file',
  fileattachment: '凭证 附件 文件 attachment',
  select: '下拉 枚举 单选 dropdown',
  date: '日期 年月日 day',
  daterange: '区间 起止日期 period',
  aifield: '智能 人工智能 ai',
};
export function matchesControl(value: string, label: string, locale: string, query: string) {
  const text = [componentName(value, locale), value, label, synonyms[value]]
    .join(' ')
    .toLowerCase();
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .every((term) => text.includes(term));
}

const usageKey = 'auraboot:studio:control-usage:v1';
type Usage = { key: string; count: number }[];
function readUsage(): Usage {
  try {
    const saved: Usage = JSON.parse(localStorage.getItem(usageKey) || '[]');
    return saved.filter(
      (item) =>
        formComponentOptions.some((c) => c.value === item.key) && Number.isSafeInteger(item.count),
    );
  } catch {
    return [];
  }
}
export function rememberControl(key: string) {
  const usage = readUsage();
  try {
    localStorage.setItem(
      usageKey,
      JSON.stringify([
        { key, count: 1 + (usage.find((item) => item.key === key)?.count ?? 0) },
        ...usage.filter((item) => item.key !== key),
      ]),
    );
    window.dispatchEvent(new Event(usageKey));
  } catch {
    /* Private browsing can disable local storage. */
  }
}
function controlExample(key: string, zh: boolean) {
  if (
    [
      'select',
      'multiselect',
      'treeselect',
      'picker',
      'organizationselect',
      'userselect',
      'memberpicker',
      'cascadeselect',
    ].includes(key)
  )
    return zh ? '请选择　⌄' : 'Select ⌄';
  if (['date', 'daterange'].includes(key)) return '2026/12/30';
  if (key.includes('time')) return '09:30';
  if (key === 'moneyinput') return '¥ 1,280.00';
  if (key === 'number') return '−  12  +';
  if (key === 'rating') return '★★★☆☆';
  if (key === 'progress') return '▰▰▰▱ 75%';
  if (key === 'radio') return '◉ A　○ B';
  if (key === 'switch') return '◉ ON';
  if (key === 'checkbox') return '☑ A　☐ B';
  if (key === 'colorpicker') return '■ #285ded';
  if (['upload', 'fileattachment'].includes(key)) return zh ? '+ 添加附件' : '+ File';
  return zh ? '请输入…' : 'Type…';
}

function Tile({ component }: { component: string }) {
  const { locale } = useI18n();
  const studio = useContext(StudioContext);
  const Icon = glyphs[component] ?? Type;
  const { setNodeRef, attributes, listeners } = useDraggable({
    id: 'form-control-' + component,
    data: { kind: 'palette-block', blockType: 'field', component },
    disabled: !studio?.add,
  });
  return (
    <button
      type="button"
      data-testid={'studio-add-' + component}
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      disabled={!studio?.add}
      onClick={() => studio?.add?.(component)}
    >
      <Icon aria-hidden="true" size={21} strokeWidth={1.7} />
      {componentName(component, locale)}
      <span className="studio-tile-hint" aria-hidden="true">
        {controlExample(component, locale.startsWith('zh'))}
      </span>
    </button>
  );
}

export function ComponentLibrary({
  quick = false,
  close,
  children,
}: {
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
      if (
        event.key !== '/' ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.defaultPrevented ||
        !search.current?.getClientRects().length ||
        !(event.target instanceof Element) ||
        event.target.closest('input, textarea, select, [contenteditable], [role=dialog], [popover]')
      )
        return;
      event.preventDefault();
      search.current.focus();
    };
    document.addEventListener('keydown', focus);
    return () => document.removeEventListener('keydown', focus);
  }, [quick]);
  const [query, setQuery] = useState('');
  const [usage, setUsage] = useState<Usage>(readUsage);
  const [filter, setFilter] = useState<'all' | 'common' | 'recent'>('all');
  React.useEffect(() => {
    const sync = () => setUsage(readUsage());
    window.addEventListener(usageKey, sync);
    return () => window.removeEventListener(usageKey, sync);
  }, []);
  const shortcuts =
    filter === 'recent'
      ? usage.slice(0, 6).map((x) => x.key)
      : Array.from(
          new Set([
            ...usage
              .slice()
              .sort((a, b) => b.count - a.count)
              .map((x) => x.key),
            'input',
            'textarea',
            'number',
            'select',
            'date',
            'upload',
          ]),
        ).slice(0, 6);
  const matches = formComponentOptions.filter(({ value, label }) =>
    matchesControl(value, label, locale, query),
  );
  const insert = (value: string) => {
    close?.();
    studio?.add?.(value, true);
  };
  return (
    <div className="studio-library">
      <label>
        <Search size={15} />
        <input
          ref={search}
          type="search"
          autoFocus={quick}
          placeholder={zh ? '搜索组件' : 'Search controls'}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (!quick && e.key === 'Escape' && query) {
              e.preventDefault();
              e.stopPropagation();
              setQuery('');
            }
            if (quick && e.key === 'Enter' && !e.nativeEvent.isComposing && matches.length) {
              e.preventDefault();
              insert(matches[0].value);
            }
          }}
        />
        {!quick && <kbd>/</kbd>}
      </label>
      {!quick && !query && (
        <div className="studio-filters">
          {(['all', 'common', 'recent'] as const).map((key, index) => (
            <button
              type="button"
              key={key}
              aria-pressed={filter === key}
              data-testid={'studio-filter-' + key}
              onClick={() => setFilter(key)}
            >
              {(zh ? ['全部', '常用', '最近使用'] : ['All', 'Frequent', 'Recent'])[index]}
            </button>
          ))}
        </div>
      )}
      {!matches.length && quick && <p>{zh ? '没有匹配的组件' : 'No matching controls'}</p>}
      {quick ? (
        <div className="studio-results">
          {matches.map(({ value }) => (
            <button type="button" key={value} onClick={() => insert(value)}>
              {componentName(value, locale)}
              <Plus size={14} />
            </button>
          ))}
        </div>
      ) : !query && filter !== 'all' ? (
        shortcuts.length ? (
          <div className="studio-tiles">
            {shortcuts.map((key) => (
              <Tile component={key} key={key} />
            ))}
          </div>
        ) : (
          <p role="status">{zh ? '添加组件后会显示在这里' : 'Insert a control to see it here'}</p>
        )
      ) : (
        [
          [
            zh ? '基础组件' : 'Basic',
            ['input', 'textarea', 'number', 'moneyinput', 'switch', 'checkbox'],
          ],
          [
            zh ? '选择组件' : 'Choices',
            ['select', 'radio', 'multiselect', 'treeselect', 'cascadeselect', 'picker'],
          ],
          [
            zh ? '日期与时间' : 'Date and time',
            ['date', 'timepicker', 'daterange', 'timerangepicker'],
          ],
          [
            zh ? '业务组件' : 'Business',
            ['userselect', 'memberpicker', 'organizationselect', 'addressfield', 'aifield'],
          ],
          [zh ? '更多组件' : 'More', []],
        ].map(([title, keys], i, all) => {
          const items = matches.filter(({ value }) =>
            keys.length
              ? keys.includes(value)
              : !all.slice(0, i).some(([, list]) => list.includes(value)),
          );
          return (
            items.length > 0 && (
              <details key={String(title)} open>
                <summary>
                  {title} · {items.length}
                </summary>
                <div className="studio-tiles">
                  {items.map(({ value }) => (
                    <Tile key={value} component={value} />
                  ))}
                </div>
              </details>
            )
          );
        })
      )}
      {children?.(query.trim().toLowerCase(), matches.length > 0)}
    </div>
  );
}

export function PanelToggle({ side }: { side: 'left' | 'right' }) {
  const studio = useContext(StudioContext);
  const { locale } = useI18n();
  if (!studio) return null;
  const Icon = side === 'left' ? PanelLeft : PanelRight;
  const label =
    side === 'left'
      ? locale.startsWith('zh')
        ? '组件库'
        : 'Library'
      : locale.startsWith('zh')
        ? '属性'
        : 'Inspector';
  return (
    <button
      type="button"
      className="studio-panel-toggle"
      title={label}
      aria-label={label}
      aria-pressed={studio[side]}
      onClick={() => studio.toggle(side)}
    >
      <Icon size={16} />
    </button>
  );
}

export function FieldTools({ span }: { span: number }) {
  const studio = useContext(StudioContext);
  const { locale } = useI18n();
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  const zh = locale.startsWith('zh');
  if (!studio) return null;
  return (
    <div data-no-block-drag="true" className="studio-tools" onClick={(e) => e.stopPropagation()}>
      <span>{span} / 12</span>
      {studio.add && (
        <button
          type="button"
          aria-expanded={open}
          title={zh ? '在后面插入' : 'Insert after'}
          data-testid="studio-insert-after"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const menu = pop.current!;
            menu.style.left = Math.max(8, Math.min(innerWidth - 264, rect.left)) + 'px';
            menu.style.top =
              Math.max(8, rect.bottom + 340 > innerHeight ? rect.top - 338 : rect.bottom + 6) +
              'px';
            menu.showPopover();
            setOpen(true);
          }}
        >
          <Plus size={15} />
        </button>
      )}
      {studio.duplicate && (
        <button
          type="button"
          title={zh ? '复制字段' : 'Duplicate field'}
          onClick={studio.duplicate}
        >
          <Copy size={14} />
        </button>
      )}
      <div
        popover="auto"
        className="studio-pop"
        ref={pop}
        onToggle={(e) => setOpen(e.newState === 'open')}
      >
        {open && (
          <>
            <p className="mb-2 text-xs text-slate-500">
              {zh ? '在当前字段后插入' : 'Insert after this field'}
            </p>
            <ComponentLibrary quick close={() => pop.current?.hidePopover()} />
          </>
        )}
      </div>
    </div>
  );
}

export function StudioDevices({
  device,
  onDevice,
}: {
  device: string;
  onDevice: (id: string) => void;
}) {
  const { locale } = useI18n();
  const zh = locale.startsWith('zh');
  const options = [
    ['full', Monitor, zh ? '桌面' : 'Desktop'],
    ['tablet', Tablet, zh ? '平板' : 'Tablet'],
    ['mobile', Smartphone, zh ? '手机' : 'Phone'],
  ] as const;
  return (
    <div className="studio-devices">
      {options.map(([id, Icon, label]) => (
        <button
          type="button"
          key={id}
          aria-label={label}
          title={label}
          data-testid={'studio-device-' + id}
          aria-pressed={id === device}
          onClick={() => onDevice(id)}
        >
          <Icon size={16} />
        </button>
      ))}
    </div>
  );
}

export function CanvasBar({ zoom, change }: { zoom: number; change: (value: number) => void }) {
  const studio = useContext(StudioContext);
  const { locale } = useI18n();
  const zh = locale.startsWith('zh');
  if (!studio) return null;
  return (
    <div className="studio-canvas-bar">
      <PanelToggle side="left" />
      <span>{zh ? '表单画布' : 'Canvas'}</span>
      {studio.changeDevice && (
        <StudioDevices device={studio.device ?? 'full'} onDevice={studio.changeDevice} />
      )}
      <div className="studio-zoom">
        <button
          type="button"
          aria-label={zh ? '缩小' : 'Zoom out'}
          disabled={zoom <= 60}
          onClick={() => change(zoom - 10)}
        >
          <Minus size={14} />
        </button>
        <button type="button" title={zh ? '重置缩放' : 'Reset zoom'} onClick={() => change(100)}>
          {zoom}%
        </button>
        <button
          type="button"
          aria-label={zh ? '放大' : 'Zoom in'}
          disabled={zoom >= 130}
          onClick={() => change(zoom + 10)}
        >
          <Plus size={14} />
        </button>
      </div>
      <PanelToggle side="right" />
    </div>
  );
}

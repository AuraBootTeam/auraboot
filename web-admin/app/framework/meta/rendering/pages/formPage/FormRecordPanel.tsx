import { LazyContributedComponent } from '~/framework/extensions/contributed-components';
import { ActivityTimeline } from '../../blocks/ActivityTimeline';
import { FieldHistoryViewer } from '../../blocks/FieldHistoryViewer';
import { getLocalizedText } from '~/routes/_shared/dynamic-route-utils';
import type { BlockConfig } from '~/framework/meta/schemas/types';

export default function FormRecordPanel({ block, record, recordPid, modelCode, locale, token, t }: {
  block: BlockConfig;
  record: Record<string, unknown>;
  recordPid?: string;
  modelCode: string;
  token?: string;
  locale: string;
  t: (key: string) => string;
}) {
  const props = block.props ?? {};
  const workflow = block.blockType === 'workflow-panel';
  const activity = block.blockType === 'activity-timeline';
  const rows = activity ? props.items : props.entries;
  const text = (value: unknown) => typeof value === 'number' ? String(value)
    : getLocalizedText(value as Parameters<typeof getLocalizedText>[0], locale, t);
  const content = () => {
    if (recordPid) {
      const context = { recordPid, modelCode, locale, token, t };
      if (workflow) return <LazyContributedComponent contributionId="workflow-panel"
        block={block} record={record} recordPid={recordPid} />;
      if (activity) return <ActivityTimeline {...context} />;
      return <FieldHistoryViewer {...context} />;
    }
    if (workflow && (props.status || props.assignee || props.dueAt || props.actions?.length)) return (
      <>
      <p>{[props.status, props.assignee, props.dueAt].map(text).filter(Boolean).join(' · ')}</p>
      {Array.isArray(props.actions) && props.actions.map((action, index) =>
        <span key={index} className="mr-2 rounded bg-muted px-2 py-1">{text(action?.label)}</span>)}
      </>
    );
    if (Array.isArray(rows) && rows.length) return <ul className="divide-y">
      {rows.map((row, index) => <li className="py-2" key={index}>{activity
        ? [row?.time, row?.actor, row?.action ?? row?.title, row?.description].map(text).filter(Boolean).join(' · ')
        : [row?.field, row?.from ?? row?.oldValue, row?.to ?? row?.newValue, row?.changedBy].map(text).filter(Boolean).join(' → ')}</li>)}
    </ul>;
    return <p>{text(props.emptyText) || (locale.startsWith('zh') ? '保存后可查看记录' : 'Available after saving')}</p>;
  };
  return <section data-testid={`form-${block.blockType}-${block.id}`}
    className="space-y-2 rounded-card border bg-panel p-4 text-sm">
    <h3 className="font-semibold">{text(block.title)}</h3>
    {props.description && <p>{text(props.description)}</p>}
    {content()}
  </section>;
}

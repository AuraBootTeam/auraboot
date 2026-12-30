import { useEffect, useState } from 'react';
import { ChartColumn, Layers3 } from 'lucide-react';
import {
  api,
  type Inspection,
} from '~/plugins/core-designer/components/report-designer/contract/catalog';
import { numeric } from '~/plugins/core-designer/components/report-designer/contract/modeling';
import { useLabel } from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import { request } from '~/plugins/core-designer/components/report-designer/services/reportDesignerService';
import type { SourceCard } from './BusinessCatalog';

type Fields = Pick<Inspection, 'grain' | 'fields'>;
export function fieldGroups({ grain, fields }: Fields) {
  const keys = new Set(grain);
  const metrics = fields.filter((f) => numeric(f) && !keys.has(f.id));
  return [metrics, fields.filter((f) => !numeric(f) || keys.has(f.id))];
}

// Preview only one leading or uniquely matched authorized projection. Never evaluate an entire catalog page.
export function CatalogFields({
  row,
  checked,
  automatic,
}: {
  row: SourceCard;
  checked?: Fields;
  automatic: boolean;
}) {
  const t = useLabel();
  const [preview, show] = useState<Fields>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    if (!automatic || checked) return;
    show(undefined);
    fail(false);
    const controller = new AbortController();
    const signal = controller.signal;
    const timer = window.setTimeout(() => {
      void request<Inspection>(
        api + '/explore/' + encodeURIComponent(row.code) + '/' + row.revision + '/check',
        { signal },
      )
        .then((result) => {
          if (signal.aborted) return;
          if (result.issues.length) throw Error('CHECK_FAILED');
          show({ fields: result.fields, grain: result.grain });
        })
        .catch(() => {
          if (!signal.aborted) fail(true);
        });
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [row.code, row.revision, automatic, checked]);
  const data = checked ?? (automatic ? preview : undefined);
  if (!data)
    return automatic ? (
      <p role="status">
        {failed
          ? t(
              '字段预览不可用，请刷新或重新核对权限。',
              'Refresh or check access to preview fields.',
            )
          : t('正在核对字段…', 'Checking fields…')}
      </p>
    ) : null;
  return (
    <div className="field-groups" data-testid="catalog-fields">
      {fieldGroups(data).map((group, i) => {
        const Icon = i ? Layers3 : ChartColumn;
        const items = checked ? group : group.slice(0, 3);
        return (
          <div key={i}>
            <b>
              <Icon size={15} />
              {i ? t('维度', 'Dimensions') : t('数值指标', 'Numeric measures')}
            </b>
            <ul className="analysis-columns">
              {items.map((f) => (
                <li key={f.id}>
                  {f.label}
                  {checked && (
                    <small>
                      {
                        {
                          date: t('日期', 'Date'),
                          integer: t('整数', 'Integer'),
                          decimal: t('小数', 'Decimal'),
                          string: t('文本', 'Text'),
                          boolean: t('是非', 'Boolean'),
                        }[f.type]
                      }
                    </small>
                  )}
                </li>
              ))}
              {!group.length && <li>{t('暂无', 'None')}</li>}
              {group.length > items.length && <li>+{group.length - items.length}</li>}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

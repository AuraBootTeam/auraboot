import type { Dataset } from './report';
import type { Label } from './inspection';

export function datasetCaption(ds: Dataset, index: number, t: Label) {
  const source = ds.source.kind;
  const kind =
    source === 'analysis'
      ? t('智能问数', 'ChatBI')
      : source === 'model'
        ? t('业务模型', 'Model')
        : source === 'namedQuery'
          ? t('命名查询', 'Named query')
          : source === 'semantic'
            ? t('语义指标', 'Semantic metric')
            : t('共享数据集', 'Shared dataset');
  return [
    t('数据集', 'Dataset') + ' ' + (index + 1),
    kind,
    ds.fields
      .slice(0, 3)
      .map((f) => f.label)
      .join(' / '),
  ]
    .filter(Boolean)
    .join(' · ');
}

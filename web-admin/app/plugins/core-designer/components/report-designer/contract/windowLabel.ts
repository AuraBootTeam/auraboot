import type { WindowOperation } from './report';

export function windowLabel(operation: WindowOperation, t: (zh: string, en: string) => string) {
  switch (operation.op) {
    case 'movingAverage':
      return t(operation.months + ' 个月移动平均', operation.months + '-month average');
    case 'yearToDate':
      return operation.startMonth === 1
        ? t('自然年累计', 'Year to date')
        : t(
            '财年累计（' + operation.startMonth + ' 月起）',
            'Fiscal YTD (month ' + operation.startMonth + ')',
          );
    case 'growth':
      if (operation.months === 1) return t('环比', 'Month over month');
      if (operation.months === 12) return t('同比', 'Year over year');
      return t('较 ' + operation.months + ' 个月前增长', operation.months + '-month growth');
    case 'runningSum':
      return t('累计', 'Running sum');
    case 'rank':
      return operation.direction === 'desc'
        ? t('降序排名', 'Descending rank')
        : t('升序排名', 'Ascending rank');
    case 'nth':
      return t('第 ' + operation.index + ' 月', 'Month ' + operation.index);
    case 'lag':
      return operation.skipNulls
        ? t('前第 ' + operation.offset + ' 个非空值', 'Prior non-null ' + operation.offset)
        : t(operation.offset + ' 个月前', 'Lag ' + operation.offset);
  }
}

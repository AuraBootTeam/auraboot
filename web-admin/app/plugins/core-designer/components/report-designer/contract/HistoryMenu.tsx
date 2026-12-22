import type { Action, Timeline } from './history';
import { inputClass, useLabel } from './grid/GridSetup';

export function HistoryMenu({
  log,
  move,
  disabled,
}: {
  log: Timeline;
  move: (delta: number) => void;
  disabled?: boolean;
}) {
  const t = useLabel();
  const labels: Record<Action, string> = {
    grid: t('单元格与工作表', 'Cells and sheets'),
    block: t('区块', 'Blocks'),
    model: t('数据与指标', 'Data and measures'),
    inputs: t('参数与事件', 'Inputs and events'),
    charts: t('图表', 'Charts'),
    page: t('纸张设置', 'Page setup'),
    import: t('导入模板', 'Import template'),
    dialogue: t('对话编辑', 'Conversation edit'),
    restore: t('恢复版本', 'Restore revision'),
    repair: t('诊断修复', 'Issue repair'),
  };
  const { past, future } = log;
  return (
    <select
      aria-label={t('编辑历史', 'Edit history')}
      data-testid="report-history"
      className={inputClass + ' max-w-56'}
      value="0"
      disabled={disabled || (!past.length && !future.length)}
      onChange={(e) => move(Number(e.target.value))}
    >
      <option value="0">
        {t('编辑历史', 'Edit history')} · {past.length} / {past.length + future.length}
      </option>
      {(['past', 'future'] as const).map(
        (side) =>
          log[side].length > 0 && (
            <optgroup
              key={side}
              label={side === 'past' ? t('撤销至', 'Undo through') : t('重做至', 'Redo through')}
            >
              {[...log[side]].reverse().map(({ action }, index) => {
                const delta = (index + 1) * (side === 'past' ? -1 : 1);
                return (
                  <option key={delta} value={delta}>
                    {delta < 0 ? '−' : '+'}
                    {index + 1} · {labels[action]}
                  </option>
                );
              })}
            </optgroup>
          ),
      )}
    </select>
  );
}

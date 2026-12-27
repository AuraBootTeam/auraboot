import { useState } from 'react';
import { RecordActions } from '~/plugins/core-dashboard/pages/home/AnalysisActions';
import { useLabel, buttonClass, inputClass } from './grid/GridSetup';
import type { Plan } from './grid/PaperPanel';

type Page = Plan['pages'][number];
export function InstanceReview({
  run,
  page,
  target,
  position,
}: {
  run: string;
  page: Page;
  target: string;
  position?: string;
}) {
  const t = useLabel();
  const [selected, select] = useState('');
  const [category, choose] = useState(0);
  const [metric, measure] = useState(0);
  const index = page.lines.findIndex(
    (line) => line.component === target && !!line.plot && !!line.categories?.length,
  );
  const chart = page.lines[index];
  if (!chart && !position?.match(/^\d+\/\d+\/\d+$/)) return null;
  const point = chart ? [page.number, index, category, metric].join('/') : position!;
  return (
    <section className="my-2 space-y-2 rounded border bg-white p-2" data-testid="instance-review">
      {chart && (
        <div className="flex flex-wrap gap-2">
          <select
            aria-label={t('核查分组', 'Review group')}
            className={inputClass}
            value={category}
            onChange={(e) => {
              choose(+e.target.value);
              select('');
            }}
          >
            {chart.categories?.map((name, i) => (
              <option key={i} value={i}>
                {name}
              </option>
            ))}
          </select>
          <select
            aria-label={t('核查指标', 'Review series')}
            className={inputClass}
            value={metric}
            onChange={(e) => {
              measure(+e.target.value);
              select('');
            }}
          >
            {chart.plot?.series.map((s, i) => (
              <option value={i} key={i}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
      )}
      <button
        className={buttonClass}
        type="button"
        onClick={() => select(selected === point ? '' : point)}
      >
        {selected === point
          ? t('收起核查', 'Hide review')
          : t('核查该实例贡献', 'Inspect instance contributions')}
      </button>
      {selected === point && <RecordActions key={point} run={run} position={point} manage />}
    </section>
  );
}

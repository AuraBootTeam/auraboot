import React, { useId, useState } from 'react';

export interface MetricPoint {
  label: string;
  value: number;
  display?: string;
}

export function metricPoints(source: unknown): MetricPoint[] {
  if (!Array.isArray(source) || source.length < 2 || source.length > 90) return [];
  return source.every(p => p && typeof p.label === 'string' && Number.isFinite(p.value)
    && (p.display == null || typeof p.display === 'string')) ? source : [];
}

/** A compact, read-only time series from the same snapshot as the KPI. */
export function MetricHistory({ points, title, compact = false }: {
  points: MetricPoint[]; title: string; compact?: boolean;
}) {
  const id = useId().replace(/:/g, '');
  const [active, setActive] = useState<number>();
  if (points.length < 2) return null;
  const high = Math.max(0, ...points.map(p => p.value));
  const low = Math.min(0, ...points.map(p => p.value));
  const x = (i: number) => 2 + 496 * i / (points.length - 1);
  const y = (value: number) => 142 - (value - low) * 130 / (high - low || 1);
  const path = points.map((p, i) => (i ? 'L' : 'M') + x(i) + ',' + y(p.value)).join(' ');
  const selected = active != null && points[active] ? active : points.length - 1;
  const point = points[selected];
  const graphic = (
    <svg viewBox="0 0 500 150" preserveAspectRatio="none" aria-hidden="true"
      className={compact ? 'mt-2 h-7 w-full text-accent' : 'h-40 w-full text-accent'}>
      <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
        <stop offset="0%" stopColor="currentColor" stopOpacity=".22"/>
        <stop offset="100%" stopColor="currentColor" stopOpacity=".02"/>
      </linearGradient></defs>
      {!compact && [12,44.5,77,109.5,142].map(v =>
        <path key={v} d={`M0,${v} H500`} className="stroke-border" strokeWidth="1"/>)}
      <path d={path + ' L498,' + y(0) + ' L2,' + y(0) + ' Z'} fill={`url(#${id})`}/>
      <path d={path} fill="none" stroke="currentColor" strokeWidth={compact ? 1.5 : 2.5}
        vectorEffect="non-scaling-stroke" strokeLinejoin="round"/>
      {!compact && <line x1={x(selected)} x2={x(selected)} y1={y(point.value)} y2={142} stroke="currentColor" strokeDasharray="4 4"/>}
    </svg>
  );
  if (compact) return graphic;
  return <figure className="rounded-card border-border bg-panel shadow-card min-w-0 border p-4" data-testid="metric-history">
    <figcaption className="mb-4 flex flex-wrap items-center justify-between gap-2">
      <strong className="text-text text-sm">{title}</strong>
      <output className="text-accent text-sm font-semibold tabular-nums">{point.label} · {point.display ?? point.value}</output>
    </figcaption>
    <div className="relative">
      {graphic}
      <div className="absolute inset-0 flex" onMouseLeave={() => setActive(undefined)}>
        {points.map((p, i) => <button key={i} type="button" className="focus-visible:ring-accent min-w-0 flex-1 focus-visible:ring-2"
          aria-label={p.label + ' · ' + (p.display ?? p.value)} aria-pressed={i === selected}
          onClick={() => setActive(i)} onFocus={() => setActive(i)} onMouseEnter={() => setActive(i)}/>)}
      </div>
    </div>
    <div className="text-text-2 mt-1 flex justify-between text-xs tabular-nums">
      {points.map((p,i) => i === 0 || i === points.length - 1 || (points.length <= 7 || i % Math.ceil(points.length/6) === 0)
        ? <span key={i} className={i === selected ? 'text-accent font-semibold' : ''}>{p.label}</span> : null)}
    </div>
  </figure>;
}

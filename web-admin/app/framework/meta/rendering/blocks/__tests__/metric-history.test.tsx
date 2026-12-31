import React from 'react';
import { expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MetricHistory, metricPoints } from '../MetricHistory';
import { readDataSourceRows } from '../workbenchBlockUtils';

it('uses real point labels, exposes zero and negative values and supports focus', () => {
  const points = metricPoints([{label:'Mon',value:-1},{label:'Tue',value:0,display:'0.00'}]);
  render(<MetricHistory points={points} title="Revenue"/>);
  expect(screen.getByRole('status')).toHaveTextContent('Tue · 0.00');
  fireEvent.focus(screen.getByRole('button',{name:'Mon · -1'}));
  expect(screen.getByRole('status')).toHaveTextContent('Mon · -1');
  expect(metricPoints([{label:'a',value:null},{label:'b',value:2}])).toEqual([]);
});
it('selects only the requested record array without falling back to the parent', () => {
  const parent = {rows:[{id:1}], records:[{id:2}],other:[false]};
  const runtime = {getDataSourceManager:()=>({getData:()=>parent})} as any;
  expect(readDataSourceRows(runtime,'s','rows')).toEqual([{id:1}]);
  expect(readDataSourceRows(runtime,'s')).toEqual([{id:2}]);
  for (const key of ['missing','other','__proto__','rows.id']) expect(readDataSourceRows(runtime,'s',key)).toEqual([]);
});

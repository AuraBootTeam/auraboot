import { expect, it } from 'vitest';
import { departmentChoices, directoryPage } from './directory';

const children = Array.from({ length: 501 }, (_, i) => ({
  pid: String(i),
  parentPid: 'root',
  name: 'West ' + i,
  employeeCount: 0,
  children: [],
}));
const roots = [{ pid: 'root', parentPid: null, name: 'HQ', children, employeeCount: 0 }];

it('disambiguates identically named departments and keeps parents selectable', () => {
  const options = departmentChoices([
    roots[0],
    {
      ...roots[0],
      pid: 'other',
      name: 'Second',
      children: [{ ...children[0], pid: 'other-child', parentPid: 'other' }],
    },
  ]);
  expect(options.names.get('root')).toBe('HQ');
  expect(options.names.get('0')).toBe('HQ / West 0');
  expect(options.names.get('other-child')).toBe('Second / West 0');
  expect(directoryPage(options, 25).rows.at(-1)?.value).toBe('other-child');
});

import { expect, it } from 'vitest';
import { departmentChoices, directoryIndex, directoryPage } from './directory';

const children = Array.from({ length: 501 }, (_, i) => ({
  pid: String(i),
  parentPid: 'root',
  name: 'West ' + i,
  employeeCount: 0,
  children: [],
}));
const roots = [{ pid: 'root', parentPid: null, name: 'HQ', children, employeeCount: 0 }];

it('pages all children in tree order and resolves selected labels outside the search', () => {
  const index = directoryIndex(roots, false, '');
  expect(index.names.has('root')).toBe(false);
  expect(directoryPage(index, 24).more).toBe(true);
  expect(directoryPage(index, 25)).toEqual({
    rows: [{ value: '500', label: 'West 500', parent: 'root' }],
    more: false,
  });
  const filtered = directoryIndex(roots, false, ' WEST 500 ');
  expect(filtered.matches).toEqual(directoryPage(index, 25).rows);
  expect(filtered.names.get('0')).toBe('West 0');
});
it('includes organization roots and drops labels missing from a new authorized tree', () => {
  expect(directoryIndex(roots, true, 'hq').matches.map((r) => r.value)).toEqual(['root']);
  expect(directoryIndex([], true, '').names.has('500')).toBe(false);
});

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

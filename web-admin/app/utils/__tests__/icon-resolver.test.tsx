import { describe, expect, it } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { icons } from 'lucide-react';
import { hasIcon, resolveIcon } from '../icon-resolver';

describe('icon-resolver aliases', () => {
  it('resolves legacy menu icon names that otherwise render duplicate text glyphs', () => {
    expect(hasIcon('partition')).toBe(true);
    expect(hasIcon('IconDashboard')).toBe(true);
    expect(hasIcon('global')).toBe(true);
    expect(hasIcon('translation')).toBe(true);
  });
});

it('recognizes the installed catalog synchronously without accepting object properties', () => {
  expect(Object.keys(icons).filter((name) => !hasIcon(name))).toEqual([]);
  expect(hasIcon('constructor')).toBe(false);
  expect(hasIcon('does-not-exist')).toBe(false);
  expect(hasIcon('LucideFileQuestion')).toBe(true);
  expect(hasIcon('StarIcon')).toBe(true);
});

it('renders shell icons immediately and resolves a plugin icon on demand', async () => {
  const { container, rerender } = render(resolveIcon('dashboard', 'Home'));
  expect(container.querySelector('.lucide-layout-dashboard')).toBeInTheDocument();
  rerender(resolveIcon('alarm-clock', 'Time', 22));
  await waitFor(() =>
    expect(container.querySelector('.lucide-alarm-clock')).toHaveAttribute('width', '22'),
  );
  rerender(resolveIcon('missing-icon', 'Example'));
  expect(container).toHaveTextContent('E');
});

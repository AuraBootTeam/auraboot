import React from 'react';
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ComponentLoader } from '../ComponentLoader';

const loader = vi.hoisted(() => vi.fn());
vi.mock('../runtime-component-loaders', () => ({
  getRuntimeComponentEntry: () => ({ loader, exportName: 'Control' }),
}));

it('shares a pending load without sharing control props and retries after failure', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    loader.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({
      Control: ({ name }: { name: string }) => <span>{name}</span>,
    });
    const fields = <>{['one', 'two'].map(name =>
      <ComponentLoader key={name} componentName="Probe" props={{ name }} />)}</>;
    const first = render(fields);
    await screen.findAllByText(/Failed to load Probe/);
    expect(loader).toHaveBeenCalledTimes(1);
    first.unmount();
    render(fields);
    await screen.findByText('one');
    expect(screen.getByText('two')).toBeVisible();
    expect(loader).toHaveBeenCalledTimes(2);
  } finally {
    log.mockRestore();
  }
});

it('mounts cached fields synchronously and never shows the old control after a name change', async () => {
  loader.mockResolvedValueOnce({ Control: () => <span>first control</span> });
  const first = render(<ComponentLoader componentName="Cached" />);
  await screen.findByText('first control');
  first.unmount();
  const second = render(<ComponentLoader componentName="Cached" />);
  expect(screen.getByText('first control')).toBeVisible();
  loader.mockResolvedValueOnce({ Control: () => <span>replacement</span> });
  second.rerender(<ComponentLoader componentName="Other" />);
  expect(screen.queryByText('first control')).toBeNull();
  await screen.findByText('replacement');
});

it('retains focus and local state across parent updates once a cold control resolves', async () => {
  loader.mockResolvedValueOnce({ Control: ({ title }: { title: string }) => <input title={title} /> });
  const page = render(<ComponentLoader componentName="FocusProbe" props={{ title: 'before' }} />);
  const input = await screen.findByTitle('before') as HTMLInputElement;
  input.focus();
  input.value = 'unsaved';
  page.rerender(<ComponentLoader componentName="FocusProbe" props={{ title: 'after' }} />);
  expect(screen.getByTitle('after')).toBe(input);
  expect(input).toHaveFocus();
  expect(input).toHaveValue('unsaved');
});

it('renders read-only facts immediately without fetching the lazy registry', () => {
  loader.mockClear();
  for (const componentName of ['SmartDisplay', 'Display', 'display']) {
    const view = render(<ComponentLoader componentName={componentName} props={{ value: 0, appearance: 'plain' }} />);
    expect(view.getByText('0')).toBeVisible();
    view.rerender(<ComponentLoader componentName={componentName} props={{ value: '100/100', appearance: 'plain' }} />);
    expect(view.getByText('100/100')).toBeVisible();
    view.unmount();
  }
  expect(loader).not.toHaveBeenCalled();
});

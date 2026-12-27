import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { preloadablePage, preloadPage } from '../preloadablePage';

const Skeleton = () => <span>Loading</span>;
const Content = ({ tableName }: { tableName: string }) => <span>{tableName}</span>;

describe('preloadable page', () => {
  it('starts only on demand and renders a ready module synchronously with fresh props', async () => {
    const load = vi.fn(async () => Content);
    const Page = preloadablePage(load, Skeleton);
    expect(load).not.toHaveBeenCalled();
    preloadPage(Page);
    preloadPage(Page);
    await load.mock.results[0].value;
    const view = render(<Page schema={{}} tableName="first" />);
    expect(screen.getByText('first')).toBeVisible();
    view.rerender(<Page schema={{}} tableName="second" />);
    expect(screen.getByText('second')).toBeVisible();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('shares an in-flight chunk, keeps the skeleton without suspending and tolerates unmount', async () => {
    let resolve!: (value: typeof Content) => void;
    const load = vi.fn(() => new Promise<typeof Content>((done) => { resolve = done; }));
    const Page = preloadablePage(load, Skeleton);
    preloadPage(Page);
    const first = render(<Page schema={{}} tableName="old" />);
    first.unmount();
    render(<React.Suspense fallback="suspended"><Page schema={{}} tableName="next" /></React.Suspense>);
    expect(screen.getByText('Loading')).toBeVisible();
    await act(async () => resolve(Content));
    expect(screen.getByText('next')).toBeVisible();
    expect(screen.queryByText('old')).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('retries a failed speculative load and leaves unrelated profiles alone', async () => {
    const other = Object.assign(Content, { preload: vi.fn() });
    preloadPage(other);
    preloadPage(undefined);
    expect(other.preload).not.toHaveBeenCalled();
    const load = vi.fn(async () => Content).mockRejectedValueOnce(new Error('offline'));
    const Page = preloadablePage(load, Skeleton);
    preloadPage(Page);
    await Promise.resolve();
    render(<Page schema={{}} tableName="retry" />);
    expect(await screen.findByText('retry')).toBeVisible();
    expect(load).toHaveBeenCalledTimes(2);
  });
});

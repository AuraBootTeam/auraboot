import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { LazyContributedComponent } from './contributed-components';

const getComponentLoader = vi.hoisted(() => vi.fn());
vi.mock('./use-contribution', () => ({ useContributionRegistry: () => ({ getComponentLoader }) }));

it('renders the unavailable state only when no contribution exists', async () => {
  const panel = <LazyContributedComponent contributionId="workflow-panel" unavailable="Read-only" fallback="Loading" />;
  const { rerender } = render(panel);
  expect(screen.getByText('Read-only')).toBeVisible();
  getComponentLoader.mockReturnValue({ load: async () => ({ default: () => <span>Workflow</span> }) });
  rerender(<LazyContributedComponent contributionId="workflow-panel" unavailable="Read-only" fallback="Loading" />);
  expect(screen.queryByText('Read-only')).toBeNull();
  expect(screen.getByText('Loading')).toBeVisible();
  expect(await screen.findByText('Workflow')).toBeVisible();
});

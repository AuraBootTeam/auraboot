import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { AuraBotPanel } from '../AuraBotPanel';

const state = vi.hoisted(() => ({ panelState: 'collapsed', pageContext: {} }));
vi.mock('../AuraBotProvider', () => ({ useAuraBot: () => ({ state, sessions: [] }) }));
vi.mock('../PanelChat', () => ({ PanelChat: () => null }));
vi.mock('../../components-internal/ContextSuggestions', () => ({
  ContextSuggestions: () => <div>suggestions</div>,
}));
vi.mock('../../components-internal/ActionBar', () => ({
  ActionBar: () => <div>actions</div>,
}));
vi.mock('~/contexts/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('~/utils/i18n', () => ({ useSmartText: () => () => '' }));

it('keeps the dock ready while activating suggestions and actions only when open', async () => {
  const fetch = vi.fn().mockResolvedValue({ ok: false });
  vi.stubGlobal('fetch', fetch);
  const panel = () => <MemoryRouter><AuraBotPanel /></MemoryRouter>;
  try {
    const view = render(panel());
    expect(screen.getByTestId('agent-selector-trigger')).toBeTruthy();
    expect(screen.queryByText('actions')).toBeNull();
    expect(screen.queryByText('suggestions')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    state.panelState = 'expanded';
    view.rerender(panel());
    expect(screen.getByText('actions')).toBeTruthy();
    expect(await screen.findByText('suggestions')).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(1);
    state.panelState = 'collapsed';
    view.rerender(panel());
    expect(screen.queryByText('suggestions')).toBeNull();
    expect(screen.getByTestId('agent-selector-trigger')).toBeTruthy();
  } finally {
    vi.unstubAllGlobals();
  }
});

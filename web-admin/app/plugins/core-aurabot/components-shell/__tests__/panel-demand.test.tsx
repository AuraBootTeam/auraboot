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
  const fetch = vi.fn(async (url: string, _options?: RequestInit) =>
    url === '/api/ai/aurabot/observations'
      ? { ok: true, json: async () => ({ code: '0', data: { entries: [{}] } }) }
      : { ok: false },
  );
  vi.stubGlobal('fetch', fetch);
  const panel = () => <MemoryRouter><AuraBotPanel /></MemoryRouter>;
  try {
    const view = render(panel());
    expect(screen.getByTestId('agent-selector-trigger')).toBeTruthy();
    expect(screen.queryByText('actions')).toBeNull();
    expect(screen.queryByText('suggestions')).toBeNull();
    expect(screen.queryByTestId('watch-alert')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    state.panelState = 'expanded';
    view.rerender(panel());
    expect(screen.getByText('actions')).toBeTruthy();
    expect(await screen.findByText('suggestions')).toBeTruthy();
    expect(await screen.findByTestId('watch-alert')).toBeTruthy();
    expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual([
      '/api/ai/aurabot/colleagues',
      '/api/ai/aurabot/observations',
    ]);
    expect(fetch).toHaveBeenCalledWith('/api/ai/aurabot/observations', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ op: 'alerts' }),
    }));
    state.panelState = 'collapsed';
    view.rerender(panel());
    expect(screen.queryByText('suggestions')).toBeNull();
    expect(screen.queryByTestId('watch-alert')).toBeNull();
    expect(screen.getByTestId('agent-selector-trigger')).toBeTruthy();
  } finally {
    state.panelState = 'collapsed';
    vi.unstubAllGlobals();
  }
});

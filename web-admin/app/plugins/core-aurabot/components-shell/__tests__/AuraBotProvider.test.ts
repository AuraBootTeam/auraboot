import { describe, expect, it } from 'vitest';

import { shouldAutoHydrateConversation } from '../AuraBotProvider';

describe('shouldAutoHydrateConversation', () => {
  it('does not overwrite a new draft or an in-flight send with late history', () => {
    const state = { sessionId: 'here', currentConversationId: null, messages: [] };
    expect(shouldAutoHydrateConversation({ ...state, inputValue: 'Draft' }, 'here')).toBe(false);
    expect(shouldAutoHydrateConversation({ ...state, isLoading: true }, 'here')).toBe(false);
  });

  it('keeps stale refresh responses from hydrating after the user starts a new session', () => {
    expect(
      shouldAutoHydrateConversation(
        {
          sessionId: 'session-after-agent-select',
          currentConversationId: null,
          messages: [],
        },
        'session-before-agent-select',
      ),
    ).toBe(false);
  });

  it('allows auto-hydration only while the original empty session is still current', () => {
    expect(
      shouldAutoHydrateConversation(
        {
          sessionId: 'session-before-refresh',
          currentConversationId: null,
          messages: [],
        },
        'session-before-refresh',
      ),
    ).toBe(true);

    expect(
      shouldAutoHydrateConversation(
        {
          sessionId: 'session-before-refresh',
          currentConversationId: null,
          messages: [{ id: 'user-message' }],
        },
        'session-before-refresh',
      ),
    ).toBe(false);
  });
});

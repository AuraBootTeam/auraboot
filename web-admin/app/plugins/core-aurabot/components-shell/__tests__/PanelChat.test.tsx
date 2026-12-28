import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PanelChat } from '../PanelChat';

const loaded = vi.hoisted(() => vi.fn());
vi.mock('~/utils/i18n', () => ({
  useSmartText: () => (labels: Record<string, string>) => labels['en-US'],
}));
vi.mock('../../components-internal/AuraBotChat', () => {
  loaded();
  return { AuraBotChat: () => <textarea aria-label="Draft" /> };
});

it('defers the chat module until the first open and preserves local state on collapse', async () => {
  const { rerender } = render(<PanelChat expanded={false} />);
  expect(loaded).not.toHaveBeenCalled();
  expect(screen.queryByRole('textbox')).toBeNull();
  rerender(<PanelChat expanded />);
  expect(screen.getByRole('status')).toHaveTextContent('Loading chat');
  const draft = await screen.findByRole('textbox');
  fireEvent.change(draft, { target: { value: 'unsent' } });
  rerender(<PanelChat expanded={false} />);
  rerender(<PanelChat expanded />);
  expect(screen.getByRole('textbox')).toHaveValue('unsent');
  expect(loaded).toHaveBeenCalledTimes(1);
});

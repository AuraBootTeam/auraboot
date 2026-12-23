import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { AccountAvatar } from '../AccountAvatar';

it('uses the account image, falls back on failure and accepts a new upload', () => {
  const props = { alt: 'Account', className: 'size-8', name: '林晓' };
  const { rerender } = render(<AccountAvatar {...props} src="/one.png" />);
  fireEvent.error(screen.getByAltText('Account'));
  expect(screen.getByRole('img')).toHaveTextContent('林');
  rerender(<AccountAvatar {...props} src="/two.png" />);
  expect(screen.getByAltText('Account')).toHaveAttribute('src', '/two.png');
  rerender(<AccountAvatar {...props} name="Admin User" src="/avatar.jpeg" />);
  expect(screen.getByRole('img')).toHaveTextContent('AU');
});

const commandSelector = ':scope > button:enabled, :scope > details > summary';

export function moveFocus(node?: HTMLElement | null) {
  if (!node || node.matches(':disabled')) return;
  node.focus({ preventScroll: true });
  node.scrollIntoView?.({ block: 'center', inline: 'nearest' });
}

export function focusRegion(root: HTMLElement, target: string) {
  const region = root.querySelector<HTMLElement>('[data-testid="' + target + '"]');
  if (!region) return;
  for (let el: HTMLElement | null = region; el && el !== root; el = el.parentElement) {
    if (el instanceof HTMLDetailsElement) el.open = true;
  }
  const canvas = region.querySelector<HTMLElement>(
    '[data-slot][tabindex="0"], button[id^="block-source-"][aria-pressed="true"]',
  );
  const control = Array.from(
    region.querySelectorAll<HTMLElement>(
      'button:enabled, input:enabled:not([type=hidden]), select:enabled, textarea:enabled, summary, a[href]',
    ),
  ).find((el) => {
    if (el.closest('[hidden], [inert]')) return false;
    const closed = el.closest('details:not([open])');
    return !closed || closed.querySelector('summary') === el;
  });
  if (!canvas && !control) region.tabIndex = -1;
  moveFocus(canvas ?? control ?? region);
}

export function navigateBar(nav: HTMLElement, event: KeyboardEvent) {
  const current = event.target;
  if (!(current instanceof HTMLElement) || !nav.contains(current)) return false;
  const menu = current.closest('details');
  if (menu?.open && event.key === 'Escape') {
    menu.open = false;
    moveFocus(menu.querySelector('summary'));
    return true;
  }
  const commands = Array.from(nav.querySelectorAll<HTMLElement>(commandSelector));
  const index = commands.indexOf(current);
  if (index < 0) {
    if (!menu || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return false;
    const items = Array.from(menu.querySelectorAll<HTMLElement>('input, button:enabled'));
    const at = items.indexOf(current);
    if (at < 0) return false;
    if (event.key === 'Enter') {
      if (!(current instanceof HTMLInputElement)) return false;
      menu.querySelector<HTMLButtonElement>('button[data-outline-item]')?.click();
    } else {
      moveFocus(items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]);
    }
    return true;
  }
  let next: number;
  switch (event.key) {
    case 'Home':
      next = 0;
      break;
    case 'End':
      next = commands.length - 1;
      break;
    case 'ArrowLeft':
      next = (index + commands.length - 1) % commands.length;
      break;
    case 'ArrowRight':
      next = (index + 1) % commands.length;
      break;
    default:
      return false;
  }
  if (menu) menu.open = false;
  moveFocus(commands[next]);
  return true;
}

export function cycleRegion(nav: HTMLElement, current: EventTarget | null, reverse: boolean) {
  const root = nav.closest('main');
  if (!root) return;
  const regions = [
    'report-workbench',
    'grid-editor',
    'block-editor',
    'report-properties',
    'publication',
    'report-runtime',
  ].filter((id) => root.querySelector('[data-testid="' + id + '"]'));
  // The inspector is nested in the editor. The innermost region owns focus.
  const index = regions.reduce(
    (found, id, i) =>
      current instanceof Element && current.closest('[data-testid="' + id + '"]') ? i : found,
    -1,
  );
  const next =
    index < 0
      ? reverse
        ? regions.length - 1
        : 0
      : (index + (reverse ? -1 : 1) + regions.length) % regions.length;
  if (regions[next]) focusRegion(root, regions[next]);
}

export function focusDiagnostic(element: HTMLElement, code?: string) {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (node instanceof HTMLDetailsElement) node.open = true;
  }
  if (element instanceof HTMLButtonElement) {
    element.click();
    moveFocus(element);
    return;
  }
  const controls = element.querySelectorAll<HTMLElement>(
    'select:enabled, input:enabled, textarea:enabled, button:enabled',
  );
  const field = code
    ? Array.from(controls).find((node) => node.dataset.diagnostic === code)
    : undefined;
  moveFocus(field ?? controls[0]);
}

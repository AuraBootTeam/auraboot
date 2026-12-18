import { afterEach, expect, it } from 'vitest';
import { cycleRegion, focusRegion, navigateBar } from './workbenchKeys';
afterEach(() => document.body.replaceChildren());
function fixture() {
  document.body.innerHTML =
    '<main><nav data-testid="report-workbench"><button>Canvas</button><details><summary>Outline</summary><input><button data-outline-item>Item</button></details><button disabled>Busy</button><button>Focus</button></nav><section data-testid="grid-editor"><button>Other</button><button data-slot="A1" tabindex="0">Cell</button><aside data-testid="report-properties"><input disabled><button>Style</button></aside></section><details data-testid="publication"><summary>Publish</summary></details></main>';
  const nav = document.querySelector('nav')!;
  nav.addEventListener('keydown', (event) => {
    if (navigateBar(nav, event)) event.preventDefault();
  });
  return nav;
}
function key(value: string) {
  return document.activeElement!.dispatchEvent(
    new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }),
  );
}
it('wraps top level commands and skips disabled and nested actions', () => {
  const nav = fixture();
  nav.querySelector('button')!.focus();
  key('ArrowLeft');
  expect(document.activeElement?.textContent).toBe('Focus');
  key('ArrowLeft');
  expect(document.activeElement?.textContent).toBe('Outline');
  key('Home');
  expect(document.activeElement?.textContent).toBe('Canvas');
  key('End');
  expect(document.activeElement?.textContent).toBe('Focus');
});
it('keeps native input editing, selects the first result and returns focus on escape', () => {
  const nav = fixture();
  const details = nav.querySelector('details')!;
  details.open = true;
  nav.querySelector('input')!.focus();
  expect(key('ArrowLeft')).toBe(true);
  let hits = 0;
  nav.querySelector('details button')!.addEventListener('click', () => hits++);
  key('Enter');
  expect(hits).toBe(1);
  key('ArrowDown');
  expect(document.activeElement?.textContent).toBe('Item');
  key('Escape');
  expect(details.open).toBe(false);
  expect(document.activeElement?.textContent).toBe('Outline');
});
it('visits the active cell, nested inspector and publication in both directions', () => {
  const nav = fixture();
  focusRegion(nav.closest('main')!, 'report-workbench');
  for (const title of ['Cell', 'Style', 'Publish', 'Canvas']) {
    cycleRegion(nav, document.activeElement, false);
    expect(document.activeElement?.textContent).toBe(title);
  }
  cycleRegion(nav, document.activeElement, true);
  expect(document.activeElement?.textContent).toBe('Publish');
  expect(document.querySelector<HTMLDetailsElement>('[data-testid="publication"]')?.open).toBe(
    true,
  );
});

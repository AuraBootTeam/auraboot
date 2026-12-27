import { lazy, Suspense, useEffect, useState, type ComponentType } from 'react';

// Only fetch on first open. Keep mounted afterwards so close effects, drafts
// and the user's chart configuration behave like the eager panel.
export function lazyPanel<P extends { open: boolean }>(load: () => Promise<ComponentType<P>>) {
  const Panel = lazy(() => load().then((Component) => ({ default: Component })));
  return function DeferredPanel(props: P) {
    const [opened, setOpened] = useState(props.open);
    useEffect(() => {
      if (props.open) setOpened(true);
    }, [props.open]);

    if (!props.open && !opened) return null;
    return (
      <Suspense fallback={props.open ? <progress className="fixed inset-x-0 top-0 z-50 w-full" /> : null}>
        <Panel {...props} />
      </Suspense>
    );
  };
}

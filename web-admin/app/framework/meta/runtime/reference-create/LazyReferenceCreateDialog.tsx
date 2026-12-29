import { lazy, Suspense } from 'react';
import type { ReferenceCreateDialogProps } from './ReferenceCreateDialog';

const Dialog = lazy(async () => ({
  default: (await import('./ReferenceCreateDialog')).ReferenceCreateDialog,
}));

// Both field renderers can appear on pages without a single create action.
// Keep the nested DSL form and its dialog outside the parent form's mount.
export function LazyReferenceCreateDialog(props: ReferenceCreateDialogProps) {
  if (!props.open) return null;
  return (
    <Suspense fallback={<span role="status" aria-busy="true">…</span>}>
      <Dialog {...props} />
    </Suspense>
  );
}

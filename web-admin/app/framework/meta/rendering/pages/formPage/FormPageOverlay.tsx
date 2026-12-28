import { formActionWidth } from '~/shared/designer/formBlockGrid';
import { useState } from 'react';
import { Dialog, DialogContent, DialogTitle } from '~/ui/ui/dialog';

export function FormPageOverlay({ button, disabled, label, title }: {
  button: Record<string, unknown>;
  disabled: boolean;
  label: string;
  title: string;
}) {
  const [open, setOpen] = useState(false);
  const key = typeof button.pageKey === 'string' ? button.pageKey.trim() : '';
  const width = Math.max(320, Math.min(1200, Number(button.width) || 640));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <button type="button" style={formActionWidth(button.span, 0.75)} className="rounded-control border px-4 py-2 text-sm font-medium"
        data-testid={`form-btn-${button.code}`} disabled={disabled || !key}
        onClick={() => { if (!button.confirm || window.confirm(label + '?')) setOpen(true); }}>
        {label}
      </button>
      <DialogContent placement={button.actionType === 'drawer' ? 'right' : 'center'}
        style={{ width, maxWidth: '95vw' }} className="p-5">
        <DialogTitle>{title}</DialogTitle>
        {open && <iframe title={title} className="h-[70vh] w-full flex-1 border-0"
          onLoad={event => {
            // Keyboard events inside an embedded form do not bubble to the parent dialog.
            const doc = event.currentTarget.contentDocument;
            doc?.addEventListener('keydown', keyEvent => {
              if (keyEvent.key !== 'Escape' || keyEvent.defaultPrevented || keyEvent.isComposing ||
                  doc.querySelector('[role="dialog"], [role="alertdialog"], [role="listbox"]') ||
                  doc.activeElement?.getAttribute('aria-expanded') === 'true') return;
              setOpen(false);
            });
          }}
          src={`/p/c/${encodeURIComponent(key)}`} />}
      </DialogContent>
    </Dialog>
  );
}

import { createContext, useContext, useLayoutEffect, useState, type ReactNode, type ComponentType } from 'react';
import { useLocation } from 'react-router';
import { useAuth } from '~/contexts/AuthContext';
import { ProtectedFilePreviewProvider } from '~/framework/meta/rendering/components/ProtectedFilePreviewProvider';
import { cancelCurrentFormDialog, registerFormDialogScope } from './formDialogLifecycle';

export const SharedFormDialogContext = createContext(false);

/** One listener per application; old page-local mounts remain standalone-compatible. */
export function FormDialogProvider({ children, Host = DeferredHost }: { children: ReactNode; Host?: ComponentType }) {
  const location = useLocation();
  const { user } = useAuth();
  const scope = `${location.key}:${user?.pid ?? user?.id ?? ''}:${user?.tenantId ?? ''}`;
  useLayoutEffect(() => {
    const controller = new AbortController();
    const unregister = registerFormDialogScope(controller.signal);
    return () => {
      controller.abort();
      unregister();
      cancelCurrentFormDialog();
    };
  }, [scope]);
  return (
    <ProtectedFilePreviewProvider>
      <SharedFormDialogContext.Provider value={true}>
        {children}
        <Host key={scope} />
      </SharedFormDialogContext.Provider>
    </ProtectedFilePreviewProvider>
  );
}

// Page-local hosts are only needed when embedded outside the application shell.
export function StandaloneFormDialog() {
  return useContext(SharedFormDialogContext) ? null : <DeferredHost />;
}

// Keep only a scope-bound listener in the shell. The real host takes over
// after mount settles, including the latest non-cancelled request.
function DeferredHost() {
  const [host, setHost] = useState<ReactNode>(null);
  useLayoutEffect(() => {
    let pending: CustomEvent | undefined;
    let active = true;
    let loading = false;
    function discard() {
      const old = pending;
      pending = undefined;
      old?.detail.submission?.dispose();
      old?.detail.onCancel?.();
    }
    function cancel(event: Event) {
      const id = (event as CustomEvent).detail?.requestId;
      if (id === undefined || id === pending?.detail.requestId) discard();
    }
    function detach() {
      window.removeEventListener('dialog:form', open);
      window.removeEventListener('dialog:form:cancel', cancel);
    }
    function take() {
      detach();
      const event = pending;
      pending = undefined;
      return event;
    }
    function open(event: Event) {
      if (!(event as CustomEvent).detail) return;
      discard();
      pending = event as CustomEvent;
      if (loading) return;
      loading = true;
      void import('./FormDialog').then(({ FormDialogHost }) => {
        if (active) setHost(<FormDialogHost takePending={take} />);
      }).catch(error => {
        if (!active) return;
        loading = false;
        discard();
        console.error('Failed to load form dialog', error);
      });
    }
    window.addEventListener('dialog:form', open);
    window.addEventListener('dialog:form:cancel', cancel);
    return () => {
      active = false;
      detach();
      discard();
    };
  }, []);
  return host;
}

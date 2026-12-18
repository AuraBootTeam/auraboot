// Mount in a connected container in an authenticated AuraBoot application.
const mounts = new WeakMap();
export function mountReport(container, { pid, parameters = {}, title = 'Report', onState }) {
  if (
    !(container instanceof HTMLElement) ||
    !container.isConnected ||
    typeof pid !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(pid)
  )
    throw Error('REPORT_TARGET');
  mounts.get(container)?.destroy();
  let controller,
    timer,
    disposed = false;
  function clear() {
    clearTimeout(timer);
    controller?.abort();
    container.replaceChildren();
  }
  function update(values) {
    if (disposed) throw Error('REPORT_CLOSED');
    clear();
    const source = JSON.stringify(values);
    const target = document.createElement('section');
    target.setAttribute('aria-label', title);
    target.dataset.reportHost = pid;
    container.append(target);
    controller = new AbortController();
    const { signal } = controller;
    function notify(state) {
      if (signal.aborted) return;
      clearTimeout(timer);
      if (state !== 'ready') clear();
      onState?.(state);
    }
    timer = setTimeout(() => notify('unavailable'), 30000);
    target.dispatchEvent(
      new CustomEvent('aura-report-mount', {
        bubbles: true,
        detail: { pid, source, signal, notify },
      }),
    );
  }
  const handle = {
    update,
    destroy() {
      if (disposed) return;
      disposed = true;
      clear();
      mounts.delete(container);
    },
  };
  update(parameters);
  mounts.set(container, handle);
  return handle;
}

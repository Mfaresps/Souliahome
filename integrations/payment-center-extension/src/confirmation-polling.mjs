// Compile-time destination: never send Shopify session tokens to a URL supplied by a browser or setting.
export const CONFIRMATION_ENDPOINT = 'https://admin.soulia.store/api/payment-center/confirmation';
export const POLL_INTERVAL_MS = 7000;

/**
 * @param {{orderId: string, getToken: () => Promise<string>, onStatus: (value: {state: string, canOpenInstapay: boolean}) => void,
 * request?: typeof fetch, schedule?: typeof setTimeout, cancel?: typeof clearTimeout, now?: () => number}} options
 */
export function startConfirmationPolling({ orderId, getToken, onStatus, request = fetch,
  schedule = setTimeout, cancel = clearTimeout, now = Date.now }) {
  let stopped = false;
  let timer;
  let timeout;
  let controller;
  const report = (state, canOpenInstapay = false) => {
    if (!stopped) onStatus({ state, canOpenInstapay });
  };
  report('pending');
  async function poll() {
    const started = now();
    const currentController = new AbortController();
    controller = currentController;
    let terminal = false;
    try {
      const result = await Promise.race([
        (async () => {
          const token = await getToken();
          if (stopped || currentController.signal.aborted) throw new Error('Stopped');
          const response = await request(`${CONFIRMATION_ENDPOINT}?orderId=${encodeURIComponent(orderId)}`, {
            headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: currentController.signal,
          });
          if (response.status === 403) return { state: 'authorization_required', canOpenInstapay: false };
          if (!response.ok) throw new Error('Unavailable');
          return response.json();
        })(),
        new Promise((_, reject) => {
          timeout = schedule(() => { currentController.abort(); reject(new Error('Timeout')); }, 5000);
        }),
      ]);
      if (!result || !['pending', 'confirmed', 'cancelled', 'unavailable', 'authorization_required'].includes(result.state)
        || typeof result.canOpenInstapay !== 'boolean'
        || result.canOpenInstapay !== (result.state === 'confirmed')) throw new Error('Invalid status');
      report(result.state, result.canOpenInstapay);
      terminal = ['cancelled', 'authorization_required'].includes(result.state);
    } catch { report('unavailable'); }
    finally {
      cancel(timeout);
      if (!stopped && !terminal) timer = schedule(poll, Math.max(0, POLL_INTERVAL_MS - (now() - started)));
    }
  }
  void poll();
  return () => { stopped = true; cancel(timer); cancel(timeout); controller?.abort(); };
}

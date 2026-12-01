import { runInNewContext as runVm, RunningCodeOptions } from 'vm';

/** Existing workflow fixtures act as an authorized operator. Permission denials
 * are exercised separately in pickup-permissions.spec.ts. */
export function runInNewContext(code: string, context: any, options?: RunningCodeOptions): any {
  context._puCanEdit ??= () => true;
  context._puRequireEdit ??= () => true;
  // Nov 24, 2026: `pickup-orders-edit` became five actions; page code asks `_puCan(action)` /
  // `_puRequire(action)` (index.html). The authorized operator holds all of them.
  context._puCan ??= () => true;
  context._puRequire ??= () => true;
  // Page globals the pickup code reads since Nov 2026; a fixture may still set its own.
  context.currentPage ??= 'pickup-orders';
  context.currentUser ??= { _id: 'operator', username: 'operator', name: 'Operator', role: 'admin', perms: [] };
  context._pwPrepEditBlocks ??= () => false; // no «order edited during preparation» notice holding the scan
  context._apiWriteRevision ??= 0; // index.html: bumped by every write so a stale read is not applied
  context._recordTransactionSummaryChange ??= () => {}; // index.html: keeps the startup-overview cache in step
  if (context.localStorage === undefined) {
    const store = new Map<string, string>();
    context.localStorage = { getItem: (k: string) => store.has(k) ? store.get(k) : null, setItem: (k: string, v: string) => { store.set(k, String(v)); }, removeItem: (k: string) => { store.delete(k); }, clear: () => store.clear() };
  }
  // barcode-input.js watches the DOM for new entry fields at load; the sandbox has no DOM to watch.
  context.MutationObserver ??= class { observe() {} disconnect() {} takeRecords() { return []; } };
  context._puSyncPermissions ??= () => {};
  context._requirePageAccess ??= () => true;
  return runVm(code, context, options);
}

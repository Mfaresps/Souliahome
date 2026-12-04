/**
 * «متابعة سلة متروكة» — the follow-up kind opened for every Shopify abandoned checkout (Dec 4, 2026).
 *
 * It lives in the ordinary follow-ups collection (same trail, call attempts, reminders, deferral,
 * follow-ups page) under its own reason and its own status set, worded for an abandoned cart rather
 * than for confirming an order.
 *
 * ⚠ `ar` is the STORED status (follow-ups store the Arabic text, like every other follow-up status).
 *   Never rename one; add a new entry instead.
 * ⚠ Mirrored in index.html (`ABANDONED_FU_STATUSES`, FU_STATUS_STYLES, _FU_STATUS_EN, FU_SETTLED_STATUSES,
 *   _FU_DONE_STATUSES). The settled ones are part of `DONE_STATUSES` (followups.service.ts) through
 *   ABANDONED_FU_SETTLED, so reminders stop on them.
 * `system` = set only by the system (the checkout became an order) — the status endpoint refuses it.
 */
export const ABANDONED_FU_REASON = 'متابعة سلة متروكة';
export const ABANDONED_FU_SOURCE = 'abandoned-checkout';

export interface AbandonedFuStatus { code: string; ar: string; en: string; settled?: boolean; system?: boolean }

export const ABANDONED_FU_STATUSES: AbandonedFuStatus[] = [
  { code: 'new',            ar: 'لم يُتواصل مع العميل بعد',      en: 'Not contacted yet' },
  { code: 'no-answer',      ar: 'لم يرد على الاتصال',            en: 'No answer' },
  { code: 'call-later',     ar: 'طلب التواصل في وقت لاحق',       en: 'Asked to be called later' },
  { code: 'link-sent',      ar: 'أُرسل رابط استكمال الطلب',       en: 'Recovery link sent' },
  { code: 'hesitant',       ar: 'متردد في إكمال الشراء',          en: 'Hesitant to buy' },
  { code: 'will-complete',  ar: 'وعد بإكمال الطلب بنفسه',         en: 'Promised to complete it' },
  { code: 'not-interested', ar: 'لم يعد مهتمًا بالشراء',          en: 'No longer interested', settled: true },
  { code: 'wrong-number',   ar: 'رقم الهاتف غير صحيح',           en: 'Wrong phone number', settled: true },
  { code: 'duplicate',      ar: 'سلة مكررة — للعميل طلب آخر',    en: 'Duplicate — already ordered', settled: true },
  // A cart too old to chase any more (owner, Dec 4, 2026 — the carts imported from Shopify's history).
  { code: 'expired',        ar: 'انتهت مدة المتابعة', en: 'Follow-up window passed', settled: true },
  { code: 'converted',      ar: 'حُوّلت السلة إلى طلب',           en: 'Turned into an order', settled: true, system: true },
  { code: 'recovered',      ar: 'أكمل العميل الطلب بنفسه',        en: 'Customer completed the order', settled: true, system: true },
];

export const ABANDONED_FU_DEFAULT = ABANDONED_FU_STATUSES[0].ar;
export const ABANDONED_FU_SETTLED = ABANDONED_FU_STATUSES.filter(s => s.settled).map(s => s.ar);

/** A code or the stored Arabic text → the status entry. */
export function abandonedFuStatus(value: unknown): AbandonedFuStatus | null {
  const v = String(value ?? '').trim();
  return ABANDONED_FU_STATUSES.find(s => s.code === v || s.ar === v) || null;
}

export function abandonedFuStatusByCode(code: string): AbandonedFuStatus {
  return ABANDONED_FU_STATUSES.find(s => s.code === code) as AbandonedFuStatus;
}

/** Settled = nothing left to chase (its own settled statuses, the generic ones, or cancelled). */
const GENERIC_DONE = ['تم حل المشكلة', 'تمت المتابعة', 'تمت عملية التأكيد', 'العميل ألغى الطلب'];
export function isAbandonedFuSettled(fu: { status?: string; cancelled?: boolean } | null | undefined): boolean {
  if (!fu) return false;
  return !!fu.cancelled || ABANDONED_FU_SETTLED.includes(String(fu.status || '')) || GENERIC_DONE.includes(String(fu.status || ''));
}

/**
 * Copies a follow-up's state onto its abandoned checkout (`followUp` summary, owner, and open ↔
 * closed). Called from the follow-up schema hooks, so EVERY path that changes the follow-up — trail,
 * call attempts, status endpoint, deferral, cancel, the follow-ups page — keeps the checkout in step.
 * Never touches a checkout that already became an order (recovered / converted). Never throws.
 */
export async function mirrorAbandonedFollowUp(db: any, fu: any): Promise<void> {
  try {
    if (!fu?.abandonedCheckoutId || !db) return;
    const comments = Array.isArray(fu.comments) ? fu.comments : [];
    const calls = comments.filter((c: any) => c.kind === 'call');
    const last = comments[comments.length - 1];
    const settled = isAbandonedFuSettled(fu);
    const col = db.collection('shopifyabandonedcheckouts');
    const id = String(fu.abandonedCheckoutId);
    await col.updateOne({ _id: id }, { $set: {
      followUpId: String(fu._id),
      followUp: {
        id: String(fu._id), ticketNo: fu.ticketNo || '', status: fu.status || '', settled,
        cancelled: !!fu.cancelled, calls: calls.length,
        lastCall: calls.length ? calls[calls.length - 1].callOutcome || '' : '',
        lastAt: last?.createdAt || fu.updatedAt || null,
        deferredUntil: fu.deferredUntil || null,
        responsibleId: fu.responsibleId || '', responsibleName: fu.responsibleName || '',
      },
      ...(fu.responsibleId ? { assignedTo: String(fu.responsibleId), assignedToName: fu.responsibleName || '', assignedToUsername: fu.responsibleUsername || '' } : {}),
    } });
    const system = abandonedFuStatus(fu.status)?.system;
    if (settled && !system) await col.updateOne({ _id: id, state: 'open' }, { $set: { state: 'closed', closedAt: new Date().toISOString() } });
    if (!settled) await col.updateOne({ _id: id, state: 'closed' }, { $set: { state: 'open' }, $unset: { closedAt: '' } });
  } catch { /* the follow-up itself is saved; the checkout catches up on the next change */ }
}

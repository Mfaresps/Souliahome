/**
 * Failed delivery — the accounting rules in one place (Dec 6, 2026). PURE: no database, no network.
 *
 * ── THE MODEL ────────────────────────────────────────────────────────────────────────────────
 * The shipping the customer paid on the invoice (`shipCost`) covers ONE successful delivery. Every
 * waybill that fails costs what Bosta charged for it (forward + return leg) — `carrierFee`.
 *
 *   loss of a failed delivery = Σ carrier fees of the failed waybills
 *                             + cost of the goods that did not come back (lost / damaged pieces)
 *                             − what the customer paid for the new delivery (redelivery fee)
 *                             − shipping kept from the customer's deposit
 *                             − compensation Bosta granted
 *
 * Who carries it follows the reason:
 *   courier  — «خطأ شركة الشحن», «الشحنة ضاعت»: Soulia carries it, the customer pays nothing more,
 *              and a compensation claim can recover it.
 *   customer — «رفض الاستلام», «تعذّر الوصول», «عنوان أو بيانات خطأ»: a reship charges the customer a
 *              redelivery fee typed by the employee, added to the invoice as its own line.
 *
 * ── THE CASH RULE (never lose twice) ─────────────────────────────────────────────────────────
 * Bosta deducts its fees from what it holds for us and pays the rest in ONE transfer; the vault
 * records that transfer only. So none of these figures ever posts a vault entry: they are costs on
 * the order, and the payout's «expected» figure includes them so a transfer reconciles to zero.
 * The only vault entry here is a compensation Bosta paid OUTSIDE its transfer (`channel: 'direct'`).
 *
 * ── APPLIES FROM DEPLOY ──────────────────────────────────────────────────────────────────────
 * Only records written by the new code carry `fault`, and only those are counted. Older closes and
 * reships keep the figures they were recorded with (owner, Dec 6, 2026).
 */

export type DeliveryFault = 'courier' | 'customer';

export const FAILED_DELIVERY_ACCOUNTING_KEY = 'failed-delivery-accounting';

/** Closing reason → who carries the cost. ⚠ Mirrored by FD_OUTCOME_FAULT in index.html. */
export const OUTCOME_FAULT: Record<string, DeliveryFault> = {
  refused: 'customer',
  unreachable: 'customer',
  'bad-address': 'customer',
  'courier-error': 'courier',
  lost: 'courier',
};

export const faultOfOutcome = (outcome: string): DeliveryFault | '' => OUTCOME_FAULT[String(outcome || '')] || '';

const r2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;
const pos = (v: unknown): number => Math.max(0, r2(Number(v) || 0));

/**
 * The one rule for «this order reached the customer». The returns path and the failed-delivery path
 * both use it, so an order can never qualify for both or for neither. ⚠ Mirrored by
 * `_isDeliveredToCustomer` in index.html.
 */
export function isDeliveredToCustomer(tx: any): boolean {
  if (!tx) return false;
  return !!tx.deliveredAt
    || String(tx.bostaStatus || '').toUpperCase() === 'DELIVERED'
    || tx.pickupStatus === 'Delivered';
}

/** Compensation states. `approved` = Bosta accepted it; `received` = the money arrived. */
export const COMPENSATION_STATUSES = ['claimed', 'approved', 'received', 'rejected'] as const;
export type CompensationStatus = (typeof COMPENSATION_STATUSES)[number];

/** Counted as income once Bosta accepted it — whether the money has landed yet or not. */
export const compensationCounts = (c: any): boolean => ['approved', 'received'].includes(String(c?.status || ''));

export const compensationAmount = (c: any): number => (compensationCounts(c) ? pos(c.approvedAmount) : 0);

export interface FailedDeliveryEvent {
  kind: 'carrier-fee' | 'goods-loss' | 'redelivery-fee' | 'retained-shipping' | 'compensation';
  at: string;
  /** Always positive; `cost` tells the direction. */
  amount: number;
  cost: boolean;
  fault: DeliveryFault | '';
}

/** Every accounting event of one sale's failed deliveries — only the records the new rules wrote. */
export function failedDeliveryEvents(tx: any): FailedDeliveryEvent[] {
  const out: FailedDeliveryEvent[] = [];
  for (const a of Array.isArray(tx?.shipmentAttempts) ? tx.shipmentAttempts : []) {
    if (!a || !a.fault) continue;
    const at = String(a.endedAt || '');
    if (pos(a.carrierFee) > 0) out.push({ kind: 'carrier-fee', at, amount: pos(a.carrierFee), cost: true, fault: a.fault });
    if (pos(a.customerCharge) > 0) out.push({ kind: 'redelivery-fee', at, amount: pos(a.customerCharge), cost: false, fault: a.fault });
  }
  const fd = tx?.failedDelivery;
  if (fd && fd.fault) {
    const at = String(fd.closedAt || '');
    if (pos(fd.returnShipCost) > 0) out.push({ kind: 'carrier-fee', at, amount: pos(fd.returnShipCost), cost: true, fault: fd.fault });
    if (pos(fd.goodsLossCost) > 0) out.push({ kind: 'goods-loss', at, amount: pos(fd.goodsLossCost), cost: true, fault: fd.fault });
    if (pos(fd.shipRetained) > 0) out.push({ kind: 'retained-shipping', at, amount: pos(fd.shipRetained), cost: false, fault: fd.fault });
  }
  for (const c of Array.isArray(tx?.carrierCompensations) ? tx.carrierCompensations : []) {
    const amount = compensationAmount(c);
    if (amount > 0) out.push({ kind: 'compensation', at: String(c.approvedAt || c.createdAt || ''), amount, cost: false, fault: 'courier' });
  }
  return out;
}

export interface FailedDeliveryTotals {
  carrierFees: number;
  goodsLoss: number;
  redeliveryFees: number;
  retainedShipping: number;
  compensation: number;
  /** costs − recoveries. Positive = a loss that reduces profit. */
  net: number;
}

const emptyTotals = (): FailedDeliveryTotals =>
  ({ carrierFees: 0, goodsLoss: 0, redeliveryFees: 0, retainedShipping: 0, compensation: 0, net: 0 });

function addEvent(t: FailedDeliveryTotals, e: FailedDeliveryEvent): void {
  if (e.kind === 'carrier-fee') t.carrierFees += e.amount;
  else if (e.kind === 'goods-loss') t.goodsLoss += e.amount;
  else if (e.kind === 'redelivery-fee') t.redeliveryFees += e.amount;
  else if (e.kind === 'retained-shipping') t.retainedShipping += e.amount;
  else t.compensation += e.amount;
}

function finish(t: FailedDeliveryTotals): FailedDeliveryTotals {
  const out = {
    carrierFees: r2(t.carrierFees), goodsLoss: r2(t.goodsLoss), redeliveryFees: r2(t.redeliveryFees),
    retainedShipping: r2(t.retainedShipping), compensation: r2(t.compensation), net: 0,
  };
  out.net = r2(out.carrierFees + out.goodsLoss - out.redeliveryFees - out.retainedShipping - out.compensation);
  return out;
}

const dayOf = (iso: string): string => String(iso || '').slice(0, 10);

export interface FailedDeliveryReport {
  totals: FailedDeliveryTotals;
  byFault: Record<DeliveryFault, FailedDeliveryTotals>;
  orders: number;
  rows: Array<{ txId: string; ref: string; client: string; fault: DeliveryFault | ''; outcome: string; attempts: number } & FailedDeliveryTotals>;
}

/**
 * The report over a period (by each event's own date, compared on the day like every other report).
 * Cancelled sales are included on purpose — a failed delivery closed without a reship IS a cancelled
 * sale, and its costs are exactly what the profit used to miss.
 */
export function summarizeFailedDeliveries(txs: any[], from?: string, to?: string): FailedDeliveryReport {
  const totals = emptyTotals();
  const byFault: Record<DeliveryFault, FailedDeliveryTotals> = { courier: emptyTotals(), customer: emptyTotals() };
  const rows: FailedDeliveryReport['rows'] = [];
  for (const tx of txs || []) {
    if (tx?.type && tx.type !== 'مبيعات') continue;
    const events = failedDeliveryEvents(tx).filter((e) => {
      const d = dayOf(e.at);
      return (!from || d >= dayOf(from)) && (!to || d <= dayOf(to));
    });
    if (!events.length) continue;
    // One fault per order: the closing decision, else the latest reship. A compensation counts under
    // that fault too (it recovers that order's loss), else under «courier».
    const attempts = (Array.isArray(tx.shipmentAttempts) ? tx.shipmentAttempts : []).filter((a: any) => a?.fault);
    const fault = (tx.failedDelivery?.fault || attempts[attempts.length - 1]?.fault || '') as DeliveryFault | '';
    const own = emptyTotals();
    for (const e of events) {
      addEvent(totals, e);
      addEvent(own, e);
      const f = (fault || e.fault) as DeliveryFault;
      if (f === 'courier' || f === 'customer') addEvent(byFault[f], e);
    }
    rows.push({
      txId: String(tx._id || ''), ref: String(tx.ref || ''), client: String(tx.client || ''), fault,
      outcome: String(tx.failedDelivery?.outcome || ''),
      attempts: (Array.isArray(tx.shipmentAttempts) ? tx.shipmentAttempts.length : 0),
      ...finish(own),
    });
  }
  rows.sort((a, b) => b.net - a.net);
  return {
    totals: finish(totals),
    byFault: { courier: finish(byFault.courier), customer: finish(byFault.customer) },
    orders: rows.length,
    rows,
  };
}

/**
 * Reship: what the customer pays on top. A courier fault charges nothing whatever was typed;
 * a customer fault charges what the employee entered (0 allowed — goodwill).
 */
export function redeliveryCharge(fault: DeliveryFault, typed: unknown): number {
  return fault === 'courier' ? 0 : pos(typed);
}

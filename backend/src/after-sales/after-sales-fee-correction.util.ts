import { afterSalesQuote, money } from './after-sales.policy';

/**
 * The arithmetic of «تصحيح الرسوم», kept pure so it can be tested on its own.
 * `paidOnDifference` = deposits already approved on the replacement; `waybillCod` = the amount frozen on the Bosta
 * waybill (it cannot be changed after pickup, so Bosta collects it whatever the new fee is).
 * Overpayment = what the customer pays in total on the difference minus the corrected difference.
 */
export function feeCorrection(input: { kind: string; reason: string; quote: any; newFee: number; paidOnDifference: number; waybillCod: number | null }) {
  const q = input.quote || {};
  const quote = afterSalesQuote(input.kind, input.reason, Number(q.credit) || 0, Number(q.replacement) || 0, Number(input.newFee), Number(q.discount) || 0);
  if (input.kind !== 'exchange') return { quote, overpayment: 0 };
  const paid = money((Number(input.paidOnDifference) || 0) + (input.waybillCod == null ? 0 : Number(input.waybillCod) || 0));
  return { quote, overpayment: money(Math.max(0, paid - quote.collectDue)) };
}

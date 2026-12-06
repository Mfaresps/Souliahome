import { RS_REASONS } from './supplier-return-statement.constants';

export interface RsLabelInvoice { id: string; ref: string; date: string; codes: string[]; productIds: string[] }

/** A label is one sheet of paper per piece; no real statement is near this. */
export const RS_LABELS_PER_LINE = 1000;

/**
 * When the goods of one line were bought. A statement line has no piece identities, so:
 * the linked invoice (or the one the linked order became) if it holds the product → the supplier's newest
 * invoice of that product up to the statement's date (and not before the linked order) → the linked
 * document's own date → unknown.
 */
export function rsLinePurchase(
  line: { productId?: string; code?: string },
  ctx: { statementDate: string; linkedInvoiceId: string; linkedDate: string; linkedRef: string; notBefore: string; invoices: RsLabelInvoice[] },
): { date: string; ref: string } {
  const holds = (i: RsLabelInvoice) => (!!line.productId && i.productIds.includes(line.productId)) || (!!line.code && i.codes.includes(line.code));
  const own = ctx.invoices.find((i) => i.id === ctx.linkedInvoiceId && holds(i));
  const newest = own || ctx.invoices
    .filter((i) => i.date && holds(i) && i.date <= ctx.statementDate && i.date >= ctx.notBefore)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))[0];
  return newest?.date ? { date: newest.date, ref: newest.ref } : { date: ctx.linkedDate, ref: ctx.linkedRef };
}

/** Same shape as the supplier return's label items, with the reason on each product. Lines without a quantity are left out. */
export function rsLabelItems(doc: any, purchaseOf: (line: any) => { date: string; ref: string }) {
  return (doc?.lines || []).map((line: any, index: number) => {
    const qty = Math.min(RS_LABELS_PER_LINE, Math.max(0, Math.floor(Number(line.qty) || 0)));
    const { date, ref } = purchaseOf(line);
    return {
      code: String(line.code || ''), name: String(line.name || ''), imageUrl: String(line.imageUrl || ''), qty,
      reason: line.reason === 'other' ? 'أخرى' : RS_REASONS.find((r) => r.code === line.reason)?.ar || '',
      reasonDetails: String(line.reasonNote || ''),
      pieces: Array.from({ length: qty }, (_, i) => ({ key: `${index}:${i}`, manualCode: '', purchaseDate: date, purchaseRef: ref })),
    };
  }).filter((item: any) => item.qty > 0);
}

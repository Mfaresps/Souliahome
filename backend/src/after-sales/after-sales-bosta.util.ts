import { parseBostaSettlementPricing } from '../shared/bosta-pricing.util';

/**
 * What the case window may prefill from Bosta for one after-sales shipment.
 * ⚠ Display only: delivery and settlement are still saved by a person, and the server re-checks every rule.
 * `cost` = what Bosta deducted (wallet) once known, else the shipment log's closing price, which can still change.
 */
export function afterSalesBostaFacts(raw: any, shipment: any) {
  const pricing = parseBostaSettlementPricing(raw);
  const status = String(shipment?.carrierStatus || '');
  return {
    available: true,
    trackingNumber: String(shipment?.trackingNumber || ''),
    cost: pricing ? pricing.priceAfterVat : null,
    costSource: pricing ? pricing.feesSource : '',
    delivered: !!pricing?.isDelivered || status === 'DELIVERED',
    deliveredAt: pricing?.deliveredAt || '',
  };
}

/**
 * A Bosta EXCHANGE (type 30) ends «Returned to business» (46) both when it succeeded — the replacement was handed over
 * and the old piece came back — and when the customer refused. Only a SUCCEEDED delivery attempt tells them apart
 * (#3095: attempt «delivery» 30/11 succeeded with COD 2,474, then «exchanged_returned»). Returns that time, or ''.
 */
export function exchangeHandedOverAt(raw: any): string {
  const d = raw?.data && typeof raw.data === 'object' ? raw.data : raw || {};
  const type = d.type?.code ?? d.type;
  if (Number(type) !== 30 && String(d.type?.value || type || '').toLowerCase() !== 'exchange') return '';
  const done = (Array.isArray(d.attempts) ? d.attempts : [])
    .filter((a: any) => String(a?.type || '').toLowerCase() === 'delivery' && a?.succeededAt)
    .map((a: any) => String(a.succeededAt || a.attemptDate || ''))
    .filter((at: string) => !Number.isNaN(Date.parse(at))).sort();
  return done[0] || '';
}

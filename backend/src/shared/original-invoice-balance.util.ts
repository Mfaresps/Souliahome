/** City/district Bosta recorded for an earlier delivery (ids + names), or nothing. */
export function bostaDropOffHint(dropOff: any): { cityId?: string; districtId?: string; districtName?: string; districtNameAr?: string } {
  const out: any = {};
  if (dropOff?.city?._id) out.cityId = String(dropOff.city._id);
  if (dropOff?.district?._id) {
    out.districtId = String(dropOff.district._id);
    out.districtName = String(dropOff.district.name || '');
    out.districtNameAr = String(dropOff.district.nameAr || '');
  }
  return out;
}

/**
 * What is still open on an exchange's original invoice, and who owes it.
 *
 * A courier delivery collects the remaining from the customer at the door, but the
 * invoice's `remaining` stays open until the carrier settlement is booked (Bosta pays
 * out days later). That amount is owed by the CARRIER — counting it as the customer's
 * debt asked the customer to pay twice (#3229: 890 collected by Bosta, shown as due).
 * Only a remaining on an order not delivered by a carrier is still the customer's.
 *
 * Owner, Dec 6, 2026: an order delivered by hand («تأكيد التسليم يدويًا») was paid at the door too — its remaining
 * waits to be recorded, it is not a debt (it was added to «المتبقي على العميل»). Only an order not delivered at all
 * still owes. `collectedAtDelivery` = carrier-held + hand-delivered.
 */
export function originalInvoiceBalance(tx: any): { customerRemaining: number; carrierHeld: number; collectedAtDelivery: number } {
  const remaining = Math.max(0, Math.round((Number(tx?.remaining) || 0) * 100) / 100);
  if (!remaining) return { customerRemaining: 0, carrierHeld: 0, collectedAtDelivery: 0 };
  const source = String(tx?.deliverySource || '').toUpperCase();
  const deliveredByCarrier = source === 'BOSTA'
    || String(tx?.bostaStatus || '').toUpperCase() === 'DELIVERED'
    || Number(tx?.carrierSettlement?.carrierCod) > 0;
  const manual = source === 'MANUAL';
  if (deliveredByCarrier && !manual) return { customerRemaining: 0, carrierHeld: remaining, collectedAtDelivery: remaining };
  const delivered = manual || !!tx?.deliveredAt || String(tx?.pickupStatus || '') === 'Delivered';
  return delivered
    ? { customerRemaining: 0, carrierHeld: 0, collectedAtDelivery: remaining }
    : { customerRemaining: remaining, carrierHeld: 0, collectedAtDelivery: 0 };
}

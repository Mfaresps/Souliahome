/**
 * Where an order sits on the pick-up board after its Bosta shipment is deleted.
 *
 * Deleting the waybill does not move the parcel: it is still where it was in the
 * warehouse, it only needs a new waybill. So the order keeps its stage —
 * an order still being prepared stays in its preparation group, a ready one stays
 * ready. Only an order the board had already marked «Shipped» comes back to
 * «Ready»: Bosta deletes only shipments the courier has not collected, so that
 * stage was never true.
 *
 * Returns the fields to write (empty = leave the stage alone).
 */
export function stageAfterBostaDelete(tx: { pickupStatus?: string | null } | null | undefined): Record<string, unknown> {
  const stage = String(tx?.pickupStatus || '');
  if (stage === 'Shipped') return { pickupStatus: 'Ready', shippedAt: null };
  return {};
}

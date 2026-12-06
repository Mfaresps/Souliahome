const cairoDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

/** What one printed «مرتجع / RETURN» label needs to know about its piece. */
export interface ReturnLabelPiece {
  key: string;
  manualCode: string;
  /** Cairo day (YYYY-MM-DD) the piece was bought, '' when no invoice is known. */
  purchaseDate: string;
  purchaseRef: string;
}

export interface ReturnLabelPurchase { ref: string; date: string }

/** A return that was refused, cancelled or undone has no goods going back, so it gets no labels. */
export function returnLabelsAllowed(r: { status?: string; reversal?: unknown }): boolean {
  return !['مرفوض', 'ملغي'].includes(String(r?.status || '')) && !r?.reversal;
}

/** The day printed on the invoice: `transactionDate` when stored, else the Cairo day of `date`. */
export function purchaseDayOf(tx: { transactionDate?: unknown; date?: unknown } | null | undefined): string {
  for (const value of [tx?.transactionDate, tx?.date]) {
    const text = String(value || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
    const parsed = text ? new Date(text) : null;
    if (parsed && !isNaN(parsed.getTime())) return cairoDay(parsed);
  }
  return '';
}

/** Every purchase invoice a label of this return may need. */
export function returnLabelPurchaseIds(r: any, unitPurchase: Map<string, string>): string[] {
  const ids = new Set<string>();
  for (const item of r?.items || []) {
    for (const unit of item.units || []) ids.add(unitPurchase.get(String(unit.unitId)) || '');
    for (const a of item.allocations || []) ids.add(String(a.sourceTransactionId || ''));
  }
  ids.add(String(r?.originalTransactionId || ''));
  ids.delete('');
  return [...ids];
}

/**
 * One entry per returned piece. ⚠ The date is the piece's OWN purchase invoice (its identity), not the
 * invoice the return's cost was charged to — FIFO can charge an older one (SR-2026-0005: the piece came
 * from #900017, the cost from #92395). The cost allocation is used only for a piece with no known invoice.
 */
export function returnLabelItems(r: any, unitPurchase: Map<string, string>, purchases: Map<string, ReturnLabelPurchase>) {
  const known = (id: string) => (id && purchases.has(id) ? id : '');
  return (r?.items || []).map((item: any, index: number) => {
    const units: any[] = item.units || [];
    const qty = Math.max(0, Math.floor(Number(item.qty) || 0), units.length);
    const own = units.map((u) => known(unitPurchase.get(String(u.unitId)) || ''));
    const slots: string[] = (item.allocations || []).flatMap((a: any) =>
      Array(Math.max(0, Math.floor(Number(a.qty) || 0))).fill(String(a.sourceTransactionId || '')));
    for (const id of own) { const at = id ? slots.indexOf(id) : -1; if (at >= 0) slots.splice(at, 1); }
    const pieces: ReturnLabelPiece[] = Array.from({ length: qty }, (_, i) => {
      const unit = units[i];
      const id = own[i] || known(slots.shift() || '') || known(String(r.originalTransactionId || ''));
      const purchase = purchases.get(id);
      return { key: `${index}:${i}`, manualCode: String(unit?.manualCode || ''), purchaseDate: purchase?.date || '', purchaseRef: purchase?.ref || '' };
    });
    return { code: String(item.code || ''), name: String(item.name || item.code || ''), imageUrl: String(item.imageUrl || ''), qty, pieces };
  });
}

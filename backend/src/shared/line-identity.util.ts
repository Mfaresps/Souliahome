/**
 * A sale line keeps its `lineId` across an edit (Dec 11, 2026).
 *
 * Scanned pieces, «تجهيز بدون مسح» skips and the prep-edit notice are all keyed by `lineId`.
 * The Shopify edit path (`validEditItems`) used to drop it, so after ANY edit of a Shopify sale
 * every line looked new: the notice listed every product as «removed» and «added» again, and
 * pieces already scanned were released from the order.
 *
 * The SERVER decides the id, never the browser:
 * - an incoming `lineId` is kept only if a stored line has it, with the same code, and no other
 *   incoming line claims it;
 * - a line without one takes the id of the stored line with the same code when that pairing is
 *   unambiguous (one unclaimed stored line and one id-less incoming line for that code);
 * - anything else gets no id (a genuinely new line — the scanner gives it one when needed).
 */
export function carryLineIds(stored: any[] | undefined, next: any[] | undefined): any[] | undefined {
  if (!Array.isArray(next)) return next;
  const old = Array.isArray(stored) ? stored : [];
  const code = (row: any) => String(row?.code || '').trim();
  const storedById = new Map(old.filter(o => o?.lineId).map(o => [String(o.lineId), o]));
  const incomingCount = new Map<string, number>();
  for (const row of next) if (row?.lineId) incomingCount.set(String(row.lineId), (incomingCount.get(String(row.lineId)) || 0) + 1);

  const claimed = new Set<string>();
  const out = next.map(row => {
    const clean: any = { ...row };
    delete clean.lineId;
    const id = row?.lineId ? String(row.lineId) : '';
    const source = id ? storedById.get(id) : null;
    if (source && incomingCount.get(id) === 1 && code(source) === code(row)) { clean.lineId = id; claimed.add(id); }
    return clean;
  });

  for (const row of out) {
    if (row.lineId) continue;
    const c = code(row);
    if (!c) continue;
    const candidates = old.filter(o => o?.lineId && code(o) === c && !claimed.has(String(o.lineId)));
    const waiting = out.filter(r => !r.lineId && code(r) === c);
    if (candidates.length === 1 && waiting.length === 1) { row.lineId = String(candidates[0].lineId); claimed.add(row.lineId); }
  }
  return out;
}

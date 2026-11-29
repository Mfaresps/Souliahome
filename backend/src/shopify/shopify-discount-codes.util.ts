/**
 * The discount codes / names the customer used on Shopify, as Shopify shows them on the order
 * («Discount  LX-DYJ9KA»). Display only — the amount stays in `discount` (total_discounts).
 *
 * Kept apart from `discountCode`: that field also carries OUR system codes and the edit window
 * rewrites it, so the Shopify code vanished from every edited order (5 of 14 locally).
 *
 * Order of preference: `discount_codes[].code`; then `discount_applications` that are not on the
 * shipping line — a discount_code application's `code`, an automatic/manual one's `title`.
 */
export function shopifyDiscountCodesOf(raw: any): string[] {
  const out: string[] = [];
  const add = (value: unknown) => {
    const name = String(value ?? '').trim().slice(0, 80);
    if (name && !out.some(existing => existing.toLowerCase() === name.toLowerCase())) out.push(name);
  };
  for (const entry of Array.isArray(raw?.discount_codes) ? raw.discount_codes : []) add(entry?.code);
  if (!out.length) {
    for (const app of Array.isArray(raw?.discount_applications) ? raw.discount_applications : []) {
      if (!app || app.target_type === 'shipping_line') continue;
      add(app.type === 'discount_code' ? app.code : app.title || app.description);
    }
  }
  return out.slice(0, 10);
}

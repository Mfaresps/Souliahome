export const COMPLAINT_ITEM_ISSUES = {
  wrong_color: 'لون مختلف',
  wrong_size: 'مقاس غير صحيح',
  wrong_item: 'منتج مختلف',
  missing: 'المنتج لم يصل',
  damaged: 'منتج تالف أو مكسور',
  quality: 'مشكلة في الجودة',
  other: 'مشكلة أخرى',
} as const;

export const COMPLAINT_ITEM_ISSUE_TYPES = Object.keys(COMPLAINT_ITEM_ISSUES);

export function describeComplaintItems(items: any[], additionalDescription = '') {
  const lines = items.map(item => `${item.name || item.code} × ${item.qty}: ${COMPLAINT_ITEM_ISSUES[item.issueType as keyof typeof COMPLAINT_ITEM_ISSUES]} — ${item.issueDescription}`);
  if (additionalDescription.trim()) lines.push(additionalDescription.trim());
  return lines.join('\n');
}

/** «مشكلة هذا المنتج» on a direct return / exchange request (owner, Dec 6, 2026): the complaint list, without «لم يصل»
 *  (a request is only on delivered pieces), plus «العميل غيّر رأيه» for a return by preference.
 *  ⚠ Codes are stored; the page reads the same labels (after-sales.js `itemIssueTypes`). */
export const AFTER_SALES_ITEM_ISSUES = {
  changed_mind: 'العميل غيّر رأيه',
  ...Object.fromEntries(Object.entries(COMPLAINT_ITEM_ISSUES).filter(([code]) => code !== 'missing')),
} as Record<string, string>;
export const AFTER_SALES_ITEM_ISSUE_TYPES = Object.keys(AFTER_SALES_ITEM_ISSUES);
/** Only photos uploaded through /api/invoice-images (purpose after-sales): never an outside link. */
export const AFTER_SALES_PHOTO_RE = /^(https?:\/\/[^/\s]+)?\/api\/invoice-images\/[a-f0-9]{64}\.jpg$/;
export const AFTER_SALES_MAX_PHOTOS = 4;

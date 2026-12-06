import { BadRequestException } from '@nestjs/common';

export const DEFAULT_AFTER_SALES_POLICY = {
  version: 1, normalDays: 14, defectDays: 30, exchangeFee: 0, returnFee: 0,
  customerFeesEnabled: false, feePolicyNote: '', businessLocationId: '',
};
export const money = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
/**
 * `discount` (exchange only, owner Dec 6, 2026) = the discount on the replacement items, like any sale's discount:
 * the customer pays replacement - discount. `replacement` stays the items' value (the replacement invoice's
 * itemsTotal); the discount lowers the difference and, when the replacement costs less than the credit, the
 * credit used on it.
 */
export function afterSalesQuote(kind: string, reason: string, credit: number, replacement: number, fee: number, discount = 0) {
  if (!['return', 'exchange'].includes(kind) || !['defect', 'wrong-item', 'customer-choice'].includes(reason)) throw new BadRequestException('نوع الطلب أو السبب غير صالح');
  if (![credit, replacement, fee, discount].every(n => Number.isFinite(n) && n >= 0)) throw new BadRequestException('قيم التسوية غير صالحة');
  if (reason !== 'customer-choice' && fee !== 0) throw new BadRequestException('لا رسوم على العميل عند عيب الصناعة أو خطأ الشركة');
  if (kind === 'return' && fee > credit) throw new BadRequestException('رسوم الإرجاع أكبر من قيمة المستحق');
  const off = kind === 'exchange' ? money(discount) : 0;
  if (off > replacement + 0.005) throw new BadRequestException('الخصم يتجاوز قيمة البديل');
  const net = money(replacement - off);
  const delta = money((kind === 'exchange' ? net : 0) - credit + fee);
  return { credit: money(credit), replacement: money(replacement), discount: off, customerFee: money(fee),
    collectDue: Math.max(0, delta), refundDue: Math.max(0, -delta),
    creditApplied: kind === 'exchange' ? money(Math.min(credit, net + fee)) : 0 };
}

export function requireOperation(body: any) {
  if (!body || typeof body.operationKey !== 'string' || body.operationKey.length < 8 || body.operationKey.length > 150) throw new BadRequestException('يلزم مفتاح عملية صالح لإعادة المحاولة بأمان');
}

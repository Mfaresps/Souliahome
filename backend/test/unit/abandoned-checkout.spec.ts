import {
  cartRef, checkoutContact, checkoutKey, localPhone, checkoutMoney, draftOrderPayload, isFollowable, orderMatchesCheckout, phoneKey,
} from '../../src/shopify/abandoned/abandoned-checkout.util';
import { ABANDONED_FU_SETTLED, abandonedFuStatus, isAbandonedFuSettled } from '../../src/shared/abandoned-followup.constants';
import { DONE_STATUSES } from '../../src/followups/followups.service';

export {};

const raw = (over: any = {}) => ({
  id: 9001, token: 'tok-1', name: '#c9001', created_at: '2026-12-04T10:00:00Z', updated_at: '2026-12-04T10:05:00Z',
  email: 'mona@example.com', phone: null,
  customer: { id: 55, first_name: 'منى', last_name: 'علي', phone: '+201001234567' },
  shipping_address: { first_name: 'منى', last_name: 'علي', address1: '12 شارع النيل', city: 'Giza', province: 'Giza', country: 'Egypt', phone: '01001234567', id: 3 },
  line_items: [
    { title: 'Bow dining', variant_title: 'Beige', sku: 'C-42', quantity: 2, price: '500.00', line_price: '1000.00', variant_id: 111, product_id: 11 },
    { title: 'Old cushion', sku: '', quantity: 1, price: '150.00', variant_id: null, product_id: null },
  ],
  total_line_items_price: '1150.00', total_discounts: '100.00', total_price: '1170.00',
  shipping_lines: [{ title: 'Standard', price: '120.00' }], discount_codes: [{ code: 'SAVE100', amount: '100.00' }],
  abandoned_checkout_url: 'https://soulia.store/checkouts/recover/tok-1',
  ...over,
});

describe('abandoned checkout rules', () => {
  it('reads contact, money and key from the checkout', () => {
    expect(checkoutContact(raw())).toEqual({ name: 'منى علي', phone: '01001234567', email: 'mona@example.com' });
    expect(localPhone('+20 100 123 4567')).toBe('01001234567');
    expect(localPhone('00201001234567')).toBe('01001234567');
    expect(localPhone('1001234567')).toBe('01001234567');
    expect(localPhone('+971501234567')).toBe('+971501234567'); // not Egyptian: kept as typed
    expect(cartRef({ cartNo: 153, name: '47375481667885' })).toBe('C153');
    expect(checkoutMoney(raw())).toMatchObject({ itemsTotal: 1150, shipping: 120, discounts: 100, total: 1170, discountCodes: ['SAVE100'] });
    expect(checkoutKey(raw())).toBe('ac_9001');
    expect(checkoutKey(raw({ id: null }))).toBe('ac_t_tok-1');
  });

  it('lists only a reachable, unpaid checkout', () => {
    expect(isFollowable(raw())).toBe(true);
    expect(isFollowable(raw({ email: '', customer: null, shipping_address: null }))).toBe(false);
    expect(isFollowable(raw({ completed_at: '2026-12-04T10:10:00Z' }))).toBe(false);
  });

  it('matches phones by their last 10 digits, Arabic digits included', () => {
    expect(phoneKey('+20 100 123 4567')).toBe('1001234567');
    expect(phoneKey('٠١٠٠١٢٣٤٥٦٧')).toBe('1001234567');
    expect(phoneKey('123')).toBe('');
  });

  it('links an order by its checkout id, token or our own draft order', () => {
    const doc = { shopifyCheckoutId: '9001', token: 'tok-1', orderShopifyId: '' };
    expect(orderMatchesCheckout({ id: 1, checkout_id: 9001 }, doc)).toBe(true);
    expect(orderMatchesCheckout({ id: 1, checkout_token: 'tok-1' }, doc)).toBe(true);
    expect(orderMatchesCheckout({ id: 7 }, { ...doc, orderShopifyId: '7' })).toBe(true);
    expect(orderMatchesCheckout({ id: 1, checkout_token: 'other' }, doc)).toBe(false);
  });

  it('rebuilds the checkout as a draft order with the same total', () => {
    const { draft_order: d } = draftOrderPayload(raw(), { by: 'Reem', ref: 'c9001' });
    expect(d.line_items).toEqual([
      { variant_id: 111, quantity: 2 },
      { title: 'Old cushion', price: '150.00', quantity: 1, requires_shipping: true },
    ]);
    expect(d.customer).toEqual({ id: 55 });
    expect(d.shipping_line).toEqual({ title: 'Standard', price: '120.00', custom: true });
    expect(d.applied_discount).toMatchObject({ value_type: 'fixed_amount', amount: '100.00', title: 'SAVE100' });
    expect(d.shipping_address.id).toBeUndefined();
    expect(d.tags).toBe('soulia-abandoned-recovery');
  });

  it('has its own follow-up statuses; the settled ones stop reminders', () => {
    expect(abandonedFuStatus('no-answer')?.ar).toBe('لم يرد على الاتصال');
    expect(abandonedFuStatus('لم يرد على الاتصال')?.code).toBe('no-answer');
    expect(abandonedFuStatus('converted')?.system).toBe(true);
    for (const s of ABANDONED_FU_SETTLED) expect(DONE_STATUSES).toContain(s);
    expect(isAbandonedFuSettled({ status: 'متردد في إكمال الشراء' })).toBe(false);
    expect(isAbandonedFuSettled({ status: 'رقم الهاتف غير صحيح' })).toBe(true);
    expect(abandonedFuStatus('expired')).toMatchObject({ ar: 'انتهت مدة المتابعة', settled: true });
    expect(DONE_STATUSES).toContain('انتهت مدة المتابعة');
    expect(isAbandonedFuSettled({ status: 'متردد في إكمال الشراء', cancelled: true })).toBe(true);
  });
});

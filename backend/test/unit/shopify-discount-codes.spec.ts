import { shopifyDiscountCodesOf } from '../../src/shopify/shopify-discount-codes.util';

describe('shopifyDiscountCodesOf — the code the customer used on Shopify', () => {
  it('reads discount_codes (the #3321 case)', () => {
    expect(shopifyDiscountCodesOf({ discount_codes: [{ code: 'LX-DYJ9KA', amount: '307.50', type: 'percentage' }] })).toEqual(['LX-DYJ9KA']);
  });
  it('no code: an automatic / manual discount is named by its title, a shipping one is left out', () => {
    expect(shopifyDiscountCodesOf({ discount_applications: [
      { type: 'automatic', title: 'Black Friday', target_type: 'line_item' },
      { type: 'automatic', title: 'Free Shipping', target_type: 'shipping_line' },
      { type: 'discount_code', code: 'SAVE10', target_type: 'line_item' },
    ] })).toEqual(['Black Friday', 'SAVE10']);
  });
  it('codes win over applications; duplicates and blanks dropped', () => {
    expect(shopifyDiscountCodesOf({ discount_codes: [{ code: 'A' }, { code: 'a' }, { code: ' ' }], discount_applications: [{ type: 'automatic', title: 'X' }] })).toEqual(['A']);
  });
  it('nothing → empty list', () => {
    expect(shopifyDiscountCodesOf(undefined)).toEqual([]);
    expect(shopifyDiscountCodesOf({})).toEqual([]);
  });
});

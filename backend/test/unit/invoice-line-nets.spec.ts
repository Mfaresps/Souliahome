import { invoiceLineNets } from '../../src/shared/sale-discount.util';

const line = (total: number, shopifyLineDiscount?: number) => ({ qty: 1, price: total, total, ...(shopifyLineDiscount === undefined ? {} : { shopifyLineDiscount }) });
const nets = (tx: any) => invoiceLineNets(tx).map((n) => Math.round(n * 100) / 100);

describe('invoiceLineNets — what the customer paid for each line', () => {
  it('keeps a Shopify code on the product it was made for (#3178)', () => {
    expect(nets({ discount: 390, shipCost: 145, items: [line(750, 0), line(750, 0), line(550, 0), line(1872, 390), line(450, 0)] }))
      .toEqual([750, 750, 550, 1482, 450]);
  });
  it('spreads a discount that belongs to no product by value, as before', () => {
    expect(nets({ discount: 100, items: [line(600), line(400)] })).toEqual([540, 360]);
  });
  it('takes the line discount first, then spreads the rest over what is left', () => {
    expect(nets({ discount: 300, items: [line(1000, 200), line(1200, 0)] })).toEqual([760, 1140]);
  });
  it('never takes a free-shipping discount off a product', () => {
    expect(nets({ discount: 120, shippingDiscount: 120, shipCost: 120, items: [line(1500, 0), line(750, 0)] })).toEqual([1500, 750]);
  });
  it('always adds up to items − discount, also when the line discounts are stale (#3261)', () => {
    const tx = { discount: 500, items: [line(1000, 800), line(650, 1300), line(350, 0)] };
    expect(nets(tx).reduce((a, b) => a + b, 0)).toBeCloseTo(1500, 1);
    expect(nets({ discount: 5000, items: [line(1000), line(500)] })).toEqual([0, 0]);
    expect(nets({ items: [] })).toEqual([]);
  });
});

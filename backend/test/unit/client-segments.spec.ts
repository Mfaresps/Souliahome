import { badgeOf, governorateOf, segmentContext, segmentSort, segmentValue, segmentsFor } from '../../src/clients/client-segments.util';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const delivered = (total: number, n = 1) => Array.from({ length: n }, () => ({ outcome: 'delivered', total, excluded: false }));
const profile = (over: any = {}) => ({
  key: over.key || 'p:1', history: [], addresses: [], abandoned: [], assessment: 'insufficient',
  money: { total: 0, remaining: 0 }, firstOrder: day(400), lastOrder: day(10),
  ...over, stats: { orders: 0, returns: 0, exchanges: 0, abandoned: 0, abandonedOpen: 0, ...(over.stats || {}) },
});

describe('customer segments', () => {
  it('top-value = the top 20% by delivered spend; high average order = 1.5 × the store average', () => {
    const ps = [1000, 900, 800, 700, 600, 500, 400, 300, 200, 100].map((v, i) =>
      profile({ key: 'p:' + i, history: delivered(v), stats: { orders: 1 } }));
    const big = profile({ key: 'p:big', history: [...delivered(3000), { outcome: 'cancelledBefore', total: 99999 }], stats: { orders: 2 } });
    const all = [...ps, big];
    const ctx = segmentContext(all, NOW);
    const top = all.filter(p => segmentsFor(p, ctx).includes('top-value')).map(p => p.key);
    expect(top).toEqual(['p:0', 'p:1', 'p:big']);       // 11 spenders → ceil(2.2) = 3; cancelled orders never count
    expect(segmentsFor(big, ctx)).toContain('high-aov');  // 3000 vs store average (8500/11 ≈ 773) × 1.5
    expect(segmentsFor(ps[5], ctx)).not.toContain('high-aov');
    expect(segmentValue(big, 'top-value')).toBe(3000);
  });

  it('frequent (3 delivered), new (first order ≤ 30 days), lapsed (2+ orders, none in 90 days)', () => {
    const ctx = segmentContext([], NOW);
    expect(segmentsFor(profile({ history: delivered(100, 3), stats: { orders: 3 } }), ctx)).toContain('frequent');
    expect(segmentsFor(profile({ history: [...delivered(100, 2), { outcome: 'failed', total: 1 }], stats: { orders: 3 } }), ctx)).not.toContain('frequent');
    expect(segmentsFor(profile({ firstOrder: day(5), stats: { orders: 1 } }), ctx)).toContain('new');
    expect(segmentsFor(profile({ firstOrder: day(5), stats: { orders: 0, abandoned: 1 } }), ctx)).not.toContain('new');
    expect(segmentsFor(profile({ lastOrder: day(120), stats: { orders: 2 } }), ctx)).toContain('lapsed');
    expect(segmentsFor(profile({ lastOrder: day(120), stats: { orders: 1 } }), ctx)).not.toContain('lapsed');
    expect(segmentsFor(profile({ lastOrder: day(30), stats: { orders: 5 } }), ctx)).not.toContain('lapsed');
  });

  it('carts, returns, failed delivery and caution', () => {
    const ctx = segmentContext([], NOW);
    const cartOnly = profile({ lastOrder: '', stats: { orders: 0, abandoned: 2, abandonedOpen: 1 },
      abandoned: [{ state: 'open', total: 300, date: day(1) }, { state: 'closed', total: 200, date: day(9) }] });
    expect(segmentsFor(cartOnly, ctx)).toEqual(['cart-open', 'cart-only']);
    expect(segmentValue(cartOnly, 'cart-open')).toBe(300);
    expect(segmentValue(cartOnly, 'cart-only')).toBe(500);
    expect(segmentsFor(profile({ stats: { orders: 1, exchanges: 1 } }), ctx)).toContain('returns');
    expect(segmentsFor(profile({ stats: { orders: 2, failed: 1 } }), ctx)).toContain('failed');
    expect(segmentsFor(profile({ stats: { orders: 2, failed: 0 } }), ctx)).not.toContain('failed');
    for (const a of ['confirmFirst', 'depositRecommended', 'documentedFake']) expect(segmentsFor(profile({ assessment: a }), ctx)).toContain('caution');
    expect(segmentsFor(profile({ assessment: 'reliable' }), ctx)).not.toContain('caution');
  });

  it('badge = care first, then the cart, then value', () => {
    expect(badgeOf(['top-value', 'caution'])).toBe('caution');
    expect(badgeOf(['frequent', 'cart-open', 'top-value'])).toBe('cart-open');
    expect(badgeOf([])).toBe('');
  });

  it('governorate = the latest address, any spelling → one name', () => {
    expect(governorateOf({ addresses: [{ gov: 'الدقهلية', city: '' }] })).toBe('Dakahlia');
    expect(governorateOf({ addresses: [{ gov: 'Dakahlia' }] })).toBe('Dakahlia');
    expect(governorateOf({ addresses: [{ gov: '', city: 'Cairo' }, { gov: 'Giza' }] })).toBe('Cairo');
    expect(governorateOf({ addresses: [] })).toBe('');
    expect(governorateOf({ addresses: [{ gov: 'C' }] })).toBe('Cairo');          // Shopify province codes on stored carts
    expect(governorateOf({ addresses: [{ gov: 'GZ' }] })).toBe('Giza');
    expect(governorateOf({ addresses: [{ gov: 'KB' }] })).toBe(governorateOf({ addresses: [{ gov: 'القليوبية' }] }));
  });

  it('a segment list starts with its most useful customer', () => {
    const a = profile({ key: 'a', stats: { failed: 1 } }), b = profile({ key: 'b', stats: { failed: 3 } });
    expect([a, b].sort(segmentSort('failed')).map(p => p.key)).toEqual(['b', 'a']);
    const old = profile({ key: 'old', firstOrder: day(20) }), fresh = profile({ key: 'fresh', firstOrder: day(2) });
    expect([old, fresh].sort(segmentSort('new')).map(p => p.key)).toEqual(['fresh', 'old']);
  });
});

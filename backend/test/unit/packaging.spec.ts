import { BadRequestException } from '@nestjs/common';
import { cleanPackagingRules, cleanPackagingSizes, cleanProductPacking } from '../../src/shared/packaging.util';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const P = require('../../../frontend/public/packaging-suggest.js');

const sizes = [
  { id: 'f-s', kind: 'flyer', code: 'S', width: 25, length: 35, height: 0, maxWeight: 1, active: true },
  { id: 'f-m', kind: 'flyer', code: 'M', width: 35, length: 45, height: 0, maxWeight: 2, active: true },
  { id: 'f-l', kind: 'flyer', code: 'L', width: 45, length: 60, height: 0, maxWeight: 3, active: true },
  { id: 'b-s', kind: 'box', code: 'S', width: 30, length: 20, height: 15, maxWeight: 5, active: true },
  { id: 'b-m', kind: 'box', code: 'M', width: 40, length: 30, height: 25, maxWeight: 10, active: true },
  { id: 'b-l', kind: 'box', code: 'L', width: 60, length: 40, height: 40, maxWeight: 20, active: false },
];
const rules = { marginCm: 2, maxFlyerPieces: 4, rigidToBox: true, overweightUp: true };
const prod = (packing: any, dimensions?: any) => ({ packing, dimensions });

describe('packaging suggestion (packaging-suggest.js)', () => {
  it('picks the smallest flyer the stacked pieces fit in', () => {
    const flat = prod({ length: 20, width: 15, height: 2, weight: 0.3 });
    const r = P.suggest([flat], sizes, rules);
    expect(r.size.id).toBe('f-s');     // 20+2+4=26 ≤ 35, 15+2+4=21 ≤ 25
    expect(r.source).toBe('dims');
    expect(P.suggest([flat, flat, flat], sizes, rules).size.id).toBe('f-s'); // 30 × 25 fits exactly
    const r2 = P.suggest([flat, flat, flat, flat], sizes, rules);
    expect(r2.size.id).toBe('f-m');    // thickness 8 → 32 × 27 needs M
  });

  it('a rigid piece goes in a box; more pieces than the flyer limit too', () => {
    const rigid = prod({ length: 18, width: 12, height: 10, weight: 1, rigid: true });
    expect(P.suggest([rigid], sizes, rules).size.id).toBe('b-s');
    const soft = prod({ length: 10, width: 10, height: 1, weight: 0.1 });
    expect(P.suggest(Array(5).fill(soft), sizes, rules).kind).toBe('box');
    expect(P.suggest([rigid], sizes, { ...rules, rigidToBox: false }).kind).toBe('flyer');
  });

  it('moves to a bigger size when too heavy, unless that rule is off', () => {
    const heavy = prod({ length: 20, width: 15, height: 2, weight: 1.5 });
    expect(P.suggest([heavy], sizes, rules).size.id).toBe('f-m');
    expect(P.suggest([heavy], sizes, { ...rules, overweightUp: false }).size.id).toBe('f-s');
  });

  it('nothing fits → the largest active size, flagged none (inactive sizes never offered)', () => {
    const huge = prod({ length: 90, width: 50, height: 40, weight: 4 });
    const r = P.suggest([huge], sizes, rules);
    expect(r.none).toBe(true);
    expect(r.size.id).toBe('b-m');
  });

  it('missing packed sizes: partial measure, or by count when none is known', () => {
    const flat = prod({ length: 20, width: 15, height: 2 });
    const r = P.suggest([flat, prod(null)], sizes, rules);
    expect(r.source).toBe('partial');
    expect(r.missing).toBe(1);
    const c = P.suggest([prod(null), prod(null)], sizes, rules);
    expect(c.source).toBe('count');
    expect(c.size.id).toBe('f-m');
    // the product's own custom dimensions stand in for a missing packed size
    expect(P.suggest([prod(null, { length: 20, width: 15, height: 2 })], sizes, rules).source).toBe('dims');
  });

  it('no sizes configured → not configured', () => {
    expect(P.suggest([prod(null)], [], rules).configured).toBe(false);
  });
});

describe('request bodies pass the global validation pipe', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { ValidationPipe } = require('@nestjs/common');
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: false, transform: true });
  it('settings keeps packagingSizes and packagingRules', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { UpdateSettingsDto } = require('../../src/settings/dto/settings.dto');
    const out = await pipe.transform({ packagingSizes: [{ kind: 'flyer', code: 'M', width: 35, length: 45 }], packagingRules: { marginCm: 2 } }, { type: 'body', metatype: UpdateSettingsDto });
    expect(out.packagingSizes[0].code).toBe('M');
    expect(out.packagingRules.marginCm).toBe(2);
  });
  it('product keeps packing (and null), refuses a bad value', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { UpdateProductDto } = require('../../src/products/dto/product.dto');
    const out = await pipe.transform({ packing: { length: 30, width: 20, height: 4, weight: 0.8, rigid: true, junk: 1 } }, { type: 'body', metatype: UpdateProductDto });
    expect(JSON.parse(JSON.stringify(out.packing))).toEqual({ length: 30, width: 20, height: 4, weight: 0.8, rigid: true });
    const cleared = await pipe.transform({ packing: null }, { type: 'body', metatype: UpdateProductDto });
    expect(cleared.packing).toBeNull();
    await expect(pipe.transform({ packing: { length: -1 } }, { type: 'body', metatype: UpdateProductDto })).rejects.toBeTruthy();
  });
});

describe('packaging cleaning (shared/packaging.util.ts)', () => {
  it('keeps valid rows, gives ids, zeroes a flyer height', () => {
    const out = cleanPackagingSizes([{ kind: 'flyer', code: ' M ', name: 'وسط', width: '35', length: 45, height: 9 }]);
    expect(out[0]).toMatchObject({ kind: 'flyer', code: 'M', width: 35, length: 45, height: 0, active: true });
    expect(out[0].id).toMatch(/^[a-f0-9]{12}$/);
  });

  it('refuses a bad kind, a missing size, a duplicate code, a negative number', () => {
    expect(() => cleanPackagingSizes([{ kind: 'bag', code: 'S', width: 1, length: 1 }])).toThrow(BadRequestException);
    expect(() => cleanPackagingSizes([{ kind: 'box', code: 'S', width: 10, length: 10 }])).toThrow(BadRequestException);
    expect(() => cleanPackagingSizes([{ kind: 'flyer', code: 'S', width: 1, length: 1 }, { kind: 'flyer', code: 's', width: 2, length: 2 }])).toThrow(BadRequestException);
    expect(() => cleanPackagingSizes([{ kind: 'flyer', code: 'S', width: -1, length: 1 }])).toThrow(BadRequestException);
    // the same code is fine on a flyer and a box
    expect(cleanPackagingSizes([{ kind: 'flyer', code: 'S', width: 1, length: 1 }, { kind: 'box', code: 'S', width: 1, length: 1, height: 1 }])).toHaveLength(2);
  });

  it('rules: defaults, limits', () => {
    expect(cleanPackagingRules({})).toEqual({ marginCm: 2, maxFlyerPieces: 4, rigidToBox: true, overweightUp: true });
    expect(() => cleanPackagingRules({ maxFlyerPieces: 0 })).toThrow(BadRequestException);
    expect(() => cleanPackagingRules([])).toThrow(BadRequestException);
  });

  it('an untouched packing card is not a change (server rule ≡ the page)', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { changedFields } = require('../../src/shared/cost-visibility.util');
    expect(changedFields({}, { packing: null })).toEqual([]);
    expect(changedFields({ packing: null }, { packing: null })).toEqual([]);
    const stored = cleanProductPacking({ length: 30.26, width: 20, height: 4, weight: 0.8, rigid: true });
    expect(changedFields({ packing: stored }, { packing: { length: 30.3, width: 20, height: 4, weight: 0.8, rigid: true } })).toEqual([]);
    expect(changedFields({ packing: stored }, { packing: { length: 31, width: 20, height: 4, weight: 0.8, rigid: true } })).toEqual(['packing']);
  });

  it('product packing: empty → null, only set values kept, rounded', () => {
    expect(cleanProductPacking({ length: 0, width: '', rigid: false })).toBeNull();
    expect(cleanProductPacking(null)).toBeNull();
    expect(cleanProductPacking({ length: 30.26, height: 4, rigid: true })).toEqual({ length: 30.3, height: 4, rigid: true });
    expect(() => cleanProductPacking({ weight: 999 })).toThrow(BadRequestException);
  });
});

export {};

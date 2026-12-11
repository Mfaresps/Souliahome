import { BadRequestException } from '@nestjs/common';
import { randomBytes } from 'crypto';

/**
 * Packaging sizes (Settings ← الشحن ← «مقاسات التغليف») and a product's packed size.
 * Stored as given after these checks; the size suggestion itself is display only and runs in
 * the browser (frontend/public/packaging-suggest.js). Nothing here touches stock or money.
 */

export type PackagingKind = 'flyer' | 'box';

export interface PackagingSize {
  id: string;
  kind: PackagingKind;
  code: string;        // short label printed on the bench: S, M, L, XL…
  name: string;
  width: number;       // inside, cm
  length: number;      // inside, cm
  height: number;      // inside, cm — a box only (0 for a flyer)
  maxWeight: number;   // kg, 0 = no limit
  active: boolean;
}

export interface PackagingRules {
  marginCm: number;        // room left around the pieces
  maxFlyerPieces: number;  // more pieces than this → a box
  rigidToBox: boolean;     // a rigid product never goes in a flyer
  overweightUp: boolean;   // too heavy for a size → try the next bigger one
}

export interface ProductPacking {
  length?: number;  // cm, the packed piece (a foldable basket folded)
  width?: number;
  height?: number;
  weight?: number;  // kg
  rigid?: boolean;
}

export const PACKAGING_RULE_DEFAULTS: PackagingRules = { marginCm: 2, maxFlyerPieces: 4, rigidToBox: true, overweightUp: true };
export const MAX_PACKAGING_SIZES = 40;
const MAX_CM = 500;
const MAX_KG = 200;

const num = (v: unknown, max: number, label: string): number => {
  if (v === undefined || v === null || v === '') return 0;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > max) throw new BadRequestException(`قيمة غير صحيحة: ${label}`);
  return Math.round(n * 10) / 10;
};
const text = (v: unknown, max: number): string => String(v ?? '').replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, '').trim().slice(0, max);

/** The whole list as sent by the settings card: each row checked, ids kept or made, codes unique per kind. */
export function cleanPackagingSizes(raw: unknown): PackagingSize[] {
  if (!Array.isArray(raw)) throw new BadRequestException('قائمة مقاسات التغليف غير صحيحة');
  if (raw.length > MAX_PACKAGING_SIZES) throw new BadRequestException(`الحد الأقصى ${MAX_PACKAGING_SIZES} مقاسًا`);
  const seen = new Set<string>();
  return raw.map((row: any) => {
    const kind: PackagingKind = row?.kind === 'box' ? 'box' : row?.kind === 'flyer' ? 'flyer' : (() => { throw new BadRequestException('نوع التغليف يجب أن يكون فلاير أو كرتونة'); })();
    const code = text(row?.code, 10);
    if (!code) throw new BadRequestException('رمز المقاس مطلوب');
    const key = `${kind}:${code.toLowerCase()}`;
    if (seen.has(key)) throw new BadRequestException(`الرمز «${code}» مكرر في ${kind === 'box' ? 'الكراتين' : 'الفلايرات'}`);
    seen.add(key);
    const width = num(row?.width, MAX_CM, 'العرض');
    const length = num(row?.length, MAX_CM, 'الطول');
    const height = kind === 'box' ? num(row?.height, MAX_CM, 'الارتفاع') : 0;
    if (!width || !length || (kind === 'box' && !height)) throw new BadRequestException(`أدخل ${kind === 'box' ? 'العرض والطول والارتفاع' : 'العرض والطول'} للمقاس «${code}»`);
    const id = /^[a-z0-9]{8,24}$/i.test(String(row?.id || '')) ? String(row.id) : randomBytes(6).toString('hex');
    return {
      id, kind, code, name: text(row?.name, 60), width, length, height,
      maxWeight: num(row?.maxWeight, MAX_KG, 'أقصى وزن'), active: row?.active !== false,
    };
  });
}

export function cleanPackagingRules(raw: unknown): PackagingRules {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException('قواعد اقتراح التغليف غير صحيحة');
  const r = raw as Record<string, unknown>;
  const pieces = Number(r.maxFlyerPieces ?? PACKAGING_RULE_DEFAULTS.maxFlyerPieces);
  if (!Number.isInteger(pieces) || pieces < 1 || pieces > 100) throw new BadRequestException('أقصى عدد قطع في الفلاير بين 1 و100');
  return {
    marginCm: num(r.marginCm ?? PACKAGING_RULE_DEFAULTS.marginCm, 50, 'هامش التغليف'),
    maxFlyerPieces: pieces,
    rigidToBox: r.rigidToBox !== false,
    overweightUp: r.overweightUp !== false,
  };
}

/** A product's packed size. Empty → null, so «never set» and «cleared» are the same value. */
export function cleanProductPacking(raw: unknown): ProductPacking | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException('بيانات التغليف غير صحيحة');
  const r = raw as Record<string, unknown>;
  const out: ProductPacking = {};
  const length = num(r.length, MAX_CM, 'طول التغليف'), width = num(r.width, MAX_CM, 'عرض التغليف');
  const height = num(r.height, MAX_CM, 'ارتفاع التغليف'), weight = num(r.weight, MAX_KG, 'الوزن');
  if (length) out.length = length;
  if (width) out.width = width;
  if (height) out.height = height;
  if (weight) out.weight = weight;
  if (r.rigid === true) out.rigid = true;
  return Object.keys(out).length ? out : null;
}

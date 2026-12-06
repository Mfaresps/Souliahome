import { carrierExceptionText, exceptionStands, isCarrierWrittenException } from '../../src/after-sales/carrier-exception.util';

describe('after-sales carrier exception (owner, Dec 6, 2026)', () => {
  it('writes Bosta problems in Arabic', () => {
    expect(carrierExceptionText(47)).toBe('بوسطة: تعذّر التسليم في آخر محاولة');
    expect(carrierExceptionText(100)).toBe('بوسطة: الشحنة مفقودة لدى بوسطة');
  });

  it('a Bosta problem stands only while Bosta still reports it — the old English form too', () => {
    const legacy = { exception: 'بوسطة: Exception', shipment: { carrierCode: 46 } };
    expect(isCarrierWrittenException(legacy)).toBe(true);
    expect(exceptionStands(legacy)).toBe(false);
    expect(exceptionStands({ ...legacy, shipment: { carrierCode: 47 } })).toBe(true);
    const marked = { exception: carrierExceptionText(47), exceptionSource: 'carrier', shipment: { carrierCode: 45 } };
    expect(exceptionStands(marked)).toBe(false);
  });

  it('a problem typed by staff stands until it is resolved, whatever Bosta says', () => {
    expect(exceptionStands({ exception: 'العميل رفض الاستلام', exceptionSource: 'staff', shipment: { carrierCode: 45 } })).toBe(true);
    expect(exceptionStands({ exception: 'العميل رفض الاستلام', shipment: { carrierCode: 45 } })).toBe(true);
    expect(exceptionStands({ exception: 'تعذر تأكيد إنشاء الشحنة.', exceptionSource: 'system' })).toBe(true);
    expect(exceptionStands({ exception: null })).toBe(false);
  });
});

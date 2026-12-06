/**
 * A problem Bosta reports on an after-sales shipment (owner, Dec 6, 2026).
 *
 * The Bosta sync used to write `workflow.exception = «بوسطة: Exception»` (Bosta's English state name) and never clear
 * it. The case then kept a red English line after the shipment moved on, and — because `closeIfComplete` waits for
 * no exception — could never close. A carrier-written exception now counts only while Bosta's CURRENT state is still
 * one of these codes; a problem typed by staff counts until someone resolves it, as before.
 * ⚠ Mirrored by `carrierExceptionView` in frontend/public/after-sales.js.
 */
export const CARRIER_EXCEPTION_LABELS: Record<number, { ar: string; en: string; legacy: string }> = {
  47: { ar: 'تعذّر التسليم في آخر محاولة', en: 'The last delivery attempt failed', legacy: 'Exception' },
  48: { ar: 'أنهت بوسطة الشحنة', en: 'Bosta terminated the shipment', legacy: 'Terminated' },
  49: { ar: 'أُلغيت الشحنة لدى بوسطة', en: 'The shipment was cancelled at Bosta', legacy: 'Canceled' },
  100: { ar: 'الشحنة مفقودة لدى بوسطة', en: 'The shipment is lost at Bosta', legacy: 'Lost' },
  101: { ar: 'الشحنة تالفة لدى بوسطة', en: 'The shipment is damaged at Bosta', legacy: 'Damaged' },
  102: { ar: 'الشحنة قيد التحقيق لدى بوسطة', en: 'The shipment is under investigation at Bosta', legacy: 'Investigation' },
  103: { ar: 'بوسطة بانتظار إجراء منك', en: 'Bosta is waiting for your action', legacy: 'Awaiting your action' },
};

export const isCarrierExceptionCode = (code: unknown) => Object.prototype.hasOwnProperty.call(CARRIER_EXCEPTION_LABELS, Number(code));

/** The stored text for a carrier exception (Arabic — stored values are Arabic). */
export const carrierExceptionText = (code: unknown) => `بوسطة: ${CARRIER_EXCEPTION_LABELS[Number(code)]?.ar || 'مشكلة في الشحنة'}`;

/** Written by the Bosta sync (marked, or the older «بوسطة: <English state>» form), not typed by a person. */
export function isCarrierWrittenException(w: any): boolean {
  if (!w?.exception) return false;
  if (w.exceptionSource) return w.exceptionSource === 'carrier';
  return /^بوسطة: [A-Za-z][A-Za-z ]*$/.test(String(w.exception));
}

/** Whether the exception still stands: a staff note until resolved; a carrier one only while Bosta still reports it. */
export function exceptionStands(w: any): boolean {
  if (!w?.exception) return false;
  return isCarrierWrittenException(w) ? isCarrierExceptionCode(w.shipment?.carrierCode) : true;
}

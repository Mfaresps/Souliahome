export type VaultBalanceSegment = 'cash' | 'vodafone' | 'instapay' | 'bank' | 'paymob';

/** The stored payment-method name of the Paymob segment (deposits, refunds, payouts). */
export const PAYMOB_METHOD = 'Paymob';

/** Settings field holding each segment's balance. */
export const VAULT_SEGMENT_FIELD: Record<VaultBalanceSegment, string> = {
  cash: 'vaultCash', vodafone: 'vaultVodafone', instapay: 'vaultInstapay', bank: 'vaultBank', paymob: 'vaultPaymob',
};

export const VAULT_SEGMENT_LABEL: Record<VaultBalanceSegment, string> = {
  cash: 'كاش', vodafone: 'فودافون كاش', instapay: 'Instapay', bank: 'تحويل بنكي', paymob: 'Paymob',
};

/** `vaultBalance` = the sum of every segment field (Mongo aggregation operands). */
export const VAULT_TOTAL_SUM = ['$vaultCash', '$vaultVodafone', '$vaultInstapay', '$vaultBank', { $ifNull: ['$vaultPaymob', 0] }];

export const vaultSegmentField = (segment: string): string =>
  VAULT_SEGMENT_FIELD[segment as VaultBalanceSegment] || 'vaultCash';

/**
 * ⚠ Paymob is a clearing account, not money in hand: it holds what Paymob owes us until it pays out
 * to the bank. A refund or fee can arrive after a payout emptied it (Paymob nets it from the next
 * payout), so it may go below zero. Every other segment keeps the "balance not enough" refusal.
 */
export const segmentAllowsNegative = (segment: string): boolean => segment === 'paymob';

export const vaultSegmentsTotal = (s: any): number =>
  (Number(s?.vaultCash) || 0) + (Number(s?.vaultVodafone) || 0) + (Number(s?.vaultInstapay) || 0)
  + (Number(s?.vaultBank) || 0) + (Number(s?.vaultPaymob) || 0);

/**
 * Maps UI / transaction payment labels to the vault segment used in settings + ledger.
 * Handles spacing, Arabic ي/ى variants, and common aliases so خصم المرتجع يخصم من القسم الصحيح.
 */
export function resolveVaultSegmentFromPaymentMethod(
  raw: string | undefined | null,
): VaultBalanceSegment {
  const trimmed = String(raw ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!trimmed) {
    return 'cash';
  }
  const ascii = trimmed.toLowerCase();
  if (ascii === 'cash') {
    return 'cash';
  }
  if (ascii === 'vodafone') {
    return 'vodafone';
  }
  if (ascii === 'instapay') {
    return 'instapay';
  }
  if (ascii === 'bank') {
    return 'bank';
  }
  // Paymob (online card / wallet payments) — its own clearing segment. Checked before the
  // «تحويل … بنك» rules below so «Paymob» can never fall through to cash.
  if (ascii === 'paymob' || ascii.startsWith('paymob ') || trimmed === 'باي موب' || trimmed === 'بايموب') {
    return 'paymob';
  }
  const ar = trimmed
    .replace(/\u0640/g, '')
    .replace(/[\u0622\u0623\u0625]/g, '\u0627')
    .replace(/\u0649/g, '\u064A')
    .trim();
  const arNorm = ar.replace(/\s+/g, ' ');
  if (arNorm === 'كاش') {
    return 'cash';
  }
  if (arNorm === 'فودافون كاش' || arNorm.startsWith('فودافون ')) {
    return 'vodafone';
  }
  if (arNorm === 'Instapay' || ar.toLowerCase() === 'instapay') {
    return 'instapay';
  }
  if (arNorm === 'تحويل بنكي' || arNorm === 'تحويل بنكى') {
    return 'bank';
  }
  if (arNorm.includes('تحويل') && arNorm.includes('بنك')) {
    return 'bank';
  }
  if (arNorm.includes('بنكي') || arNorm.includes('بنكى')) {
    return 'bank';
  }
  if (arNorm.includes('فودافون')) {
    return 'vodafone';
  }
  return 'cash';
}

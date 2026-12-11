import '@shopify/ui-extensions/preact';
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { startConfirmationPolling } from './confirmation-polling.mjs';

export default async () => {
  render(<Extension />, document.body);
};

function Extension() {
  const [paymentMode, setPaymentMode] = useState('full');
  const [confirmation, setConfirmation] = useState({ orderId: '', state: 'pending', canOpenInstapay: false });

  const settings = shopify.settings.value ?? {};
  /** @param {unknown} value */
  const textSetting = (value) =>
    typeof value === 'string' ? value.trim() : '';
  const paymentOptions =
    shopify.selectedPaymentOptions?.value ?? [];
  const instapayHandle = textSetting(settings.instapay_handle);

  const isInstaPay = paymentOptions.some(
    (option) =>
      option.type === 'manualPayment' &&
      option.handle === instapayHandle
  );
  const orderId = shopify.orderConfirmation.value?.order?.id || '';
  useEffect(() => {
    if (!instapayHandle || !isInstaPay || !orderId) return;
    return startConfirmationPolling({
      orderId,
      getToken: () => shopify.sessionToken.get(),
      onStatus: (value) => setConfirmation({ ...value, orderId }),
    });
  }, [instapayHandle, isInstaPay, orderId]);
  const canOpenInstapay = confirmation.orderId === orderId && confirmation.canOpenInstapay;

  if (!instapayHandle || !isInstaPay) {
    return null;
  }

  const locale = shopify.localization.language.value.isoCode;
  const ar = locale.toLowerCase().startsWith('ar');
  const total = shopify.cost.totalAmount.value;
  const totalAmount = Number(total.amount);

  if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
    return null;
  }

  const configuredDeposit = Number(settings.deposit_amount ?? 200);
  const depositAmount = Number.isFinite(configuredDeposit)
    ? Math.min(totalAmount, Math.max(0, configuredDeposit))
    : Math.min(totalAmount, 200);
  const enableDeposit =
    settings.enable_deposit === true &&
    depositAmount > 0 &&
    depositAmount < totalAmount;
  const isDeposit = enableDeposit && paymentMode === 'deposit';
  const amountToPay = isDeposit ? depositAmount : totalAmount;
  const remainingAmount = Math.max(0, totalAmount - amountToPay);
  const paymentUrl =
    textSetting(settings.payment_url) ||
    'https://ipn.eg/S/vkswr3420/instapay/3ZhuSz';
  const logoUrl = textSetting(settings.logo_url);
  const walletsLogoUrl = textSetting(settings.wallets_logo_url);
  const showWalletsLogo =
    settings.show_wallets_logo === true && !!walletsLogoUrl;

  /** @param {number} value */
  const money = (value) =>
    new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: total.currencyCode,
    }).format(value);

  const heading =
    settings.heading ||
    (ar ? 'استكمل عملية الدفع' : 'Complete Your Payment');
  const depositLabel =
    settings.deposit_label || (ar ? 'دفع العربون' : 'Pay a Deposit');
  const fullLabel =
    settings.full_payment_label ||
    (ar ? 'دفع المبلغ بالكامل' : 'Pay in Full');
  const description =
    settings.description ||
    (ar
      ? 'سيتم تجهيز طلبك بعد تأكيد التحويل.'
      : 'Your order will be prepared once your payment is confirmed.');
  const whatsappEnabled = settings.enable_whatsapp !== false;
  const whatsappHeading =
    settings.whatsapp_heading ||
    (ar ? 'أرسل إيصال التحويل' : 'Send Your Receipt');
  const whatsappDescription =
    settings.whatsapp_description ||
    (ar
      ? 'أرسل إيصال التحويل عبر واتساب.'
      : 'Send your transfer receipt on WhatsApp.');
  const whatsappNumber =
    textSetting(settings.whatsapp_number).replace(/\D/g, '') ||
    '201515164279';
  const orderNumber = shopify.orderConfirmation.value?.number;
  const whatsappMessage = ar
    ? [
        'مرحبًا Soulia Home،',
        `أرغب في إرسال إيصال التحويل للطلب رقم ${orderNumber || 'غير متاح'}.`,
        `نوع الدفع: ${isDeposit ? depositLabel : fullLabel}`,
        `المبلغ: ${money(amountToPay)}`,
        'سأرفق صورة الإيصال هنا.',
      ].join('\n')
    : [
        'Hello Soulia Home,',
        `I would like to send the transfer receipt for order #${orderNumber || 'unavailable'}.`,
        `Payment type: ${isDeposit ? depositLabel : fullLabel}`,
        `Amount: ${money(amountToPay)}`,
        'I will attach the receipt here.',
      ].join('\n');
  const whatsappUrl =
    `https://wa.me/${whatsappNumber}?text=${encodeURIComponent(whatsappMessage)}`;

  return (
    <s-box border="base" borderRadius="large" padding="base">
      <s-stack gap="base">
        <s-stack direction="inline" alignItems="center" gap="base">
          {logoUrl && (
            <s-box inlineSize="56px">
              <s-image src={logoUrl} alt="InstaPay" />
            </s-box>
          )}

          <s-stack gap="small">
            <s-heading>{heading}</s-heading>
            <s-text color="subdued">Soulia Home · InstaPay</s-text>
          </s-stack>
        </s-stack>

        <s-divider />

        <s-stack
          direction="inline"
          alignItems="center"
          justifyContent="space-between"
        >
          <s-text color="subdued">
            {ar ? 'إجمالي الطلب' : 'Order total'}
          </s-text>
          <s-heading>{money(totalAmount)}</s-heading>
        </s-stack>

        {enableDeposit && (
          <s-stack gap="small">
            <s-text type="strong">
              {ar ? 'اختر طريقة السداد' : 'Choose how to pay'}
            </s-text>

            <s-box border="base" borderRadius="base" padding="base">
              <s-choice-list
                name="payment-mode"
                values={[paymentMode]}
                onChange={(event) => {
                  const target = event.currentTarget;
                  if (!target || !('values' in target)) {
                    return;
                  }
                  const values = target.values;
                  const selected = Array.isArray(values)
                    ? values[0]
                    : undefined;

                  if (selected === 'deposit' || selected === 'full') {
                    setPaymentMode(selected);
                  }
                }}
              >
                <s-choice value="deposit">
                  {depositLabel} — {money(depositAmount)}
                </s-choice>
                <s-choice value="full">
                  {fullLabel} — {money(totalAmount)}
                </s-choice>
              </s-choice-list>
            </s-box>

            <s-text color="subdued">
              {isDeposit
                ? ar
                  ? 'ادفع العربون الآن والمبلغ المتبقي لاحقًا.'
                  : 'Pay a deposit now and the remaining balance later.'
                : ar
                  ? 'ادفع قيمة الطلب بالكامل الآن.'
                  : 'Complete your entire payment now.'}
            </s-text>
          </s-stack>
        )}

        <s-box background="subdued" borderRadius="large" padding="base">
          <s-stack gap="base">
            <s-stack
              direction="inline"
              alignItems="center"
              justifyContent="space-between"
            >
              <s-text color="subdued">
                {ar ? 'المبلغ المطلوب الآن' : 'Pay now'}
              </s-text>
              <s-heading>{money(amountToPay)}</s-heading>
            </s-stack>

            <s-divider />

            <s-stack
              direction="inline"
              alignItems="center"
              justifyContent="space-between"
            >
              <s-text color="subdued">
                {ar ? 'المتبقي بعد التحويل' : 'Remaining after transfer'}
              </s-text>
              <s-text type="strong">{money(remainingAmount)}</s-text>
            </s-stack>
          </s-stack>
        </s-box>

        <s-stack direction="inline" gap="small" alignItems="center" accessibilityRole="status">
          {canOpenInstapay && <s-icon type="check-circle-filled" tone="success" />}
          <s-text>
            {canOpenInstapay
              ? ar ? 'تم تأكيد هذا الطلب عبر واتساب' : 'This order is confirmed via WhatsApp'
              : confirmation.state === 'cancelled'
                ? ar ? 'تم إلغاء هذا الطلب' : 'This order has been cancelled'
                : confirmation.state === 'authorization_required'
                  ? ar ? 'يلزم التحقق من صلاحية الوصول لهذا الطلب. تواصل معنا عبر واتساب.' : 'Order authorization is required. Contact us on WhatsApp.'
                  : confirmation.state === 'unavailable'
                    ? ar ? 'تعذر التحقق الآن. سنحاول مجددًا تلقائيًا.' : 'Unable to verify right now. Retrying automatically.'
                    : ar ? 'في انتظار تأكيد هذا الطلب عبر واتساب' : 'Waiting for this order’s WhatsApp confirmation'}
          </s-text>
        </s-stack>

        <s-button variant="primary" inlineSize="fill" disabled={!canOpenInstapay} href={canOpenInstapay ? paymentUrl : undefined}>
          {ar ? 'ادفع عبر إنستاباي' : 'Pay via InstaPay'}
          {'  |  '}
          {money(amountToPay)}
        </s-button>

        {whatsappEnabled && (
          <s-clickable
            href={whatsappUrl}
            border="base"
            borderStyle="dashed"
            borderRadius="large"
            padding="large"
            accessibilityLabel={
              ar ? 'إرسال إيصال التحويل عبر واتساب' : 'Send your receipt on WhatsApp'
            }
          >
            <s-stack gap="small" alignItems="center">
              <s-icon type="order" size="large" />
              <s-heading>{whatsappHeading}</s-heading>
              <s-text color="subdued">{whatsappDescription}</s-text>
              <s-text type="strong">{ar ? 'أرسل هنا' : 'Send Here'}</s-text>
            </s-stack>
          </s-clickable>
        )}

        {showWalletsLogo && (
          <s-stack gap="none" alignItems="center">
            <s-box inlineSize="100px">
              <s-image src={walletsLogoUrl} alt="Electronic Wallets" />
            </s-box>
          </s-stack>
        )}

        <s-text color="subdued">
          {ar
            ? 'أدخل المبلغ المعروض عند التحويل عبر إنستاباي.'
            : 'Enter the displayed amount in InstaPay to complete your transfer.'}
        </s-text>

        <s-text color="subdued">{description}</s-text>
      </s-stack>
    </s-box>
  );
}

# SOULIA Warehouse Management System - Technical Documentation

## Project Overview
SOULIA is a comprehensive warehouse management system built with NestJS (backend) and vanilla JavaScript (frontend). The system manages transactions (sales/purchases/returns), inventory, expenses, and vault/treasury accounts.

---

## UI Standing Rules

### Search Boxes — Always Small, Simple Text (Jul 30, 2026)
All search inputs across the app (placeholder starting with "بحث") must keep small, simple text — no large or bold placeholder/value fonts. Enforced globally via `input[placeholder*="بحث"]` CSS rule near line 916 in `frontend/public/index.html`. Any new search box automatically inherits this; don't override it with a larger font-size.

---

### System PIN — «الرقم السري», 4 Boxes (Nov 15, 2026)
The vault password is now «الرقم السري للنظام»: exactly 4 digits (`@Matches(/^\d{4}$/)` on `vaultPass`). It guards
the vault, reports, buy prices and permanent deletes. Every place it is typed uses `pinBoxesHtml(id, {done, start})`
(4 cells over one real `<input>` that keeps the id callers read; Arabic digits converted; `done` fires on the 4th
digit; never set `done` on a destructive action). `_pinState(id,'ok'|'err')` = green + message / red shake.
Settings ← الأمان: new + confirm boxes, save enabled only when they match. `GET /settings` returns
`vaultPassIsPin` (never the PIN); false shows a warning to set a new one — an old non-4-digit PIN cannot be typed.

## Deploy Runs the Whole Test Suite First — stage «Tests» (Dec 2, 2026)

Both pipelines (`Jenkinsfile`, and `Jenkins.deploy.groovy` = the live `souliahome-deploy` inline job) run
`sh ci/run-tests.sh` before Deploy; a failure leaves the live containers on the previous version.
- The script builds `ci/backend-test.Dockerfile` from `git archive HEAD` (committed files only), starts two
  throw-away `mongo:7` containers (27017 replSet souliaTest + 27018 replSet souliaDev, one shared network namespace,
  **no published ports**, removed on exit) and runs `backend/scripts/ci-test.cjs` = full Jest `--runInBand`; a failed
  suite is re-run alone once (pass = timing, logged), >5 failed suites = no retry. ⚠ It must never name
  `soulia-mongodb`, `mongo-data` or `MONGODB_URI` — `test/unit/ci-pipeline.spec.ts` checks it.
- `SKIP_TESTS` build parameter = emergency deploy without tests (off by default, loud in the log). Stage timeout 45 min.
- ⚠ A new spec must run on Linux/Alpine Chromium too (Puppeteer reads `PUPPETEER_EXECUTABLE_PATH`; never hard-code a
  Windows path without a `win32` check). Specs needing a `mongod` binary skip there. Shell scripts are LF (`.gitattributes`).
- ⚠ Order when enabling live: merge to `main` first, THEN paste `Jenkins.deploy.groovy` into the Jenkins job.
  Details: `docs/phase1/02-ci-tests.md`.

## Manager Approval Codes Also Emailed (Nov 27, 2026)

Every «كود المدير» an employee asks for (discount, purchase, record edit, supplier pay, deposit
without image, vault access, export, add/delete product or supplier, import) is still shown in the
app, and a formal copy WITH the code now goes to each admin's verified security email.
- One place: `DiscountOtpService.createOtpDocument` → `emailOtpCopy` (background, never awaited by
  the request, failures ignored). Content from `discount-otp/otp-mail.util.ts` `otpMailContent`
  (formal MSA, Cairo time, no emoji) through `securityMailBody` + `SecurityMailerService`.
- Not sent: to the requester themselves, to unverified/disabled accounts, twice to one address, and
  for `edit-tx` (approved by a button in the app; there is no code to pass on).
- Same SMTP as the security emails; without SMTP nothing is sent. Test: `test/unit/otp-mail.spec.ts` (8).

### Every security email: fixed subject, short body, no links (owner, Nov 27, 2026 — Gmail spam)
- ⚠ Subjects come ONLY from `MAIL_SUBJECT` (security-mailer.service.ts): one plain phrase per kind
  («رمز التحقق لتسجيل الدخول», «رمز استعادة كلمة المرور», «رمز تأكيد الهوية», «رمز الموافقة على
  طلب»…) — never a code, username, number or «SOULIA —». The code lives in the body only
  (tests read it as `الرمز: NNNNNN` from `text`).
- `securityMailBody`: title, code, 2–4 short lines (empty ones dropped), one footer `MAIL_FOOTER`;
  white page, no links/images/colours; the plain-text part says the same. Sender name «SOULIA» +
  header `Auto-Submitted: auto-generated`. No greeting line.
- **Sender = no-reply@soulia.store (Nov 28, 2026)**, a Hostinger mailbox (was souliaalerts@gmail.com). Jenkins
  credential `soulia-smtp` = that address + its mailbox password. `shared/smtp-config.util.ts` picks the server
  from the address (Gmail → smtp.gmail.com, else smtp.hostinger.com; `SMTP_HOST` overrides; compose default is
  now empty). ⚠ `ASSISTANT_MAIL_TO` stays souliaalerts@gmail.com — it is the external assistant's INBOX.

## Employee Account Email — Confirmed by a Code, Mandatory at Sign-in (Nov 27, 2026)

`auth/account-email.util.ts` (rules) + `account-email.service.ts` + `account-email.controller.ts`
(`/auth/security/account-email`, so a coded 401 keeps the session); frontend `account-email.js/.css`
(`window.SouliaAccountEmail`). Admin accounts keep their «بريد الأمان» (securityEmail) instead.
- ⚠ `user.email` counts only with `emailVerifiedAt`, and is written only by `UsersService.confirmAccountEmail`
  (after the right code). `updateUser` drops `email`; an address typed before this has no `emailVerifiedAt`
  and is offered for confirmation. Pending = `emailPending` (code hash never leaves the server).
- Codes: 6 digits, HMAC-hashed, 5 wrong → the code stops (address kept), 60 s apart and 5 an hour per
  account (`emailCodeSends`). Employee's own request: 5 minutes. An admin's request (new account, or the
  user window «إرسال رمز التأكيد»): 48 hours — the EMPLOYEE confirms it at sign-in; the admin never can.
  Changing a confirmed address needs the current password; the old address is told, the new one gets a
  confirmation. One address per account (also checked against admins' security emails) → 409 `EMAIL_TAKEN`.
- `POST /users` with `email` → `inviteNewAccount` (never fails the creation; reply `emailInvite`).
- **Add-user window confirms by code (owner, Nov 28, 2026)**: beside the email field «إرسال رمز التأكيد» →
  `POST …/account-email/new-account/send` (admin; code to the address, 10 min, 60 s apart, 10/hour per admin;
  EMAIL_TAKEN checked) → six boxes appear → the admin types the code the employee read out →
  `…/new-account/confirm` → «تم تأكيد البريد الإلكتروني» (input locked, «تغيير» resets). `saveUser` sends
  `emailToken` (`SouliaAccountEmail.newToken(email)`); `POST /users` checks it BEFORE creating
  (400 `EMAIL_CONFIRM_EXPIRED`), then `linkConfirmedNewAccount` → `UsersService.linkConfirmedAccountEmail`
  (the second writer of `user.email`; token bound to admin + address, spent once, 60 min). Reply
  `emailInvite.confirmed`. ⚠ The pending request lives in memory (no account yet) — a restart = send again.
  Saving without confirming keeps the old path (the employee confirms at first sign-in).
  Tests: 2 cases in `account-email.spec.ts` (14; revert-checked: dropping the admin binding fails 1).
- After sign-in (`dismissSplash`) `gate()` opens the mandatory «أضف بريدك الإلكتروني» for an active
  non-admin without a confirmed email (only when SMTP is configured): no Escape, only «تسجيل الخروج»;
  code step with the Spam note; the tour starts after it. ⚠ Client-side gate (the API is not blocked).
- «حسابي» card `#uh-email-card`; Users table mark under @username (confirmed / waiting / none), live via
  socket `users:email-changed` (admins) — `PresenceGateway.emitToAdmins`. Audit type `account_email_changed`.
- Tests: `test/unit/account-email.spec.ts` (12), `test/browser/account-email.cjs` (37, ar/en, dark, 390).
  ⚠ Opening `#users` directly in that harness froze the mocked page (also with the module blocked), so the
  Users-page marks are checked from the dashboard; `users-roles-unified.cjs` 46/46 with these changes.
  Not tried against a real SMTP account.

## Employees Verify a New Device by Email; No Confirmed Email = Held (Nov 28, 2026)

Owner's rules: a right password on a device that is not trusted is not enough for an employee either.
- `needsSecondStep(user, global2fa, {emailVerified, mailConfigured})`: admins always; an employee with a
  CONFIRMED account email (`user.email` + `emailVerifiedAt`) whenever SMTP is configured; or Google + the
  global switch as before. Without SMTP the code cannot arrive, so it is not asked (no lock-out).
- `SignInVerificationService.signInEmailOf` = admin security email, else the employee's confirmed email.
  ⚠ Used ONLY for sign-in: `sendEmailCode` sends to it only for purpose `login`; step-up / recovery / unlock /
  the security-email card keep the admin-only `emailOf`. The new-device notice and the 5-wrong-codes mail
  also go to it. The trust box («الوثوق بهذا الجهاز لمدة 30 يومًا») and approval from a trusted device work
  unchanged. The verify screen sends the code at once when email is the only method (`verify()` in auth-security.js).
- **No confirmed email → held by the SERVER**: `AccountEmailGateInterceptor` (APP_INTERCEPTOR in AuthModule)
  answers 403 `ACCOUNT_EMAIL_REQUIRED` to an active non-admin with `emailVerified:false` (JwtStrategy now
  returns it) while SMTP is configured, except `accountEmailGateAllows`: `/auth/*`, `/users/me*`, `GET /settings`.
  ⚠ The request is marked `_accountEmailHeld` so abuse-guard does not count it as a refused write (would suspend).
  api() → `SouliaAccountEmail.held()` → the mandatory window (waits for the splash; `gate()` is single-flight);
  after «تم» the page reloads to fetch the held data.
- Tests: `test/unit/account-email-gate.spec.ts` (3), 1 case in `sign-in-verification.service.spec.ts` (13;
  revert-checked: dropping the employee rule fails 2). Compiled API loads. **Not clicked through in a browser /
  not tried with real SMTP.**

## Paymob — Online Payments Recorded as Ordinary Deposits (Dec 3, 2026)

Backend `backend/src/paymob/` (rules `paymob.util.ts`, API `paymob-api.service.ts`, `paymob-payments.service.ts`,
routes `/paymob/*`, registered inside ShopifyModule); frontend `paymob.js/.css` (`window.SouliaPaymob`, classes
`pmb-*`, clicks `data-pmb-act`). ⚠ Never `pm-*`: that prefix belongs to the profile menu and the product modal —
`.pm-switch` (the dark-mode toggle) squeezed the «تسجيل تلقائي» switch onto its neighbours.
  Brand: the official wordmark `frontend/public/paymob-logo.svg` (from paymob.com, 148×32, plain paths) — ⚠ drawn in
  WHITE, so it is always a CSS mask painted with `currentColor` (`.pmb-logo`: ink on light, light on dark; ink inside
  the white provider brand box) — used ONCE per screen for headings (settings tab/card, vault tab, log window). Small /
  repeated spots use the owner's square icon `frontend/public/paymob-icon.png` (96 px, `.pmb-mark`): payMethodIcon,
  receipt tile and row, vault strip tile, deposit log. The booked banner shows a ✓ (the payment row below already
  carries the icon) — the brand appears once in the order's payment card.
- **How the customer paid is a mark (owner, Dec 6, 2026, like the Paymob dashboard)**: `methodIcon` / `methodHtml(p)` in paymob.js (inline SVG,
  `.pmb-way`): Mastercard · Visa · Amex · Meeza · valU · wallet · kiosk · installments; an unknown scheme = a plain card, never a guess. A scheme's mark
  stands for its name («[mark] •••• 1559»); a wallet keeps its words. Used in the payment row, details, log, vault table and deposit-log window; the vault
  list and `/paymob/log` now send `cardBrand`. Customer copies are unchanged (words only).
- **Fields shown (match the Paymob dashboard one to one):** Transaction ID #…, Order ID #…, Merchant order ID, Payment
  method (wallet + masked / card brand + last 4 + issuer bank), Other References (`other_endpoint_reference`), Full name
  (billing), Created, Total / Total Fees / Net amount, Integration ID #…, payout date, vault entry — Arabic label + the
  Paymob term (`paymobFactRows`). Stored on the receipt `paymob` + the payment record; a refresh fills them on payments
  booked earlier. Shopify orders table: the Paymob amount and a blue «مدفوع إلكترونيًا» / «Paid Online» tag are ONE segmented badge (⚠ never «Pay online» — an instruction to pay; owner, Dec 3, 2026) (`.pmb-paidpill` → `.spdep-approved` + `.pmb-payonline`, follows the UI language): the pill owns the radius and clips; ⚠ the orders table paints the amount on its inner `<bdi>` (own radius/padding, shopify-workspace.css), which the pill flattens — or a rounded green box floats inside a square half.
- **Linking (verified on live #3354 · Paymob 587541800):** the Shopify transaction (gateway «Paymob», `status:success`,
  `test:false`) carries `receipt.payment_id`; Paymob stores the same value as its order's `merchant_order_id`.
  Shopify never holds the Paymob transaction id. ⚠ `payment_gateway_names` lists every method TRIED (failed attempts)
  and `financial_status:'paid'` also appears on COD orders after delivery — neither proves a payment.
- **Booking:** a payment is booked only after Paymob's inquiry says success · live · not pending/voided · same amount ·
  same link · this store. ⚠ «This store» = any host Shopify reports for it (`ShopifyAdminService.getShopHosts`:
  configured handle «soulia-2», permanent «tscxpn-ze.myshopify.com» — what Paymob records — and «soulia.store»; cached
  6 h; unknown → the store check is skipped). Comparing the handle alone put the real #3354 in review («متجر آخر»).
  It becomes an ordinary deposit receipt (`source:'paymob'`, method `Paymob`, id
  `dr_pm_<paymobTxId>`, no image, `needsReview:false`) pushed «معلق» and approved through the SAME `approve()` → vault
  «ديبوزت مبيعات» into the new **Paymob segment** → remaining / COD drop. Staff cannot type, edit, withdraw or reject a
  Paymob deposit (`validateEntry(…, allowPaymob)` only for system receipts).
- **Words (owner, Dec 3, 2026):** stored as a deposit receipt, but SHOWN as a payment — «مدفوع إلكترونيًا», «تفاصيل
  الدفعة», «ردّ المبلغ», summary «المدفوع» (not «العربون»), banner «مدفوع بالكامل عبر Paymob — لا تحصيل عند الاستلام» /
  «مدفوع جزئيًا…». `_spReceiptRowHtml` hands a `source:'paymob'` receipt to `SouliaPaymob.receiptRowHtml` (no image /
  sender / OCR; the wordmark is the method name, never repeated as text). Remaining 0 in the quick view is green (`is-zero`).
  **The transaction number is always a link** (owner, Dec 3, 2026): `SouliaPaymob.txLinkHtml(id, paidAt)` → `dashboardUrl` =
  `https://eg.dashboard.paymob.com/transactions/<id>?status=all&start_date=<paid day − 29>&end_date=<paid day>` (the owner's
  format; digits only, a bad date drops the window), new tab, `noopener noreferrer`, click stops at the link. Used in the
  payment details, the deposit-log window, the short payment line and the vault tab. «الصافي · Net amount» is the one
  highlighted fact (`is-net`, green box, light + dark); «رسوم Paymob · Total Fees» is a red minus (`.pmb-neg`, −16.91). «تفاصيل الدفعة» opens/closes through `_spPeekDetailsClick` (eased, like the other receipts) and keeps its state across redraws (`_spPeekDetailsOpen`). **«مدفوع أونلاين» in the filters (Dec 3, 2026)**: Shopify filter list key `paid-online` (`SP_FILTERS` + `_spPaidOnline` ⚠ ≡ server `filterKeys`/`paidOnline` in `getOrdersSummaryPage`: an approved Paymob receipt; KPIs paid online · fully paid · orders); transactions-log drawer method «مدفوع أونلاين» = stored value `Paymob`; deposit history: vault list has «مدفوع أونلاين (Paymob)», both lists are the app's own (`_pmEnhanceSelects`, `data-icons="pay-method"`), and «الطلب أو العميل أو الموظف أو رقم العملية» also finds Paymob Transaction / Order / Merchant order ID, Other References and the vault entry (`depositHistory`); the sender box finds the Paymob payer name. **Order audit table + new-order notices (Dec 4, 2026)**: audit rows carry `paidOnline` (`order-audit.service.ts` `paidOnlineOf`, ⚠ ≡ `_spPaidOnline`); the payment cell shows the deposit column's segmented badge «430 | مدفوع أونلاين» (`_auditPaidOnlineHtml`), a registered row keeps its status under it, Shopify's raw financial status is translated (`_auditPayStatusLabel`: pending → «غير مدفوع» …), and «حالة الدفع» has «مدفوع أونلاين» (`paid-online`, registered or not, never cancelled). A new order paid at checkout (`orderPaidOnlineAtCheckout` in paymob.util: Shopify `paid` in full AND any online gateway — since Dec 12, 2026 not only Paymob; COD / InstaPay / bank transfer / `manual` never count — or a booked Paymob receipt) gets the wire line «الدفع: مدفوع أونلاين» in `notifyOrderAssigned` (⚠ parsed by the toast and `_buildMentionCardHtml` → `_paidOnlineTagHtml`, `.pmb-online-tag`; English «Payment: Paid online» in `_localizeSysText`) and `paidOnline` on the push. **The badge sits BESIDE the title (owner, Dec 12, 2026)**: toast headline after #ref, bell card title row, and the notification centre (`souliaNotificationTitle` / `souliaNotificationDescription` in notification-feed.js draw it next to the title and drop it from the text — mention line, push title suffix, or an older body). The push TITLE carries it («🛍️ New Order · Paid online», `notificationTitle`); the body no longer repeats it. **«مسار الطلب» opens / closes softly (Dec 4, 2026)**: `.ord-timeline-body` is a one-row grid animating `minmax(0,0fr)` → `minmax(0,1fr)` (⚠ a bare `0fr` keeps the steps' padding as its minimum — 25px stayed visible), .34s ease-out, the steps fade and rise a little, the hairline fades with them; it used max-height 0 → 2600px, which closed after a long dead pause. The header is a keyboard button (`role=button`, Enter/Space, `aria-expanded` kept true by `_invLogOpenMarkup`, `_invLogExpandPane` and the quick view). Reduced motion: instant. **⚠ The served app is SPLIT — put shared helpers before the «Shopify Orders» marker (Dec 4, 2026)**: `frontend/scripts/build-runtime.cjs` moves everything after `// ===================== Shopify Orders =====================` into `shopify-orders-route.js` (lazy) and `renderInvoiceViewPage` / `showInvoiceDetail` / `buildOrderTimelineSection` into `invoice-views-route.js` (lazy). Earlier code calling a Shopify-part function gets a PROMISE stand-in (truthy, «[object Promise]» in HTML); code inside an extracted part gets NOTHING (ReferenceError). The paid-online helpers (`_isPaymobPaidTx`, `_txHasPaymob`, `_salePaidHeadKey`, `_onlinePayWayLabel`, `_paidOnlineTagHtml`, `_spPaidOnline`) sat in the Shopify part → the invoice page threw «_txHasPaymob is not defined» and «مسار الطلب» vanished — only in the served build; tests on `public/index.html` passed. They now live in one block before the marker; the quick view loads `invoiceViews` itself when `buildOrderTimelineSection` is missing (`_spPeekTimelineHtml`, placeholder meanwhile). Test the served build: `test/browser/runtime-split.cjs` (after `node frontend/scripts/build-runtime.cjs`; revert-checked: the pre-fix build fails with that error). **Under the order number: Shopify's wording (Dec 4, 2026)**: `_spPlacedText(o, iso)` → «December 2, 2026 at 11:43 pm from Online Store» / «2 ديسمبر 2026 الساعة 11:43 م من المتجر الإلكتروني» (Cairo, Latin digits, built from parts). Source = `ShopifyOrder.sourceName` (new field, Shopify `source_name`, written at creation; old orders filled once at start-up from `rawData.source_name`): web → Online Store, pos → Point of Sale, shopify_draft_order → Draft Orders, iphone/android → Shopify app, an app id → «an app»; unknown → left out. **Quick view header = «العميل» | «عنوان الشحن» (Dec 4, 2026)**: two labelled blocks (`.sp-pk-blk-cust` / `.sp-pk-blk-ship`, `.sp-pk-blk-lbl`), side by side from 900px (a hairline between), stacked below; the customer block = name (profile link, brand colour, underlined on hover only — owner), phone + copy, email (`customerEmail`, mailto), order history; the address block shows «—» when there is none. The initials circle was removed (owner: it said nothing) with `_spPeekInitials` and all its rules; the old layered header rules (avatar column, `:has()` three-column grid, phone overrides) were replaced by ONE block at the end of shopify-order-peek.css. The timeline section is wrapped so a drawing error never stops the quick view. **«مسار الطلب» shared by the invoice and the Shopify quick view (Dec 4, 2026)**: ONE builder, `buildOrderTimelineSection(tx, { order, pending })`. `_tlOrderHistorySpecs` adds the order's own history: one step per receipt (order + sale copies merged BY ID — approved, awaiting review, rejected, withdrawn, Paymob «paid online», refunded with reason/by/vault entry), deposit lines without a receipt once each, edits (order + sale `editHistory` merged by time ±5 s + author — one approved edit is written on both), a pending / rejected edit request, the active contact and shipping postponement, the assignment. It replaced the single «deposit» step when it draws payments (`ownsPayments`). Quick view: `_spPeekTimelineHtml` under the payment card (pending order via `_spTimelineTxOf` with «تأكيد وتسجيل الطلب» pending; confirmed via its sale), closed by default (`_spPeekTlOpen`). Invoice: `_tlOrderFor(tx)` reads the order once by Shopify id (`GET /shopify/orders/detail/shopify:<id>`, no rawData, cached 60 s, redraws the open invoice once). The Edits / Payments tabs keep the details; the timeline is the chronological overview. **«سجل الدفعة» — the Paymob payment log (Dec 4, 2026)**: `GET /paymob/log?orderId=|txId=` (`paymentLog`, perm `shopify-orders`) merges, oldest first: Paymob's side (record history: verified, booked, review, refund due, `paymob-refunded` — now written when a Paymob refund is first seen — receipt-missing …), our books (receipt `refundedAt/By/Reason/refundVaultTxNo`, `paymobReductions`, the sale's cancellation, after-sales refunds booked «Paymob»), the fee expense and the payout; Paymob's local `paidAt` → ISO by `cairoLocalIso`. A state that did not change is no longer re-written to the history on every check (`repeat`). Shown by `SouliaPaymob.payLogHtml`/`mountLogs` (lazy, once): inside «تفاصيل الدفعة» (loads when opened — document-level `toggle` capture) and as the invoice-page tab «سجل Paymob» (`_txHasPaymob`). Rows: Cairo time «03/12 · 20:28» (⚠ built from parts — the Arabic formatter slips a direction mark in), a dot by tone, one sentence, then reason · by · vault entry small (⚠ numbers/ids/masked numbers in `<bdi dir="ltr">`). **Transactions log shipping cell = Shopify's (Dec 4, 2026)**: the list projection (`SUMMARY_FIELDS`) lacked `freeShipping` / `shippingDiscount*`, so a free-shipping sale showed «EGP 120» in Movements while Shopify showed «Free» — added; the column header lost its truck icon and both header and cells align end, like Shopify. **A booked payment missing from its order (Dec 4, 2026 — #3354 after a live sync)**: a backup restore / «مزامنة من النسخة الحية» replaces orders and vault entries but not `paymobpayments` (live has none), so the record said «booked» while the order had no payment — the order looked paid to the guard yet showed the full amount to collect (Bosta would charge a customer who paid). `receiptMissing` (pending: no receipt with the id; confirmed: no deposit line) is checked in `processPayment` (→ book again / review) and in `reconcilePayment` (→ record `booking`, order `paymob.status: 'pending'` so the confirm guard holds it and the next sweep re-books). The order banner no longer says «refunded» for every booked-without-payment case: missing (amber) · refunded in our books only, `paymob.refundState` due-at-paymob (amber, «نفّذ الرد من لوحة Paymob») · refunded at Paymob (neutral); the tick only when paid. **«العرابين» tab badge + pending colour (Dec 4, 2026)**: the badge counted receipts awaiting review only in `_shopifyOrders` — in the paged list that is ONE page, so pending receipts elsewhere showed no number. `getOrdersSummaryPage` now returns `depositReviewCount` (admins; ⚠ same rule as `getDepositReviewOrders`) and `_spSetDepositTabCount` uses it on every page load; the full review queue wins once loaded. A deposit awaiting review is amber with a clock in the deposit column (`.spdep-pend-amt`, shopify-workspace.css), never plain text beside the green approved money. **System-wide check before deploy (Dec 4, 2026)**: ⚠ the edit window's «تصحيح خزنة العربون» had no «Paymob» option, so a Paymob receipt's select fell to «كاش» and ANY save of a Paymob-paid sale moved the money into the cash vault — now the row is locked (`_spReceiptVaultFieldsHtml`, `.is-paymob`) and `planDepositVaultCorrections` refuses a move from/to Paymob. After-sales refund can be «Paymob — الرد من لوحة Paymob» (only when the original sale was paid via Paymob; refunds only) and `bookSide` counts those case refunds, so a return refunded in the Paymob dashboard matches instead of becoming a review. «مدفوع أونلاين» tag: transactions log paid cell (`_movPaidOnlineHtml`, list rows carry only `depMethod`), prep workspace header. Dashboard vault card has a Paymob row (grid auto-fit). Lists where staff PICK a vault to pay from (expenses, supplier, returns, carrier settlement, new deposits) deliberately keep Paymob out — it only receives. `vault-balance.service.ts` (`vaultbalances`) is a parallel module no screen calls; not updated. **No second deposit on a fully paid order**: `_spCanAddDeposit` also needs room (`_spReceiptAmountCap` ≡ server `depositCapFor` = total − approved − waiting) — no «+», and `openSpReceiptForm` / `openSpNoImageDeposit` refuse with `spDepNoRoom` before any upload (the server already refused at submit, after the photo).
  **Every place the money is shown (owner, Dec 3, 2026)**: `_isPaymobPaidTx(tx)` (index.html, beside `_spInvoiceVaultLabel`)
  = every paid line came through Paymob. Invoice page: «المدفوع · Paymob», payment card «مدفوع إلكترونيًا», timeline
  step «الدفع الإلكتروني عبر Paymob» (`tlPaymobPaid`), status «مدفوع بالكامل» (`_salePaidHeadKey` — only when the
  prepayments themselves cover the total, never because COD was collected). Invoice window «مدفوع إلكترونيًا · Paymob».
  ⚠ **Customer copies never name the gateway** (owner, Dec 3, 2026): invoice image (`invoice-image.js`) «المدفوع · أونلاين» /
  «Paid · Online» + a small grey line with the way paid, «المتبقي: مدفوع بالكامل»; printed invoice «أونلاين · محفظة إلكترونية».
  The way = `_onlinePayWayLabel(tx, en)` from the receipt's `paymob.sourceType`/`cardBrand`: محفظة إلكترونية · بطاقة Visa /
  Mastercard · بطاقة بنكية · valU · منفذ دفع نقدي · تقسيط, '' when unknown. Staff screens keep «Paymob». Edit window: «المدفوع · Paymob» +
  «مدفوع بالكامل» (`_spPaidMethodsText`). Shopify status column «مدفوع بالكامل / Fully Paid» (`fully-paid`, server
  `confirmation()` + `_spConfirmationStatus`) when the deposit covers the total, else «عربون مدفوع». Customer profile
  rows carry `paidVia` (`client-profile.util.ts`) → «مدفوع بالكامل · Paymob» / «مدفوع إلكترونيًا · Paymob».
  Test: `test/browser/paymob-paid-surfaces.cjs` (12 × ar/en), 1 case in
  `client-profile.spec.ts`.
  «سجل العربون»: a Paymob row carries `paymob {transactionId, sourceType, masked, paidAt, valueDate}` (deposit-receipt-
  history.util) and opens `SouliaPaymob.logDetailsHtml` — no image request, no sender/bank; `_depLogDate` now uses Latin
  digits (`ar-EG-u-nu-latn`, it printed ٠٣ ديسمبر for every row).
- **Paymob vault segment** (`vaultPaymob`, `balPaymob`, `VAULT_SEGMENT_FIELD/LABEL`, `vaultSegmentsTotal` in
  `vault/vault-segment.util.ts`): money paid online, not yet paid out. ⚠ The only segment allowed below zero
  (`segmentAllowsNegative`) — Paymob nets later refunds/fees from the next payout. Included in `vaultBalance`, backup,
  restore and reset. Receive-only: not offered as «pay from» anywhere.
- **Record:** collection `paymobpayments` (`_id` = Paymob transaction id, unique `paymentId`), plus `paymobpayouts`
  (PMO-0001) and `paymobfeedays` (claim per day). `order.paymob` = the order state (none · test · pending · review ·
  booked · dismissed) — written only by the service.
- **Confirm guard** `paymobConfirmBlock` (approveOrder + demand-planning `confirmBlocks` reason `paymob`): refuses a
  pending order whose Paymob payment is not booked (or never checked while Shopify says paid via Paymob), under review,
  or while a partial refund is being written. Otherwise Bosta would collect the full amount from a customer who paid.
- **Triggers:** orders/create + orders/updated webhooks (background, 3 s), cron every 10 min (unchecked/pending/review
  pending orders of the last 10 days + booked payments due for a refresh: hourly for 7 days, 3-hourly to 60 days, daily to
  180 — settled payments too, refunds come after settlement), «مزامنة Paymob» on the order (any `shopify-orders` holder; works even when auto-booking is off). Off by default
  (`settings.paymobEnabled`, switch in Vault ← Paymob, needs `PAYMOB_API_KEY`).
- **Refunds:** Paymob's cumulative refunded amount vs what our books show (receipt refunded/reduced on a pending order;
  on a confirmed sale the cancelled deposit line − shipping kept in Paymob after a failed delivery + overpayment refunds
  completed with method «Paymob»). Paymob more → booked automatically where unambiguous: pending order = full refund
  (`refundApproved`) or partial (`reducePaymobReceipt`: intent → keyed vault entry → amount, crash-safe); confirmed
  active sale with an overpayment that covers it = `OrderCreditService` refund via Paymob (`completeRefund` now accepts
  `Paymob`). Anything else → review «refund-unbooked». **Every refund Paymob reports is announced once** to every active admin (mention «نظام Paymob», `txId: 'paymob:<transaction id>'` → `openPaymobVault()`; claim on `refundNoticed`): «استرداد من Paymob» (booked automatically) · «تم الاسترداد في Paymob» (matches what we booked first) · «… يحتاج مراجعة» (red, with the reason) — text from `refundNoticeText` (⚠ wire format, parsed by `_paymobSysNotice` in the card and the notification centre). The system never sends a refund to Paymob (owner, Dec 3, 2026: no control from the system for now). Books more → «due-at-paymob» (refund the customer in the
  Paymob dashboard). Cancelling here keeps the existing behaviour (vault refunded at once).
- **Fees:** one approved expense per finished Cairo day (cron 01:15, or «ترحيل الرسوم»), category
  «رسوم الدفع الإلكتروني» (⚠ stored value), account Paymob, `descItems` = one line per order
  («#3354 — 430.00 ج — رسوم 14.83 + ضريبة 2.08 = 16.91 — عملية …»), `expenseNo` PMF-<day>-<hash>; a late payment gets
  its own row for that day. Fee = Paymob `accept_fees_cents_int + vat_cents_int` (2.75% + 3 EGP + 14% VAT on #3354).
- **Payouts:** «تسجيل تحويل Paymob» — payments whose `value_date` has come, expected = paid − refunded − fees, the
  amount that arrived; −amount Paymob segment, +amount chosen vault (source «تحويل Paymob», not income); the
  difference shown, booked only when ticked (fee expense, or back into Paymob). Reversible unless a difference was booked.
- **Admin actions (Vault ← Paymob, admin only):** «استبعاد» (order holds no Paymob money, reason recorded),
  «سجّلها على الفاتورة» (order confirmed before booking → `bookPaymobOnSale`; refused while a Bosta shipment carries the
  COD — lower it at Bosta first), «تحديث من Paymob», payout reverse.
- **Settings ← التكاملات ← Paymob** (5th provider tab, card `#stg-paymob-card`, `renderSettings`): the CONNECTION only —
  status (running / paused / not connected, last check), the automatic-booking switch, the keys, «كيف يعمل الربط», a link to
  Vault ← Paymob. ⚠ Owner's rule (Dec 3, 2026): no money in Settings — amounts, fees, payouts and «needs action» live in the
  vault tab only (`settingsStatus` returns configured/source/hmacSet/enabled/lastCheckedAt and nothing else).
  `GET /paymob/settings`, `POST /paymob/credentials`, `POST /paymob/test {apiKey?}` (admin).
- **Keys:** typed in that card (`settings.paymobApiKey` / `paymobHmacSecret`), else the environment (`PAYMOB_API_KEY`,
  Jenkins credential `soulia-paymob-api-key`, optional in both pipelines). ⚠ The API key is tested with Paymob BEFORE it
  is saved (a refused / half-copied key is never stored); never returned (`stripSensitive` gives `paymobApiKeySet` +
  `paymobApiKeySource`), never in a backup; the cached token is dropped on change; clearing the last key switches automatic
  booking off. HMAC is stored for a future direct callback — unused today.
  ⚠ Until a key exists, paid Paymob orders stay held from confirmation (sync needs the key) — admins can «استبعاد».
- Scenarios handled (each tested): live payment · duplicates/concurrency (one receipt, one vault entry) · test mode ·
  failed attempts then COD/Instapay · Paymob not visible yet (pending, then review after 6 h) · amount / link / store /
  currency mismatch · paid more than the order (edited down before booking) · same payment on two orders · partial and
  full refund before confirming · cancel here then refund at Paymob · edited down after confirming · refund larger than
  the overpayment · cancelled sale incl. failed delivery with shipping kept · confirmed before booking · live Bosta COD ·
  order cancelled before booking · fees per day · payouts with a difference · staff edits refused.
- Not done: Paymob's own callback endpoint (the Shopify app relies on the integration's callback URL — do not change it
  without testing), refunds initiated from the system (done in the Paymob dashboard), refund fees appear only as a payout
  difference. Tests: `test/unit/paymob-util.spec.ts` (31), `test/integration/paymob-payments.service.spec.ts` (28, scratch
  Mongo; revert-checked: dropping the receipt-id guard, the shipping-kept rule or the overpayment limit each fails),
  `test/browser/paymob.cjs` (80, ar/en, dark, 390; #3354 quick view + deposit-log window; header controls neither overlap nor spill; settings card, key save/refuse; wordmark never white-on-white). **Not deployed; not run against a live order end to end.**

## «طريقة الدفع المختارة» — the Method the Customer Chose at Shopify Checkout (Dec 10, 2026)

Shown on the invoice page (payment card), the invoice window (meta chip) and the Shopify quick view (payment card).
Display only — the sale's `payment`/`depMethod` (the vault) and the deposit receipts are untouched.
- ⚠ `payment_gateway_names` lists every method TRIED: 19 local orders carry «Paymob» + «COD»/«InstaPay» (card failed,
  then the customer chose another). Shopify's order transactions settle it: one `sale` per attempt, failed ones
  `status: error`, the chosen one the first that did not fail (`pending` for COD/InstaPay, `success` for a card).
  Checked on the live store (#3345, #3352, #3320…): the name list is in the same order → its LAST name is the choice.
- Rules: `shopify/checkout-payment.util.ts` (`checkoutPaymentFromTransactions` / `…FromNames`, kinds cod · instapay ·
  wallet · card · manual · other). Stored as `checkoutPayment {gateway, kind, source transactions|gateway-names,
  status, card {brand,last4}, test, tried[{gateway, attempts, test}], namesKey, readAt}` on ShopifyOrder AND the sale
  (copied at `approveOrder`; `saveCheckoutPayment` keeps the sale in step afterwards). Both `@Prop({type:Object})`.
- Transactions are read (`getOrderTransactions`, read-only) only when the list cannot say it alone: several names, or a
  card (brand + last 4). Webhook create/update → `refreshCheckoutPaymentSoon` (3 s, background); an update rewrites the
  method only when Shopify's name list changed. Start-up `backfillCheckoutPayments` fills every old order once; orders
  that fell back to the list (Shopify unreachable) are re-read, 100 per start.
- ⚠ `mapPaymentMethod` (the order's `payment`) reads `order.payment_gateway`, which Shopify never sends — every order
  is «كاش». Not changed (it feeds the sale's payment terms); `checkoutPayment` is the real answer.
- Frontend `_checkoutPayLabel/_checkoutPayIcon/_checkoutPayHtml/_checkoutPayHead` — before the «Shopify Orders»
  marker (the invoice parts call them). Simplified (owner, same day): one row «اختار العميل | [icon] الدفع عند الاستلام»,
  label + value side by side, 14px icon, weight 500; an abandoned method is one small amber line «جرّب قبلها: بطاقة بنكية»
  (short names only); Shopify's own wording, attempt counts and «test» are in the tooltip only. Not on the printed
  invoice / invoice image (customer copies never name the gateway).
- Local copy (dry run, Dec 10): 1,189 orders → 1,010 COD, 152 InstaPay, 20 Vodafone Cash, 5 card, 2 manual; the 22
  transaction reads agree with the name rule 21/21 (#9999 = a test order with nothing completed).
- Tests: `test/unit/checkout-payment.spec.ts` (9; revert-checked: choosing the last transaction fails 3),
  `test/browser/checkout-payment-display.cjs` (22, ar / en dark).

## Editing a Purchase Invoice = Edit Mode of the New-Purchase Page — `#<transaction>/edit/<id>` (Dec 14, 2026)

Owner's rule (after a first version drew its own page — rejected: «لا داعي لصناعه تصميم جديد … كا تعديل فقط»): editing a
supplier invoice opens THE SAME `#page-transaction` purchase form — same fields, lists, buttons, item cards, «إضافة صنف»,
«باركود القطع» options and the scan window — filled from the invoice. No page or CSS of its own. Sales keep the window.
- `openEditMovement` → for `مشتريات` (and `_canAccessPage('transaction')`) → `_txEditStart(id, tx)` (index.html, before
  `renderEditTxItems`): a new form being typed is kept as a draft first, then `_txEditFill` (`setTxType('مشتريات',
  {forEdit:true})` skips the type perm/lock checks; items keep `lineId`; supplier by id or name; codes, manual discount,
  account, deposit, credit, images, date, note, comments). `.is-tx-edit` on the page hides the type tabs, draft pill and
  side icons; the summary head and header path read «تعديل فاتورة مشتريات #ref» (navigation-shell.js); «مسح» becomes
  «إلغاء التعديل», «حفظ» «حفظ التعديلات». ⚠ The warehouse is shown but locked by CSS (`pointer-events:none` on the
  field's children) — an `inert`/`disabled` set from JS was cleared by warehouses.js; it changes by a stock transfer.
- ⚠ **Same save path**: `saveTx`/`addTxComment`/`saveDraft` branch on `_txEdit`. `_txEditSave` validates, writes the page
  values into a hidden `#tx-edit-bridge` with the `#edit-tx-*` ids + `editTxItems`, then calls the existing
  `_saveEditMovementImpl` (change list → confirm → PUT for an admin / approval request for staff, edit lock, history).
  Comments while editing post straight to the invoice. An edit keeps no draft and no scan session.
- **Scan / new barcodes**: scanning uses `PurchaseScanReceive` as on a new purchase (`editScans()` returns the scans after
  the same checks). After the PUT (direct path only — staff edits wait for approval) `_txEditReceive` links each scanned
  label to the line of its product (`POST …/purchases/:id/prelabels/link`, operation key `txedit-<id>-<scan>`) and, when
  a barcode option is ticked, creates codes only for pieces ADDED in this edit without a label (`…/lines/:i/identify`).
  Not atomic with the PUT: failures are named in a toast and can be done later from «إدارة المخازن».
- **Each line knows what it already has (Dec 14, 2026 — every line read «28 بدون ملصق» although pieces had codes)**:
  `_txEditFill` gives each line `_edit {oldQty, coded, loaded}`; `_txEditLoadCodes` reads the purchase receipt
  (`createdUnits`, matched by line id, else a unique code). `PurchaseScanReceive.split(item)` is the ONE count used by the
  lines, the scan window, the confirm and the save: coded · old pieces without a barcode · scanned (a scan labels an old
  uncoded piece first, qty unchanged; only then adds a piece) · new pieces without a label (= the barcodes created on
  save) · `over` (codes beyond a lowered qty). Products added in the edit count as all-new. Without `inventory-units-view`
  (or a failed read) nothing is guessed (`unknown`). Lines show tags even with scan mode off; «مستلمة سليمة» decides
  whether new pieces get barcodes. The edit confirm lists «ربط ملصقات ممسوحة / باركود جديد / باركود يُحذف»
  (`_txEditBarcodeLines`); labels only (no invoice change) → no PUT, no empty history entry, just the links. Staff edits
  with scans or «مستلمة سليمة» are refused with the reason (they wait for approval; nothing is dropped silently).
- **Saved codes look like scanned codes (owner, Dec 14, 2026: «show the codes like the first purchase, don't redesign»)**:
  `GET /inventory-units/purchases/receipts?transactionId=…&withCodes=1` adds `codes [{id, code, status, packId, printed}]`
  per line (one invoice only). The line lists them as the same green chips as scanned codes (`.sale-piece-codes
  button.is-saved`, not removable, printed state in the tooltip; «عرض N كود» over 10, kept open across redraws) with the
  purchase's own two tag styles: «N لها كود» (done) and «N بدون باركود» (new). The tags + codes row of every purchase line
  is now its own row under the line, across the card (`.tx-item-card>.psr-line`, grid-column 2/-1; phone 1/-1) — in the
  ≈190px product cell they stacked one per row. Supplier-invoice photos are 96px tiles side by side with × on the corner
  (they were one full-width grey box each); the phone stays a quiet line; the full-debt box is hidden in an edit; long
  product names wrap on phones (they ran under the photo).
- **«Changed» = differs from the saved invoice (owner, Dec 14, 2026)**: `_txEditSnapshot()` (items incl. line id, qty,
  price, scans, offer removal · supplier · ref · account · deposit · date · note · photos · codes · manual discount)
  against `ed.baseline` taken at the end of `_txEditFill` (again one tick later unless the user already acted).
  `_txEditDirty()` is that comparison — a change undone is no change. `_txEditSync` (rAF, from input/change/click/keyup on
  the page, a MutationObserver for uploaded photos, clicks in the receiving window, and `calcTxSummary`) sets `txDirty`
  and `.is-tx-edit-dirty`; without it `#tx-save-btn` is hidden (CSS) and the receiving window shows no save. Every exit
  asks only when changed: sidebar / in-app back (`_navConfirmTarget`, now also for the plain new-transaction route),
  browser Back/Forward (`SouliaNavigation.dirty` covers the same page id; plus a guard in `_routeCurrentHash`), reload /
  tab close (unsaved guard), «إلغاء التعديل». After «yes» `ed.leaving` stops a second question. The generic «save as
  draft» dialog never opens for an edit (`!_txEdit` on those branches). «معاملة جديدة» in the sidebar during an edit
  leaves it for a new form (it did nothing). ⚠ `_navSnapshot().restoreDom` restored the previous screen's date field on
  Back — over the edit (the date jumped to today); it now does nothing while an edit is open.
- Summary head in an edit: a pencil + «وضع تعديل» pill (`.tx-summary-hd.is-edit`, `.tx-edit-mode`). The supplier phone
  is not shown in an edit and the save sends the phone STORED on the invoice (the supplier card's current number made a
  false «الهاتف» change). «العربون المدفوع الآن» on a purchase: 0 is a plain muted «EGP 0»; above 0 the minus sits inside
  the number (`fmtJSigned`) — «- EGP 0» read «0 EGP -» in RTL (credit row too; new purchase included).
- The full-screen receiving window (opens with «مسح QR») covers the page and its save button: in an edit its footer
  adds «حفظ التعديلات» (`data-psr-save` → closes the window, `saveTx()` — the same path). A new purchase keeps only
  «تم — مراجعة الفاتورة».
- Routing: leaving with changes asks (`navigateTo`, `_navConfirmTarget`, unsaved guard); any exit runs `_txEditExit`
  (unlock, reset the form, restore the page) — also back/forward to plain `#transaction`. A reload / link to the edit
  URL reopens it (`_txEditOpenFromRoute`, also for a purchase not in memory); refused → the transactions log. After a
  save or «إلغاء التعديل» → exit, then `navBack`.
- **Codes never printed and never used leave with their line (owner, Dec 14, 2026 — #900030 «Sandora Beige Medium»: 10
  codes made at receipt, «لم تُطبع بعد 0/10», the line could not be deleted)**: `normalizePurchaseEdit` now returns
  `{items, voidUnitIds}`. A reduction below the registered pieces is allowed when enough of the line's pieces are
  untouched: status available / inspection-required, no assignment, no pack, only a `registered` event (no print, no
  move), not a pre-printed supplier label (`prelabel:` or in `inventoryunitprelabels` — a physical label exists).
  `voidUntouchedPurchaseUnits` deletes them + their events in one DB transaction (re-checked; any changed → 409, nothing
  deleted), BEFORE the invoice write — a failed write leaves uncoded pieces, never more codes than pieces. Recorded in
  the edit history (`voidedUnitIds` + a change line). Printed / used pieces still need a supplier return
  (`PURCHASE_CODED_REDUCTION`, now with `usedUnits`). Test: `test/integration/purchase-edit-untouched-units.spec.ts`
  (6, scratch mongod; revert-checked: the old rule fails 5).
- Test: `backend/test/browser/purchase-edit-page.cjs` (85, incl. save hidden until changed / undo, Back asks, date kept, sidebar new form, the window's save button, saved code chips, photo tiles, 1 coded + 1 old uncoded line, scan labelling the old piece, confirm text, labels-only save, staff without barcode access; real purchase page in edit mode, fields, locked warehouse,
  header path, scan + manual piece, no session/draft, leave guard, PUT body, link + barcode for the added piece only,
  unlock, page back to a new transaction, staff → approval request; ar 1440 / en dark / ar 390). `edit-window-deposit.cjs`
  (sales window) 37/37, `runtime-split.cjs` passes. **Not tried on live.**

## Invoice «سجل التعديلات» Cleaned Up (Dec 14, 2026)

`buildInvEditHistorySection` / `ehEntryHtml` / `diffItems` (index.html). «بواسطة عدّل: Fares» → «بواسطة Fares · وافق: X»
(`ehEntryHtml` already writes «بواسطة», the caller passes the bare name). A save that changed nothing reads «حُفظ دون
تغيير في البيانات» (`ivEditNoChanges`; #900030's first edit by Fares stored no difference at all). Items come first (the
cause), then money as read: items total · discount · shipping · total · deposit · remaining. A removed / added product
is one line with an icon: «حُذف <name> · الكمية 10 · السعر 280» (numbers in `<bdi>`, ar/en); qty and price changes are
before/after rows. Lines the server records that the diff cannot see are shown from `entry.changes`: vault moves
(«خزنة …») and «حُذفت N هوية قطعة…» (English text for it). ⚠ «قبل/بعد» headings and the value columns share one fixed
width (`--eh-col`, 8.75rem) — with `auto` the headings sat over the wrong place; no letter-spacing on the Arabic headings;
phones show both values side by side under the label (headings too). The headings are an `<li class="eh-cols">` placed
right above the FIRST before/after row (never above a removed-product line). The same figure is said once: «إجمالي
الأصناف» and «المتبقي» are left out when they equal the total before AND after. Dates follow the UI language (`formatEditDateTime`). The CSS is
shared with the Shopify edit history. Test: `test/browser/invoice-edit-history.cjs` (32, ar / en dark / 390);
`shopify-edit-history.cjs` and `shopify-edit-freeship.cjs` pass.

## A Supplier-Return Entry (#…-SRET) Is Not Edited or Cancelled Directly (Dec 13, 2026)

The «مرتجع مشتريات» transaction is the automatic copy `SupplierReturnsService.complete` writes for a return (SR-…):
items = the pieces that left stock, `total` = the CASH refund only (0 for a debt offset). The generic edit window
showed it as an editable invoice («المتبقي 1,220», + add product, discount) — saving would move stock and money while
the return, the supplier ledger, the invoice offsets, the cost event and the returned units stayed unchanged.
- Frontend: `txEditGate` returns `editTxSupplierReturnBlocked` for this type (row menu and invoice ⋮ show «تعديل (مرتجع
  مورد)» disabled with the reason); the invoice page offers «فتح المرتجع SR-…» → `showSupplierReturnDetail`, whose
  «عكس المرتجع» is the correction (then record a new return).
- Backend: `assertNotSupplierReturnEntry` (400 `SUPPLIER_RETURN_ENTRY_LOCKED`) in `update`, `cancel`, `requestCancel`,
  `approveCancel`. ⚠ Only `reverseReturn` cancels it, passing `cancel(id, dto, { supplierReturnReversal: true })` —
  it reverses the ledger and invoice offsets first. Comments/tags are separate routes and still work.
- Tests: 1 case in `transactions.service.spec.ts` (revert-checked), `supplier-returns-reverse.service.spec.ts` asserts the flag.

## «السماح بفتح الشحنة» — Parcel Opening When Sending to Bosta (Dec 13, 2026)

Owner's rules: the customer pays a fixed fee (10 EGP, Settings ← الشحن ← «فتح الشحنة», `openPackageFee` /
`openPackageEnabled`); unticked by default, chosen per order; a fully paid order is still opened but WE bear the fee;
product photos are sent automatically; admins + the manager role, other staff through the role key.
- Bosta: `allowToOpenPackage: true` + `deliveryImages [{type:'ALLOW_TO_OPEN_THE_PACKAGE', images: 1–10 public URLs}]`
  (no photo → Bosta error 2150). Bosta charges 7 + 14% VAT = 7.98, inside `wallet.cashCycle.bosta_fees`
  (`opening_package_fees`; checked on 7 local orders). 101 local orders were opened from Bosta's own dashboard before
  this (mostly Oct 2026) — their invoices carry no fee.
- Rules: `shared/open-package.util.ts` (`planOpenPackage`, `openPackageImages`, `canAllowOpenPackage`,
  `OPEN_PACKAGE_PERM = 'pickup-orders-bosta-open'`). `POST /shipping/create-order/:id {allowOpenPackage}` →
  `BostaService.createOrder(…, {allowOpenPackage, user})`: permission / switch / photos checked BEFORE anything is
  written (codes OPEN_PACKAGE_FORBIDDEN 403 · _DISABLED · _NO_IMAGES); COD = remaining (minus a fee charged by an earlier
  send) + fee; only after Bosta accepts: `openPackageFee`, `$inc {total, remaining}` by the fee DIFFERENCE (a deposit
  approved during the call is not overwritten; a plain send writes no money), `openPackage {allowed, fee, absorbed,
  images, by, at}`, shipment event flags. A resend never charges twice; a resend without opening gives the fee back.
- Money: the fee is shipping charged (`invoiceShipCharged` ⚠ ≡ `_saleShipCharged`), never product sales. The
  automatic settlement compares Bosta's fees with `shipCost + openPackageFee` (`billedShipOf`), manual `collect()`
  deducts it with the tariff → 10 − 7.98 = saving; absorbed = 7.98 loss. The Shopify divergence check leaves out fees
  added after confirmation (opening + redelivery). The Shopify `remaining_amount` metafield is NOT changed.
- Frontend: send dialog (`_bsfStageHtml` ask stage → `_openPkgBlockHtml`: checkbox, new COD or «we bear it», photo
  thumbs, disabled with a reason when no photo), invoice-page send and bulk send (`_openPkgConfirmHtml` inside the
  confirmation — state in `window._opkChoice`; bulk = one choice, orders without photos go without opening and are
  counted). `_openPkgApply` mirrors the server's money onto every copy.
  ⚠ `transactions` is filled by startup-overview, whose rows carry NO items: the photos come from whichever copy has
  items (`_openPkgItems`: the dialog's own order, `_pickupOrders`); no copy with items → never blocked, the server
  decides (bulk resends an OPEN_PACKAGE_NO_IMAGES refusal without opening). First live try said «لا توجد صور» on #3448. Invoice line «رسوم فتح الشحنة» on the page,
  window, print, invoice image; read-only in the edit window total (`_saleAddedFeesOf`). Settings card
  `#stg-openpkg-card` (save bar key `openpkg`). Permission on the Roles page (implies «طلب بوسطة للشحن»); one-time
  migration `migratePermsDec13` gives it to role `manager` and its accounts.
- **Compact (owner, same day: most shipments are not opened)**: the option is a small icon button «السماح بفتح الشحنة»
  (`_openPkgChipHtml`, `.opk-chip`, 30px pill, fee in its tooltip; disabled with the reason when no photo). Pressing it
  (`[data-opk-toggle]`) turns opening on and unfolds the same panel; unticking folds it back. Same in the invoice-page /
  bulk confirmations (`_opkConfirmToggle`).
- **Exchange / return shipments send the returned piece's photos (owner, same day)**: Bosta's only photo field is
  `deliveryImages` (type ALLOW_TO_OPEN_THE_PACKAGE — optional without opening; no return/exchange type is documented).
  `createAfterSalesShipment(row, {origin})` → `afterSalesPhotos`: the customer's photos of each returned line
  (`row.items[].photos`, `/api/invoice-images/<hex>.jpg` made absolute with the site origin = the request's `Origin`
  header or APP_PUBLIC_URL via `cleanOrigin`; https and non-localhost only), then each returned line's product photo, ≤10.
  `allowToOpenPackage` is NOT set. A photo refusal (`isBostaImageRefusal`: 2151 / 2152 / wording) → sent once more
  without photos (a refusal created no delivery); the count is stored as `workflow.shipment.photos`. Tests:
  `test/unit/after-sales-photos.spec.ts` (6; revert-checked: without the resend 1 fails). Not tried against Bosta —
  whether Bosta shows these photos to the courier for the piece collected is not documented.
- Not done: turning opening on/off after sending (Bosta's PUT /deliveries accepts it), reading back an opening switched
  on in Bosta's dashboard. Tests: `test/unit/open-package.spec.ts` (12; revert-checked: dropping the permission check
  fails 1), 2 cases in `shipping-discount-mirror.spec.ts`, `test/browser/open-package-send.cjs` (49, ar / en dark / 390,
  staff with and without the key, invoice-page confirmation). **Not tried against Bosta.**

## Supplier Return Labels — «ملصقات المرتجع», RTV (Dec 6, 2026)

Owner's request: after a supplier return, print a label per returned piece. `frontend/public/supplier-return-labels.js/.css`
(`window.SupplierReturnLabels.open(id)`, classes `srl-*`), read-only `GET /supplier-returns/:id/labels`, rules in
`supplier-returns/supplier-return-labels.util.ts`. Prints only; records nothing, moves nothing.
- Label (owner's order): **RTV** (Return To Vendor) in letters as large as the room allows, under it «مرتجع», product name,
  «السبب», «تاريخ الشراء». Sizes = `LABEL_SIZES` of the QR printing (default 50×25, last one remembered per device).
- ⚠ The date is the piece's OWN purchase invoice (`inventoryunits.origin`), not the invoice the cost was charged to (FIFO may
  charge an older one: SR-2026-0005). The cost allocation is the fallback for a piece with no known invoice.
- Window: per product a −/+ count and a button per piece (code + date); all chosen at first. Opens by itself after a return is
  created (not a draft); later from the returns list (tag icon) or the return's details. None for rejected / cancelled / reversed.
- ⚠ `fit()`: the text is laid out first (shrinks, then 2-line cut + a note), RTV takes what is left, never under ~30%.
- Tests: `test/unit/supplier-return-labels.spec.ts` (5), `test/browser/supplier-return-labels.cjs` (131; every size, ar/en dark/390,
  real PDF page size). **Not tried on a label printer.**
- **Same labels for «بيان مرتجع» (owner, same day)**: `open(id, {source:'statement', onClose})` → `GET /supplier-return-statements/:id/labels`
  (any statement perm, no prices; `supplier-return-statement-labels.util.ts`). Reason = each line's own. No piece identities, so the
  date per line = the linked invoice (or the one the linked order became) if it holds the product → the supplier's newest invoice of it up to the
  statement's date → the linked document's own date (a PO not invoiced yet) → «غير مسجّل». Opens after a NEW statement is saved (draft included — every statement
  starts as one), then shows the statement; also from its details («ملصقات المرتجع») and a list button. Identical pieces (no code, one
  date) are chosen by count only. ⚠ `fit()` measures equal labels once. Tests: 2 cases in `supplier-return-statements.service.spec.ts`,
  `test/browser/supplier-return-statement-labels.cjs` (36).

## «أكواد خارج الرصيد» — a Piece Scans «متاحة» While Stock Is 0 (Dec 6, 2026)

Code 12: the scan card said «متاح للبيع: 1 / الرصيد: 0». #3178 was prepared «بدون مسح»: the sale left the balance, but no
piece was linked, so its code stayed «available». Local copy: 16 products. The balance is still computed from transactions only.
- The scan card (global-search-scanner.js) now shows `InvOverview.facts` («صالح للبيع» / «في المخزن»), never the count of available pieces.
- Breakdown: `byWarehouse.*.coded` (available pieces) and `unscanned` (live orders prepared without a scan since the product's oldest
  available piece was registered). `facts().gap` = coded − (balance − needs attention). Row chip, tab «أكواد خارج الرصيد», and a notice in
  the scan card: figures, the orders, «تصحيح الرصيد» (admin → `openInventoryAdjustModal({productId, qty, warehouse})`, filled, not saved).
- ⚠ Display only. A missing piece must NOT be added (it left with the unscanned order); marking it «مفقودة» subtracts it twice from ready.
- Not done: linking a left-behind code to its unscanned order; stopping «بدون مسح» when every piece has a code. No data was changed.
- Tests: 1 case each in `inventory-breakdown.spec.ts`, `global-search-scanner-ui.spec.ts`; `inventory-overview.cjs` (43).

### «تسوية المفقود بالجرد» — lost pieces settled against a count (Dec 14, 2026)
Code 32: balance 0 with one piece marked «مفقودة» and never written off (its unit had left with an order
prepared without scanning), then +20 → «19 من 20» and «1 بكود خارج الرصيد». «تصحيح الرصيد» would add a
21st unit. The cycle-count rule of SAP / Odoo: `balance = sound on the shelf + under review + lost still
inside` ⇒ `inside = balance − under review − count` (0 ≤ inside ≤ open lost, else refused
`LOST_COUNT_UNEXPLAINED` → full stocktake).
- `GET/POST /inventory-movements/lost-reconcile` (admin; `lostReconcileFacts` / `reconcileLostPieces`):
  one `manual-adjustment` movement of −inside (0 allowed) with `lostReconcile {shelfCount, underReview,
  lostOpen, insideBalance, absorbedUnitIds}`; EVERY open lost piece claimed in `inventorywriteoffs`
  (`absorbed:true` = left the balance earlier, closed with no movement; `source:'lost-reconcile'`).
  `requestKey` required (same key = same result); a piece claimed meanwhile → 409, claims rolled back.
- Frontend (inventory-overview.js `reconcileLost`): when open lost pieces exist the gap popover names them
  as the cause and offers «تسوية المفقود بالجرد» instead of «تصحيح الرصيد»; also in the «يحتاج مراجعة»
  popover. Dialog: balance / under review / lost codes, count field (Arabic digits), outcome stated before
  the click. Test: `test/browser/inventory-lost-reconcile.cjs` (14). Compiled API on a scratch copy:
  count 20 → closed, no movement, ready 20; count 19 → −1, ready 19; 21 / 18 / short reason / concurrent /
  repeated key handled. **Not run on the real data** (local or live).

## A Returned Product Carries Its Own Discount (Dec 7, 2026)

#3178: a Shopify code of 390 on Twist Basket alone was spread over all five products, so the exchange credited 1,705.01 where
the customer had paid 1,482. `invoiceLineNets(tx)` (shared/sale-discount.util.ts) is the rule for after-sales credit (returns and
exchanges): Shopify's own line discount (`shopifyLineDiscount`) off that line only → the rest of the product discount spread by what
is left → ⚠ a free-shipping discount never lowers a product's credit (it did here). Nets always sum to items − product discount.
- A request approved before keeps its stored credit. `describe()` sends `creditFix {from, to}` while it can still change (exchange,
  approved, no waybill / receipt / settlement, not like-for-like) → «تصحيح الرسوم» shows a ticked «إعادة حساب قيمة القطع المرتجعة» →
  `correct-fee {recalcCredit:true}` (`creditRevaluation`) rewrites the case lines, quote and the replacement's `deposit` / `creditApplied`.
- The legacy `/returns` ceiling (`computeRefundCeiling`) and reports still spread by value.
- Tests: `test/unit/invoice-line-nets.spec.ts` (5), 4 cases in `after-sales.spec.ts` (revert-checked), `after-sales-statement.cjs` (64).

## Complaints: an Employee Chooses «خطة الحل», a Manager Approves the Request (Dec 6, 2026)

Owner's request. «خطة الحل» was admin-only. New staff permission **`complaints-plan`** (Roles page ← خدمة العملاء, implies
`complaints`; migration `migratePermsDec06` gave it once to staff roles/accounts holding complaints; defaults sales + customer-service).
- The employee picks **exchange or return only** (`STAFF_SOLUTIONS` / `mayPlan` in complaint-workflow.ts ⚠ ≡ `planChoices` /
  `canPlan` in complaint-flow.js), then records the request in the same after-sales form; it waits for approval like any
  request. Support, delivery, compensation and refunds stay with a manager. A plan a manager chose is not the employee's to change.
- Without `transaction` the permission still records / edits a request **of a complaint** (`AfterSalesService.permitRequest`,
  `AfterSalesAccessGuard` ⚠ ≡ `AFTER_SALES_PAGE_PERMS`, `mayRequest` in after-sales.js); a direct request still needs `transaction`.
- `workflow.planProposed` marks an employee's plan: the complaint stays «معلق» until the request is approved
  (`recordComplaintExecution` on `approved` → «مقبول»; approval rolled back → «معلق»). A linked request still at `requested` shows
  «بانتظار الموافقة على الطلب» (blocker `approval`). Refused before approval → the employee may detach it and propose again.
- Tests: 1 case each in `complaint-workflow.spec.ts` (revert-checked), `after-sales.spec.ts` (revert-checked), `access-roles.spec.ts`;
  checks in `complaint-page.cjs`. **Not tried on live.**

### One path, one set of data: complaint → «خدمة ما بعد البيع» (owner, Dec 6, 2026)
- «تسجيل طلب…» in a complaint opens the request form ON THE PAGE: `#after-sales/complaint/<id>` (`AfterSalesPage.fromComplaint`,
  `openComplaint` — always re-reads the complaint; a request already linked → its case opens). Only without the page permission: the old window.
- The form is filled from the complaint (`ComplaintFlow.origin(row)`): kind, invoice, pieces + quantities, each piece's issue and
  description, the request reason (`ISSUE_REASON` / `complaintReason`), the note, and the complaint's photos (`complaintCard`).
  Kind, quantities and issues are `locked`, also when the request is edited.
- ⚠ The SERVER copies the issue (`applyComplaintIssues`, create + edit) — whatever the browser sends is ignored. Editing refuses
  another kind and re-checks `assertCaseCoverage`. Complaints are read-linked, not duplicated: `attachComplaints` puts
  `row.complaints` on `list` / `describe`.
- The page's lists show the complaint number (`.asp-cmp`; searchable); the case shows «من الشكوى …» + photos.
- A complaint's unsubmitted request IS now kept as a draft (snap carries `complaintId`) and resumes on the same route.
- ⚠ design-system.css gives any disabled field in `#main` opacity .65, which uncovers the native select / checkbox under the app's
  own control — `#main #asp-surface …:disabled{opacity:0}` in after-sales.css.
- Tests: the complaints-plan case in `after-sales.spec.ts` (59; revert-checked: without the copy it fails), `after-sales-page.cjs` (593),
  `complaint-page.cjs`. **Not tried on live.**

## «تسجيل وصول قطعة مرتجعة» — Only When a Piece Is Expected Back (Dec 6, 2026)

The invoice's «استلام مرتجع بدون ملصق» (customer-piece-return.js → `POST /inventory-units/orders/:id/return-pieces`) records
that ONE identified piece of this order is physically back: you pick it from the order's pieces (no scan — its QR label is
torn or missing), set its condition (needs review / sound / damaged), confirm custody; the piece becomes «returned»; a sound
piece returns to sale only when a settlement covers it (approved return, or the order cancelled after a failed delivery),
else «أكمل التسوية أولًا». It moves no money, no stock balance, no invoice. Refused for a piece in an open after-sales case.
- ⚠ It used to show on EVERY delivered invoice, beside «طلب استرجاع / استبدال» — read as a second way to return, and a click
  turned a sold piece into «returned». Now (owner): renamed «تسجيل وصول قطعة مرتجعة» (+ ⓘ and `title`), and the invoice shows it
  only when `returnExpected(tx)` (invoice-unit-identities.js): the parcel came back (`shipIssueState` open/awaiting, or
  `bostaStatus` RETURNED) or an approved return of the older system (no `workflow.version 2`) — never while an after-sales
  case is open on the invoice, never on a replacement / bundled sale — AND a piece can be received (`returnable`).
- A return nobody expected (a customer walks in with a piece): the invoice ⋮ menu item (`_invMoreMenuHtml` →
  `InvoiceUnitIdentities.menuReturnOk(tx)`: pieces left with the order, nothing expected, no open case), same dialog through
  `[data-customer-piece-return]`. Never both. Frontend only — the server rules are unchanged.
- Test: `test/browser/piece-return-visibility.cjs` (7).

## «خدمة ما بعد البيع» — Returns and Exchanges Have Their Own Page (Dec 6, 2026)

Owner's request: the «متابعة الاسترجاع والاستبدال» window (Movements button) became a page under Customer Service,
after «الشكاوى». `frontend/public/after-sales-page.js/.css` (`window.AfterSalesPage`, classes `asp-*`), markup
`#page-after-sales > #asp-root`. Routes `#after-sales` · `/report` · `/policy` · `/new` · `/case/<id>`.
- **Access** = virtual key `'after-sales'` in `hasPerm` (`AFTER_SALES_PAGE_PERMS` ⚠ ≡ backend `after-sales-access.guard.ts`,
  handler `list`). The Customer Service sidebar group shows when the user holds `complaints` OR that key; its children
  are filtered per permission. Admin badge on the child = requests waiting for approval.
- **Requests tab**: «بانتظار قرارك» (admin, approve/reject in place through the same `decide()` window) / «بانتظار
  اعتماد المدير» (staff) first; then «ملفات الطلبات» with segments قيد التنفيذ (approved, shipping) · بانتظار التسوية ·
  مكتملة · ملغاة ومرفوضة · كل الطلبات, search, table (cards on phones), 30 rows + «عرض المزيد». ⚠ Owner: the page uses
  the SYSTEM's colours only — tokens map to `--border/--surface/--surface2/--text/--muted/--bg`, tables and fields copy
  `.ent-table-card` + the global th/td/field rules, a waiting decision/settlement uses the Movements «معلق» colours
  (#c2410c/#fff7ed, dark #fb923c/#431407), errors its «ملغي» red. No palette of the page's own. Report tab (`reports`) and Policy tab (admins) are the existing `report()` / `policy()`.
- **New request on the page**: step 1 `GET /after-sales/invoices?q=` (new, read only, perm `transaction`; latest 15
  delivered when empty; number typed exactly first; Arabic digits; phone ≥ 6 digits; phones masked by `maskRowPhones`;
  `delivered` = `isDeliveredToCustomer`; open requests named) → «استرجاع» / «استبدال» → step 2 = the same `create()`
  form on the page (sticky submit bar) → success screen → «تم» returns to step 1.
- ⚠ **One module, two surfaces**: after-sales.js draws into its `<dialog>` (`realDialog`) or into the page host
  (`#asp-surface`, given `open`/`showModal`/`close` by `AfterSales.page.attach`). `surface` is set by the ENTRY point:
  every `window.AfterSales.*` export goes through `inWindow` (invoice, approvals, complaints, timelines keep the window);
  `AfterSales.page.*` sets `'page'`, and internal steps (open case, success, decision «open case») stay where they
  started. `closeDialog()` on the page = back to where the drill-down started (`onClose`). A case's invoice link opens
  the invoice window over the page without leaving the case. `onPageEnter` calls `AfterSalesPage.leave()` for any
  other page. The report form is a compact toolbar on the page; `.as-surface.is-tab` hides the window head.
- **Case view (same day, owner: «enhance steps, colour, layout»)**: one quiet facts line (`caseFacts`: kind + pieces,
  Bosta / warehouse handover, opened date — replaced the exchange and direct-channel banners); `flowSteps` is a card with
  a connected track of numbered circles (done = check on `--accent`, current = ring, connector coloured once the step
  before is done), caption «الخطوة 2 من 6» with `<bdi>` numbers (the old «3 / 8» read backwards in RTL), no progress
  bar; ⚠ no label is ever cut (owner, Dec 6, 2026): steps share the width (labels wrap to 3 lines) and, when the card is narrower than ~88px a step, a container query (`asflow`, per `data-steps` count) turns them into a vertical list — the old ≥96px sideways-scrolling track clipped the last labels (check in `after-sales-page.cjs`); `.as-next-step` is an icon + text + buttons row on a light accent
  tint (no thick edge). ⚠ `--accent`, never `--primary` (grey in dark mode). Old pill rules on line 1 of after-sales.css
  are overridden by `.as-flow-nav .as-step`. Hooks kept: `.as-steps`, `[data-as-flow]`, `[data-as-step]`, `.as-next-step`.
- **Edit a request before approval (owner, Dec 6, 2026)**: `POST /after-sales/:id/edit` → `AfterSalesService.edit`
  (through `mutate`, same operation-key rule): only while `stage==='requested'` and not approved, by a manager or the
  employee who recorded it (`mayEditRequest`: `workflow.requestedById`, now written by `create`; older rows match
  `requestedBy` by name) ⚠ ≡ `canEditCase` in after-sales.js. Re-runs `quote(…, excludeCaseId)` — the request is left out
  of the «already requested» count on its own pieces (revert-checked) — and rewrites items, kind, reason, channel,
  replacements, fee, note; invoice and request number never change; nothing changed → 400; history «edited» names what
  changed. The SAME request form opens filled (`create(invoiceId, kind, null, editRow)`; title «تعديل طلب…», «حفظ
  التعديلات»; hand-picked piece codes re-ticked, server-filled ones not) → after saving the case opens. Entry points:
  case view «تعديل الطلب» (main action, pencil), pending rows on the page (pencil icon), `AfterSales.edit(id)`.
- **Pending rows (owner)**: «اعتماد» ✓ (primary), «رفض» ✗ in the system red (`.asp-act-reject`), edit and open as
  34px icon buttons with `aria-label`/title.
- **«طلب جديد» step 1 reads invoices only for a search** (owner): nothing is requested until 2+ characters are typed
  (`PICK_MIN`); before that a prompt. The server's empty-query list (latest 15 delivered) has no caller now.
- ⚠ `open()`'s «same case already drawn» shortcut never showed the page surface again (back to the list, then the same
  case) — it now calls `pageSurface.onShow`. A quiet list refresh keeps the search box's focus (`paintList`).
- **Stage chips (owner, Dec 6, 2026)**: `stageChip(row)` (after-sales.js, exported) = one framed label per stage with its
  own icon and colour (`.as-stage-chip[data-stage]`, after-sales.css, light + dark): requested amber clock · approved blue
  check · shipping cyan truck · settlement violet wallet · closed green check · rejected (cancelled before approval,
  `stageKey`) red ✗ · cancelled grey. Used by the case files table (keeps `data-tone`) and the case view's status badge.
- **A RETURNED after-sales shipment is not a failure (owner)**: Bosta closes an exchange / a customer-return pickup as
  RETURNED. `SouliaOrderStatus.resolve` already mapped it (with `afterSales.caseId`) to «اكتمل الاستبدال» / «وصل مرتجع
  العميل», but every after-sales caller passed no `afterSales`, so it read «رجعت من شركة الشحن» in red. All four callers
  now pass `{caseId, kind}`, and those two states have their own tone `swap` (teal, a check mark instead of the dot;
  order-status.css). ⚠ `order-status.cjs` fails «Unconfirmed» on the committed files too.
  ⚠ **…but only once the pieces were recorded in the warehouse (owner, Dec 6, 2026)**: RETURNED without the case's
  `receivedAt` reads «بانتظار استلام المرتجع في المخزن» (`after_sales_awaiting_receipt`, tone waiting) — it said «اكتمل
  الاستبدال» while the case still waited for «استلام المرتجع». Callers pass `afterSales.received` (the page table, the
  report, the case window); the shipment snapshot on transactions carries `received` (`projectAfterSalesShipment`, refreshed
  on every case event). A snapshot written before has no `received` → the old reading until the case's next event.
- **Bosta problems on a case (owner, Dec 6, 2026)**: the sync wrote `workflow.exception = «بوسطة: Exception»` (Bosta's
  English state) and never cleared it — a red English line after the shipment moved on, and the case could never close
  (`closeIfComplete` waits for no exception). Now `after-sales/carrier-exception.util.ts`: written in Arabic
  (`carrierExceptionText`, codes 47 · 48 · 49 · 100–103) with `exceptionSource:'carrier'` + `exceptionCode`, cleared by the
  next Bosta status that is not a problem; `exceptionStands(w)` (used by `closeIfComplete`) counts a carrier problem only
  while Bosta's current code is still one (the old English form too); a staff note (`exceptionSource:'staff'`) stands until
  resolved. ⚠ Mirrored by `carrierExceptionBanner` in after-sales.js. Tests: `test/unit/after-sales-carrier-exception.spec.ts`
  (3), 3 checks in `after-sales-page.cjs`.
- **Receipt step on the page (owner, Dec 6, 2026)**: «فتح الطلبات والتجهيز» in «حالة طلب البديل» only until the exchange
  shipment exists. The receipt form's lists are the app dropdowns (`enhanceReceive` → `_pmEnhanceSelects`; ⚠ a select
  shown/hidden later goes through `setSelectHidden`, which moves its `.pm-sel` wrapper too — the enhancer skips hidden
  selects; each button is re-named from the select's `aria-label`, else it takes the attach checkbox's label); 64px
  product photo, «الكمية N». On the page the header is one line: «الطلبات» (⚠ always back to the requests now — it used to
  run `backToComplaint`) + title + «رجوع لملف الشكوى» with the complaint number at the end; no white header/footer bands.
  `AfterSalesPage.go('case', id)` opens a case from anywhere.
- **Edit fixes (owner, Dec 6, 2026)**: ⚠ the form's live price check (`POST /after-sales/quote`) counted the request being
  edited as «already requested» on its own pieces — the payload now carries `editCaseId` and the controller passes it to
  `quote(…, excludeCaseId)` (read only; unit case in `after-sales-invoices.spec.ts`, browser check). Fee panel: own
  chevron summary with the amount, the amount field with its currency, «استعادة الافتراضي · N ج» names the default
  (disabled when equal), «سبب انطباق الرسوم» marked «مطلوب» while a fee is set, the policy note as one line. A deposit on
  the exchange difference waiting for a manager is its own card (`.as-adv-req`: amount, way, who + when, «عرض صورة
  التحويل» → `_spViewReceipt` for an admin or the employee who uploaded it — `advanceView` now sends `submittedById` —,
  «اعتماد العربون»); «لم يُدفع عربون» is no longer printed above a waiting deposit. ⚠ The statement sits inside
  `.as-summary`, whose `div{display:flex}` lays new blocks out in columns — override it.
- **Each piece states its problem (owner, Dec 6, 2026 — «like complaints»)**: a direct return/exchange request asks, under
  every chosen line, the issue type (the complaint list from `complaint-item-issues.ts` minus «لم يصل», plus «العميل غيّر
  رأيه» — `AFTER_SALES_ITEM_ISSUES`, mirrored via `ComplaintFlow.issueTypes`), a description, and up to 4 optional photos
  (`InvoiceImageUpload.pick` purpose `after-sales`, perm `transaction`, R2 `after-sales/`). Stored per item as
  `issueType/issueLabel/issueDescription/photos` (`itemIssue`, photos must be our own `/api/invoice-images/<64hex>.jpg`);
  `requireItemIssues` refuses a missing issue on create/edit unless the request came from a complaint (it carries its
  own). Shown to the manager in the case and the decision window. ⚠ The hidden photo URL input is `hidden disabled` —
  a relative URL in a `type=url` field silently blocked the form's submit.
- **The settlement no longer redraws on every edit (owner, Dec 6, 2026)**: `morphInto(target, html)` (after-sales.js,
  beside `reduceMotion`) keeps the existing nodes when the new markup has the same shape (numbers aside), copies
  attributes (never `open`) and counts each changed number to its new value (420 ms, ease-out, same decimals/grouping);
  a different shape fades in. While a quote is read the old figures stay, dimmed (`.is-calculating`) — with no figures yet
  (first quote) the card shows line placeholders (`.as-st-skel`), never the stale «choose items» sentence (owner). Also used for the exchange summary and the form title. The quote
  signature ignores the issue fields. Zero lines «المتبقي على الفاتورة الأصلية» / «مدفوع من فرق الاستبدال» are left out.
  A questioned fee keeps «الرسوم صحيحة» on the button until the fee changes (`dataset.feeAsk`). Returning to step 1
  focuses the search with `preventScroll` (on a phone the page stayed 72px down, the back button under the header).
  Tests: 4 checks in `after-sales-page.cjs` (299: same elements, values in between, no height change, no «calculating»).
- **From an invoice: the page, never a window (owner, Dec 6, 2026)**: the invoice's «طلب استرجاع / استبدال» calls
  `AfterSales.fromInvoice(id, ref)` → `AfterSalesPage.go('new', ref)` = `#after-sales/new/<ref>`: step 1 shows that invoice
  (no search, `S.pickFor`) and asks «ما نوع الطلب؟» (two `.asp-type` choices) → the form on the page; «اختيار فاتورة
  أخرى» returns to the search; back from the form returns to the choice. Without the page permission or a ref, the old
  window. ⚠ `.asp-kind` is the list's kind chip — not this. Test: section in `after-sales-page.cjs` (359).
- **Deposit and discount sent WITH the exchange request (owner, Dec 6, 2026)**: the deposit on the difference is attached
  while the request is written and the manager approves both; the approval success screen no longer offers «إضافة عربون
  على الفرق» (a late deposit stays possible from the case).
  - **Discount** = the sales rules: active codes (`settings.discountCodes`, Cairo-day dates) + an extra amount or % on the
    replacement. Computed by the SERVER (`AfterSalesService.exchangeDiscount`); `afterSalesQuote(…, discount)` takes it off
    the replacement before the credit (refuses more than the replacement). Staff above `highValueDiscountLimit` (default
    200, `otpEnabled`) need «كود المدير» — the same `/discount-otp` code bound to employee + original ref + amount
    (`assertDiscountApproval`); checked again on edit only when the amount changed. Stored `workflow.discount
    {amount, codes, manualType, manualValue, manualAmount, otpId}`; the replacement invoice gets `discount`, `manualDiscount*`,
    `discountCode*`, `highValueDiscountOtpId`, total = replacement − discount + fee; code usage recorded at approval.
    Frontend: `<details data-as-disc>` in the settlement card (code chips, one entry «20» / «10%» / Arabic digits), the
    code window opens on submit via `window.souliaDiscountOtp` (core, reuses `#hv-otp-modal`). ⚠ It is `.as-disc-details`,
    never `.as-fee-details` — the form finds the fee block by that class (the first version opened the discount instead).
  - **Deposit**: `[data-as-adv-box]` (exchange with a difference) → `window.souliaCaseDeposit` → `openCaseDepositDraft`
    (route part; the SAME upload / «بدون صورة تحويل» dialogs on a stand-in `asd:<originalId>`, `caseDraft`) hands back the
    confirmed receipt id or the no-image values; nothing is posted to a sale. The request sends `advance`; the server
    holds it (`DepositReceiptsService.holdReceiptForCase` → manual receipt state `held`, or `authoriseCaseNoImage` — same
    perms, OTP bound to `asd:<orig>`) outside the case transaction and undoes the hold if the request fails; amount ≤ the
    difference (`checkAdvanceAmount`); exchange only. `workflow.advanceRequest {…, status held|approving|approved|
    rejected|failed}`. Approval books it AFTER the approval commits (`bookCaseDeposit` → the ordinary `approveSaleDeposit`
    on the replacement, vault «ديبوزت مبيعات»); a booking error leaves the approval standing with `failed` + a notice.
    The manager may refuse the deposit alone (`approveAdvance:false` + `advanceNote` ≥3 — decision window checkbox, ticked
    by default) → `releaseCaseReceipt(…,'rejected')`; cancel/reject of the request rejects it too; an edit that removes or
    replaces it releases the old receipt (`'removed'` also frees its image locks).
  - Tests: 6 cases in `after-sales.spec.ts` (64; revert-checked: dropping `checkAdvanceAmount` fails 1), 2 in
    `sale-deposit-requests.service.spec.ts` (12, real hold → book, vault once), `after-sales-page.cjs` (461: codes, Arabic
    digits, % over 100 refused, OTP for staff only, deposit cap + deduction, payload; decision window card + reject alone),
    `after-sales-decide.cjs` (194). **Not tried on live.**
- **Settlement lines name what they hold (owner, Dec 6, 2026)**: «يُخصم: قيمة القطع المرتجعة» (never «رصيد») with each
  returned piece by name and count in small type (`returnedItemsNote`: up to 3, «قطعتان», then «و N أصناف أخرى») and «بسعرها
  في الفاتورة #ref بعد خصمها»; the discount line carries the system's discount mark (`discountMark` → `discBadgeHtml`, tag
  icon, −%, codes). Same in the request form, the case statement and the decision window. ⚠ `morphInto`'s `shapeOf` now
  compares tags only, so a word that changes with a figure («قطعة واحدة» → «قطعتين») is updated in place, not redrawn.
- **A background refresh never redraws an unchanged list (Dec 6, 2026)**: `load({quiet})` in after-sales-page.js compares
  the reply (`S.rowsSig`) and draws nothing when it is the same — the old redraw replaced the search box being typed in
  and the menu being clicked (keystrokes went to `body`; the «search by invoice number» test failed now and then).
  `AfterSalesPage.refresh()` = that quiet reload. Test: a refresh mid-typing keeps the same box + focus (revert-checked).
- **Drafts of unsubmitted requests (owner, Dec 6, 2026)**: a NEW request (since the one-path change also a complaint's; never an edit or a
  blocked invoice) is saved by itself 1.5 s after any change and at once when the form is left (back, another page,
  `pagehide` / tab hidden via `fetch(…, {keepalive})`) — `draftKeeper` in after-sales.js, footer line «حُفظت كمسودة ·
  HH:MM». Server: `PUT /drafts/after-sales/:invoiceId` (id built by the server: `as:<userId>:<invoiceId>`, one per
  employee per invoice, ≤ 60 KB), `GET /drafts/after-sales` (own; a manager all; drafts untouched 14 days are deleted
  on read), `DELETE /drafts/after-sales/:draftId` (author or manager); perm `transaction`. ⚠ The Draft schema has
  `timestamps: true`, which turns `updatedAt` into a Date and broke the numeric 14-day purge — the after-sales writes pass
  `timestamps: false`. ⚠ `as:` drafts are kept OUT of the transaction drafts drawer (`findAll`) and its «delete all».
  Restored on «استكمال»: kind, reason, channel, pieces + issues + photos, replacements, fee + basis, discount (WITHOUT its
  manager code — asked again), a receipt deposit while < 23 h old, a no-image deposit only if it needed no code (else a
  note says to add it again). Deleted when the request is recorded, or emptied (no piece left). Page: «مسودات لم
  تُسجَّل» above the pending block (resume / delete, author for a manager), and on step 1 an invoice with the employee's
  draft shows «مسودة محفوظة» + «استكمال المسودة»; a new request on it asks first and deletes the draft. The list reads
  drafts after the form's last save (`page.draftSaving()`), and repaints only when they changed (a repaint closed the
  open filter menu). Tests: `test/integration/after-sales-drafts.spec.ts` (4; revert-checked: without
  `timestamps:false` the purge fails), `after-sales-page.cjs` (537: autosave, save on leave, list, resume, delete on
  submit, step-1 note + confirm, no draft for an edit). **Not tried on live.**
- **Layout round 2 (owner, Dec 6, 2026)**: the page shows its own title + subtitle (⚠ compact-pages.css hides every
  `.page-title` app-wide; `#main #page-after-sales .asp-head .page-title` brings this one back). Cards are `--surface` on the
  grey page (`--asp-card` was `--bg`, the page colour — no contrast). The case files are ONE card (`.asp-board`): a search /
  filter box like Movements and Shopify (`.asp-field`: [stage + type ▾ `[data-asp-vsel]` → menu `.asp-vpop` with
  `[data-asp-filter]` (5 stages) and `[data-asp-kind]` (all / return / exchange), counts per option | search `[data-asp-q]` |
  «النتائج: N»]), the table, and the app pagination (`renderPagination('asp-pagination', …, 'AfterSalesPage.setPage', [15,30,50,100],
  'AfterSalesPage.setPer')`, 30 per page) — «عرض المزيد» is gone. ↑/↓ in the menu, Escape back to its button, a click
  elsewhere closes it. The pending block's explanation is an ⓘ. ⚠ A repaint during the search's 150 ms wait used to empty the
  box (a background reload): `paintList` now takes the value from the focused box first.
- **«ⓘ» instead of long explanations (owner, Dec 6, 2026)**: `infoTip(html, {label, text})` in after-sales.js (exported as
  `AfterSales.infoTip`) = a `<details class="as-tip">` whose text floats under the icon; one document listener closes it on a
  click elsewhere and on Escape (⚠ capture phase + preventDefault, so Escape never closes the dialog it sits in). The fee
  field's lines (not the amount due · `[data-as-fee-help]` · the policy note) sit behind one ⓘ beside «رسوم إضافية على
  العميل»; the settlement summary's footnotes (`.as-st-foot`: paid before, collected at delivery, outside the policy) are
  folded by `foldNotes()` into «ⓘ ملاحظات (n)» under the summary (request form only; the case statement keeps its lines).
- **One «إضافة صنف» at a time**: with nothing chosen only the dashed card shows (it carries `data-as-add`); once a replacement
  is chosen the header button (`data-as-add-head`) shows and takes `data-as-add`.
- **«المنتج البديل» = «إضافة صنف» of a new transaction (owner, Dec 6, 2026 — one system)**: header button «إضافة صنف»
  (`[data-as-add]`), a dashed card when nothing is chosen (`.as-rep-empty`, `[data-as-add-empty]`, the `.tx-empty-state` look),
  and the list panel drawn with the new-transaction picker's classes (`tx-picker-header/-search-inner/-filters/-item/-thumb/
  -stock/-add`): search, filters الكل · متوفر فقط · منخفض · غير متوفر (`[data-as-pf]`; low = available ≤ the product's
  `minStock`, which the catalogue reply now carries), photo, code, stock badge, price, round «+» (✓ once chosen). Chosen rows
  use the same row + `.tx-picker-stepper` (− off at one piece) + a quiet remove. ⚠ Rendered INSIDE the form, not the global
  `#tx-picker-overlay` (a page div would sit under the after-sales `<dialog>` top layer). The panel fades in at full height and
  scrolls clear of the sticky submit bar (`revealPicker`, again when the products arrive). ⚠ design-system.css gives every
  `.tx-picker-code` `direction:ltr` — on a block that throws it to the far edge in Arabic; here it is `align-self:flex-start`.
  Hooks kept: `data-as-add/-picker/-picker-results/-pick/-search/-replacement/-replacement-qty/-minus/-plus/-remove`.
  Tests: 6 checks in `after-sales-page.cjs` (379), 2 in `after-sales-decide.cjs` (194); `complaint-page.cjs` now counts only
  visible dropdowns and reopens the list before its Escape check (it focused a field that was folding away).
- **Choosing a returned product, step by step (owner, Dec 6, 2026)**: each invoice line is a tappable row — check circle
  (`[data-as-line-pick]`, a real checkbox), product, «اضغط لاختيار المنتج». A tap → quantity 1 in a −/+ stepper (max =
  what is left; `[data-as-qty]` still holds the value) → the issue fields slide open (`slide()`, WAAPI height, off under
  reduced motion) with the issue select focused → choosing it focuses the description → for an exchange, once every
  chosen line has issue + description, the replacement search opens by itself with the cursor in it (`maybeOpenPicker`,
  once per form; not when the user is typing elsewhere) → a pick folds the search away and slides the replacement in.
  A second tap unselects. «إضافة بديل» now only opens (Escape closes, instantly). Lines from a complaint are fixed
  (`is-fixed`, no stepper). Fee reason «عدول العميل…» reads «تراجع العميل عن الشراء بعد الاستلام» (old text still
  matches via `was`). Test: section in `after-sales-page.cjs` (335).
- ⚠ «رقم السجل غير صالح» on «طلب جديد» = the API on 4000 is an old build: `GET /after-sales/invoices` falls into
  `GET :id`. Restart it on the current `dist`.
- Removed: the Movements «متابعة الاسترجاع والاستبدال» button. The Reports / Settings buttons now open the page tab.
- Tests: `test/browser/after-sales-page.cjs` (256: ar 1440, en dark 1280, ar dark 390, staff; + edit flow, icon buttons, search-only step 1), 1 case in `after-sales.spec.ts` (edit: author / other employee / manager / after approval), `test/unit/after-sales-invoices.spec.ts`
  (5; revert-checked: dropping the guard entry fails 1). Existing after-sales browser suites pass unchanged
  (`after-sales-create.cjs` and `after-sales.cjs` stop at their documented pre-existing failures). **Not tried on live.**

## Returns / Exchanges — Faster Request Form, Decisions in One Small Window (Dec 5, 2026)

All 7 phases of the owner-approved simplification plan are in (Dec 5–6, 2026). Not tried on live.
- **Opening the request form** (`GET /after-sales/invoice/:id`) waited for the WHOLE invoice (median 134 KB with
  Bosta's raw payload, comments, edit history), a full stock recomputation from every transaction, every product,
  and the invoice's cases read twice. Now `invoice()` reads the invoice with `invoiceFormProjection`, the products of
  its own lines only, and nothing else (measured on 200 local invoices: 134 → 1 KB median, 184 → 7 KB max; no stock
  read). The replacement picker reads `GET /after-sales/invoice/:id/catalog` (`replacementCatalog`: products + stock
  of the invoice's warehouse via `cachedRead('inventory')`, display only) — started beside the invoice for an
  exchange, on switching to exchange otherwise; the picker shows «جارٍ تحميل المنتجات…» / retry meanwhile.
  ⚠ The reply no longer has `cases` (no reader). Every amount/stock rule is still checked by `quote` / `create` / approve.
- **After each step** the page downloaded the full `/transactions` list (MBs on live) and the whole stock. Now
  `refresh(datasets, txIds)` re-reads only the case's invoices with `_rtFetchTx` (`caseTransactionIds`), and reads
  stock only on the inventory page — the server's `tx:created` / `inventory:changed` / `vault:changed` cover the rest.
  `describe()` marks its reply `described: true`; `open()` reuses any described reply (a RETURN reply has no
  `accounting`, so it used to be read a second time).
- **Manager decision = `AfterSales.decide(id, 'approve'|'reject'|'cancel')`** — one small `<dialog class="as-dialog
  as-decide">` (top layer, above the case window or the approvals page): returned items, replacement, reason, the
  difference/refund + fee, «خارج مهلة السياسة» with days vs allowance, what the decision does, a note (required for
  reject / cancel / outside-policy approval; message in the UI language), the shared `souliaDecideBusy/Done` button.
  Same `POST …/approve` / `…/cancel` through `post()` (same operation key on a retry). Approvals page «اعتماد / رفض»
  call it (they used to open the whole case → find the button → a note form replacing the case → reload). In the case
  window the second decision reads «رفض الطلب» before approval, «إلغاء الطلب» after; the stage reads «مرفوض» vs
  «ملغي» (`stage(v, kind, row)`). ⚠ The window is reused: the promise is settled by its dismiss paths (×, رجوع,
  Escape) and the success path — never by the dialog's `close` event, which can arrive after the NEXT decision opened.
  ⚠ The check animation runs in a try: a display hiccup after a committed write must never read as a failure.
- **Wording (phase 3, same day) — one glossary for the case window, the request form, the approvals page and the
  server messages** (⚠ keep it when adding text): «المرتجع / القطع المرتجعة» (never الراجع/الراجعة) · «رسوم
  الاسترجاع / رسوم الاستبدال» = what the customer pays (never «تكلفة»); «تكلفة بوسطة / تكلفة شركة الشحن» = what
  the carrier charges (never «الناقل») · «بانتظار الموافقة على الطلب» / «صاحب صلاحية الاعتماد» / «البتّ في العربون»
  (owner, Dec 6, 2026: never «المدير» in these screens or their server messages; earlier «اعتماد المدير») · «ملف الطلب» (never «ملف خدمة ما
  بعد البيع») · «تاريخ التسليم» = to the customer, «الاستلام» = into the warehouse · «تسليم في المخزن» / «شحن عبر
  بوسطة» · «عيب الصناعة» (never «الديفوه») · «القطع نفسها» (never «نفس القطع»). Counted nouns agree
  (`arCount` / `piecesAr` / `daysAr` in after-sales.js: قطعة واحدة · قطعتين · 3 قطع · 11 قطعة; يومان · 5 أيام ·
  21 يومًا). Display text only — no stored value (conditions سليم/تالف/مفقود, statuses, reasons) changed.
- **The next step is a button (phase 4, same day)**: `nextAction(row, actions)` returns `{html, used}` — the
  «الإجراء التالي» box carries the step's own `data-as-action` button (primary; «رفض الطلب» beside «اعتماد» while
  requested), or `data-as-next-go` (orders → preparation board, advance / bundle → scroll to that section via
  `focusTarget`), or a quiet «يُنفّذ هذه الخطوة المدير / من لديه صلاحية…» when the user cannot do it (never a dead
  button). ⚠ An action appears ONCE: `caseActionsHtml(actions, used)` leaves out what the box already shows; other
  main steps stay as outline buttons beside «طباعة», and sync · link-shipment · exception · rollback · cancel (red)
  sit in «المزيد» (`<details data-as-more>`, `bindMoreMenu`: Escape / outside click close the menu only, ↑/↓ move).
  Test: section 6 of `after-sales-decide.cjs` (94 checks; revert-checked: showing the step twice fails 1).
  ⚠ `after-sales-create.cjs` («a two-item exchange also fits on desktop», 37px) fails on the committed code too.
- **Prefilled from what the system knows (phase 5, same day)**:
  - **Customer fee = a warning, never a limit (owner)**: `feeAboveUsual(fee, policy, kind)` flags a fee above the
    policy's `returnFee`/`exchangeFee` — inline `[data-as-fee-warn]` (amber) in the request form, the first submit is
    questioned in the form itself (button → «الرسوم صحيحة — تسجيل الطلب», second press saves; ⚠ never `showConfirm`
    from inside an after-sales `<dialog>` — its overlay opens behind the top layer and the page is inert), and the
    decision window states it (`[data-as-decide-fee-warn]`, from the case's stored `workflow.policy`).
  - **Delivery**: when Bosta's status is DELIVERED, the next-step box confirms it in one click
    (`[data-as-delivery-quick]` → `POST …/delivery {note: bostaDeliveryNote(w), confirmed:true}` — waybill + Bosta's
    time); «كتابة ملاحظة أخرى» keeps the form.
  - **Settlement cost**: `GET /after-sales/:id/bosta` (`bostaFacts`, `after-sales-bosta.util.ts`
    `afterSalesBostaFacts` over `parseBostaSettlementPricing`; read-only, cached 2 min, `{available:false}` for direct
    handover / no waybill / Bosta unreachable) fills «تكلفة بوسطة الفعلية» and names the source (wallet = deducted,
    log = may still change). A cost typed before the reply is never overwritten (`dataset.typed`).
  - **Receipt**: «كل القطع سليمة والملصقات واضحة» sets every line/piece condition to سليم, label «intact» + attached;
    ⚠ the physical-possession tick stays the person's.
  - Tests: section 7 of `after-sales-decide.cjs` (120 checks; revert-checked: dropping the typed-cost guard or the
    first-press question each fails 1), `test/unit/after-sales-bosta-facts.spec.ts` (3); `after-sales-fees.cjs`
    now submits twice. ⚠ Found, not fixed: «فصل الطلب» (unbundle) calls `showConfirm` inside the case `<dialog>`.
- **One statement + readable history (phase 6 and #3095, Dec 6, 2026)**: the case window's «التسوية المالية» is
  `caseStatement(row, {actions})` — read top to bottom, each figure ONCE (owner: the old card showed the difference,
  what was paid and what is left three times — summary + `accountBreakdown` + `financialStatus` + the advance «dl»).
  Exchange: قيمة البديل − رصيد القطع المرتجعة (+ رسوم الاستبدال, warned when above `workflow.policy`) = فرق الاستبدال
  → deposits paid on it (one line each, vault entry · by; waiting requests listed but NOT deducted) − direct
  collection + bundled orders + original-invoice balance = «المتبقي على العميل» (= exchangeRemaining + bundled +
  original due) with who collects it; a waybill COD that differs from it is flagged. A footer line explains the
  original invoice (paid in full; only the returned items' credit counts — its shipping and discount are not
  refunded: #3095 paid 710 = 650 − 60 + 120, credit 590). Return: value − fee = due, refund, left. The same statement
  (without buttons) heads the settle screens. `financialStatus` / `advanceSection` were removed; `summary()` +
  `accountBreakdown` stay for the request form. ⚠ The deposit block keeps `data-as-section="advance"` and the
  `data-as-adv-add` / `data-as-adv-approve` buttons. «سجل الطلب» = `historyHtml`: consecutive `carrier-status`
  entries are ONE line (latest status + «N تحديثات») unfolding into runs (equal statuses merged ×N, first–last time
  built from parts, 24 h); open state kept across repaints (`historyOpen`). #3095: 17 lines → 5.
  Test: `test/browser/after-sales-statement.cjs` (38, #3095's figures, ar 1440 / en dark 390; revert-checked: not
  deducting the deposit fails 1). ⚠ #3095 on the local copy: fee 1,102 typed by hand (policy fee 0; an earlier
  cancelled request had 1,602 = 1,102 + the 500 deposit) and booked as the replacement invoice's `shipCost` —
  the owner decides what it was meant to be; no data was changed.
- **#3095 resolved in code (Dec 6, 2026)** — read from Bosta: the exchange SUCCEEDED (type 30; delivery attempt
  30/11 succeeded, COD 2,474 collected; old piece back 2/12 = «Returned to business» 46, «exchanged_returned»; wallet
  2,474 − 131.16 = 2,342.84). The request note says «تم دفع ديبوزت 500ج والمتبقي 1102»: the amount still due was
  typed as the fee, so the customer paid 1,102 too much (price list: 2,462 − 590 = 1,872; paid 500 + 2,474).
  - ⚠ **A Bosta exchange ends «مرتجع» both when it succeeded and when it was refused.** `exchangeHandedOverAt(raw)`
    (after-sales-bosta.util.ts) = the first SUCCEEDED «delivery» attempt of a type-30 delivery; the Bosta sync stores it
    as `workflow.shipment.handedOverAt` (both branches of `applyAfterSalesUpdate`). The case window then offers the
    one-click delivery confirmation and the history reads «تم الاستبدال وعادت القطعة القديمة».
  - **«تصحيح الرسوم»** (admin, «المزيد» or the fee warning's link; `POST /after-sales/:id/correct-fee {customerFee,
    note ≥5, confirmed}` → `correctFee`): refused once a refund / collection / Bosta settlement exists. Pure math in
    `after-sales-fee-correction.util.ts` `feeCorrection` (same `afterSalesQuote`): overpayment = deposits paid on the
    difference + the FROZEN waybill COD − the corrected difference → `workflow.overpayment {amount}`; the replacement
    invoice is re-totalled (total, shipCost = fee, remaining); `feeCorrections[]` keeps from/to/why/who.
  - The overpayment is refunded by settlement kind `overpayment` (vault source «رد مرتجع»), only after the Bosta
    settlement brought the money in; ⚠ `closeIfComplete` waits for it. ⚠ `delivery()` no longer marks the difference
    «prepaid» while the waybill carries a COD (the 50 Bosta collected was lost to the vault in the first test run).
  - The request form's fee field reads «رسوم إضافية على العميل — ليست المبلغ المتبقي على العميل».
  - Tests: 1 case in `after-sales.spec.ts` (48; revert-checked: closing before the refund fails 1), 6 unit cases in
    `after-sales-bosta-facts.spec.ts` (9, #3095's real figures), `after-sales-statement.cjs` now 58.
  - **On live after deploy (#3095)**: «تحديث من بوسطة» (or the next poll) → «تصحيح الرسوم» to 0 → receive the old
    piece → confirm delivery → Bosta settlement (131.16 prefilled) → «رد المبلغ الزائد للعميل» 1,102. Vault net
    500 + 2,342.84 − 1,102 = 1,740.84 = 1,872 − 131.16. The local copy was NOT changed.
- **Success screen (owner, Dec 6, 2026)**: `successHtml({kind, title, refs, next, buttons})` in after-sales.js — green
  check with two soft rings (drawn once, off under reduced motion) and the request kind on its corner (exchange ⇄ blue,
  return ↩ orange), the numbers, one line of what happens next, the buttons (`[data-as-success-act]`). ⚠ Its styles are
  scoped `.as-success-mark>svg` — the kind badge's own SVG must not inherit the check's white stroke / 76px size.
  - **After approval** the decision window itself becomes it (`dialog.as-decide.is-success`): an exchange →
    «الذهاب إلى قائمة الطلبات» (closes the case + `closeApprWindow()`, `navigateTo('pickup-orders')`, where the
    replacement waits) and «العودة إلى ملف الطلب / الموافقات»; a return → «فتح ملف الطلب» (the next step, collecting the
    return, lives there). `decide()` still resolves true as soon as the server saved. Reject / cancel close as before.
  - **After an employee submits** (`submitted(result)`, window `.as-success-dialog` 560px): «تم تسجيل طلب
    الاستبدال/الاسترجاع» + request and invoice numbers + «أُرسل إلى المدير لاعتماده» + «فتح ملف الطلب» / «تم».
    ⚠ A request created from a complaint opens its case (on the page when the form was there).
  - Tests: `after-sales-decide.cjs` 134 (success after approval in the case and from approvals, the orders button,
    the submitted screen); `after-sales-fees.cjs` and `after-sales.cjs` open the case from the success screen.
- **Why the fee applies = one required list (owner, Dec 6, 2026)**: shown only while a fee is charged (`syncFeeBasisBox`):
  a `<select name="feeBasisChoice">` (the app dropdown) of four usual cases (`FEE_BASIS`, ⚠ the Arabic text is stored in
  `workflow.feeBasis`) + «سبب آخر…» opening a text box; the hidden `feeBasis` field holds the value (`readFeeBasis` /
  `setFeeBasis` for an edit). A missing reason opens the fees and says so in place (`[data-as-fee-basis-err]`).
  ⚠ The server asks for it only when the request is SAVED (`assertFeeBasis` in create / edit) — `quote()` used to refuse
  without it, so «ملخص التسوية» vanished until a reason was picked.
- **«ملخص التسوية» in the request form = an invoice** (`summary()`): «البند | المبلغ», «يُخصم: / يُضاف:» lines (amounts
  as everywhere, «750 ج»; ⚠ no sign next to an Arabic amount — it reads either way; deductions red), the figure due once
  (first `.as-total` — tests read it), «حساب العميل» + «إجمالي المطلوب من العميل» only when a deposit was paid on the
  difference (or an undelivered original still owes); the original invoice's earlier payment is a footnote.
  ⚠ **The original invoice's remaining is never added to what the customer owes (owner, Dec 6, 2026)**: a request needs a
  delivered invoice, and its remaining was paid at the door — to the courier OR by hand — and only waits to be recorded.
  `originalInvoiceBalance` (shared/original-invoice-balance.util.ts) now returns `collectedAtDelivery` for a hand delivery
  too (`deliverySource MANUAL`, `deliveredAt`, `pickupStatus Delivered`); `customerRemaining` only for an undelivered
  invoice. Shown as a footnote in the form and the case statement. Tests: `original-invoice-balance.spec.ts` (7),
  `after-sales-decide.cjs` (190). A difference due shows «العربون على الفرق ·
  بعد الاعتماد»: a deposit goes on the replacement order, which exists once approved — the approval success screen then
  offers «إضافة عربون على الفرق» (opens the case and its own deposit button). Notes in the card are 11.5px, muted.
  Tests: `after-sales-decide.cjs` (186), 1 case in `after-sales.spec.ts` (quote without a reason, create refused).
- **After-sales page**: `showView` scrolls to the top when the view changes — on a phone the «الطلبات» back button was
  left under the fixed header after «تم».
- **One window at a time (owner, Dec 6, 2026 — windows were stacked)**: when the decision window opens, the window it
  was opened from (the case `<dialog>` or `#appr-win`) gets `.as-behind` (hidden, no clicks, no second backdrop) —
  `hideDecideHost` / `showDecideHost` / `releaseDecideHost` in after-sales.js. ×, «تراجع» and Escape bring it back; a
  decision taken from the approvals window closes it (only the list remains); in the case, «العودة إلى ملف الطلب»
  brings the case back. ⚠ Every exit path must call one of the three, or the window behind stays invisible.
  Test: section 9 of `after-sales-decide.cjs` (160; revert-checked).
- **The returned piece is identified at RECEIPT, not chosen at request (owner, Dec 6, 2026)**: when a line holds more
  identity pieces than the quantity returned (sold 2, one comes back), nobody can know which piece the customer sends.
  The quote no longer asks: the line gets `identifyAtReceipt: true` + `candidateUnits [{unitId, barcode, manualCode}]`
  (the line's assigned pieces not already in another case); one piece or every piece is still filled in automatically.
  The request form's code picker is optional («تحديد القطعة بالكود (اختياري)»). At receipt `scanBlockHtml(line)`
  asks for each piece's code (manual code / barcode / id, case and spaces ignored; a foreign code, a repeat or an extra
  piece is refused in place, «إلغاء المسح» undoes it); the form refuses to send until every piece is scanned (a line
  marked «مفقود» needs none). `POST …/receive {scanned:[{lineIndex, unitIds}]}` — the server re-checks each piece
  (assigned to the original sale, same product and line, not in a pack, not in another open case) and requires
  qty − lost scans, then writes `line.unitIds` + `w.selectedUnits`. Tests: 2 cases in `after-sales.spec.ts` (50;
  revert-checked), section 8 of `after-sales-decide.cjs` (146; revert-checked: dropping the required scan fails 1).
- Tests: `test/browser/after-sales-decide.cjs` (74, ar 1440 / en dark 390), 1 case in
  `test/integration/after-sales.spec.ts` (47; revert-checked: the old form body recomputes stock and fails it).
  `after-sales-performance.cjs` updated (its fake server now answers writes `described`, as the controller does — it
  failed «no redundant GET» on the committed code). ⚠ `after-sales.cjs` «case centered ar/1440» and
  `after-sales-labels.cjs` fail on the committed code too. **Not tried on live.**

## A Receipt Already Used — Two Safe Ways Forward (Dec 5, 2026)

«هذا الإيصال مستخدم بالفعل» used to be a dead end: a submitted receipt's image / transfer lock
(`depositreceiptidentities`) was **never released**, not even when the receipt was withdrawn, so a receipt
uploaded on the wrong order blocked the right order for good.
- **Path 1 — undo the mistake**: withdrawing a PENDING receipt (`withdraw`, Shopify orders) now deletes its locks
  (it never moved money), and the upload check ignores withdrawn receipts (`assertUploadNotCommitted`:
  `$nin ['مسودة','مسحوب']`). The right order then uploads it the normal way. Rejected / refunded receipts keep
  their lock on purpose (a rejected receipt may be fake).
- **Path 2 — «إرسال للمراجعة رغم التطابق»** (Shopify order receipts only, not manual / sale deposits): under the
  duplicate alert, «الإيصال صحيح؟ أرسله إلى المدير للمراجعة» → reason (سُجّل بالخطأ على طلب آخر · تحويل واحد يغطي
  أكثر من طلب للعميل نفسه (+ إجمالي مبلغ التحويل, prefilled from the reading) · سبب آخر (note required)) →
  `submit` with `duplicateReviewReason/Note/TransferTotal` (DTO). The server uses it ONLY when `reserveTransfer`
  refuses with `DEPOSIT_RECEIPT_DUPLICATE` / `_VERIFY_REQUIRED`; otherwise the receipt is ordinary. Stored as
  `receipt.duplicateReview {reason, note, transferTotal, matchReason, matches, by, byId, at}`, `needsReview:true`,
  **no lock taken**. A same-image upload refused at upload is re-sent with multipart `duplicateReview=1`
  (skips `assertUploadNotCommitted` only — a draft moves no money).
- **Approval** (`assertDuplicateReviewApprovable`, instead of `reserveTransfer`) counts every other PENDING or
  APPROVED use of the image / reference (`liveUsesOf`: orders, non-cancelled sales' receipts + requests, manual
  receipts; pending counted so two reviews approved together still see each other): wrong-order / other →
  refused while any exists (400 `DEPOSIT_DUPLICATE_STILL_LIVE`: «اسحبه أو ارفضه هناك أولًا»);
  shared transfer → all uses + this ≤ `transferTotal` (`DEPOSIT_TRANSFER_OVERUSED`). A refusal reverts the
  receipt to «معلق»; the vault is untouched.
- Frontend: `_spDupReviewOffer` (inside `_spReceiptImageAlert`), `_spDupReviewApply`, banner
  `_spDupReviewBannerHtml` (+ «إلغاء مسار المراجعة»), manager notice in `_spReceiptNoticeHtml`; choosing another
  image drops the review. CSS `.spdep-dupr-*` in deposit-entry-compact.css. Copied to the sale snapshot.
- Tests: `test/integration/deposit-duplicate-review.service.spec.ts` (6, scratch Mongo; revert-checked: dropping
  the approval check fails 3, keeping the lock on withdraw fails 1). Browser over the shipped functions: 33 checks
  (ar, en dark, ar dark). **Not clicked through in the full app / not tried on live.**

## Deposit Decision Button — the Abandoned-Carts «تطبيق» Feel (Dec 4, 2026)

`#spdep-decide` (the confirm button of `_spReceiptAction`: approve / reject / refund / withdraw) works in place, as the
owner asked: spinner + «جارٍ الاعتماد…» (cancel locked) → the SAME button shows a drawn check «تم الاعتماد» + one ring
(`_spDecideDone`, 0.7 s) → the window closes → the receipt's review card fades out (`_spDecideCardLeave`, cards carry
`data-spdep-card`, only when on screen) → the usual apply/refresh. A failure brings the button back as it was. Words:
`_spDecideWords`. Reduced motion: no ring/fade. ⚠ `loading-system.js` hides the text of ANY `aria-busy` button and adds
its own loader — `#spdep-decide` is in its `excluded` list (revert-checked). Test: `test/browser/deposit-decide-motion.cjs` (33).
- **Shared since Dec 5, 2026** — «قبول / رفض التعديل» (Shopify edit request, `decideShopifyEdit`) has the same effect.
  One implementation before the «Shopify Orders» marker: `souliaDecideBusy(btn, word, partner)` → restore(),
  `souliaDecideDone(btn, word)`, CSS class `.soulia-decide` (was `#spdep-decide`; `_spDecideDone` is now an alias).
  ⚠ `showConfirm(q, {onConfirm, busyLabel, doneLabel})`: the confirm button runs `onConfirm()` IN PLACE and the
  promise resolves true only after it succeeded; a throw restores the button, keeps the window open and toasts the
  message; Escape / backdrop / cancel are ignored while it runs (`_running`); `_open()` resets the button for the next
  dialog. Without `onConfirm` it behaves exactly as before. The decided request's approvals row fades out
  (`.appr-card.is-leaving`). Dark mode: `--primary` is grey there, so `.sm-btn-confirm.soulia-decide` and the edit
  decision's confirm are `--accent` green like the deposit button. loading-system.js also excludes `.soulia-decide,
  #soulia-modal-confirm`. Test: `test/browser/edit-decide-motion.cjs` (37, ar/en dark; revert-checked).
- **«تحضير وشحن» too (Dec 5, 2026)** — `#shopify-approve-btn` in the Shopify confirm dialog (`_confirmApproveShopify`):
  one busy state from the first check to the server's answer («جارٍ التحضير والشحن…», cancel locked,
  `modal._running` so `_spdHide` / the backdrop cannot close it, and the live receipt refresh does not touch the
  button's `disabled`) → check «تم الإرسال للتحضير والشحن» → the window closes → prep choice + reload as before. Every
  refused check / failed request = `restore()` (button as it was). The ⏳ keys `spVerifying` / `spSending` were removed
  (no caller). Test: `test/browser/prepare-ship-decide-motion.cjs` (30, ar/en dark; revert-checked).

## «السلات المتروكة» — Shopify Abandoned Checkouts in the Order Flow (Dec 4, 2026)

A customer who typed their details at Shopify checkout and did not pay. Backend `backend/src/shopify/abandoned/`
(rules `abandoned-checkout.util.ts`, `abandoned-checkouts.service.ts`, routes `/shopify/abandoned-checkouts/*`, raw
collections `shopifyabandonedcheckouts` + `shopifyabandonedconfig`, in the backup lists); frontend
`shopify-abandoned.js/.css` (`window.SouliaAbandoned`, classes `abn-*`), tab `#shopify-orders/abandoned`.
- **Arrival**: a read of Shopify `GET /checkouts.json?updated_at_min=` every 30 s (cursor with 2-min overlap; works
  with no Shopify setup) + webhooks `checkouts/create|update` when registered (faster). Both → `ingest`. Listed only
  once the customer typed a phone or email (`isFollowable`); a paid one (`completed_at`) is never listed. ⚠ The first
  writer to set `listedAt` assigns (`EmployeeShiftService.resolveAssignee`, same as orders) and notifies — webhook and
  read never notify twice. ⚠ The FIRST read imports the last 48 h quietly (no notices). **One full read** (config
  `backfilledAt`, `backfill()`) then imports every checkout Shopify still lists, page by page (`since_id`, 250 each), so
  the page shows Shopify's whole count (local: 169 read → 163 open). A checkout untouched > 48 h comes in
  `backfilled:true`, listedAt = its Shopify date (keeps the 7-day rate true), with NO assignee and NO follow-up
  (`ensureFollowUps` skips it) — weeks of carts must not land on one employee as follow-ups with reminders. The first
  person to set a status takes it (`setStatus`, atomic on an empty `assignedTo`); an admin assignment opens its follow-up.
  Then `reconcileRecovered(0)` links any of them already ordered through the same checkout.
  **The system is the reference (owner, Dec 4, 2026)**: EVERY checkout Shopify sends is stored with its whole payload
  (`raw`, + `lastSeenAt`) — also one with no phone/email yet and one paid before we saw it (`recovered`) — and nothing
  in the module ever deletes one, so carts Shopify purges stay here. Only `listedAt` ones are shown or counted (`LISTED`
  in counts / list / summary); a closed one keeps its display fields, Shopify's later payload goes to `raw`. The full read
  is versioned (`BACKFILL_VERSION` 2 — raise it to re-read). Local: 171 stored = 165 listed + 6 paid. A refused read (401/403) is
  stored as `lastError:'permission'` and retried every 10 min; the tab says to add `read_orders`.
- **Short number (owner, Dec 4, 2026)**: every stored checkout gets `cartNo` from an atomic counter
  (`shopifyabandonedconfig` `_id:'cart-seq'`), shown as **C153** (`cartRef` in the util ⇄ `refOf` in the page; Shopify's
  14-digit number in the tooltip, still searchable; «C153» / «153» finds it). **Page search by Shopify's long number
  (owner, Dec 4, 2026)**: «#47397253251373» (the «#» is not stored — it found nothing before), «# 4739…», Arabic digits,
  or any 3+ digit part of it («373», «#373», «251373») → `numberQuery` (service) matches `name` / `shopifyCheckoutId`
  by digits, beside the short C number and the phone. Test: 1 case in `abandoned-checkouts.service.spec.ts` (revert-checked). The follow-up's `orderRef` = C153, ticket
  `FU-<day>-C153`, mention `txRef` too. Phones are stored as 01XXXXXXXXX (`localPhone`; a foreign number is kept as
  typed). `numberCarts()` (start-up, background, idempotent) numbers old checkouts oldest first and rewrites their
  follow-ups' ref / ticket (day kept) / phone. A gap in the numbers is possible (two simultaneous first writes).
  **Global search** (Dec 4, 2026): «C174» / «#C174» / «C#174» (`cartNumberOf`, the C is required) → that listed cart
  ALONE (type `abandoned_cart`, `searchAbandonedCartByNo`; orders whose ref merely contains 174 are left out); not found →
  the normal search. Needs `shopify-abandoned` (or -convert / admin). Click → `SouliaAbandoned.open(id)` (goes to the tab,
  opens the cart window). Tests: 3 cases in `search-relevance.spec.ts`.
  Follow-ups table «الطلب / العميل» (all follow-ups): «#C172» on top (`<bdi dir="ltr">`, so «#» stays before the number in
  ar and en), the customer's name under it on one line, no phone (WhatsApp has its own column); ticket column 150px,
  order column 170px (`.fu-oc*` beside the `#fu-table` widths).
- **Notice text (owner, Dec 4, 2026)**: wire = «سلة متروكة جديدة: <customer>» + «الإجمالي: N EGP» (no phone, no
  employee). Shown through `_abnSysNotice(m)` (index.html, beside `_secSysNotice`; parses older rows with «لك / لدى X» and
  «الهاتف» too) as «سلة متروكة جديدة» / «New abandoned cart» + «العميل: X · القيمة: N EGP» with a cart icon
  (`_STZ_ICONS.cart`) — never «نظام السلات المتروكة»: the mention card, the notification list (`eventType:'abandoned'`
  in notification-feed.js) and the toast.
- **Notice**: mention «نظام السلات المتروكة», `txId: 'abandoned:<id>'` → `SouliaAbandoned.open(id)`, to the assignee +
  admins. ⚠ First line never contains «مُسند» (would fire the new-order cha-ching). Badge on the tab: open count
  (admin) / assigned to me (staff), live via socket `shopify:abandoned-changed`.
- **Follow-up = the follow-ups module, reason «متابعة سلة متروكة»** (owner, Dec 4, 2026 — replaced the first
  version's own outcome list): every listed checkout gets ONE follow-up (`FollowUpsService.openForAbandonedCheckout`,
  unique `abandonedCheckoutId`, `orderRef` `C<name>`, ticket FU-…, assigned like the checkout, opening line + any older
  outcomes as trail). Same trail, call attempts n/3, deferral, 12h/24h reminders and follow-ups page. Its OWN statuses,
  worded for an abandoned cart: `shared/abandoned-followup.constants.ts` `ABANDONED_FU_STATUSES` (⚠ `ar` is stored;
  mirrored in index.html `ABANDONED_FU_STATUSES` → FU_STATUS_STYLES / _FU_STATUS_EN / FU_SETTLED_STATUSES /
  _FU_DONE_STATUSES / `fuStatusOptionsFor`): new · no-answer · call-later · link-sent · hesitant · will-complete ·
  settled not-interested / wrong-number / duplicate · system converted / recovered. Settled ones are in `DONE_STATUSES`.
  **One endpoint for every status**: `POST /shopify/abandoned-checkouts/:id/status {status: code | Arabic, note?}`
  (writes the trail line; a settled status closes the checkout, an open one reopens it; system statuses → 400; a
  checkout that became an order → 409). `GET …/statuses` lists all 11. ⚠ The follow-up schema hooks
  (`post findOneAndUpdate/save` → `mirrorAbandonedFollowUp`) copy EVERY follow-up change onto the checkout
  (`followUp` summary, owner, open ↔ closed) — the trail window and the follow-ups page need no extra code. The cron
  opens missing follow-ups every 30 s even when the Shopify read is skipped. Managed roles: `shopify-abandoned` now
  reads/writes `/followups` (`managed-role-access.ts`). When it becomes an order → `closeAbandoned` (converted /
  recovered + the order ref in the trail).
- **Orders-tab concept (owner, Dec 4, 2026, round 3)**: the search is the orders tab's combined field
  (`.abn-field`: views as a «All ▾» dropdown `#abn-vsel`/`#abn-vpop` — the underline tabs are gone — | search | export
  icon); day separator rows `tr.abn-day` (the orders tab's `_spDayLabel` + full date, colspan 9); a checkbox per row +
  select-all (this page, indeterminate) → selection bar `#abn-bulk` (count, total, «إسناد», «تصدير», ✕); the owner photo
  is a button → the assign window (the orders tab's `sp-asg-*` markup, open-cart count per employee =
  `assignmentCounts` from the list; bulk = one `POST …/:id/reassign` each, failures stay selected); pager = the orders
  tab's `sp-pagination` worded for checkouts (rules shared via `:is(#shopify-pagination,#abn-pager)` in
  shopify-responsive.css; `limit` 15/30/50/100). **Excel export**: `GET …/export?ids=|view&q` (≤5000, no `raw`) →
  `XLSX.writeFile`, which the app gates — without «data-export» a manager code first (OTP). Columns fit 1280 with no
  sideways scroll («آخر تحديث» hides ≤1366px). Cells = the orders table's (owner, round 4): «#C172 · 1:43 م · حديث»
  on ONE line (`.abn-refline`; time via `_spOrderTimeLabel(…, true)`; «حديث / Recent» < 24 h in BLUE `.abn-recent` —
  the orders badge is lime), the customer name only (no phone; the same-day note stays under it when present), items =
  the orders «N صنف ⌄» button (`mov-items-btn`) opening a `mov-items-popover` list (`#abn-ipop`: photo, name, variant,
  SKU, qty, line total; Escape / outside click / scroll close it; a repaint keeps it). Formal wording (owner): views
  «قيد المتابعة · المُسندة إليّ · المُستعادة · المُغلقة · جميع السلات»; KPIs «السلات قيد المتابعة», «قيمة السلات قيد
  المتابعة» (جنيه قابلة للاستعادة), «المُستعادة خلال 7 أيام», «نسبة الاستعادة خلال 7 أيام» — never «مفتوحة».
  **KPI strip = the orders tab's report strip** (owner, Dec 4, 2026): head «<b>اليوم</b> · date» + a calendar button
  opening `SouliaDateRange` (اليوم · أمس · آخر 3 أيام · آخر 7 أيام · آخر 30 يومًا · custom; remembered per user,
  `soulia_abn_period`); four flat tiles — السلات المتروكة · قيد المتابعة · المُستعادة (each «بقيمة X جنيه») · نسبة
  الاستعادة — for the checkouts the customer LEFT in the period (`summary({from,to})` ← list `kpiFrom/kpiTo`,
  `shopifyCreatedAt` compared with `$toDate` because it carries an offset). Looks come from metrics-strip.css, whose
  `#sp-kpi` rules now read `:is(#sp-kpi,#abn-kpis)` (4 columns here); order-density.css sizes both (≥84px, 28/26px).
  **The cards ARE the orders tab's cards (owner, Dec 4, 2026, later)**: `<button>` tiles with the same icon / meter /
  colour classes (listed = is-received ink, in follow-up = is-followup, recovered = is-confirmed green, rate = is-rate +
  meter) — the pink was taken off the figures and the strip's buttons (it stays on the rest of the page). A card
  filters the list like the orders cards (`S.kpi`, view → «all», click again to clear; choosing a view clears it): list /
  export send `kpi=listed|open|recovered` (rate → recovered) + the period → `filterFor` replaces the view's state with
  `KPI_STATES` and the same `$toDate` window as `summary()` (⚠ keep in step, so a card's number = its rows).
  **Page header ⋯ menu follows the tab**: every option carries `data-sp-tabs` (index.html); `_spSyncTabMenu`
  (shopify-kpis.js, from `_spSyncTabReport` on every tab switch) hides the others with `.sp-tab-off` (never `hidden`,
  which permissions use) and the whole ⋯ when a tab has none. Orders: deposit analysis · sync old · import old · Excel
  · summary · report. Abandoned: «تصدير السلات (Excel)» (`SouliaAbandoned.exportView`) · summary · its report. Deposits /
  deposit log: deposit analysis. «إخفاء / عرض الملخص» acts on the current tab's cards — abandoned keeps its own choice
  (`soulia_abn_kpi_hidden`, per user, hidden by default on phones like the orders strip; `kpiHidden` / `toggleKpis`);
  `_spkSyncToggle` ignores the orders strip's repaints while the abandoned tab is open.
  Tests: `test/browser/shopify-abandoned-kpis.cjs` (60, ar/en dark/390), 1 case in `abandoned-checkouts.service.spec.ts`
  (revert-checked). ⚠ `shopify-kpis.cjs` fails «today: 9 received» on the committed files too (pre-existing).
  **Customer profile from a cart (owner, Dec 4, 2026)**: a customer who only left a cart has a profile. `ClientsService`
  reads listed carts (`shopifyabandonedcheckouts`, optional connection) into `buildClientProfiles(…, carts)`: a cart joins
  its customer by Shopify customer id → the phone/email's single Shopify owner → an existing p:/e: profile, else
  starts its own. Carts are listed (`profile.abandoned`, `stats.abandoned/abandonedOpen`), NEVER counted as orders;
  `lastOrder` stays '' without orders («لم يطلب بعد»). `GET /clients/order-profile?source=abandoned&id=<cart>`; the
  cart window's name = `SouliaClients.customerLink({_id, client}, 'abandoned')` (key `order:abandoned:<id>`). The
  profile's «السلات المتروكة» is a TAB beside «الفواتير والطلبات» in one card (`profileTab`; a carts-only customer opens on it);
  a cart number opens the cart window via `SouliaAbandoned.open`.
  Test: 1 case in `clients-profile-api.spec.ts`.
  **Table status colours (owner, Dec 4, 2026)**: only carts still needing someone stand out — «لم يُتواصل مع
  العميل بعد» and a callback whose time has come («حان موعد التواصل») are pink; every status where a decision was
  taken (in progress, promised, recovered, closed) is grey; a callback still ahead («تواصل: …») is amber.
  CSS only, table scope. View «مؤجّلة التواصل» (`later`): open carts whose follow-up status is «طلب التواصل في وقت
  لاحق», soonest callback first (`followUp.deferredUntil`), counted in `counts().later`.
  **Cart window status picker (owner, Dec 4, 2026)**: statuses in order of use (`STATUS_ORDER` / `byImportance`,
  display only — also the bulk window): no answer · link sent · call later · promised · hesitant · not contacted;
  then not interested · wrong number · duplicate · expired. The list is exactly as wide as its field and
  `placeDd()` opens it down or up within the scrolling panel (it was clipped). Picking a NEW status shows a second
  line: note + «تطبيق» (pink; red «تطبيق وإغلاق المتابعة» for a closing status) + «تراجع» — the word «حفظ» is gone.
  «تحويل السلة إلى طلب» is a quiet outline button, filled pink only when the status is «وعد بإكمال الطلب», and not
  drawn for a closed cart.
  **Same picker on the follow-ups page (owner, Dec 4, 2026: «نفس التحكم من مكانين، ونفس النتيجة»)**: the status chip
  of a cart follow-up (`fuOpenStatusMenu` → `SouliaAbandoned.openFollowUpStatus(btn, f, onSaved)`) opens `#abn-fu-menu`
  — the SAME list (`statusListHtml`), note line (`applyRowHtml`) and «تأجيل التواصل» window, saved by the SAME
  `POST …/:checkoutId/status` (never PATCH /followups); the reply's `followUpDoc` → `_fuApplyServerFollowUp`. Without
  `shopify-abandoned` the page keeps its old list. List CSS is `:is(#sp-peek,#abn-fu-menu)`. ⚠ A resize (phone
  keyboard) repositions it, never closes it.
  **Smooth (owner: «بدون حدّية»)**: open / pick / «تراجع» repaint ONLY the picker (`repaintPick`, which re-syncs
  the window's `_abnHtml` cache) — never the whole window. One-shot classes is-enter / is-leave / is-swap /
  is-updated (removed on animationend): the list fades + slides (180 ms in, 120 ms out, up-variant when it opens
  upward), the note line grows / folds its height, the field's label slides in, «تطبيق» becomes a spinner in place,
  then the line folds, the window shows the saved state and the status chips glow pink once. Off under reduce-motion.
  **Views list (owner, Dec 4, 2026)**: every view shows its real count (no «99+»; 0 quiet) and an icon
  (`VIEW_ICON`); the chosen view is pink. `counts()` now also returns `done` / `closed` / `all` (⚠ same filters
  as `list()`).
  **Selection (owner, Dec 4, 2026)**: pink (checkboxes, row tint, bar — was the app green). Shift+click (or
  Shift+Space) on a checkbox applies its new state to every row between it and the last clicked, on this page
  (`toggleSel`, `selAnchor`; the shift key is read from mousedown/keydown — `change` carries none). Bar
  «تغيير الحالة» → `openBulkStatus`: one status (call-later left out — it needs a time per customer) + optional
  note, the SAME `POST …/:id/status` once per checkout; checkouts that became orders are skipped, failures stay
  selected.
  **Its own report (owner, Dec 4, 2026)**: the orders report rebuilt for the carts, in the page's pink —
  `SouliaAbandoned.openReport()` (strip «تقرير» + the page header's ⋯ «تقرير السلات المتروكة»): a 1080px image
  (carts + value, recovered + value, in follow-up + value, closed not recovered, recovery rate meter, author
  stamp), «تحميل الصورة» / «مشاركة» / «نسخ النص». ⚠ Pink is the ONE colour (owner): top band, SOULIA, the
  carts tile, the rate meter's fill; every other tile and text is neutral grey (no green/blue tints). Figures = `summary.period` (never recounted); closed value =
  value − open − recovered. Share rule = the orders report's `_spRepCanShare`. The header button calls
  `_spOpenTabReport()` (shopify-kpis.js), which picks the report by `_spSubnavTab`; `_spSyncTabReport()`
  (called from `switchShopifySubnav`) swaps its label key (`spAbnReport` / `spCompactReport`). Other tabs keep
  the orders report.
  **Table look (owner, Dec 4, 2026)**: column lines = the orders table's (1px `--spw-rule` at the start of every cell
  but the first, light #ECEFF1 / dark #383838). Status = a dot + plain text, FOUR tones only (`statusTone` →
  `data-tone`): new = pink · in progress = amber · going well / became an order = green · closed = grey (muted text) —
  used by the table, the window and the status list. A «طلب التواصل في وقت لاحق» row's status reads «تواصل: <time>»
  («حان موعد التواصل» once due). Widths still fit 1280/1440 without sideways scroll (status ≤140px, customer ≤180px,
  the time beside the number hidden ≤1366px). **Round 9 (owner)**: nothing is cut — the customer name has no width
  cap and the «مُستعادة» badge in the table is ✓ + #ref (word in its tooltip); the status shows its whole words in a
  framed rectangle (1px border + 9% fill of its tone; closed = border only). «آخر تحديث» = a light pink pill
  (`.abn-ago`). Header «# السلة» / «Cart #», window title «#C171». The cart number in the table is a link
  (`button.abn-ref-link`, `data-abn-open-cart`; pink + underline on hover, Enter works) that opens the cart window. ONE pink dashed line closes TODAY's carts — on the
  day separator right after them (`tr.abn-day.is-after-today`; `dayParts().today`). Still fits 1280/1440.
  ⚠ **Opening the Shopify page on another tab** (reload / link on «السلات المتروكة», the follow-up board…) never
  loaded the orders — page entry loads them for the orders tab only — so coming back to «الطلبات» showed an empty
  table. `switchShopifySubnav('orders')` now calls `loadShopifyOrders({ navigation: true })` when no server page is
  loaded or in flight (`_spServerResponse` / `_spServerRequest`).
  **Round 7 (owner)**: the status dropdown is our OWN list (`.abn-dd`, `data-abn-dd-pick`) — ⚠ never a <select>: the
  app's select enhancer turned it into a flat list and lost the groups. The closing statuses sit under a lock header
  «تُغلق المتابعة…», each with a red edge and «تُغلق»; picking one turns the button into a red «حفظ وإغلاق المتابعة».
  **«طلب التواصل في وقت لاحق» opens the orders' «تأجيل التواصل» window** (shopify-confirm-deferral.js `openCustom` —
  same markup via `formHtml`, same reasons, quick times, calendar, 14-day limit) → `POST …/status {status:'call-later',
  deferUntil, deferReason, note}` → `FollowUpsService.setAbandonedStatus` sets `deferredUntil` (reason
  `abandoned_call_later`, labelled in notifications.service), the trail line «… — موعد المتابعة: ISO», a «scheduled»
  notice, and the deferred-reminder cron reminds the owner at that time; any other status clears it. call-later
  without `deferUntil` → 400. The window shows «موعد التواصل: …» + «تعديل الموعد»; the table row a clock + time.
  **Round 6 (owner, Dec 4, 2026)**: the window's status is ONE dropdown (two groups: keeps the
  cart in follow-up / closes it; note + «حفظ» appear once a different status is picked); «تحويل السلة إلى طلب» is a
  normal 36px button at the footer's end. New settled status **«انتهت مدة المتابعة»** (`expired`, for very old carts)
  — the closing statuses are not-interested · wrong-number · duplicate · expired (+ the two system ones). The tab
  number = `counts.active` for admins (carts in follow-up that are new or taken — old imported ones nobody picked up
  are left out), `mine` for staff. **The page's colour is pink** (`--abn-pink` #EC4899 for the 28px figures, #DB2777 /
  #BE185D where small text sits on pink — white on #EC4899 is only 3.5:1): ~~KPI figures~~ (no longer — the cards
  take the orders tab's colours, owner, Dec 4, 2026), «حديث»,
  the tab number. Red = error/cancel; a cart is an opportunity. ⚠ A stray `@media (max-width:600px){` left unclosed
  at the end of shopify-abandoned.css put every later rule on phones only — keep the braces balanced.
  Every row is ONE line (cells `nowrap`, padding 6px → rows ≈ 40–46px); «ordered today» is a small pink mark
  «✓ مُستعادة | #3354» («Recovered» in English) beside the name (`.abn-custline` + `.abn-sameday`, the full sentence in its tooltip) — no info/warning icon. Sizes = design-system.css:
  number 14/600, time 12, name 14/400, button 13/500, total 14/600. ⚠ Never name a local `load` in shopify-abandoned.js — it shadows the
  list reload. Browser check over a scratch copy: 27 (views, separators, pager, selection, OTP gate, bulk + single
  assign incl. follow-ups, export content, ar/en dark/390).
- **Page** (Dec 4, 2026, owner's layout): no title block (spacing like the other Shopify tabs); KPIs drawn with the
  orders tab's own `spk-tile`s (open · open value · recovered in 7 days · recovery rate — `summary()`); one bar with
  underline view tabs + search; a Shopify-style table (checkout · customer · items · total · follow-up status · last
  update · contact icons quiet until hover · owner LAST, photo only with the name in `title`), cards on phones. The tab
  count is red (⚠ the active-tab rule in shopify-tabs.css turns counts white — the selector carries 3 ids). «Ordered
  today #ref» is a calm muted note with a small info icon, never a warning (owner). The window is the Shopify order
  window's own frame (`#sp-peek`, `sp-pk-*`, `data-order="abn:<id>"`, `_spPeekId = null`): customer | address (no
  contact-button row — owner), items, «قيمة السلة», recovery link, follow-up section with every status as a chip + note,
  «إضافة ملاحظة أو مكالمة» → `openFuCommentPopup`, footer «تحويل السلة إلى طلب». ⚠ Background repaints wait while the
  pointer is down (a rebuild under the pointer loses the click) and skip when nothing changed. ⚠ Uses `--abn-brand`
  green: the app's `--primary` is grey in dark mode.
- **Recovered**: `ShopifyService.handleOrder` → `onOrderCreated` links an order by `checkout_id` / `checkout_token`
  (or our own draft's order id) → `state:'recovered'` + `orderRef`; a 5-min sweep catches missed links.
- **Same-day warning** (owner: show, don't hide): an order from the same phone (last 10 digits) on the same Cairo day →
  «له طلب اليوم #ref» on the row and the window (the recovery order itself excluded).
- **«تحويل لطلب»** (perm `shopify-abandoned-convert`, owner's choice: in Shopify itself): `draftOrderPayload` (variant
  lines, missing variant = custom line at the checkout price, checkout discount as one fixed amount, shipping as a
  custom line) → `POST /draft_orders.json` → `PUT …/complete.json?payment_pending=true` (COD) → the order arrives by the
  usual `orders/create` webhook and joins confirmation/deposit/shipping. ⚠ One order per checkout: atomic
  `converting` claim (stale after 5 min) + the stored `draftOrderId` is reused. ⚠ If Shopify's draft total differs
  from the checkout (> 1 EGP) nothing is completed: 409 `ABANDONED_TOTAL_CHANGED {draftTotal, expected}`, the page
  asks, `acceptTotal` completes the SAME draft. Refused when the customer already paid (order with the token). A 403 →
  «write_draft_orders» message, state put back. ⚠ Needs the Shopify app scope `write_draft_orders` **AND the store's
  approval of it**: adding the scope to a new app version is not enough — until the merchant approves the updated
  permissions (or reinstalls the app) a fresh token still lacks it and Shopify answers «requires merchant approval for
  …draft_orders scope»; the message then says so. Checked Dec 4, 2026 (read-only `GET /admin/oauth/access_scopes.json`):
  the live token had read/write_orders, order_edits, fulfillments — no draft-order scope yet.
- **Perms**: `shopify-abandoned` (view + follow up, implies `shopify-orders`), `shopify-abandoned-convert` (implies
  `shopify-abandoned`), reassign = `shopify-reassign`. Not granted by migration — admins see it; give roles the keys.
- ⚠ The detail window is a fixed overlay at z 1250, NOT a `<dialog>` (a dialog's top layer would hide showConfirm).
- Tests: `test/unit/abandoned-checkout.spec.ts` (6), `test/integration/abandoned-checkouts.service.spec.ts` (9, scratch
  Mongo 27018; revert-checked: dropping the `listedAt` claim or the `converting` claim fails 2). Compiled API on a
  scratch DB: routes, 403s, 503 when Shopify is not set; browser over the real stack: 24 checks (ar/en, dark, 390).
  **Not deployed; not tried against the live Shopify store (checkout list, draft orders).**

## Customers Page — Segments Instead of One List (Dec 4, 2026)

The customers page opens on rule-based segments (owner-approved design). Rules in `backend/src/clients/client-segments.util.ts`
(⚠ the page states each rule in words — clients-profile.js `segRule`/`SEG_NAME`, keep in step); nothing stored, no hidden score.
- **Value**: top-value = top 20% by DELIVERED spend · high-aov = average delivered order ≥ 1.5 × store average.
  **Frequency**: frequent = 3+ delivered · new = first order ≤ 30 days · lapsed = 2+ orders, none in 90 days.
  **Opportunities**: cart-open = a cart still in follow-up · cart-only = carts, never ordered.
  **Care**: returns (return or exchange) · failed (a delivery failed) · caution (assessment confirmFirst / depositRecommended / documentedFake).
  **Location**: governorate of the latest address — `normalizeCity`, plus Shopify province CODES on stored carts (C, GZ, DK, SHR, KB…).
- ⚠ **No «amount due» segment** (approved in the plan, dropped after measuring): 612 of 613 delivered orders with a remaining
  amount were Bosta COD — the customer paid the courier; the remainder waits for the carrier settlement.
- `GET /clients?segment=&gov=` (`gov=none` = no address) returns the page + every segment's count/value (within the chosen
  governorate), governorate counts (within the chosen segment), `customers`, `rules`; rows carry `segments`, `badge`, `gov`.
  A segment's list is sorted for it (most valuable / newest / latest cart…). Privacy unchanged (page 2+ needs `clients-browse`).
- Toolbar = ONE field like the Shopify orders / carts tabs (`#clients-field`, owner): segment ▾ | governorate ▾ | search |
  sort (admins) · grid/list · ⋯ (Excel / full copy / CSV); the chosen rule + «مسح الفلتر» on a line under it (`#clients-rule`).
  Sort/view values live in hidden inputs `#clients-order-filter` / `#clients-view-mode` (the list reads them). The grey
  filter card and its selects are gone.
- List view is the DEFAULT (owner; `#clients-view-mode` value="list"); the grid is the toolbar toggle. List = ONE LINE per customer (~46px): name + segment badge | phone | orders («سلة فقط / بدون فاتورة» tag) |
  assessment | delivery success | «إجمالي ما أنفقه» = `spent` (delivered orders' total, sent per row). «المتبقي» left the list
  (a carrier-settlement figure, not customer debt); sort «الأعلى متبقي» → «الأعلى إنفاقًا».
- Menus: `#clients-segments` = TWO MENUS (owner: menus, faster, formal): «الشريحة» (grouped, an icon per group,
  «كل العملاء» first, ✓ on the chosen) and «المحافظة» (a search box first — Arabic or English name, Enter picks the first hit,
  «لا توجد محافظة بهذا الاسم»), the chosen rule beside them + «مسح». ↑/↓/Enter/Escape, outside click closes. A badge per
  customer (care first). ⚠ **Counts and values are admins only** — `list(…, withKpi)` sends staff the segment names and
  `govs:[{gov}]` without counts/values (test: staff vs admin in `clients-profile-api.spec.ts`). The «متبقي / بدون فاتورة»
  select was removed.
- Local copy: 1,477 customers in ~0.4 s. Tests: `test/unit/client-segments.spec.ts` (6), 2 cases in `clients-profile-api.spec.ts`;
  `test/browser/clients-profile.cjs` adapted (search instead of the removed filter) and passing.

## «لوحة متابعة Shopify» Has Its Own Permission — `shopify-followup-board` (Dec 2, 2026)

The `#shopify-orders/follow-up` tab opened for anyone holding `complaints`. Now it needs
`shopify-followup-board` (Roles page ← الطلبات, «لوحة متابعة Shopify»; implies `shopify-orders`;
allowed for viewers). Frontend: `canSeeShopifyFollowupBoard()` (beside `hasPerm`) gates the tab,
`switchShopifySubnav` and the deep link. ⚠ Adding a follow-up from the board still needs `complaints`.
Managed roles: `GET /followups` = complaints OR the board key; writes stay `complaints`.
One-time migration `migratePermsDec02`: roles/accounts holding complaints + shopify-orders get it;
default roles sales + customer-service carry it. Test: 1 case in `access-roles.spec.ts`.

## Deposit Receipt OCR — the Arabic InstaPay Screen (Dec 1, 2026)

A 200 EGP InstaPay receipt (Arabic UI, new design: «تمت العملية بنجاح», no «Powered by IPN» footer) came back
with no amount. Reproduced with `test/manual/receipt-ocr.cjs`; three rules each dropped the figure:
- The precise InstaPay reader (`parseInstapayLayout`) had read «200» at 96% from the orange-EGP band, then
  refused the receipt because its gate wanted English branding («Transaction Successful» / «Powered by»).
  Now a figure with EGP in the amount band («200EGp») + an `@instapay` address is the same confirmation.
- The Arabic pass reads «200 EGP» as «م2006» (the documented glued-«م» garble, refused on purpose); the
  English pass reads it as «200 ce» — «ce» joined the accepted orange-EGP misreadings (`CURRENCY_BEFORE`).
- The recipient card is headed «إلى انستاباي»; OCR drops the «إلى» (an icon sits before it), so the vault
  rule never saw «إلى انستاباي» on one line. A standalone «انستاباي» line AFTER the sender's address now
  means Instapay (`detectVault`; the sender card shows the bank, never the rail).
Result on the real screenshot: 200 / Instapay / confident, 1.5 s. Tests: fixture 20 in
`deposit-receipts-ocr.json` (+2 synthetic cases in the parser spec, +1 in `receipt-instapay.spec.ts`).

## Bosta Fees: «المتوقعة» Until the Wallet Deducts Them (Dec 1, 2026)

`BostaPricing.feesSource` = `'wallet'` (parsed from `wallet.cashCycle` — what Bosta actually deducted) or `'log'`
(the shipment log's closing price, which can still change). Stored on the settlement as `fees.source`. The review
row, the statement's «مقارنة بالتعريفة» section and the approve dialog read «رسوم بوسطة المتوقعة» + a note («لم تخصم
بوسطة الرسوم من المحفظة بعد») while the source is `log`, and «ما أخذته بوسطة» once it is `wallet` (`_csFeesTaken`;
rows written before the field: settled → took, else expected). Display only — the settlement maths is unchanged.
Tests: 2 cases in `bosta-pricing.spec.ts` (24).

## Follow-up Deposit Wording Follows the Deposit (Nov 29, 2026)

#3307: a deposit receipt closed the confirmation trail as «العميل أكد الطلب — تم تسجيل ديبوزت بانتظار المراجعة»; the
receipt was then withdrawn and the order switched to «الشحن بدون عربون», but the trail kept saying a deposit was
recorded. `FollowUpsService.refreshDepositOutcome(order, by)` keeps a CONFIRMED trail's `resolution` equal to
`depositOutcomeOf(order)` (`DEPOSIT_OUTCOME`: pending · approved · «الشحن بدون عربون» · «لا يوجد عربون مسجّل» —
⚠ stored values, never rename) and adds a system line under the old entry («تحديث العربون: سُحب إيصال العربون، ويُشحن
الطلب بدون عربون — بواسطة X»; rejected / refunded / approved wordings in `depositChangeText`). Only trails whose
resolution is one of those four are touched; the old entry stays as history. Called after receipt withdraw, reject,
refund (deposit-receipts.service `refreshFollowUpDeposit`), after `closeConfirmationForDeposit` (so pending → approved
updates too) and after `setShipWithoutDeposit`, which also closes a still-open confirmation trail as confirmed
(«الشحن بدون عربون»). `reconcileDepositOutcomes` repairs old trails once at startup (not on the minute cron). Never throws.
Tests: 5 cases in `followup-order-outcome.spec.ts` (the 2 `_fuRenderCommentThread` cases there fail before this too).

## Invite an Employee by Email — «دعوة موظف» (Nov 28, 2026)

`backend/src/invitations/` (raw `userinvitations`) + frontend `user-invites.js/.css` (`window.SouliaInvites`,
Users page) and the standalone page `join.html/.js/.css` at `/join/<token>` (never the app shell).
- Admin (Users page «دعوة موظف»): email + role (**required**; admin/super-admin refused — create those from
  «إضافة مستخدم») + optional job title → `POST /invitations` → email with one big button «إنشاء حسابي», and the
  link is returned too (shown + «نسخ الرابط»). Pending list `#users-invites-wrap`: copy · «إعادة الإرسال» (same link,
  72 h again; 60 s apart, 5/hour) · «إلغاء الدعوة». One open invitation per address; an address already on an
  account → 409 `EMAIL_TAKEN`. 20 invitations/hour per admin.
- Link: `<origin>/join/<24 url-safe chars>`, 72 hours, used once. Origin = `APP_PUBLIC_URL` env, else the admin's
  page origin (validated). ⚠ Token never stored in clear: `tokenHash` (lookup) + `tokenSealed` (AES-GCM, key from
  JWT_SECRET) so the link can be copied again. nginx `location ^~ /join/` + server.js serve `join.html`, `no-store`,
  `Referrer-Policy: no-referrer`.
- Join page (no session; `/api/join/:token…`, throttled): name → username suggested from the name
  (`usernameBase`: common Egyptian names + letter transliteration, «محمد علي» → mohamed.ali, then 2, 3 …; editable,
  checked live) → phone (Egyptian mobile, `cleanPhone`, +20/Arabic digits accepted) → email shown locked → password
  twice (8+) → photo **required** (uploaded through `InvoiceImagesService` purpose avatar, ≤40 KB) → «إنشاء الحساب».
  The account is created in ONE request at the end (`accept`, atomic claim pending→accepting, so two tabs make one
  account): role assigned, email linked as confirmed (`linkConfirmedAccountEmail` — opening the link proves the
  address, so no sign-in email gate), `onboardingPending:true`. ⚠ `avatar` is stored ABSOLUTE (`origin + path`) —
  the app's `sanitizeUrl` shows only http(s) photos.
- After: «تم إنشاء حسابك بنجاح» + «الدخول إلى حسابي» (sets `rem_user` so the sign-in page has the username); email
  «تم إنشاء حسابك في SOULIA» (username, role, sign-in button); every admin gets a mention «نظام الدعوات»
  (`txId: 'invite:<userId>'` → Users page, that row flashes); audit `account_invited`.
- Emails (`invite-mail.util.ts`, formal MSA, no greeting line): the ONLY security-style mails with a link/button
  (owner's decision); the link is in the button only in HTML and written out in the text part. The page sends the
  Arabic role / job title names it shows (`roleLabel`, `jobTitleLabel`; `SouliaRBAC.roleNameAr`) for the email.
- ⚠ **Welcome tour after a form sign-in** (fixed here): `dismissSplash` started it only at boot, so a new account
  signing in from the login form saw it only after a reload. Now `_afterSignInWindows()` runs from both
  `dismissSplash` and `souliaFinishLogin`.
- ⚠ The app's `*{margin:0}` (app-core.css) cancels a native `<dialog>`'s centring — `.uinv-dlg` sets
  `position:fixed;inset:0;margin:auto;height:fit-content`.
- Tests: `test/unit/invitations.spec.ts` (10). Compiled API on a scratch DB with a local SMTP sink: 51 checks (perms,
  refusals, email content, race → one account, account fields, sign-in, notices, re-send/expiry/cancel). Browser:
  join page 25 (ar/en, 390), admin side 20 (window, link, list, en, phone), first sign-in shows the tour.
  `onboarding-tour.cjs` 23, `account-email.cjs` 37, `users-roles-unified.cjs` 46/46. **Not tried on live / real SMTP.**

## Password Policy — Admins Change Their Own With a Code; Staff Only Through an Admin (Nov 27, 2026)

`backend/src/auth/password-policy.service.ts` + `frontend/public/password-policy.js/.css` (`window.SouliaPassword`).
- ⚠ **A profile edit never changes a password** (`UsersService.updateUser` drops it). The only writer is
  `UsersService.setPassword` (bcrypt, keeps the previous hash in `passwordHistory` — 4 old + current = last 5 —
  sets `passwordChangedAt`, clears `passwordResetRequestedAt`); `passwordReused` checks the last 5.
- **Admin, own password** (user window ⋯ own account / Settings ← الأمان «كلمة مرور الحساب»): one dialog —
  current password (`POST /auth/security/password/check`, 5 wrong → 15-min pause, coded 401) → new twice (8+, not
  current, not the last 5: `/password/validate`) → code in the dialog (step-up `password-change`) →
  `POST /auth/security/password` → every session + trusted device ends, alert email, audit → the page signs out.
- **Staff passwords**: staff never change their own. Allowed admins = the owner («admin») + admins the owner allowed
  (`user.canResetStaffPasswords`, owner-only toggle in the user window, `POST /auth/security/staff-password-right/:id`).
  Reset (user window or ⋮ «إعادة تعيين كلمة المرور»): generate (14 chars, `generateStrongPassword`) or type twice →
  code (step-up `staff-password`) → `POST /auth/security/staff-password/:id` → a generated password is returned ONCE
  and shown once; the employee's sessions end; audit «بواسطة X · device · IP» (never the password). Admin accounts
  cannot be reset by another admin. A new account's password: 8+ (server), «توليد كلمة مرور قوية» shows it once after saving.
- **Forgot password (sign-in page)**: staff and unknown names get the SAME answer `{requestSent:true}` (no account
  revealed); a real staff account records `passwordResetRequestedAt` (≤ 1 per 30 min) and notifies the allowed admins
  (mention `txId: 'pw-request:<id>'` → opens the reset window; users table tag «طلب إعادة تعيين»). Admins: the
  recovery challenge — ⚠ now **email code first, always** (`resetRequirement`: no verified security email → no
  recovery from the sign-in page), then Google Authenticator/backup if on. Email codes live **5 minutes** (was 10).
- Changing the security email: when one exists, the step-up uses a code to the OLD address only.
- ⚠ Mentions need `txId` (schema `required`) — security notices without it were silently dropped; they now use
  `txId: 'security'` (→ the security log) / `'pw-request:<id>'`.
- Tests: `users-credentials.service.spec.ts` (+1, history); compiled API on a scratch DB: 26 checks (real
  Authenticator codes); browser: 13 (user window cases, reset + shown once, create + shown once, own change, staff
  forgot request).

## System PIN — Changed in One Dialog: Current PIN → New PIN → Code → Done (Nov 27, 2026)

The card shows the PIN's state and one button («تغيير الرقم السري», or «تعيين الرقم السري» in amber when the stored
PIN is an old non-4-digit one). `openSystemPinDialog` (index.html, state `_SP`) runs every step INSIDE the same dialog
— ⚠ owner's rule: never a window over the window, so it does NOT use `SouliaAuth.stepUp` (that draws its own
overlay); it calls `/auth/security/step-up`, `/auth/challenge/email`, `/auth/challenge/verify` itself (method switch
تطبيق المصادقة / البريد when both exist; `done:false` → asks the second factor here).
- ① current PIN → `POST /auth/security/system-pin/check` (`SignInVerificationService.checkCurrentPin`: 401
  `CURRENT_PIN_WRONG` with attempts left, 5 wrong → 15-minute pause `CURRENT_PIN_PAUSED`, audit `vault_violation`).
  ⚠ A coded 401 under /auth/security keeps the session (a bare 401 signs the page out). Skipped when the stored PIN
  is not 4 digits (it cannot be typed). ② new PIN twice (must differ from the current) ③ 6-digit code ④ done.
- ⚠ `POST /auth/security/system-pin` takes `currentPin` and re-checks it — step ① cannot be skipped via the API.
- Browser check: 19 (real Google Authenticator code saves the PIN; wrong PIN/code inline; no second window; back;
  old PIN starts at ②; ar/en, dark, 390).

## Settings ← الأمان: «التحقق بخطوتين» Card Redesigned (Nov 27, 2026)

`auth-security.js` `renderSecurityCard` + rules at the end of `auth-security.css`: a status summary (on / no method
yet), «طرق التحقق» rows (تطبيق المصادقة · رموز الاسترداد · بريد الأمان — name, one line, state, compact action at the
row's end), then «الأجهزة الموثوقة» (name built from browser/os in the page language; validity date in the tooltip).
⚠ Owner's rule (changed Nov 27, latest): the sign-in checkbox reads «الوثوق بهذا الجهاز لمدة 30 يومًا»
(«Trust this device for 30 days») — it replaced «عدم طلب التحقق مرة أخرى على هذا الجهاز»; the new-device alert says
«وأُضيف إلى الأجهزة الموثوقة».
Heading/toggle keys `stg2fa*` reworded (no emoji). Browser check: 13 (ar/en, dark, 390, empty and enabled states).

## Users Page — Active Table, «الحسابات المعطّلة والموقوفة», «سجل الأمان» (Nov 27, 2026)

Order: active accounts table → disabled section → «الجلسات والأجهزة» → «سجل الأمان». `users-page.css` (`.ux-*`).
- **Table = active accounts only**, 5 columns: المستخدم · المسمّى الوظيفي · الدور · آخر ظهور (`_userSeenHtml`) · ⋮.
  Status/joined/phone columns removed (joined date → identity `title`; phone still searchable). An active account that
  cannot sign in for now gets a tag (`_userHoldTagHtml`: sign-in pause / suspension). Count line «N حساب نشط · M معطّل».
- **«الحسابات المعطّلة والموقوفة»** (`#users-disabled-wrap`, `_renderDisabledUsers`): `users` with `isActive:false` merged
  with `/security-audit/locked-users` (reason, pauses, suspensions). One row each: chip, reason, since/until, one button
  (`adminUnlockUser` when the row came from the security list, else `toggleUserActive`) + the ⋮ menu (edit/delete).
  Hidden when empty; the search box narrows it too. ⚠ `#locked-users-list` is kept (a notification link scrolls to it).
- **«سجل الأمان»**: `_VIOLATION_LABEL` (formal MSA, every `ViolationType`), `_VIOLATION_TONE` (chip colour),
  `_VIOLATION_GROUP` (filter `#sec-log-filter`), `_secDetailText` (English server texts rewritten, «المحاولة N من M —
  السبب», no repeats/emoji), 24-hour summary line, 15 per page, user name resolved by `userId`. Phones: one card per event.
- ⚠ `loadSecurityPanel({ifStale:true})` from `renderUsers` reads at most every 20 s (it ran 2 requests per keystroke).
- **Compact layout (owner, Nov 27 — «سطر واحد، بدون تمرير طويل»)**: the four sections under the table
  (disabled accounts, «الجلسات والأجهزة», «سجل الأمان», «سجل محاولات الدخول») are one line per row (~36–40px), the
  details in tooltips; slim headers whose description / 24-hour summary is one ellipsised line (`title` = full
  text); 10 rows per page (`_SEC_PAGE_SIZE`, attempts `limit=10`, session history `limit=10`); time as «27/11 ·
  10:21 م» (`_uxWhenHtml`, full date in the tooltip). Sessions: the four stat tiles became one line in the header,
  tabs + search + a filter select share one bar, the first 8 accounts then «عرض كل المستخدمين (N)» (`S.showAll`,
  a search/filter/open account always shows), each open session is one row (`.uss-srow`), sign-out-all is an icon
  button. Phones: two short lines per log row (who + time, then result + what). ⚠ index.html gives every table
  cell on phones `padding:8px 10px !important` — the phone rules override it with `padding:0!important`.
  Browser check: 15 (row heights, 8 + show all, 10 per page, no overflow, dark, 390).
- Test: browser check over the compiled API on a scratch DB (25 checks, ar, dark, 390). `users-roles-unified.cjs`
  now expects «لا يوجد دور».
- **English (Nov 27, 2026)**: the whole page follows the UI language. Fixed markup = `data-i18n*` keys
  (`usersAddBtn`, `usersSearchPh`, `uxCol*`, `uxDis*`, `uxSec*`, `uxLa*`, `uxRefresh`); everything drawn in JS goes
  through `_ux(ar, en)` and dates through `_uxLocale()` (both beside `_USER_ROLE_MAP`); event names
  `_VIOLATION_LABEL_EN` + `_violationLabel()`, attempt results = 3rd entry of `_LA_RESULT`, device kinds
  `_secDeviceName`. `applyLang()` redraws the table, both logs and the sessions panel (`SouliaSessions.relabel`).
  ⚠ Texts the SERVER stored (lock/suspension reasons, event details beyond the known patterns) stay as written.
  ⚠ user-sessions.js binds its listeners once (`el._ussBound`) — relabel rebuilt the markup and every action
  would have run twice; a reply without `accounts` no longer breaks the page. The global small-search rule now
  also matches English placeholders (`input[placeholder^="Search" i]`).

## Mention Popup / Notification Cards — System Notices Read Clearly (Nov 27, 2026)

`_buildMentionCardHtml` (index.html; popup «منذ آخر جلسة» + notification centre ← الإشارات).
- «متابعة تلقائية» / «تذكير المتابعة» (followups.service.ts) used to fall into the generic «mentioned you» card:
  initials avatar («تا»/«مت»), «#84f65f» (tail of the follow-up id) and the whole carrier block incl. its English
  text. Now `_fuSysNotice(m)` parses the stored Arabic (⚠ wire format — never rewritten on the server) into a title
  (متابعة متأخرة · العميل أجّل الاستلام · مشكلة في التسليم · مشكلة جديدة — أُعيد فتح المتابعة), the order number, and
  ONE line: Bosta's Arabic reason · status · retry date (English carrier text, codes, timestamps left out).
  Clock icon (reminder, amber) / truck (shipping, blue) instead of an avatar.
- A person mention shows `#txRef` (the order), never the end of `txId`.
- Calmer: one unread marker (the start bar, in the card's colour — the extra coloured dot is gone), one neutral
  unread background (`var(--bg-alt)`) for every card, «أشار إليك» in muted text.
- «طلب جديد مُسند إليك» is one line: `#ref · customer · total` (was a 3-row box).
- Popup title: «requests awaiting you» only for real code/approval senders (`_OTP_SENDERS`; «نظام التوزيع» used to
  count); system updates → «{n} تنبيهات جديدة تنتظرك» (`maTitleManyUpdates`); button «عرض كل التنبيهات».
- Test: `test/browser/mention-alert-popup.cjs` (22, ar + en dark, reading order checked).

## Login Page — One Centred Card (Nov 27, 2026)

The green story panel («أدِر أعمالك من مكان واحد») was removed (owner: simple, formal). `#login-page` = a dark
green field, the white `#login-form` card centred (400px; phones 14px side margin), and only
`.login-mark` «SOULIA / BUSINESS OPERATIONS» under it; the language switch sits in the page's top corner.
Styles: the login block of `startup-experience.css` (two-id selectors, so they beat the old split-layout rules
in index.html / login-space.css / auth-security.css). `#mobile-quote-bar` was removed too; the quote rotator and
`applyLoginLang`'s story code find nothing and return.
- The sign-in BUTTON reads «تسجيل دخول آمن» / «Secure Sign In» (`LOGIN_TEXT.signIn`) with an inline SVG lock
  (`.lfp-btn-lock`, `currentColor` = the button text) on its LEFT — in RTL it gets `order:2` to stay left; hidden
  while `aria-busy` (the spinner takes its place). ⚠ Every writer sets `#login-submit-label` only, never the
  button — setting the button's text would wipe the icon. The heading is two lines, «مرحبًا بعودتك / إلى SOULIA» — «Welcome back / to SOULIA»
  (Nov 28, 2026; a `\n` in `LOGIN_TEXT.title`, `white-space: pre-line`).
- Subtitle «Authorized access only» / «الدخول مقصور على المصرّح لهم فقط» (`LOGIN_TEXT.sub`).
- Card styling (formal): 3px brand line on top (inset shadow), hairline under the header, 44px logo, every
  control 46px tall with an 8px radius, inputs 16px text (iOS zoom), browser autofill kept white
  (`-webkit-autofill` inset shadow), «Saved» a quiet text + tick (no pill). All in startup-experience.css.
  ⚠ The password VALUE uses the Latin face (Inter) in both languages — the Arabic font draws the mask dots
  large and heavy; Arabic placeholders keep the Arabic font via `::placeholder`.

## Login Page — Saved Accounts «متابعة» (Nov 29, 2026)

`frontend/public/login-accounts.js/.css` (`window.SouliaLoginAccounts`). Owner's concept (like «Continue as»):
- **On opening**: a valid session → straight into the app (unchanged); no session + saved accounts on this device →
  the saved-accounts view; none → the ordinary form. One account = big photo + name + «متابعة» + «استخدام حساب
  آخر»; several = a row each («اختر حسابًا للمتابعة»).
- ⚠ **«متابعة» never signs in** (owner's rule): it fills the username (field hidden, still in the DOM) and asks for the
  PASSWORD; then the normal `doLogin()` — challenge, trusted-device token, source lock, unlock link all unchanged.
- Storage `localStorage soulia_login_accounts` [{username, id, name, avatar, at}], max 6, newest first. Written by
  `souliaFinishLogin` only after a successful sign-in WITH «تذكّرني»; without it the account is removed. `checkAuth`
  refreshes name/photo of an account already saved (never adds). Never a password or token. A legacy `rem_user`
  appears as an account. Photo: http(s) or same-origin path only (else initials); names are escaped.
- Gear → «إزالة الحسابات من هذا المتصفح» (native `<dialog>`, owner's reference design): one row each + «إزالة»;
  removal also forgets this device's trusted-device token for that account (`soulia_dt:<user>`) — the next sign-in
  here is verified again. Last one removed → ordinary form.
- Views = `data-lac` on `#login-form` (`list` | `pick` | none). ⚠ The script tag sits RIGHT AFTER the `#login-page`
  markup, not at the end of the body: there the boot script showed the ordinary form first and it switched to
  «متابعة» a moment later on every refresh. With no stored token it draws the view at load; `loadRememberedLogin` /
  `doLogout` call `show()`, `applyLoginLang` calls `relabel()`. Test checks the view at the page's FIRST frame.
- ⚠ **Draw once (owner: the photo flickered and reloaded twice)**: the page asked for a draw 3 times while opening
  (script load, boot `show()`, the language) and each replaced the photo after the page was visible. `paint()` now
  skips when `[view, picked, lang, list]` is unchanged, `show()` returns when the list is already shown, the
  placeholder URL is the file's own copy (`placeholderAvatarUrl` is not defined yet at the first draw), and a photo
  still loading shows only the coloured circle (`has-src`; initials only after an error), fading in on load.
  Measured: 1 draw before the page shows, 1 photo load. Tests: no redraw after the page appears, same <img> element.
- Tests: `test/browser/login-saved-accounts.cjs` (81 — also gear and switch stay put; also the view transition, the verification and reset pages over the background; open with/without saved accounts, no request until a password,
  empty/wrong password, admin gets a challenge not a token, trusted token sent, lock + unlock link, remember on/off,
  XSS name, `javascript:` photo, removal window, ar/en, 390). Security specs re-run: login-guard,
  sign-in-verification, user-sessions, users-credentials, account-email(-gate), api-key, auth-permissions — 81/81.

## Login Page — Bright Redesign (Nov 29, 2026)

Owner's brief: bright white, cool neutrals (owner, same day: «no warm color» — greys lean slightly to the brand green), Soulia green as the only accent; logo out of the card into the
background; the quote «Little details change everything»; a background that follows the mouse; official social
icons. **Presentation only** — no id, field, handler, request or security rule changed.
- `login-redesign.css` (loaded LAST, after login-space / startup-experience / login-accounts; `#login-page` + a second
  id so it wins) and `login-backdrop.js`. ⚠ This supersedes the dark green field of «Login Page — One Centred Card»;
  the older rules are still in those files, overridden, not deleted.
- **Glass + 3D icons (owner, same day)**: the card is frosted glass (`backdrop-filter: blur(28px) saturate(170%)`, white
  .62, bright hairline; solid white fallback via `@supports not`). The background = 3 colour washes + seven one-colour
  (Soulia green) 3D tiles built by login-backdrop.js (box · tag · barcode · chart · bag · receipt · the S mark; tilted,
  extruded with stacked box-shadows, slow float) + three glass counters: orders today, units in stock, a shipment
  being tracked (4 steps). ⚠ Every figure is RANDOM — nothing is read before sign-in (it would leak data); the whole
  backdrop is aria-hidden. ⚠ No courier marks (owner: «لا تستخدم شعار بوسطة») — no truck / pin icons. Counters hidden
  below 1180px; phones keep two small icons. The S mark's S is a cut-out: its tile has a light ground + `scale(1.18)`.
- index.html: `#login-backdrop` (the 3 wash shapes; icons + counters are added by the script) as the first child of
  `#login-page`; `.lfp-quote` + `.lfp-social` after the form; the
  quote's face = Google Fonts Outfit ExtraBold loaded with `text=` (only its letters, a few KB, non-blocking).
- **The quote (owner, final)**: FLAT bold text — no 3D edge, no tilt (a 3D version was rejected) — fixed in the page's
  bottom-LEFT corner, two lines «Little details» (ink) / «change everything» (brand green); the words rise in once on
  load, then only a slight cursor shift. NOT shown ≤ 900px (owner). Markup sits before
  `.login-mark` (outside the card panel). The cursor vars `--mx/--my` live on `#login-page` (not the backdrop) so it
  follows too.
- **No flicker on open (owner)**: ⚠ auth-security.js, login-accounts.js and login-backdrop.js load RIGHT AFTER the
  `#login-page` markup (not at the end of the body) and auth-security applies the login language at once when
  `#login-form-panel` exists. Measured before: the page showed English, left to right, with no icons for ~1.2 s, then
  switched. The quote's Outfit loads with `display=block` (no visible swap). Test checks the FIRST frame.
- **The quote flips (owner)**: every 5.2 s each line turns on its X axis (140 ms apart) between English and MSA Arabic
  «التفاصيل الصغيرة / تصنع الفرق كله» (Cairo 700 — Outfit has no Arabic); `aria-label` stays the English line.
  No flip under «reduce motion» or while the page is hidden.
- **Dot-grid paper (owner)**: `#login-backdrop::before`, faint 1px dots every 22px, a hair of cursor depth.
- **Smooth actions (owner: «أي أمر بأنميشن ناعم»)**: `SouliaAuth.smoothSwap(el, change, {rise|fade, skip})`
  (auth-security.js) measures a card, applies the change, eases its height from old to new (WAAPI, 360 ms, box-sizing
  pinned in the frames) and, with `rise`, steps the visible children in. Used by: saved-accounts view changes
  (`setView` — «متابعة», «استخدام حساب آخر», «الحسابات المحفوظة (N)», «اختيار حساب آخر»), the language switch (`fade`),
  and the verification card's redraws (`rise` only when method / alternatives / setup / done change — a countdown
  redraw only eases height). The error line eases open (CSS animation on display:none → block, max-height). The
  removal window rises in and fades out before closing; a removed row folds away. Nothing moves under «reduce motion».
  ⚠ `closeManage()` closes once: a request while it fades is ignored (the first version re-entered itself forever).
  ⚠ The removal window is pinned from the TOP (`inset: clamp(24px,16vh,160px) 0 auto 0`), not centred: centred, it
  moved down 40px each time a removed row made it shorter (owner). Test checks its top stays put.
- **Verification / «نسيت كلمة المرور» / backup codes before sign-in (owner)**: `openOverlay` adds `on-login` to the
  overlay and `is-behind` to `#login-page` while the sign-in page is shown; the overlay is transparent over the same
  background, the sign-in card fades away beneath, their card is the same glass, no logo. `closeOverlay` brings it back.
- **Night mood (owner, latest — supersedes the light page above)**: the whole sign-in page is dark (radial #13281c →
  #060d09), faint light dots, deep green glows; counters and the language switch are dark glass with light text; the
  quote is near-white + #5fd394; social links light on dark. The 3D icons are VERY dark (owner): near-black green tiles,
  a faint lit edge, a #5fae84 glyph; the S mark's image is darkened (`brightness(.32)`) over a green ground. The sign-in
  window — and the verification / reset cards — stay bright: near-opaque white (.985; at .62 the dark showed through
  and it read grey) with a white-green glow and a slow breathing light behind it (`#login-form-panel::before`, off
  under «reduce motion»). Block at the end of login-redesign.css («Night mood»).
- The title stays plain text «Welcome back / to SOULIA» (a word-tags version was tried and reverted by the owner).
- **Language switch, fixed (owner: it jumped and vanished)**: a child of `#login-page` (not the card panel, which fades
  and scales under a verification page and dragged the fixed switch with it), top-RIGHT in both languages with one
  button order (`direction: ltr`). ⚠ physical `right/left` only in that rule — `inset-inline-*` written after them
  cancelled the position and dropped the switch into the middle. The verification overlay lets clicks through
  (`pointer-events: none`, card `auto`) so the switch works there and redraws that page in the chosen language.
- **The gear (owner: it moved)**: a direct child of `#login-form`, outside `#lac-root` — that box rises (transform) during
  a view change and became the absolute gear's positioning box, so it jumped ~60px for the animation's length.
- **Social links (owner, final)**: small glass circles (32px, 15px icons) in the bottom-RIGHT corner, level with the
  quote; NOT shown ≤ 900px (owner). Markup also before `.login-mark`. Phones keep one small icon (top corner) so nothing touches them.
- Motion: CSS vars `--mx/--my` (−1…1) drive the individual `translate` property (the slow drift uses `transform`, so
  they compose). One passive `pointermove` (mouse only) → rAF that STOPS once settled. Off on ≤760px, touch/coarse,
  `prefers-reduced-motion`, hidden tab, and while the app is open. No `filter: blur()` (radial gradients instead).
- Social links (from the store footer): instagram.com/souliahome · facebook.com/souliahome · tiktok.com/@souliahome ·
  wa.me/201515164279 · soulia.store — `target=_blank rel="noopener noreferrer"`, each with a visually hidden name.
- Tests: `test/browser/login-redesign.cjs` (62 — also flat quote bottom-left, social links bottom-right, nothing overlapping either, first frame, quote flip, dots, error entrance, plain title, fixed language switch; also 7 icons, no Bosta mark, glass card, nothing behind the card, counters filled, English labels; logo out of the card, contrast ≥ 4.5 / 3, the five links, same login
  request, eye toggle, parallax follows then stops, frame p95 < 25ms, tablet/phone, reduce-motion). Screenshots in
  `artifacts/login-redesign/`. `login-saved-accounts.cjs` 64/64 and `account-email.cjs` 37/37 still pass.

## Sign-in Sessions — «الجلسات والأجهزة» (Nov 27, 2026)

Every successful sign-in is a row in raw collection `usersessions` (`auth/user-sessions.service.ts`, rules in
`user-sessions.util.ts`) and its id goes in the token as `sid`. The row is both the live session and the login
history (TTL `purgeAt` = 120 days). Fields: user, `method` (password · totp · trusted-device · …), device/browser/os,
IP + place (`fetchGeo`), `createdAt`, `lastSeenAt` (≤ once a minute), `expiresAt` (= the token's exp), `newDevice`
(first sign-in of this account from this device+browser+os), `endedAt/endReason (logout|revoked|revoked-all)/endedBy`.
- ⚠ **JwtStrategy and the socket handshake refuse an ended session** — 401 `{code:'SESSION_ENDED'}` with who ended it.
  State is cached 30 s per sid, but every end overwrites the cache, so a revoke is immediate (one process).
  A sid whose row is missing is refused. If the row cannot be written at sign-in, the token is signed WITHOUT a sid.
- **Old tokens (no sid)** keep working until «خروج من كل الأجهزة» sets `user.legacyTokensValidAfter` (tokens with
  `iat` before it are refused). Nobody was signed out by the deploy.
- Routes: `POST /auth/logout` · `GET /auth/sessions/overview` (admin: every account, open sessions, device count, last
  sign-in, + `legacySockets`) · `GET /auth/sessions?userId&status&page` (admin any; others own) ·
  `POST /auth/sessions/:sid/revoke` (admin any; others own other devices; own current → 400) ·
  `POST /auth/sessions/user/:userId/revoke-all` (admin any; self keeps the current device).
  Ending a session also drops its sockets with `session:ended {message, sid}`.
- ⚠ `users:status` used to send every socket's IP/device/place to ALL signed-in employees; session details now go to
  admin sockets only.
- Page: `user-sessions.js/.css` (`window.SouliaSessions`) in `#active-sessions` on the Users page (admin): stats strip,
  «حسب المستخدم» (account rows → session cards with «إنهاء الجلسة», «خروج من كل الأجهزة») and «سجل الدخول» (table, filters
  by user/state, paging; cards on phones). Users-table ⋮ «الجلسات والأجهزة» → `focusUser`. `doLogout` calls
  `notifyLogout` (plain fetch — ⚠ never api(): api() signs out on 401 and would loop). api() routes 401
  `SESSION_ENDED` to `showEnded` (not the «account disabled» banner); the socket handler signs out only if the ended
  sid is the one in storage (`currentSid()`).
- Tests: `test/integration/user-sessions.service.spec.ts` (9; revert-checked: dropping the strategy check fails 4).
  Compiled API on a scratch DB: 30 end-to-end checks; browser 21 (live sign-out of an open page, ar/en, dark, 390).
  ⚠ Built alongside the sign-in verification work (email codes, trusted devices — `token-issuer.service.ts` now signs
  the token); `presence.spec.ts` needs the new `AuthController` argument.

## Password-Guessing Protection — the Source Is Locked, Never the Account (Nov 27, 2026)

`auth/login-guard.util.ts` (rules) + `login-guard.service.ts` (raw `loginguard`, `loginattempts` TTL 180 d,
`loginalerts`). ⚠ Owner's rule: a lock falls on the SOURCE guessing — `src:<username>|ip:<X-Real-IP>` or
`|dev:<trustedDeviceId>` — never on the account, so nobody can shut the admin out by typing wrong passwords.
The old account-wide pause (`loginLockedUntil`, `login-lockout.util`) is no longer applied at sign-in.
- Per source: 3 failures → proof of work («لست برنامجًا آليًا», 428 `POW_REQUIRED`, signed challenge bound to
  username + IP, one use, 15 zero bits, solved by the page in plain-JS SHA-256 — crypto.subtle is missing on http
  LAN); 5 → locked 15 min (423 `LOGIN_LOCKED`, even the right password), repeats 30 → 60 within 24 h;
  10 in 24 h → blocked until lifted (423 `LOGIN_BLOCKED`). Per IP: 20 failures / 15 min → IP blocked 15 min;
  > 30 requests / min → 429. Per account: 20 failures / hour from any sources → «under attack» 1 h: robot check
  for everyone and even trusted devices pass the second step (`afterPassword(..., {forceVerify})`).
- A trusted device is never stopped by its IP being locked (its failures count on its own key).
- ⚠ One message for wrong password AND unknown username: «بيانات الدخول غير صحيحة.» — no attempts count; an
  unknown username costs a bcrypt compare too; a disabled account is named only after the right password.
- Lifting: the owner — «فتح القفل برمز التحقق» on the login error → `POST /auth/login-unlock/start` → challenge
  purpose `unlock` (Google / security-email code / backup code) → clears that source + its IP (password still
  needed). An admin — «إلغاء الحظر» in «الحسابات المعطّلة والموقوفة» (`unlockAccount` deletes the account's
  sources; panel state `loginBlock` on the user, hold `blocked`).
- **Admins are told in the app (Nov 28, 2026)**: every lock/block also sends every OTHER active admin a mention
  («نظام الأمان», `txId: 'login-lock:<userId>'`) + a push (`security`, actionKey `login-lock`, record
  `login-lock:<userId>`). Clicking it → `openLoginLockRow` = Users page scrolled to that account's row in
  «الحسابات المعطّلة والموقوفة» with the EXISTING «إلغاء الحظر» button highlighted (no new route; the row carries
  `data-user-id`; ends with a toast if the lock already ended). «فتح القفل» on the sign-in page for an account with
  no second factor now asks the admins again (`askAdminsToUnlock`, ≤ once / 10 min, only while a lock runs) and
  answers «أُرسل طلب إلى مدير النظام لإلغاء القفل…» — the same text for unknown names (no account revealed).
  `adminUnlockUser(id, name, hold)` words a sign-in block as «إلغاء حظر تسجيل الدخول». Test: 1 case in
  `login-guard.service.spec.ts` (13).
- **«نظام الأمان» notices read short, in the UI language**: `_secSysNotice(m)` (index.html, beside `_fuSysNotice`)
  parses the stored Arabic (⚠ wire format — old rows keep it) into a title + one line (failed attempts on your
  account · account locked out · unlock requested · password reset requested · new device · PIN changed); the
  device keeps only browser · OS (the Arabic device word + IP made the English line run backwards), Latin runs in
  FSI…PDI. Used by the mention card and the notification feed (`notification-feed.js` sets title/desc and the
  shield icon). Staff are told «أبلغ مدير النظام», never «غيّر كلمة المرور» (they cannot) — the stored text and
  the owner email follow the same rule.
- Alerts on a lock/block of a real account: owner gets «محاولات دخول فاشلة على حسابك — هل كانت منك؟» (socket
  `auth:login-alert`, push record `login-alert:<id>`, mention) with «لا، لست أنا — احظر» (source blocked, account
  under attack 24 h) / «نعم، كانت مني» (source lifted); the owner and every admin with a verified email are emailed;
  audit `login_source_locked` / `login_attack`. ⚠ Per-attempt audit rows (which pushed every admin on every wrong
  password) were replaced by `loginattempts` (every attempt, success included; admin `GET /auth/login-attempts`).
- Login page also fixed: `syncLoginForm` / `applyLang` used to set the FORM's dir from the app language, so an
  English page read right to left; the login page now follows only its own switch.
- Tests: `test/integration/login-guard.service.spec.ts` (10; revert-checked: keying the lock on the account fails 7);
  replaces `login-lockout.service.spec.ts`. Browser end-to-end: 18 checks. **Not deployed.**
- **Cloudflare Turnstile (optional)**: with `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` set, the robot check
  is Turnstile instead of the proof of work — 428 `CAPTCHA_REQUIRED {captcha:{siteKey}}`, the page renders the
  widget under the password (`SouliaAuth.captchaToken`, `appearance:'interaction-only'`, action `login`) and resends
  with `captcha`; the server checks it at `siteverify` (`LoginGuardService.verifyCaptcha`, 5 s). A proof of work is
  NOT accepted in its place. ⚠ When the SERVER cannot reach Cloudflare it falls back to the proof of work (never
  locks everyone out); when the PAGE cannot load the widget it says so — no client-side bypass. Keys come from the
  Jenkins credential `soulia-turnstile` («Username with password»: username = Site Key, password = Secret Key);
  missing → the proof of work stays (local copy, LAN). The Cloudflare widget's hostnames must include the live
  domain. Attempt results `captcha-required` / `captcha-failed`. Cloudflare's public test keys
  (`1x00000000000000000000AA` / `1x0000000000000000000000000000000AA`) always pass — tests only.
- **«سجل محاولات الدخول»** (Users page, admin, `#login-attempts-wrap`, after «سجل الأمان»): `_loadLoginAttempts` /
  `_renderLoginAttempts` read `GET /auth/login-attempts?q&result&page` (server pages of 25; `q` = username or IP
  PREFIX, regex characters taken literally; `result` = a group — `ATTEMPT_RESULT_GROUPS` ⚠ mirrored by the filter
  options and `_LA_RESULT`) + `last24h` counts and which robot check is active. Clicking a username or IP filters by
  it (values go through `escHtml(JSON.stringify(…))` — the username is attacker-typed; `esc` does not encode quotes).
  `renderUsers` reads it at most every 20 s.
- Tests: 2 more cases in `login-guard.service.spec.ts` (12; revert-checked: accepting a refused Turnstile token
  fails 1). Browser over a scratch stack with the test keys: 20 checks (real widget, sign-in through it, the screen,
  filters, search, hostile username as text, dark, 390, staff hidden). ⚠ This machine's link to Cloudflare is flaky:
  one run hit the server fallback and the page's «تعذّر إكمال التحقق» message — both as designed.

## Sign-in Verification — New Device, Trusted Devices, Email Codes, Reset (Nov 27, 2026)

Audit first (all fixed here): **`POST /auth/totp/verify` signed in with `{userId, code}` alone — no password**; it had
no rate limit and accepted ±6 steps (13 codes at once) and replays; `GET /auth/users-status` listed every account id
to anyone; `totp/setup-init|setup-confirm` (no session) let anyone attach their own authenticator to an admin who had
none, then reset the password through «نسيت كلمة المرور»; that flow also accepted the CURRENT password instead of a code;
`deviceToken` was missing from `LoginDto`, so the whitelist pipe dropped it and «تذكّر هذا الجهاز» never worked;
«تذكرني» kept the password in plain text (`rem_pass`).
- **Rule**: a right password on an account that needs a second step returns a CHALLENGE (`authchallenges`, raw, stored
  as SHA-256, 10 min, 5 wrong answers → locked), never a token. Every second-step route takes the challenge.
  Who needs it (`needsSecondStep`): **admins always** (whatever the global switch); staff only when the global switch
  is on AND they set up Google Authenticator. The switch («تطبيق التحقق على الموظفين أيضًا») no longer exempts admins.
- **Methods** (any one for sign-in): Google Authenticator (±1 step, each step used once — `totpLastStep`, atomic) ·
  email code (admin's verified `securityEmail`, 6 digits HMAC-hashed, 10 min, 60 s between sends, 3 per challenge,
  5 per hour per account) · approval from a trusted device (socket `auth:login-approval` + push `security`/
  `login-approval`, record `login-approval:<publicId>`; the new device shows a 2-digit number, the trusted device
  picks it among three — a wrong pick denies; only a request carrying a valid `X-Device-Token` of the SAME account
  can decide) · backup code (10, hashed, one use; shown once at setup). An admin with no method at all sets up Google
  Authenticator inside the challenge (`challenge/setup-init|setup-confirm`).
- **Trusted devices** (`trusteddevices`, raw, token hash only, `TRUST_DAYS` = 30 fixed from approval). Browser key
  `localStorage soulia_dt:<username>`; pre-Nov-27 raw tokens on `user.trustedDevices` are converted once
  (`migrateLegacy`). Revoked by password reset, 2FA reset, «إلغاء الثقة», turning Google off (keeps the current one).
- **Forgot password (admin accounts only)**: `forgot-password/start` → `resetRequirement`: email + Google both when the
  account has both (a backup code may stand for Google), else the one it has; staff are reset by an admin.
  `forgot-password/reset` (≥ 8 chars) ends every session (`endAllForUser`), drops sockets, revokes trusted devices,
  closes open challenges, emails the owner.
- **Security email**: admin only, set by the account itself (Settings ← الأمان): current password → code to the NEW
  address → confirm (5 tries). Old address notified on change/removal. Mail: `security-mailer.service.ts` over the same
  `SMTP_*` env as the external assistant — the Jenkins credential `soulia-smtp` already set for it (owner, Nov 27) —
  sender `SECURITY_MAIL_FROM`, else `ASSISTANT_MAIL_FROM`, else `SMTP_USER`; no retry queue (a code is useless after
  10 min) — a failed send says so. Without SMTP the email method is hidden and admins use Google / trusted devices.
- Another admin can «إعادة ضبط التحقق بخطوتين» (users ⋮, system PIN) — Google off, backup codes and devices gone.
- **Look and language (owner, Nov 27)**: one formal 420 px card (login page's logo, title, ONE method at a time — the others behind a small
  «طريقة تحقق أخرى / Try another way» link that opens a compact list (owner: no row of tabs), six code boxes with paste/autofill/arrow keys, error under the boxes, deep-green primary button with a
  loading state, «العودة إلى تسجيل الدخول» as a text link, «اتصال آمن» under the card). Before sign-in it is a full
  light page (`.sv-ov.is-page`); signed in (step-up, approval) a dimmed dialog. «الوثوق بهذا الجهاز لمدة 30 يومًا»
  (30 يومًا)» is **unticked by default**. The login page has «العربية | English» (`.lfp-lang`, localStorage
  `soulia_login_lang`, default = app pref, else browser): page, card, forgot flow and backup codes follow it before
  sign-in; signed-in dialogs follow `currentLang`. Server texts are Arabic — English maps them by `code`
  (`errText`) and the login errors by pattern (`loginError`). ⚠ `login-space.css` pins the password eye to the right;
  the RTL rule in auth-security.css moves it left. Browser check: 26.
- **«تأكيد الهوية» (step-up) before sensitive changes** (owner, Nov 27): `POST /auth/security/step-up {action}` →
  a challenge (purpose `stepup`, `action` = `system-pin` | `security-email`) finished with the usual challenge routes
  by Google Authenticator or a code to the CURRENT security email (no backup code, no trust box) →
  `{stepUpReady}`. The change spends it once (`consumeStepUp`: same account, same action, finished, single use).
  - **System PIN**: only `POST /auth/security/system-pin {pin, stepUp}`; ⚠ `PUT /settings` now refuses `vaultPass`
    (400 `SYSTEM_PIN_STEP_UP`) — before, any admin session could set it with nothing else. Every admin is told
    (in-app + email where verified); audit type `system_pin_changed`. No step-up factor → 400 `STEP_UP_UNAVAILABLE`.
  - **Security email add / change / remove**: password, then step-up whenever the account already has Google or a
    verified email, then (add/change) a code to the NEW address. The old address is told.
  - **Turning Google Authenticator off** (owner, Nov 27): current password always; with a verified security email,
    also step-up `totp-disable`, whose ONLY method is a code to that email (a Google code cannot turn Google off).
    No email (staff) → password only, as before.
  - Frontend `SouliaAuth.stepUp(action)` → token or null (cancel); used by `saveVaultPass`, the email card and
    «تعطيل». Settings dialogs (password prompt, code prompt, setup) use the same card head (logo + title), six-box
    code and full-width primary button; «اتصال آمن» shows only before sign-in.
  - **Email shown masked everywhere (owner, Nov 27)**: «mf*****s@gmail.com» — first 2 letters (1 when the name has
    ≤3), five stars, last letter, domain. Server `maskEmail` (every verification dialog) ⚠ ≡ `maskMail` in
    auth-security.js (the Settings card). Only «أرسلنا رمزًا إلى …» right after typing a NEW address shows it whole.
  - Settings card row actions are small underlined text links (red = remove / disable), not bordered buttons.
  - Tests: 2 more cases in the spec (14; revert-checked: dropping the action binding fails 1); browser 15 checks.
- Files: backend `auth/auth-security.util.ts` (rules), `auth-challenge.service.ts`, `trusted-devices.service.ts`,
  `security-mailer.service.ts`, `token-issuer.service.ts` (the only token signer), `sign-in-verification.service.ts`,
  `auth-user-payload.ts`; frontend `auth-security.js/.css` (`window.SouliaAuth`: verify screen, forgot flow, approval
  dialog, Settings card `#auth-security-root`). ⚠ api() keeps the session on a 401 from
  `/auth/(challenge|forgot-password|security|totp|login-approvals|trusted-devices)` that carries a code other than
  `SESSION_ENDED` (wrong code / password / PIN). ⚠ The Settings card skips a refresh while its email form is open
  (a refresh that started before the click used to wipe it).
- Audit types `login_challenge_failed`, `login_approval_denied`, `password_reset`, `two_factor_changed`.
- Tests: `test/integration/sign-in-verification.service.spec.ts` (12; revert-checked: replay guard, number match);
  `user-sessions`/`login-lockout` specs updated. Browser end-to-end on a scratch DB with a local SMTP sink: 37 checks
  (forced setup + backup codes, trusted device skips, approval by number from another device, email add + sign-in by
  email, 5 wrong codes lock, two-step reset ends other sessions, staff password-only, no `rem_pass`, 390 px).
  **Not deployed.** ⚠ On deploy every admin's next sign-in on a device needs verification (devices trusted before
  were never actually honoured); an admin with nothing set up is walked through Google Authenticator setup.

## Shopify Edit Window — «شحن مجاني» + No Silent Extra Discount (Nov 27, 2026)

#3266: items 2050, Shopify discount 2050, shipping 120 → total 120. Typing 120 as «خصم إضافي» showed «−120» and
changed nothing: every discount (Shopify + codes + extra) is capped at the items, so none can reach shipping.
- **One rule**: `shopify/shopify-order-total.util.ts` `shopifyOrderMoney` (⚠ mirrored by `_spOrderMoney` in index.html).
  Off = the old formula exactly. On (`ShopifyOrder.freeShipping {amount, by, byId, at}`, ours — the webhook never
  writes it) = shipping charged 0, Shopify's shipping part leaves the item cap. `computeShopifyOrderTotal` delegates
  to it (webhook recompute, edits, `recalcPendingOrders` — which used to drop our discounts).
- Sent as `discount.freeShipping` through the usual edit request (same approval path). The waived shipping counts
  toward the high-value discount approval (`approvalAmount` = ours + `concession`) on both layers.
- **Room**: our discount beyond what Shopify left of the items → 400 `DISCOUNT_OVER_ROOM` (only when the discount
  changes), and the window says so (`_spRoomMsg`, «غير مُطبَّق» row in the summary) instead of showing it as applied.
- Confirming (`confirmedFreeShipping`): `tx.shipCost = 0`, `tx.discount` = items part only, no `shippingDiscount`,
  `tx.freeShipping {amount, by, at}`, tariff price 0. The total differs from Shopify → the usual acknowledgement.
  The carrier's real fee reaches the vault at the Bosta settlement (remaining − fee).
- `orderEditSnapshot` gains `freeShipping:true` only when on, so requests stored before still compare equal.
- **Permission «طلب شحن مجاني» (`shopify-free-shipping`, owner, Nov 27)**: staff need it to turn free shipping on/off
  (`prepareOrderEdit` → 403; the switch is disabled with the reason, `_spCanFreeShip`), and a staff change of it
  **always goes to a manager**, even with `shopify-edit-direct` (`submitOrderEdit` `direct`, mirrored by
  `_spConfirmEditSubmission`). Implies `shopify-orders`. Not granted by migration.
- **Edit history shows it as a feature, not a discount**: `_spEditFreeShipChange` / `_spEditFreeShipRowHtml`
  (shopify-edit-approvals.js) draw a green row with a truck icon «تم تفعيل / إلغاء الشحن المجاني» first among the
  changes, and a «شحن مجاني» chip on the entry's summary line. A discount set to 0 reads «إلغاء الخصم»; the % icon is
  16px. Test: `test/browser/shopify-edit-freeship.cjs` (24, ar + en dark).
- **Shipping column «Free» mark** (`_freeShipOf` / `_freeShipCellHtml`, used by `_spShipCell` AND `_movShipCell`): a
  green pill with a truck + the waived amount struck, whether set in the system (`freeShipping`) or sent by Shopify
  (its shipping discount covers the whole shipping, `_saleShipDisc`); the source (+ who / code) is in the tooltip. A
  partial Shopify shipping discount is not marked. ⚠ In `_movShipCell` the check runs before the «—» exit — a
  confirmed free-shipping sale stores shipCost 0.
- Shown: Shopify table shipping cell «مجاني» + struck figure, quick-view chip, confirm dialog price 0.
  ⚠ Not shown yet on the invoice page/print (they show shipping 0; `tx.freeShipping` holds the original 120).
- Tests: `test/unit/shopify-order-total.spec.ts` (7), `shopify-free-shipping-edit.spec.ts` (7, real prepareOrderEdit),
  `test/browser/shopify-free-shipping.cjs` (16, ar/en dark). Specs updated: shopify-order-edit, shopify-discount-sync,
  shopify-edit-round4, shopify-edit-preview. Not tried on live.

## Expenses — Saved Parties, Covered Period, Salary Breakdown + Slip & Cheque (Nov 26, 2026)

`frontend/public/expense-payees.js/.css` (`window.SouliaExpensePayees`), backend `expenses/` (`expense-payee.util.ts`,
`schemas/expense-payee.schema.ts`, raw collection `expensepayees`, in backup lists + section «expenses»).
- **Parties («الجهات»)** for إعلانات / مرتبات / اشتراكات (`PAYEE_KIND_BY_CATEGORY` ⚠ mirrored by `XP_KIND_BY_CAT`; stored
  category values unchanged): ad agency (+ platform), employee (+ monthly salary, `pointValue`, `userId`), subscription
  (+ price, monthly/quarterly/yearly). `GET/POST /expenses/payees`, `PUT /expenses/payees/:id` (admin; `active:false` =
  archive). Unique per kind by `payeeNameKey`; an archived name comes back on re-add. Salary records: admin-only to
  create; a non-admin reads them with `amount:0, amountHidden`.
- **Expense fields** `payeeId/payeeName/payeeKind` (name copied — a rename never rewrites history), `periodFrom/periodTo`
  (≤366 days). Period chips: السابق · الحالي · القادم · عدة أشهر (start month + 2/3/6/12) · شهر آخر · فترة مخصصة —
  future months allowed (paying ahead, marked «دفع مقدّم»). ⚠ «فترة مخصصة» is a button that opens
  `SouliaDateRange.open` and shows the range on it — never a bare from/to `<input type=date>` pair: soulia-range.js
  auto-replaces such a pair with an icon-only trigger that hides the dates. A new expense in the three categories must name its party (unless the list failed to load). Picking
  fills amount/vault; the title is written for you («إعلانات Nova Media (TikTok) — لشهر نوفمبر 2026») until you type
  your own. Same party + overlapping period → asks before saving (client, from `expenses`). `updatePayeeAmount` saves the
  amount (with a breakdown: base + point value) as the party's default.
- **Salaries pick from ACTIVE user accounts** (owner): `salaryCandidates()` = saved records whose account is not
  disabled + (admins) every active account without one; picking an account creates its record linked by `userId`.
- **Salary breakdown** (`expense.salary`, admin form): base + points × point value + overtime − deductions (each with a
  note). ⚠ The SERVER (`cleanSalaryBreakdown`) computes bonus and net and sets `amount = net`; negative points earn no
  bonus. «جلب نقاط الشهر» → `GET /employee-performance/points/:employeeId?month=YYYY-MM` (admin,
  `getMyPerformanceSummary` for that month). `GET /expenses` strips `salary` for non-admins who did not record it.
  Print: the regular «طباعة» on a salary expense (`printExpenseDetails` → `printSalary`, hidden iframe, A4) prints
  «إشعار صرف مرتب» (owner's rules, Nov 26): logo only (no company text under it); name + job title with no label;
  date · «تحويل عن طريق X» / «صُرف نقدًا»; short lines (points shown as «N نقطة» — never the per-point rate); a
  cheque-style block WITHOUT the word «شيك» (serial digits only, date boxes, «ادفعوا لأمر / مبلغًا وقدره / وذلك عن»,
  «يُصرف للمستفيد الأول», amount line); signatures under it: «المستلم» and «المدير — عن <company>». Never print the
  «رقم المصروف» label or the expense status.
- **PDF file name** = `_expPrintTitle(e)` (index.html): the expense title («مرتب Fares — لشهر نوفمبر 2026»), + the
  party if the title lacks it, + the date when there is no period; `\/:*?"<>|` removed. It is the `<title>` of both
  print pages; `printSalary` also sets the app's `document.title` while printing from its frame (restored on afterprint).
- **Expense name in the list (Dec 9, 2026, owner)**: shown whole (no 180px cut — wraps in its column), plain
  weight; `_expNameHtml(desc)` splits the title at « — »: the first part in ink (500), the rest muted on the same
  line. Cell is `unicode-bidi:plaintext`, alignment pinned to the page; ⚠ no `<bdi>` around the parts — it turned
  «Paymob · 6 ديسمبر» left-to-right inside an Arabic title. Expense number + party tag share one meta line. The
  form's date is the app calendar (`.sdp-input` in `.dmy-date`). Test: `test/browser/expense-name-display.cjs` (42).
- **Order analysis** picks ad expenses by the period they pay for (`expenseWindowClause`; rows with no period by date),
  shows agency + period, searches by agency.
- **Form**: amount is a text field with live thousands separators (`_expAmountInput` / `_expAmountValue` — read it with
  that, never `Number(value)`), larger type, value in words under it. Category and vault selects (form + filter bar)
  use the app dropdown with icons (`data-icons="expense-cat"` / `pay-method`). Labels fixed: إعلانات · مواصلات وتنقل · أخرى.
- ⚠ **Esc inside an app dropdown closed the whole window** (every modal): the global Esc handler now returns when
  `_pmSelOpen` or the event was already handled.
- Tests: `test/unit/expense-payees.spec.ts` (14), `order-audit-marketing.spec.ts` updated to the period query,
  `test/browser/expense-payees.cjs` (70, ar/en, dark, 390), `expense-image-upload.cjs` 14/14. Not tried on live.

## Shopify Page Reports Are Permissions, With a Viewing Window (Nov 26, 2026)

The period KPI strip and «تقرير» (image / copy / share) on the Shopify page were open to every
`shopify-orders` holder, any period. Now (owner's decision) group «تقارير شوبيفاي» on the Roles page:
- **Range keys = how far back**: `shopify-reports-today` · `-3d` · `-7d` · `-30d` · `-all` (widest held
  wins; the Roles page keeps one — ticking one clears the others). No key → no strip, no show/hide
  button, no «تقرير الأوردرات» menu item. Admin = any period.
- `shopify-reports-share` = download / copy / share (implies `-today` when no range is ticked).
  Every key implies `shopify-orders`. **Nothing is granted by migration** — the admin decides per role.
- Rules: `shared/shopify-report-access.util.ts` (window starts at Cairo midnight N−1 days back, 1h
  slack) ⚠ mirrored by `SHOPIFY_REPORT_RANGES` / `_spRepDays` / `_spRepMinDate` / `_spRepCanShare` (index.html).
- **Server**: `summary-page` gets the user; a `kpiFrom` outside the window → `kpiStats:null`,
  `kpiDenied:true` and the KPI filter is ignored (the list size would leak it); the comparison
  (`prevReceived`) is `null` when ITS period is outside. Deposit money totals (`depositSummary`
  instapay/vodafone) go to admins only — ⚠ `#shopify-deposit-summary-bar` no longer exists in the
  page, so no screen shows them. The assistant's daily report counts today's Shopify orders only
  for a holder of a range key.
- **Calendar**: `SouliaDateRange.open(…, {min})` disables days before `min` (and presets / quarters
  that start before it); the strip offers only presets inside the window, writes the limit in the
  calendar (`.spk-drx-limit`), refuses an outside period (toast), and falls back to today when a
  kept period has left the window.
- ⚠ `GET /shopify/orders` (the full list the page works with) is unchanged — a technical user can
  still count the orders they are allowed to see; this limits the reports, not the list.
- **Every report names its author**: the image footer and the copied text end with
  «أُنشئ d/m/yyyy · HH:MM · بواسطة <name>» (`_spkStamp`, name = `currentUser.name || username`), so a
  report that leaves the system can be traced. A long name drops the footer's «SOULIA», never overlaps it.
- Tests: `test/unit/shopify-report-access.spec.ts` (7; revert-checked: dropping the window check on
  the server fails 2), `test/browser/shopify-report-perms.cjs` (22).

## Shopify: «تأجيل التواصل» (Confirmation Deferral) + Address Check Before Confirming (Nov 25, 2026 g)

`frontend/public/shopify-confirm-deferral.js/.css` (`SouliaConfirmDeferral`, `SouliaAddrCheck`).
- **Deferral** = the customer has NOT confirmed and asked to be called later. ≠ «تأجيل الشحن» (confirmed,
  delivery later): never blocks confirming, ends by itself when the order leaves «pending».
  `ShopifyOrder.confirmationDeferral {dueAt, status scheduled|due|cancelled, reasonCode, note, count, createdBy…}`
  + `confirmationDeferralHistory`. `PATCH/DELETE /shopify/orders/:id/confirmation-deferral` (perm
  `shopify-orders`; ≤14 days; «other» needs a note). Reasons: `confirmation-deferral.util.ts` ⚠ mirrored by
  `SCD_REASONS`. Cron (30s) claims due rows once and sends a `followup` / `followup-due` notification
  (recordId `shopify:<id>`) to the employee who deferred it + the assignee. Live event
  `shopify:confirmation-deferral-changed`.
- **Written into the follow-up thread**: `FollowUpsService.recordConfirmationDeferral` finds the order's open
  confirmation follow-up (or opens one assigned to the employee), sets `deferredUntil` (deferReason
  `confirmation_contact`), status لم يرد / متردد / أجل الطلب, and pushes a normal comment «تأجيل التواصل مع العميل:
  … — موعد المتابعة: ISO» (reactions/replies like any comment). The deferral stores `followUpId`; the Shopify cron
  skips that follow-up's owner (the follow-up cron reminds them). Removing the deferral → `clearConfirmationDeferral`
  (comment + clears that time).
- **Both postpones are open to employees** (owner, Nov 26): contact deferral and «تأجيل الشحن» need only
  `shopify-orders` (route + `_spCanPostponeShip()`); confirming still needs `shopify-prepare-ship`. The postpone
  button is split from the confirm button. `shopifyShipDue` also reaches the employee who postponed
  (`details.postponedById`). ⚠ `notifications.spec` «queues shopifyShipDue to all opted-in staff» fails before this too.
- **Unconfirmed orders only** (owner): `orderAwaitsConfirmation` (util) ⇄ `awaitsConfirmation` (js) — pending, no
  deposit recorded (approved or in review), not «ship without deposit», not `confirmationApproved`. A Shopify
  `confirmed` TAG no longer blocks it (owner, Nov 27, 2026 — #3214). The server refuses others; the menu item, quick-view row and the active state follow the same rule.
- Dialog uses the app's calendar (`.sp-calendar-*`, as «تأجيل الشحن») + a time row of two value buttons (hour ·
  minute in 5s) that open a 6-column number grid, and ص/م — never `datetime-local` or native selects (the app's
  global select style broke them). Quick view: ONE compact block `.scd-pp` with a slim row per postpone (contact · shipping),
  replacing the two separate cards (`peekHtml(o, {canShip})`; the old `postponePanel` is the fallback only).
- UI: blue «تأجيل تواصل · غدًا 11:00ص» tag in the ref cell (amber «حان موعد التواصل» when due, ×N count),
  ⋮ item (desktop + mobile), filter card `confirmation-deferred` «مؤجل التأكيد»
  (⚠ same key in the server `filterKeys`). **Counted under «متابعة»** in the period KPIs — both
  `_spkBucket` (shopify-kpis.js) and the server summary `bucket`.
- **Address check** in the confirm dialog (`checkHtml`): errors = no/invalid phone (must be 01[0125]+8),
  no address, no governorate → «تأكيد» disabled until «راجعتُ البيانات مع العميل» is ticked; warnings =
  short address, no building number, address = city, governorate not in `CITY_GROUPS`, no city. Bulk confirm
  skips orders with errors. ⚠ Browser rule only (not re-checked by the server). Local copy: 50 pending
  orders → 0 errors, 11 with warnings.
- Tests: `test/unit/confirmation-deferral.spec.ts` (7; revert-checked: dropping the «other» note rule fails 1), `confirmation-deferral-followup.spec.ts` (2).
  Not yet clicked through in the real app.

## Shopify Quick View — Postpones as Header Icons (Nov 25, 2026)

«تأجيل التواصل» and «تأجيل الشحن» left the body of the order quick view (two full rows with «تحديد موعد»)
and became icon buttons in the header beside ⋮ (`SouliaConfirmDeferral.headHtml(o, {canShip})` in
shopify-confirm-deferral.js; `_spPeekDeferHead` in the peek renderer). Not set → a quiet icon (tooltip says
before/after confirming); set → a pill with its time (amber contact / blue shipping, red once due), reason,
author and note in the tooltip; a click opens the existing dialog, whose footer removes it. Phones (≤640px):
icons only, a coloured dot when set. The old body panel (`postponePanel`) still renders when the header has
nothing (order not pending). `peekHtml` stays exported but is no longer drawn there.
- Same day (b): the two header buttons are labelled (icon over «تأجيل تواصل» / «تأجيل شحن», 66×48, bordered like
  ⋮/×, a divider before them); when set the name becomes the time. The list mark (`badgeHtml`, Shopify table +
  cards) is one 22px icon button (count badge when postponed more than once; amber pulse once due), details in
  the tooltip. The «تأجيل التواصل» dialog is two columns (reason + note | quick times + calendar + time) and fits
  without scrolling (measured 572px tall at 1280×720, phone 775/844); the time row was rebuilt — the global
  select/button rules had squeezed the hour box and the AM/PM toggle.

## Approvals Page — Type Tabs, a Table, and One Window per Request (Nov 25, 2026)

Presentation only — every approve/reject function and its confirm dialog is unchanged.
- **Type tabs** (`#appr-kpi`, `_apprTypesHtml`): كل الطلبات · الاستبدال والاسترجاع · التعديلات · الإلغاءات ·
  المصاريف · مرتجعات الموردين, each with its pending count; approved/rejected are a quiet toggle at the end
  (`setApprStatusQuick`). `APPR_GROUPS` + `_apprGroupOf(_type)` map 7 kinds to 5 groups; `_apprGroup` filters
  (`setApprGroup`, cleared by `clearApprFilters`). ⚠ Tab counts are computed with `_apprItemPending` — the
  same rule the list uses (an approved supplier return still counts) — so a tab and its section always agree.
  The «نوع الطلب» select in the filter popover is hidden (tabs replace it).
- **The list is one table** (`#appr-tbody[role=table]`, `_apprTheadHtml`, `_apprCardHtml`): columns الطلب ·
  مقدم الطلب · التاريخ · الحالة · الإجراء, one grid template shared by the header and every row. No amount
  column (owner, Nov 25 — the amount is in the window). Pending rows are grouped under a tinted group row per type;
  decided rows sit under «تمت مراجعتها». ≤1280px drops the date, 769–1020px the requester; ≤768px each row
  is a card (title / requester + status / full-width actions). One tone per type (`--appr-tone`) on its icon,
  label and group row only.
- **Clicking a request opens the request window** (`openApprWindow(key)`, `#appr-win`, z 1250 — below
  `#modal-overlay` 1300 and the confirm `#soulia-modal-overlay`, so confirms open above it): header (type,
  title, status), facts (مقدّم الطلب · تاريخ الطلب · القيمة), «تفاصيل الطلب» (the row's own `detail`), and a
  footer with the row's actions + previous/next (`stepApprWindow`, also ↑/↓ and ←/→; Escape closes). There
  are no inline details any more (`toggleApprRow` now opens the window). `_apprRowsList` holds the filtered
  rows; every `renderApprovals()` repaints the open window, so after a decision it shows the new status
  (and closes if the request left the list). Phones: a bottom sheet. Return/exchange products are drawn
  with photos (`_apprItemsHtml`, via `_pwItemImgUrl`), and the return/exchange wording was rewritten in MSA.
- **Round 4 (same day)**: tabs are a quiet underline bar (active = green underline, counts neutral, the active
  count amber). Exchange and return carry their own mark (`r.mark` exchange|refund, `_apprKindChip`: swap icon +
  blue / back-arrow + burnt orange) in the table and the window header. Exchange/return details are rebuilt
  (`_apprReturnDetailHtml`): facts as label|value rows (invoice + date, reason via `_apprReasonLabel` — the raw
  code «customer-choice» used to show, fulfillment, return window, note), returned and replacement items as
  tables (photo, item, qty, unit price, total, subtotal; phone = stacked cells), then «التسوية المالية».
  ⚠ The money is read from `workflow.quote` (credit, replacement, customerFee, collectDue/refundDue). For
  after-sales cases `priceDifference` = collectDue − refundDue, i.e. POSITIVE = the customer owes — the old
  line read it the legacy way and said «يُرَدّ إلى العميل» for money to collect. Legacy rows keep their sign.
- Tests: `test/browser/shopify-edit-review.cjs` now opens the window (`#appr-win .edit-diff-product`).

## External API for Instinct — `/api/v1` + «واجهة API الخارجية» (Nov 25, 2026 g)

`backend/src/public-api/`. Outside apps (Instinct follows orders and replies on follow-ups) use an
API KEY, never a session. Admin panel: Settings ← التكاملات وواجهات API ← «API» (`api-access.js/.css`,
`#api-access-root`, provider `api` in `STG_PROVIDERS`, card `#stg-api-card` in the data panel).
- **Keys** (`apikeys`, raw): `sk_live_` + 32 random bytes, shown ONCE (create/rotate); only the SHA-256
  is stored (unique index). Each key: sections (`API_SCOPES`: orders · shipping · followups ·
  followups-write · mentions · complaints · inventory · reports), linked user account (notes are
  written as it, mentions to it reach the API), rate limit/min (10–600, in memory), IP allow-list
  (IPv4 CIDR), expiry, phones (`detail` = full only in a single order, `masked`, `full`), webhook URL.
  Status active / paused / revoked (revoke also replaces the hash). History on the key.
- **Panel**: master switch (`apiconfig` `_id:'global'`, read ≤1 s cache → 503 `API_DISABLED`), per key
  pause/resume, section chips switched from the card, settings, rotate, revoke, webhook test, request
  log (filters). Create / rotate / revoke and changing account, IPs, expiry or webhook need the system
  PIN (`verifyVaultPassword`); pause and the master switch do not (emergency stop).
- **Guard** `ApiKeyGuard`: `X-API-Key` (or `Bearer sk_live_…`), scope from `@ApiScopeRequired`, IP from
  `X-Real-IP` (nginx `$remote_addr` — ⚠ never X-Forwarded-For, which the caller can forge). Codes:
  API_KEY_MISSING/INVALID/REVOKED/PAUSED/EXPIRED, IP_NOT_ALLOWED, SCOPE_NOT_ALLOWED, RATE_LIMITED
  (+ Retry-After). Every request — refused ones too — goes to `apirequestlogs` (TTL 90 days; never the key).
- **Routes**: `me`, `orders` (≤31 days; `status`, `confirmation` = KPI-strip buckets, `followup=none|open|no-open|any`,
  `shipping=problem`), `orders/:ref`, `orders/:ref/shipping`, `shipping/problems`, `orders/:ref/followups`,
  `followups`, `followups/:id`, `mentions` (+ `:id/read`), `complaints` (+ category counts), `inventory`
  (ready/reserved/attention/incoming — no prices), `reports/daily` (getReports — no profit). Only writes:
  `POST followups/:id/notes` and `orders/:ref/followup-notes` (newest open follow-up) → `FollowUpsService.addComment`
  as the linked user, `requestId` makes a retry save once. ⚠ No delete/edit/cancel route exists — keep it so.
  ⚠ Responses are built field by field in `public-api.view.ts` (no cost, raw Bosta, receipts).
- **Added Nov 26, 2026** (owner's decision):
  - `POST orders/:ref/followups {note, reason?}` (`followups-write`) → `openFollowup`: a follow-up assigned to the key's
    account + the first note as it. 409 `FOLLOWUP_EXISTS` (+`followupId`) when one is open, 409 `ORDER_CLOSED`
    (cancelled / delivered, `orderClosedReason`), 404 `ORDER_NOT_FOUND`, 400 `NOTE_REQUIRED`. Unknown reason text →
    «أخرى» + reasonOther; default reason = «عملية تأكيد الطلب» before recording, else «أخرى». In-process lock + re-read.
  - `GET orders?include=items` (same `itemsView` as the detail).
  - `GET returns?from&to(≤92 d)&kind&stage&page` (new scope `returns`) → `returns-api.view.ts`. Both systems share
    `returnrequests`: after-sales cases (`workflow.version 2`: requested → approved → shipping → settlement(=received)
    → closed / cancelled; approver = `workflow.approvedBy/At` — ⚠ the top-level `approvedBy/At` on those rows is the
    RECEIPT time) and legacy requests (معلق → معتمد, which books stock + refund at once / مرفوض; `reversedAt`).
    Each row: orderRef, date, amount, reason (label), items, resolution (استرداد/استبدال/مخزن), stage, recordedBy,
    approval {by, at}, received, refund, stock (only once received), reversed.
  - Tests: `test/unit/public-api-returns-followups.spec.ts` (11; revert-checked: dropping the open-follow-up guard fails 1).
- **Mentions**: employee replies on a follow-up Instinct wrote on, and @mentions of its account, are mention
  rows for the linked user → `GET /v1/mentions?since=` or the webhook (cron 15 s, `mention.created`,
  `X-Soulia-Signature: sha256=HMAC(secret, body)`, cursor per key, a failing event is skipped after 24 h).
- Shared: `shared/shopify-confirmation-bucket.util.ts` (`confirmationBucket`) — the assistant now uses it too.
- **Products, sales, purchasing (Nov 26)** — scopes `products`, `purchasing`, `purchasing-write` (implies `purchasing`),
  `purchasing-api.service.ts`: `GET /v1/products` (active/inactive), `/v1/products/sales` (getReports `productProfits` by
  name + previous period, ABC: A = first 80% of units, B = next 15%, C = rest, D = none), `/v1/purchasing/suggestions`
  = purchasing engine `planProduct` + `purchase-suggestion.util.ts` `suggestPurchase`: available = ready − units on
  pending Shopify orders, position = available + incoming, order when ≤ reorder level or < min, qty = ⌈orderUpTo −
  position⌉; `engineQty` beside it; full `calculation.steps`. ⚠ The 44-day rule / assistant are untouched. Supplier id
  falls back to the supplier NAME (most products store the name only). `POST /v1/purchase-orders` → a DRAFT
  (`apipurchasedrafts`, `APO-0001`), never counted as incoming; admins notified («نظام أوامر الشراء الآلية» → the API
  panel). Admin approves in the panel (`/api-keys/po-drafts/:id/approve`, atomic claim, may change qty; 0 drops a
  line) → `PurchaseOrdersService.create` («معلق», supplier price else card). PDF (`/pdf`, quantities only) through
  `ReportsExportService.htmlToPdf` (now exported). No price/cost/score in any API answer (owner's decision).
  Tests: `test/unit/purchase-suggestion.spec.ts` (8; revert-checked: dropping the pending netting fails 2); 32 API +
  8 browser checks on a scratch copy.
- **Order stock analysis (Nov 26)** — scope `stock-analysis`: `GET /v1/purchasing/order-analysis[?refs=a,b]` runs
  `DemandPlanningService.analyzeShopify` (the Shopify page's «تحليل احتياج المخزون») over every pending order or the
  named ones, `persistLog:false`; prices/cost removed, phones in product lists masked, block codes labelled. 9 checks on a
  scratch copy: same orders, queue order, states and shortages as the page.
- **Reports page (Nov 26)** — `reports-api.service.ts`, `GET /v1/reports?period=|from=&to=` (≤ 366 days): `getReports`
  with the expense total computed as `TransactionsController.getReports`, every KPI `{value, previous, changePct}` vs
  the previous period of the same length (a running month vs the same days of last month). Owner's decision: two
  sections — `reports` (sales side, no profit/cost) and `reports-financial` (implies `reports`; adds `financial`:
  profit, margins, expenses, purchases, carrier cost, shipping report, cost/profit per product, stagnant value).
  ⚠ Built field by field — never pass the report object through. `stagnantStock` is `{items, count, totalValue,
  neverSold}`, not an array. 12 checks on a scratch copy: KPIs and financial figures equal the reports page.
- Tests: `test/unit/api-key.spec.ts` (7; revert-checked: rate limit). Verified over the compiled API on a
  scratch copy (dropped after): 53 end-to-end checks + webhook delivery with a valid signature; 23 browser
  checks (ar/en, dark, 390). **Not deployed / not tried on live.** HTTPS is nginx's job; `/api/v1` needs no
  nginx change.

## «مساعد SOULIA» ⇄ External Assistant (Instinct) — Two Targets, Email Out, API Reply In (Nov 26, 2026)

**Permission «استخدام مساعد SOULIA» (`assistant`)** covers the whole chat (system + external). It was
server-enforced but missing from `PERMS` and the Roles page, so no employee role could get it while every
employee saw the button and got 403. Now on the Roles page (group «الرئيسية»), in `PERMS`/`PERMS_AR`, and
`assistant.js` draws the button only for admins or holders (`allowed()`, re-checked on `updateHeader`).
Not granted to any role automatically — the admin decides per role.

One chat, two answerers that never mix. Every message carries `target`: `system` (the system's own
assistant, `POST /assistant/ask`) or `external` (Instinct). Default = system, reset on every panel open
and «محادثة جديدة».
- **Never crossed**: `AssistantService.ask` refuses `target != system` (400 `WRONG_TARGET`); the external
  route refuses anything but `external`. A message sent to the wrong side is never moved — the answer's
  footer offers «اسأل المساعد الخارجي» / «اسأل مساعد النظام», which RE-SENDS the same question (the
  employee's choice). Suggestion chips and options always go to the system side, whatever the toggle says.
  The system log `assistantquestions` now stores `target:'system'` + `chatId`.
- **Chat id**: the conversation was browser-only and had no id; `assistant.js` now keeps
  `{chatId, msgs}` in sessionStorage (`chat_` + 12 random chars; older array-only sessions still load).
- **Out — email** (`backend/src/assistant/external-assistant.*`, `ExternalAssistantModule`, perm
  `assistant`): `POST /api/assistant/external {target:'external', chatId, question ≤1000, requestKey}` →
  raw collection `assistantexternalmessages` (`_id` = `xm_…`, status awaiting|answered, `mail{status
  pending|sending|sent|failed|gave-up, attempts, nextAttemptAt, lastError, log}`) → mailed at once to
  `ASSISTANT_MAIL_TO` (default souliaalerts@gmail.com), subject `[ERP-CHAT] <chatId>`, plain-text body =
  JSON `{chatId, messageId, userName, userRole, question, createdAt}` (exactly these, in order; name/role
  read from the user record) + headers `X-Soulia-Chat-Id/-Message-Id`. Sender = `ASSISTANT_MAIL_FROM`
  (default `SMTP_USER`), display name «SOULIA ERP», over `nodemailer` (`SMTP_HOST/PORT/USER/PASS`, env only).
  Jenkins credential `soulia-smtp` («Username with password»: the sending Gmail + its App Password) →
  `SMTP_USER/SMTP_PASS` in the Deploy stage (optional, like `soulia-live-sync-token`). ⚠ Not a `.env`
  file: compose runs from the Jenkins workspace, which a clean checkout can wipe. ⚠ Each send is an atomic claim (`findOneAndUpdate`
  on mail status) — the request and the 30-s cron never mail twice; a stuck `sending` claim is retaken
  after 5 min. Failure → retry after 1, 2, 5, 10, 30, 60, 120 min (8 attempts) → `gave-up`; the question
  stays «في انتظار الرد» throughout. Same `requestKey` → same message, no second mail.
  `GET /api/assistant/external?ids=|chatId=` returns only the asker's own rows.
- **In — API**: `POST /api/v1/assistant/replies` (new scope `assistant-write`, same key guard, IP list,
  rate limit and request log) `{chatId, messageId, title, summary, tables[{caption, columns, rows}],
  sourceLinks[{label,url}]}` → stored once (update filtered on `reply` absent) → 201; again → 409
  `ALREADY_REPLIED` (+repliedAt); unknown id or a chatId that does not match → 404 `MESSAGE_NOT_FOUND`.
  Limits (`REPLY_LIMITS`): title 200, summary 6000, 5 tables × 12 columns × 200 rows, cell 500, 3000
  cells, 10 links (http/https only — `javascript:` → 400 `REPLY_INVALID`), whole body 90 KB → 400
  `REPLY_TOO_LARGE` (never truncated). Socket `assistant:external-reply {messageId, chatId}` to the asker.
- **⚠ Body-parser errors were a 500 app-wide**: Express refuses JSON over 100 KB (and malformed JSON)
  before any route; `HttpExceptionFilter` turned that into «خطأ غير متوقع» 500 — an API client would
  retry forever. Now `isBodyParserError` → 413 `PAYLOAD_TOO_LARGE` / 400 `INVALID_JSON`.
- **UI** (`assistant.js/.css`): a two-option toggle above the input («مساعد سوليا (النظام)» / «المساعد
  الخارجي (Instinct)»; switching keeps what was typed). Everything external is indigo (`--ai-ext*`, light
  + dark): the question bubble with «إلى المساعد الخارجي», a card named «المساعد الخارجي · Instinct» —
  waiting («في انتظار الرد» + mail state: sent at / retrying / gave up), then «رد من المساعد الخارجي» +
  title, summary, tables, links (new tab, noopener). Replies are read on the socket event and every 20 s
  while any question waits (also after a reload, panel closed → toast). A socket event during a read
  queues one more read. API panel: scope help + developer reference rows/limits/codes.
- Tests: `test/unit/external-assistant.spec.ts` (9), `test/integration/external-assistant.service.spec.ts`
  (10, scratch Mongo 27017; revert-checked: dropping the one-reply filter fails 1, claiming without the
  mail-status filter fails 1), `http-exception-filter.spec.ts` (+3). Compiled API on a scratch DB with a
  local fake SMTP server: 25 end-to-end checks (real nodemailer, subject/From/To/JSON, both refusals,
  401/403/404/400/413/201/409, other account cannot read, request log, rate limit 429, SMTP down → cron
  re-send). Browser: 48 checks over the shipped files (ar light 1440, en dark 1440, ar dark 390).
  **Not deployed; no real SMTP account configured; Instinct's side not tried.**

## Tampering Protection — Temporary Suspension + Alerts (Nov 25, 2026 f)

`backend/src/abuse-guard/` (@Global; `AbuseGuardInterceptor` = APP_INTERCEPTOR, runs after guards
on every write; the global HttpExceptionFilter calls `AbuseGuardService.instance.onHttpError`).
Admins are never counted; `EXEMPT` paths (auth, presence, mentions, drafts, assistant, scans,
movements-page/summary-page, prep-check…) never count. Counters in memory (one process).
- **Strict → suspension** (30 min → 2 h → until lifted; level forgotten after 7 days): 10 refused
  WRITE requests in 10 min (⚠ read 403s never count — screens fetch data they then hide); the same
  write + same body 6× in 10 s → 429 `ACTION_REPEATED` (3 refusals in 10 min → suspend); 150 writes
  a minute; forged fields (`perms`, `roleId`, `isAdmin`, `suspendedUntil`…) — alert, 3rd in a day →
  suspend; uploads > 20 / 10 min → 429 `UPLOAD_LIMIT`, > 40 or 6 rejected files → suspend;
  comments (`checkComment`, NEW comments only — a list that does not grow is an edit): same text
  within 2 min → `COMMENT_DUPLICATE`, > 5 on one record in 10 min → `COMMENT_DENSITY`, > 8 in 5 min
  → `COMMENT_LIMIT` (admins told once), 5 refusals in 10 min → suspend. ⚠ `addInvoiceComment` now
  drops its optimistic comment on failure (it stayed in memory and was re-sent).
- **Alert only** (admins notified + employee warned, throttled 10 min): mass delete/cancel/reject
  (> 5 / 10 min), sale-price edits (> 15), negative stock adjustments (> 10), reversals (> 5), code
  requests (> 8), 3 paging pauses a day (`onBrowsePause`), a write 00:00–07:00 Cairo (once a day),
  every deposit receipt reject / withdraw / deposit undo.
- Suspension = user fields `suspendedUntil/suspendedAt/suspensionLevel/suspensionReason/
  suspensionDetail`; **JwtStrategy throws 423 `ACCOUNT_SUSPENDED`** for a non-admin, so every
  session stops at once; socket `account:suspended`. Lift = security panel «رفع الإيقاف» (same
  `unlock/:userId`, `unlockAccount` clears it, `onLifted` → `account:restored`). Audit types
  `account_suspended`, `abuse_alert`; admins notified by mention «نظام حماية النظام» (→ Users ←
  security panel).
- Page: `abuse-guard.js/.css` (`SouliaAbuse.suspended/restored/warn`) — full-screen notice with the
  reason and time left (closes itself), amber warning bar; `api()` routes any 423 to it.
- Tests: `abuse-guard.spec.ts` (11, clock pinned to Cairo noon — the night rule is time-dependent).
- **Notices read as a title + one line (Dec 5, 2026)**: the stored text («⚠️ تنبيه نشاط مشبوه / الموظف: / النوع: /
  التفاصيل: /api/upload/deposit-receipts/… — الساعة 0») is ⚠ wire format, parsed by `_abuseSysNotice(m)` (index.html,
  beside `_secSysNotice`): title = the kind (`_ABUSE_KIND`, ar/en), line = employee · what the request path was doing
  (`_ABUSE_ACTIONS`, first match; an unknown path → «إجراء في النظام», never printed) · the extra fact (hour «قرابة
  الساعة 12 ص», a count, forged field names); a suspension = name · reason · «حتى 02:30 م». Shield icon, amber / red.
  Used by the mention card, the notification centre (notification-feed.js) and the live toast (security notices
  too, which used to say «mentioned you»). Click: `suspend:` → suspended accounts list, `alert:` → «سجل الأمان».
  Test: `test/browser/abuse-guard-notice.cjs` (ar/en dark; revert-checked).

## Bulk-Browsing Protection + «طلب صلاحية التصفح» + Customer Collection (Nov 25, 2026 e)

- **Depth**: `backend/src/browse-access/` (@Global). Transactions log: first `MOVEMENTS_FREE_PAGES`
  (5) pages, clients: page 1 — unless `movements-browse` / `clients-browse` or an approved grant.
  `POST /transactions/movements-page` page > 5 → 403 `BROWSE_PRIVATE`; searches < 3 chars dropped;
  paging past page 1 counted (`trackPaging`): > 30/hour → 429 `BROWSE_PAUSED` for 15 min, a
  `bulk_browsing` security-audit row and one admin notification. In memory (one process).
- **Request**: `POST /browse-access/request {scope, reason}` (one open per scope), admins notified by
  mention (sender «نظام طلبات التصفح» → click opens approvals); `GET /browse-access/pending`,
  `POST :id/approve {hours: 1|8|24}` / `:id/reject` (admin, atomic pending→decided, employee notified);
  grant = `expiresAt`, read by `canBrowse` (cached 20 s). Collection `browseaccessrequests`.
- **Phones in lists** (movements-page rows, client list rows) masked `010•••••678` without
  `customers-phone-view` (`maskRowPhones`); invoice / client profile keep full numbers. One-time
  migration (d): complaints / shopify-orders / pickup Bosta roles keep them.
- Page: `browse-access.js/.css` (`SouliaBrowseAccess.load/can/lock/renderAdmin`) — lock window «صفحات
  محمية» + «طلب صلاحية التصفح» (pending state shown), approvals section `#appr-browse-requests`;
  `setMovPage`, `_clientsPrivacyNotice`, `_canBrowseMovements/_canBrowseClients`; bulk reference
  check ≤ 20 without browse access. ⚠ `startup-overview` still sends every sale to the browser —
  this limits the UI and the paged API, not a technical user (stage 2, not done).
- **Customer collection** = `sales-collect` «تحصيل المبلغ من العميل», checked on the ROUTE
  (`POST :id/collect`, sales only — Bosta settlement services call `collect()` internally);
  `openCollectMovement` refuses, the invoice-page button is disabled (`_collectLockAttr`). Migration
  (c): roles with transaction / movements / vault / carrier-import / shopify-prepare-ship keep it.
- Tests: `browse-access.service.spec.ts` (6, scratch Mongo 27018), `sales-collect-permission.spec.ts` (3).

## Transactions Log Filters — «فلاتر وترتيب سجل المعاملات» (Nov 25, 2026 d)

`movements-filters` (implies `movements`): date menu, sort menu, advanced-filter drawer, TAG filter,
bulk reference check. Without it: `POST /transactions/movements-page` passes the state through
`stripMovementFilters` (movements-page.util.ts — keeps page/limit/search/type/status/excluded only,
newest first); the page sends the same reduced state (`_movServerState`), the five tools are dimmed
(`_movSyncFilterPerms`, `.is-perm-locked`, reason in `title`) and refuse with a toast
(`_requireMovFilters`). Search, type tabs, columns/view and export stay open. Not granted by
migration. Tests: `movements-filters.spec.ts` (3).

## Client List Privacy — «تصفح قائمة العملاء كاملة» (Nov 25, 2026 c)

`clients-browse` (implies `clients`). Without it `GET /clients?page>1` → 403 `CLIENTS_PRIVATE`
(with or without `q` — a one-letter search would otherwise list everyone; it replaced the old silent
«2 pages for staff» rule). Holders and admins get `total` = full pagination. Page:
`setClientsPage(p>1)` → `_clientsPrivacyNotice()` («صفحات العملاء محمية», «ابحث عن عميل» focuses
the search); the non-browser pager shows page 1 + «›» + a hint (clients-profile.js); a restored page
number falls back to 1. Not granted to anyone by migration. Test: `clients-privacy.spec.ts` (3).
(The `access-roles.spec` «catalog matches» failure on the `assistant` key was fixed Nov 26, 2026.)

## Supplier Identity, Exports & Report Printing, Smart Product Card (Nov 25, 2026 b)

- **Supplier name was sent to everyone.** `canSeeSupplier` (shared/cost-visibility.util.ts) = admin |
  `products-supplier-view` | `suppliers` | `purchase-create/-view/-edit-price`; `maskProductPrivacy`
  (cost + supplier) on `GET /products`, `/products/:id`, `/transactions/inventory`, analytics card;
  search neither shows nor scores by supplier. A save by a non-viewer drops `supplier/supplierId`
  (never wipes it); bulk-update with a supplier → 403. `GET /suppliers` + `/:id` now check the reader
  list (`MANAGED_READERS['/suppliers']`, `products` replaced by `products-supplier-view`) for EVERY
  account; ⚠ `_BOOT_READERS` mirrors it and `_bootMayLoad('/suppliers')` applies to legacy accounts too.
  Product page removes the field (`_prdApplyEditMode` / new-product path); saveProduct never sends it.
- **Smart product card** (`showProductCard`, product page «الأداء» tab): `products-analytics` on
  `analytics/card` + `analytics/search`; button hidden (`#prod-smart-card-btn`, renderProducts).
- **Excel / CSV / report printing**: `data-export`. One gate on `XLSX.writeFile` (`__souliaGuardXlsx`,
  installed when the library loads) + `writeCsv` + report prints (`_GATED_PRINTS`, wrapped on
  DOMContentLoaded). Without it → `requireExportOtp` (manager code); a verified code opens a 60 s
  window (`_exportGrantUntil`). Invoices, AWB and barcode labels stay open (daily work).
  ⚠ Client-side only: the data is already in the browser — this stops casual exports, not a determined user.
- Manual delivery confirmation was already `delivery-manual-confirm` on both layers (single + bulk).
- One-time migration `migratePermsNov25b`: `reports-export` holders get `data-export`. Supplier view and
  the smart card are NOT granted (owner's decision) — give them back per role.
- Tests: `product-edit-permissions.spec.ts` (+4), `product-edit-modes.cjs` (25). ⚠ Pre-existing:
  `purchase-document-permissions.spec.ts` 3 fail on a missing `_invRefreshForPrint` stub.

## Product / Category Edit Modes, Cost Visibility, Delivery Issues (Nov 25, 2026)

- **Delivery issues** (the «المرتجع وصل؟» banner) were JWT-only. Now `delivery-issues-follow` («لم تصل
  بعد»، «إعادة الشحن») and `delivery-issues-close` («استلمت الشحنة»: restock + refund, sensitive) on the
  three `:id/failed-delivery/*` routes; buttons disabled with the reason (`_fdDisabled`). The bulk
  «تأكيد التسليم يدويًا» was already `delivery-manual-confirm` on both layers.
- **Cost was sent to everyone** (hidden by CSS only). `shared/cost-visibility.util.ts` `canSeeCost` =
  admin | `products-cost-view` | `purchase-edit-price` | `purchase-create`; `maskCost` strips
  buyPrice/avgCost on `GET /products`, `/products/:id`, `/transactions/inventory`; `maskAnalyticsCost`
  on the product analytics card; global search drops «شراء». ⚠ Frontend mirror `_canSeeCost()`.
  ⚠ Still sent elsewhere (demand planning, purchasing engine, assistant, inventory breakdown) — not done.
- **Product edit modes** (`products.controller` PUT, rules on what CHANGED via `changedFields`):
  `products-edit` direct · `products-edit-otp` with a manager code · `products-price-sell` alone =
  sale price only · none = view only. Sale price needs `products-price-sell`, purchase price
  `purchase-edit-price`, in every mode. `request-edit` now needs an edit permission.
- **Manager code** = `DiscountOtpService.requestRecordEditOtp/consumeRecordEditOtp`, kind
  `record-edit`, `editTxId` = `entity:id`, `txType` = approved field names; spent once, refused if
  the save touches another field, given back if the save fails. Route
  `POST /discount-otp/record-edit-request`. Frontend `manager-otp.js/.css` (`SouliaManagerOtp.ask`,
  4-box entry) and `_editPut(entity,id,body)` (sends ONLY changed fields + otpId) — product page,
  categories, collections (`categories-edit-otp`, same rule on both controllers).
- ⚠ `_diffRecord` (index.html) ≡ `changedFields` (server): never-set ≡ form default (0, false, '',
  [], {}, size «standard») — without it untouched fields asked the manager to approve non-changes.
- Product page: `_prdApplyEditMode` — notice, read-only fields, price fields locked per permission.
- **One-time migration** `AccessRolesService.migratePermsNov25` (marker in `permissionmigrations`, so a
  later narrowing survives restarts): products-edit → +price-sell; products without edit →
  +edit-otp; purchase-edit-price/-create → +cost-view; delivery-manual-confirm / pickup-bosta/-move →
  +both delivery-issue keys. Verified on a scratch DB (second run = null).
- Tests: `product-edit-permissions.spec.ts` (14; revert-checked: dropping the field check fails 1),
  `product-sku-ui.spec.ts` (7), `product-edit-modes.cjs` (17), roles/users/pickup suites unchanged.

## Pick-Up Permissions Split — `pickup-orders-edit` → five actions (Nov 24, 2026)

`pickup-orders` (view board, open cards/invoices, comment) + `pickup-orders-prepare` (scan, «تجهيز بدون
مسح», approve preparation, prep-check, edit-ack) · `-move` (pending→prep, move/merge/split groups, to
Ready and back, run date, tags, card item edits) · `-cancel` (back to Pending, delete group/run) ·
`-bosta` (send to Bosta, AWB print record, pickup requests, COD confirm) · `-bosta-cancel` (cancel a
sent shipment — server route only, sensitive). Each implies `pickup-orders`.
- Server: per-route `@RequirePerms` (transactions/bosta/inventory-units/packs controllers);
  `core/pickup-access.ts` `hasPickupAction/assertPickupEditable(user, action)`. The old key is still
  honoured (PermsGuard `LEGACY_PERM_ALIASES`, `hasPickupAction`, `normalizeRolePermissions` converts it).
- `AccessRolesService.onModuleInit` → `migratePickupEdit`: every role AND account holding the old key
  gets all five (nobody loses access; idempotent). Verified on a scratch DB. ⚠ Existing roles (e.g.
  «المخزن») therefore keep all five — narrow them on the Roles page; only NEW databases get the narrower
  defaults (warehouse = prepare; fulfillment = prepare/move/bosta; manager = all).
- Frontend: `_puCan(action)` / `_puRequire(action)` (index.html, mirrors pickup-access.ts); `_puCanEdit()`
  = any action. Every action button carries `data-pu-edit="<action>"`; a missing action dims it
  (`body.pu-no-<action>`) and its click names the permission. Context menus: «back to pending» items
  follow `cancel`. `_bsfMaybeOffer` offers «send to Bosta» only with `bosta`. Comments are open to viewers.
- Roles page: own section «التجهيز والشحن» (with the two delivery-confirmation keys), catalog text.
- Tests: `pickup-permissions.spec.ts` (route ↔ action, others refused, legacy honoured, each page
  function asks its action), `pickup-permissions.cjs` (+ prepare-only / move-only scenarios).

## New Account Welcome + Tour — «جولة تعريفية» (Nov 24, 2026)

An account created from the user window (`POST /users`) gets `onboardingPending: true`; existing
accounts never see it. The flag rides the login / `GET /auth/me` payload (`buildAuthUserPayload`).
After the splash (`dismissSplash` → `SouliaOnboarding.maybeStart`, waits while any window is open)
`frontend/public/onboarding.js/.css` shows a `<dialog>`: welcome (name, role) → what SOULIA is →
the sidebar sections this account may open (`_navItemAllowed`; a card opens that page) → its
permissions grouped like the Roles page with each one's limits (`SouliaRBAC.permName/permInfo` —
⚠ never `/roles`, which is admin-only) → tips. Finish, skip, Escape or a section card →
`POST /users/me/onboarding-done` (`markOnboarded`, conditional, sets `onboardedAt`). Profile menu
«جولة تعريفية» (`#pm-tour`) replays it and writes nothing. Also in the user window (same day):
photo upload (`purpose:'avatar'` on `/invoice-images` → `compressAvatar`, 256px square ≤40 KB),
password + confirmation with an eye on each and a 4-step strength meter (save refused on mismatch).
Permission names/details: `catalog` in `roles-permissions.js` (ⓘ popover on each row).
Tests: `test/browser/onboarding-tour.cjs` (23), `roles-permissions.cjs`, `users-roles-unified.cjs` 46/46.

## Security Hardening — Round 1 (Nov 24, 2026)

- **No JWT fallback secret**: `auth/jwt-secret.util.ts` `requireJwtSecret` — a missing `JWT_SECRET` stops
  the server at start-up (was: silently signed tokens with a secret written in the repo). The value itself
  is unchanged, so nobody is logged out. Rotating it and the Mongo password is still open
  (`SECRETS_MIGRATION_PLAN.md`, phases 2+).
- **No plain-text passwords**: `plainPassword` removed from the schema, create and update; existing copies
  are `$unset` by `UsersService.onModuleInit` (idempotent); a restore drops it from old backups. The Users
  page's password column, phone-card line and «الحالية» reveal in the user window were removed — a forgotten
  password is reset. Login always used the bcrypt hash only. ⚠ Old backup FILES on disk still contain it.
- **User lists send no credential**: every user query in `UsersService` selects `SECRET_USER_FIELDS`
  (`-password -plainPassword -totpSecret`); `GET /users` used to send the bcrypt hash and the TOTP secret to
  the browser. TOTP/login read through `findById`/`findByUsername`, which stay unfiltered.
- **nginx security headers**: `nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy`. ⚠ nginx ignores
  server-level `add_header` in a location that has its own — every such location repeats the three lines.
  Print iframes use `srcdoc`, which these headers do not affect.
- Deliberately NOT changed: login throttle (the backend sees nginx's IP for everyone — a lower limit would
  lock the whole office out together; per-account lockout already exists), CORS (Bearer tokens, same-origin
  through nginx — little to gain), supplier write perms (already enforced for role accounts by
  `managed-role-access.ts`), HSTS (TLS termination not verified).
- Tests: `test/integration/users-credentials.service.spec.ts` (4, revert-checked: dropping the list filter
  fails 1); `users-roles-unified.cjs` 46/46.
- **Wrong passwords pause sign-in, never disable the account** (same day). 4 wrong passwords used to set
  `isActive:false` — anyone typing «admin» could shut the admin out (open sessions included, JwtStrategy
  refuses a disabled account) until another admin re-enabled it. Now `auth/login-lockout.util.ts`: new
  sign-ins wait 15 → 30 → 60 min (level forgotten after 24h), checked BEFORE the password (the right
  password is refused too while it runs), `isActive` untouched. User fields `loginLockedUntil`,
  `loginLockStartedAt`, `loginLockLevel`; `startLoginPause` is conditional on the count so simultaneous
  attempts start one pause. Success clears it; admins are notified; the security panel lists it («فك
  الإيقاف» → the same unlock route, which clears it). The message has no 🔒, so the login form shows it
  inline instead of the disabled-account banner. ⚠ Vault-PIN and OTP lockouts (signed-in users only) still
  disable — deliberately unchanged. ⚠ An attacker can still keep one account's NEW sign-ins paused (4 tries
  an hour); a per-IP limit needs the real client IP first — `extractIpFrom` takes the FIRST X-Forwarded-For
  entry, which the client can forge (nginx appends). Not fixed yet: depends on what sits in front of nginx.
  Tests: `test/integration/login-lockout.service.spec.ts` (6, revert-checked: disabling again fails 4).

## Orders the Courier Already Has Stayed in Prep/Ready Groups (Nov 23, 2026)

#3198/#3201/#3204: sent to Bosta from the prep workspace (stays 'Preparing' on purpose), collected
Nov 19, delivered Nov 21 — then a «نقل للجاهز» on Nov 23 moved them into ready group 131-23NOV. The
card left them out (they count as shipped), the window listed them: 39 vs 35.
- One rule, `shared/courier-collected.util.ts`: Bosta PICKED_UP / IN_TRANSIT / OUT_FOR_DELIVERY /
  CUSTOMER_POSTPONED / FAILED_ATTEMPT / DELIVERED / RETURNED = the courier has the parcel.
  `courierCollectedUpdate` moves the order to 'Shipped' (ref `SH-<collection day>`, day from Bosta's
  `collectedFromBusiness`, else timeline code 21/23) from Pending/Preparing/Ready/Picked-Up — the
  status sync used to promote only from 'Ready'. Never touches Shipped/Delivered. Board stage only.
- `confirmPickup` leaves such orders out (`skipped` in the reply; all skipped → 400 naming them;
  the write filter also excludes them). The five frontend callers expect `ids − skipped`
  (`_puConfirmExpected`) and name them (`_puConfirmSkippedNotice`).
- Ready window = the card: `_puReadyCardOrders(key)` (Ready/Picked-Up, same ref, not taken by the
  courier) in `openPuCardOrdersModal` and `_pucoGetGroup`.
- Repair: `POST /transactions/backfill/courier-collected-board` (admin, dry run unless
  `{dryRun:false}`, conditional writes, history `courier-collected-repair`). Admins see a notice on
  the pickup board (`#pu-courier-stuck`, `_PU_COURIER_HAS` ⚠ mirrors the backend list) → preview →
  confirm. Local copy: 13 orders (4 recent + 9 from Aug). **Not run yet — local or live.**
- **The shipped card's date = the day the courier collected the parcel**, read from Bosta
  (`bostaCollectedAt`: `collectedFromBusiness`, else timeline 21/23; ⚠ only from a "Send" (type 10)
  record — a stored "Return to Origin" record carries the RETURN pickup, #2281). `shippedAt` used to
  be when we first heard of the pickup (a late sync put #3202, collected Nov 19, under Nov 23). The
  status sync now corrects it (`collectedDateCorrection`), and the repair lists the wrong days
  (kind `date`, cancelled orders too). Local: 14 wrong days.
- **A shipped day keeps its parcel count**: board feeds leave cancelled/archived orders out, so a day
  lost a parcel when one was cancelled after pickup. `GET /transactions/pickup-orders/shipped-history`
  returns those (18 locally); the frontend keeps them in `_puShippedHistory` (marked
  `_shippedHistory`), adds them ONLY to «تم الشحن» groups built from `_pickupOrders`, labels them
  «ملغي بعد الشحن» and leaves them out of every money total (`_puShippedMoney`).
- Admin notice count = the repair's preview (`_puLoadCourierRepairCount`, one dry run per 5 min).
- **Money on every pickup-board total** (pickup-daily-shipping.js): `_puOrderValue(o)` = the invoice
  total, except an exchange replacement = total − `afterSales.creditApplied` (the returned piece's
  value, paid on the original invoice; local: 5 of 7 replacements are worth 0) and a cancelled-after-
  pickup parcel = 0. Used by every group card, column header, KPI, run table, edit-run list and the
  runs export. `_puGroupDueHtml` adds a quiet grey line «للتحصيل N» (Σ remaining; full wording in `title`) INSIDE the
  total's block — ⚠ single line that truncates (`min-width:0` + ellipsis): a plain `nowrap` widened the
  prep/ready grid column and pushed the total out of the card — when it
  differs (131-23NOV: 83,754.5 value vs 54,553.5 to collect). Per-order lines keep the invoice total.
- **Exchanges in «تم الشحن»**: counted in their pickup day like any parcel, tagged «استبدال», and a
  delivered replacement reads «تم الاستبدال» (Bosta ends an exchange «RETURNED» once the old piece
  comes back). Their pickup day: `workflow.shipment.collectedAt` (Bosta's time from the case webhook,
  type 30 accepted) else the case history's first collected event (`afterSalesCollectedAt`), written to
  the replacement/bundled sale as `shippedAt` by `projectAfterSalesShipment`; old ones via the repair
  (kind `exchange-date`, 5 locally). An original order with a return/exchange request gets «عليه طلب
  استرجاع/استبدال» (`_puAfterSalesTagHtml`, from `returnRequests` + `afterSales.shipments`) — a mark,
  never another parcel.
- Tests: `test/unit/courier-collected.spec.ts` (8), `test/browser/pickup-courier-collected.cjs` (21).

## Sidebar — Animated Groups, One «You Are Here», Collapsed-Rail Panel (Dec 6, 2026)

Owner: «طريقة عرض أفضل للقوائم والتابات الداخلية عند الفتح والغلق». `navigation-shell.css` (end) + `.js`, `buildSidebar`.
- A group (`.nav-sub` > `.nav-sub-inner`) opens/folds by height (grid `minmax(0,0fr)` → `1fr`, ⚠ `overflow:hidden` on
  `.nav-sub` or the inner padding spills and the menu stops fitting 768px); closed = `inert` + `aria-hidden`, never
  `hidden` (`_syncSidebarGroup`). Caret turns (RTL 0 → −90°, LTR 180° → 270°). A tree line runs under the parent icon.
- Inside an open group the PAGE row has the fill + a marker on the tree line; the parent only tints its name (no second
  fill). Folded with the page inside → the parent takes the fill. The group's total badge fades while open.
- Badges are `direction:ltr` («+1» not «1+»), so they are pushed to the row end with PHYSICAL margins per `dir`.
- Section names show only when the window is ≥900px tall; below, hairlines (the menu fits 1440×768 without scrolling).
  The customer section is «العملاء / CUSTOMERS» (it held «خدمة العملاء» twice).
- Keyboard: ↑/↓/Home/End over visible rows; →/← (by reading direction) open/fold a group or enter / leave it.
- Collapsed rail: hover/focus an icon → its name (`.shell-flyout.is-label`, the native `title` is removed while collapsed);
  a group → its pages in a panel beside the rail (click pins it and focuses the first page, ↑/↓, Escape returns focus
  without reopening, scroll/resize/outside click close). ⚠ `right:` uses `documentElement.clientWidth` (innerWidth
  counts the scrollbar). Tests: `test/browser/sidebar-groups.cjs` (66, ar / en dark), `navigation-shell.cjs` (83, now
  passes «fits laptop height»), `customer-service-navigation.cjs` (updated: 3 pages; `reports` opens after-sales).

## Pickup Board «معلّق» — Sale / Exchange Sections, «#ref» Opens the Invoice (Dec 6, 2026)

`_puBuildPendingTable`: pending orders sit under two headings, «بيع» then «استبدال» (`_puPendingKind` = `isMovExchangeSale`,
`_puKindIcon`: bag / ⇄, count), each row with the same icon before the client. Shift-range follows the visual order
(headings are not `.pu-pt-row`). The number is a button «#ref» (column 80 → 96px) → `openOrderView(id, o)` without ticking
the row. ⚠ `openOrderView` now takes the order object as a fallback: the board's orders are often not in `transactions`,
and it used to do nothing; the invoice page reads the full record by id. Test: `test/browser/pickup-pending-ref-link.cjs` (24).

## Prep Workspace — «طاولة التغليف» + «لا تنسَ البوليصة» (Dec 10, 2026)

Owner-approved design (canvas «Pickup prep workspace — redesign plan»), phase 1 = interface only.
`frontend/public/prep-bench.js/.css` (`window.SouliaPrepBench`, classes `pwb-*`). ⚠ Display only: it reads the
order + the picking summary the screen already loaded (`_pwBarcodePickStates`) and writes nothing; no id, function or
request of the workspace changed.
- **Where**: the top of the notes column (`.pw-side`, first thing in `_pwRenderWork`'s aside), prep column only — ⚠ NOT
  beside the scan station: the station is one 56 px row and a 200 px bench there pushed the products down 150 px
  (`prep-workspace-compact.cjs` «products start high»). ≤1200 px (notes stack above the items, max 170 px) it is one
  compact row: status + slots, no scene.
- **Full-screen layout (owner, Dec 10, 2026)**: `prep-studio.css` (loaded LAST, every rule scoped to
  `#pu-card-orders-modal[data-workspace="prep"]`): full screen — orders list (start) · products (middle, the largest) ·
  packing bench + instructions (end, 310px; the bench opens `.pw-side` again). The scanner is ONE slim row above the
  products (`.pws-station`: next item · scan bar · counters · remaining; owner: «Scan next» was too big), progress and
  results under it in page order (no fixed grid rows — they left empty rows). Cards: vertical, the whole photo in a
  SQUARE frame (`aspect-ratio:1`, `contain` — owner: «FIT»), «N ×» and «امسح الآن» (`.pws-next`) on the photo's top
  corners, a large check when done; the grid gets `--pws-n` = item count and is never wider than N cards of 400px,
  centred; `pws-lg` (1–4) · `pws-md` (5–8) · `pws-list` (9+, one row each). Bottom buttons carry labels (`.pws-lbl`).
  ⚠ `.pw-item-pic` is left-to-right, so its corner labels are placed by PHYSICAL side per `html[dir]`.
  ≤1240px the scan bar drops under the next item; ≤860px the old one-panel phone flow. No id, function or request changed.
- **The mailer drawn like the real bag (owner, same day — from «Soulia-Flyer-Design.html»)**: `bagHtml()` in prep-bench.js,
  one builder for the current bag and the departing one (each keeps its own `f-flyer|f-box` + `z-s…z-xxl`). White
  polyethylene film (gloss, irregular highlights, wrinkles, heat-sealed edges), charcoal lining in the spread mouth, a
  raised adhesive flap with its release liner; the film bulges with `--pwb-fill` (pieces in ÷ pieces); sealed = the flap
  folds over the mouth and the seam shows. The OFFICIAL wordmark `soulia-label-logo.svg` (drawn white → CSS mask in
  #1f4d36) centred on the film; the size mark (the size's code) bottom-left and the order label bottom-right — by PHYSICAL
  side (the label is left-to-right, so logical insets flipped it onto the size mark). Five drawn sizes S…XXL: a configured
  size takes its own code when it is one of them, else its rank (`drawnOf`). Each new piece: a 56px copy of the card's
  photo flies to the mouth and slips behind the front lip (clip-path), the in-bag thumbnail drops in after it
  (`fly()`, `.pwb-fly`, off under reduced motion). Kraft box unchanged in look. `prep-bench.cjs` now 102 (revert-checked).
- **Round 3 (owner, same day)**: order card = the order number large (Inter 800, no pill), the customer under it, the
  total small and muted; «استبدال / استرجاع» (`AfterSales.orderBadge`) a solid blue pill and the TAGs a pill in their
  own colour with a dot, together in `.pws-oc-chips`. Product photos FILL their square frame (`object-fit: cover` —
  owner: the side bands looked empty). A finished product turns softly black and white with a large white check on a
  green disc. Per-piece marks are true circles: dashed = waiting, green + check = scanned, amber + check = prepared
  without a scan (⚠ scan-station-redesign.css styles the filled states as rounded squares through
  `.pw-piece-progress … i:is(.matched,.skipped)` — the override uses the same selector; prep-studio.css loads later).
  The scan bar is one short line (next item · ready + «إدخال باركود يدوي» · remaining); the work area is dotted graph
  paper (`.pw-work` background; `.pw-body2` / `.pw-items-wrap` transparent so it shows everywhere).
- **Round 4 (owner, Dec 11, 2026)**: the scan bar moved INTO the order header (`.pws-station.is-in-head`): from 1501px it is
  a compact unit (≤540px) grouped with «تحضير» at the header's end — stretched across a wide screen it read as one empty
  slab; below 1501px it takes its own row under the customer. The header always wraps; the customer block keeps ≥360px,
  and the «review the items» note takes its own line, hidden while the scan bar already says it (it crushed the customer
  details into a narrow column).
  Card meta is one line (`.pws-meta`: SKU · unit price · total). Card foot is one row: 34px dashed piece circles · count ·
  a small «بدون مسح» pill (full wording in `title`). The done check is a 64px green disc with an opaque white ring and a
  drawn check, centred by PHYSICAL sides — ⚠ an `inset-inline-*: auto` written after `left:50%` cancels it inside the
  left-to-right photo box. Header button reads «تحضير» (locked: white + a conic progress ring `--pw-tick-p`, count
  chip) → «اعتماد التحضير» (solid green, a soft breathing glow); «نقل للجاهز #ref» / «نقل N للجاهز» with an arrow that
  slides on hover (full sentences kept in `title`, translation keys unchanged). «استبدال» on order cards is plain blue
  text + icon (no pill). The flyer's mouth is light (no dark lining). Packing types gain «شنطة بيضاء كبيرة» (`tote`, a
  large white shopping bag with two handles; fixed — no sizes, never suggested; handles close together when sealed).
- **Window size + right-click quick actions (owner, Dec 11, 2026)**: `#pw-winsize-btn` beside × (⚠ NOT class `pw-x` —
  `pickup-card-workspace.cjs` closes with the first `.pw-x`) toggles `.pw-windowed` (centred window ≤1480×920 over the
  board; remembered per user, `_colsPrefKey('soulia_pw_windowed')`, applied by `_pwApplyWindowSize()` in
  `openPuCardOrdersModal`; hidden ≤860px). Right-click anywhere in `#pw-work` except fields / links / order cards →
  `_pwQuickActions`: edit order (`_pwQuickEdit` → the usual `openEditMovement` ON TOP of the prep window, which stays open;
  the row is added to `transactions` first because `openEditMovement` returns silently for an id it does not hold) ·
  message the customer on Vrobo (`_fdVroboUrl`) · open in Shopify admin · view invoice · copy number / phone · window size.
  A saved edit calls `_pwRefreshAfterEdit(id)` (both save paths) → `_rtFetchTx` → the prep window repaints with the change.
  ⚠ `_puCtxScroll` now closes a menu only when the right-clicked element moved (`el._anchor`) — the prep window's repaint
  restores its scroll and fired a scroll event that closed every menu at once. Manual entry inside the header bar keeps
  its height: the nine boxes replace «امسح التالي» on the same row, no hint, no mode button (typing a letter or a tenth
  digit switches to full barcode by itself). Test: `test/browser/prep-quick-actions.cjs` (26; revert-checked: the old
  scroll rule fails it).
- **Internal comments = a compact chat card (owner, Dec 11)**: in the prep side column `.pw-note.is-thread` no longer
  fills the column (`flex:none`; it was `flex:1` from index.html): rounded 18px card, comments as bubbles beside a 24px
  avatar (latest tinted green), list ≤260px then scrolls, @ / product as round icons, the field a rounded pill with a round
  send button. CSS only (prep-studio.css), scoped to `.pw-side`.
  The comment count is a small red badge (#e5484d) wherever it shows in the prep window: on the chat icon's corner,
  in the header's «راجع التعليقات الداخلية» button, and on the order cards (`[data-pw-cmt-n]`).
  The quantity badge on each product photo says the unit (`.pw-mult-u`): «1 قطعة · 2 قطعتان · 3 قطع · 11 قطعة» /
  «1 unit · 3 units»; in Arabic the badge reads right to left.
- **Card round 5 (owner, Dec 11)**: the quantity badge is «2×» (`.pw-mult-q`, `dir=ltr`) + a small unit word, frosted glass
  on the photo. ⚠ **The location pin was removed: the badge IS the location button** (`.pw-mult.pw-location-toggle`,
  role=button, Enter/Space) — `pwToggleItemLocation` finds the first `.pw-location-toggle` in the card front, so the badge
  must keep that class (a `place-items` reset there killed the badge's baseline alignment). Every card has the same three
  rows that never wrap (`.pw-item-body` is container `pwcard`): name (one line) · SKU + unit price (`.pws-unit-price`,
  hidden under 360px) + total · circles + count + «بدون مسح» (status words hidden under 320px; 4+ circles shrink to 22px;
  scanned codes not listed). The header's scan bar and «تحضير» are both 52px, radius 14 (the progress line sits on the
  bar's bottom edge). ⚠ `pickup-prep-lock.cjs` now waits for the window's `.active`: the window focuses × one frame after
  opening and raced the test's «focus moves to the button».
- **Line ids kept across an edit (Dec 11, 2026)**: `validEditItems` dropped `lineId`, so after any Shopify-sale edit every
  line looked new — the prep notice listed every product as «حُذف» + «أُضيف» (owner: «added 2 Riva, it says I removed
  NEST») and pieces already scanned were released. `shared/line-identity.util.ts` `carryLineIds(stored, next)`: an
  incoming id is kept only if a stored line has it, same code, claimed once; an id-less line takes the stored id of the
  same code when the pairing is unambiguous; anything else gets none. Used in `TransactionsService.update()` and the
  pending-order edit (`prepareOrderEdit`); `validEditItems` now passes `lineId` as a key. Test:
  `test/unit/line-identity.spec.ts` (5, incl. the notice diff; revert-checked: 4 fail without the rule).
- **Manual code entry fixed (same day)** — it could never send a U code: (1) barcode-input.js switched to «full barcode»
  on the NINTH digit (now only on a digit typed after the ninth box is full) → the input held «123456789» and Enter sent
  nothing; (2) a re-render while typing rebuilt the nine boxes and the old widget's submit check stayed on the form,
  blocking every submit (now it ignores a detached input; `_pwUpdateWork` also keeps an open `.pw-manual-form` as it is);
  (3) building the boxes moved the focused input and lost the cursor (it is handed to the first box now). This file is
  shared — sales and inventory scanners get the fixes too. Test: `test/browser/prep-manual-entry.cjs` (20, ar/en;
  revert-checked: the old ninth-digit rule fails it). Layout tests: `prep-bench.cjs`, `prep-workspace-compact.cjs`.
- **Bag**: a mailer (or kraft box) with an open mouth; each handled piece (scanned or «تجهيز بدون مسح») drops in
  (last 5 photos + «+N»); label on the front = `#ref`, client, COD. One slot per piece under it («في الكيس 1 من 2»,
  max 12 + «+N»). Seals (flap folds) when the order is approved. ⚠ A Bosta order stays selected through send + print
  (`waitForPrint` in `_pucoTickOrderImpl`), so it seals in place; when the workspace then moves to the next order the
  sealed bag leaves on the belt while the new one arrives (`departing`, ≤1.3 s, only for an order approved on this
  screen within 2 min). ⚠ `_pwUpdateWork` morphs same-order renders: images are keyed by their piece number (first
  class `pwb-p<n>`) so only the new one is inserted, and `is-new` is held 600 ms (`dropped`) — removing it on the
  next quick render cut the drop short.
- **Packaging** (phase 2, same day): the chip reads «مقترح: فلاير M · 35 × 45 سم»; it opens the type + the configured
  sizes; a choice stays on this screen for that order (memory only, never saved). A line under the chip only when
  something is off: «تقديري · بيانات التغليف ناقصة لـ N قطعة» (amber), «لا يوجد مقاس يتسع…» (red); the normal reason
  («حسب أبعاد القطع») is in the chip's tooltip — a permanent line made the bench taller than the notes column allows.
  No sizes in Settings → the phase-1 count rule (≤2 M, ≤4 L, else box L) with «أضف المقاسات من الإعدادات».
  - **Rule** `frontend/public/packaging-suggest.js` (`window.SouliaPackaging`, also `require`d by the unit test): one
    product per piece; packed size = «بيانات التغليف», else the product's own custom `dimensions`; pieces stacked —
    footprint = the largest two sides, thickness = Σ smallest sides, + margin each side; a flyer fits when
    (A + T + 2m, B + T + 2m) fits (width, length) either way; a box when the three sorted sides fit; rigid → box
    (rule), more pieces than `maxFlyerPieces` → box, too heavy → next size (rule); the SMALLEST that fits, flyer
    before box; nothing fits → the largest + `none`; nothing measured → by count among the configured sizes.
  - **Settings ← الشحن ← «مقاسات التغليف»** (`#stg-packaging-card`, `packaging-settings.js/.css`, admin): add / edit /
    turn off / delete flyers (W × L) and boxes (W × L × H) with a code, name and max weight; rules (margin, max pieces
    in a flyer, rigid → box, overweight → bigger) saved on change. ⚠ The shipping inner page shows only the cards in
    `STG_INNER_PAGES.shipping.targets` — the new card had to be added there or it stays `display:none`.
  - **Server**: settings `packagingSizes` (`[Object]`) + `packagingRules` (`Object`), checked by
    `shared/packaging.util.ts` `cleanPackagingSizes` / `cleanPackagingRules` in `updateSettings` (kind, code unique per
    kind, sizes required, 0–500 cm, 0–200 kg, ids kept/made). Product `packing {length,width,height,weight,rigid}`
    (`Object`, `ProductPackingDto` on create/update, null clears) cleaned by `cleanProductPacking` in create, update,
    the staff edit request and its approval; label «بيانات التغليف» in both TRACKED/FIELD maps.
  - **Product page**: spec card «بيانات التغليف» (`#pm-packing-picker`: L × W × H cm, weight kg, «صلب لا يُطوى»).
    ⚠ `_pmReadPacking` builds the object in the server's key order and 0.1 rounding and returns null when empty, so an
    untouched card is never a change for `_diffRecord` / `changedFields` (manager-code edits). Not in Excel export/import.
- **Hide**: × → a small «التغليف» button; remembered per user (`_colsPrefKey('soulia_pw_bench_hidden')`).
- **Order list**: a progress line «1 / 2» on each card whose pieces are known (`queueHtml`, kept current by
  `syncQueueRow` after each scan — the list is not redrawn per scan).
- **Product photo** in the prep cards is now `object-fit: contain` (the whole photo), replacing the Nov 26 crop.
- **«لا تنسَ البوليصة»**: `printBostaAwb` is wrapped (`__pwbWrapped`); a label printed while the prep workspace is open
  (button, ⋯ menu, send-to-Bosta dialog) shows ONE short line (owner, Dec 11): a drawn waybill mark · «ضع البوليصة على
  #ref» · an amber «تحصيل X» pill when something is due · «✓ تم». 6 s, paused on hover (3 s after). z-index 100003.
- Fixed here: `_pwSiblingNoteHtml` threw «idx.get is not a function» when `_unshippedSiblingIndex` (lazy Shopify
  bridge) was still a Promise while `_unshippedSiblingsFor` was already real — skips the note until both are.
- Tests: `test/unit/packaging.spec.ts` (13: the rule, cleaning, validation pipe, change parity; revert-checked: dropping
  rigid → box fails 1), `test/browser/packaging-settings.cjs` (39: settings card ar / en dark / 390, product page),
  `test/browser/prep-bench.cjs` (92, ar/en, 1440 / 1100 dark / 390; nothing written). Existing prep suites pass
  (lock, compact, scan-sound, edited, bosta-later, sort, multi-select, context-menu, permissions, location-flip).
  ⚠ `pickup-preparation-flow.cjs` «feedback preserves typed input» fails with the bench removed too (pre-existing).
  Not tried on live.

## Prep Window: Several Orders at Once + «تم الشحن» Drawn Lazily (Nov 23, 2026)

**Multi-select in a prep group window** (`pwOrderClick`, `_pwMulti`): Ctrl/⌘+click toggles an order,
Shift+click selects a range; a bar states «N طلبات محددة». Right-click on a selected order (or the
bar's «إجراءات») → `_pwMultiCtx`: move to a NEW group (`puSplitOrdersToNewGroup`, split-prep with all
ids; disabled when every order is selected), move to an EXISTING group (`puMoveOrdersToGroup` →
`POST /transactions/pickup-orders/move-prep` = `mergePrepGroups(…, wholeGroup=false)`: the ids must
all still be in the source, the target keeps its identity, «prepared» ticks kept, live event
`merge-prep`), TAG all of them (`_puOpenTagPicker`), back to pending (`/pickup-orders/undo`). The
single-order menu also lists the other groups as targets. ⚠ Escape first clears the selection (both
Escape handlers). Plain click = back to one order. Tests: 2 cases in
`test/integration/transactions.service.spec.ts`, `test/browser/pickup-prep-multi-select.cjs` (21).

**«تم الشحن» draws only the newest 8 days** (`_puRenderShippedCol`): older days are appended in
batches of 8 when the column is scrolled to its end (IntersectionObserver on «عرض أيام أقدم (N)»,
also clickable). A card's totals / «المطلوب تحصيله» are computed only when it is drawn; the column
count and header total still cover every day (one cheap sum). A live repaint keeps the days already
opened; a search/filter change starts again from the newest 8 (searching still covers every day).
Measured on the local copy (1,112 orders, 61 shipped days): board repaint ~35 → ~23 ms, shipped
column 1,868 → 249 elements, page 2,585 → 966. Test: `test/browser/pickup-shipped-lazy.cjs` (11).

## Purchasing Engine — `purchasing-engine/` (Nov 23, 2026)

A separate, read-only service behind the assistant's «خطة الشراء الذكية», «تقرير محرك الشراء» and «ليه
مقترح/مش مقترح شراء X». **It has NOT replaced the 44-day reorder suggestion** — the owner's rule: only after a
backtest shows it is better, and the first validation says the current rule still earns slightly more.
- `engine.util.ts` (pure, tested): daily demand ledger per product → stock balance rebuilt day by day (out-of-stock
  days are censored, not zero demand; «الصنف غير متوفر» cancellations count as lost demand) → 8 forecasts (MA 7/30/
  60/90, weighted 30, SES, Holt, Croston-SBA) → rolling-origin backtest at horizon lead + 7 days picks the lowest
  WAPE → (R, s, S) policy: safety = max(z·σ of backtest errors, their 95th percentile, Poisson 95% − μ);
  s = μ(L+R) + safety, S = s + one week, ≥ minimum → priority = margin protected per EGP net of holding.
  ⚠ The first version reordered on lead time only and used a normal σ: it served 84% of demand. Protection must
  cover lead time + the review week, and slow sellers need the Poisson/empirical floor.
- Owner's parameters: service 95%, no budget (rank only), holding 2%/month, lead time per supplier = median of
  PO created → receiving invoice (linked conversion or the oldest-PO match of an unlinked invoice). Local: Talla
  Home 5 d (9), Dream Bazaar 3 d (2), others the overall median.
- `purchasing-engine.service.ts`: flows classified exactly like `getInventory` — ⚠ keep in step; the validation
  checks the rebuilt balance equals the system balance (local: 123/123) and ledger units = sales-report units for
  30 days (541 = 541). `incoming()` (moved here from the assistant) holds the incoming rules. Routes
  `GET /purchasing-engine/plan|validation` (admin, `purchase-create`, `purchase-view`, `inventory`). Cached 10 min.
- Validation (local, last 91 days, 79 products): current rule 93.5% served / avg stock 274k / net 1,032k; engine 95%
  91.6% / 150k / 1,003k; margin-optimal service per product (newsvendor) 92.6% / 180k / 1,017k. Forecast error
  56% vs 70% for the 30-day average. Limits stated in the report: 206 days of history (no seasonality), method
  picked on the same test period, demand imputed on real stockout days.
- Tests: `test/unit/purchasing-engine.spec.ts` (9; revert-checked: counting out-of-stock days as zero fails 1).

## «مساعد SOULIA» — Ask About Any Figure (Nov 22, 2026)

A side panel (header button with a spark icon, or Ctrl+/) where anyone types a question («مبيعات النهارده»,
«أفضل شهر بعنا فيه», «المنتجات التي قاربت على النفاد», «أوردر 3312», «المستحق للموردين»…). **No AI and no
external API**: the server recognises the topic and the period, then reads the SAME functions the pages use.
- Backend `backend/src/assistant/`: `assistant-intent.util.ts` (pure: normalise Arabic/digits, topic, Cairo
  period, previous period), `assistant.service.ts` (answers), routes `POST /assistant/ask`, `GET /assistant/popular`,
  `GET /assistant/review` (admin), `POST /assistant/:id/wrong`. Every account may ask (no managed-role boundary);
  **each answer checks the asker's perms** like the page it cites: reports perms for sales/top/returns/cancel,
  admin only for profit and the vault, `suppliers` for supplier balances, `shopify-orders` for Shopify. A refused
  topic says so — never 0.
- ⚠ **Never re-derive a figure here.** Sales/profit/top/returns/cancellations = `getReports` (with approved
  expenses, like the controller); stock = `getInventory` + inventory breakdown (ready = balance − needs attention);
  suppliers = `SupplierLedgerService.getAllBalances`; vault = settings balances. «أفضل شهر» reads each month's
  own report (last 6 months) so a month equals that month on the reports page; reports are cached in the service
  (closed periods 10 min, open 30 s — `read-cache.util` is cleared by every POST, including the question).
- **«مبيعات النهارده / امبارح» = that day's incoming Shopify orders** (owner, Nov 22): received / confirmed
  (with or without a deposit) / pending (follow-up + no action) / cancelled, bucketed exactly like
  `shopify-kpis.js` `_spkBucket` (⚠ keep in step), plus the pending orders. Longer periods = net sales.
- A question with more than one meaning («الأفضل») asks back; an unknown one says so. Every question is logged
  in raw collection `assistantquestions` {question, normalized, intent, topic, status, wrong, user}; «ليس هذا ما
  أقصده» flags it. Admin tab «أسئلة تحتاج مراجعة» groups the missed wordings, most asked first — add those to
  `understand()`. The empty state's suggestions are ordered by `GET /assistant/popular` (count by topic, 60 days).
- Frontend `assistant.js/.css` (`window.SouliaAssistant`): panel at the inline-end edge under the header (full
  screen ≤760px), «الخطوات · 0.3 ث» fold (opens while reading, folds itself), numbered source marks beside figures
  in the sentence (hover preview) + «استُخدم مصدران» list. ⚠ Source links reopen the state the answer used:
  reports with the same from/to and tab, Shopify on the same KPI period (`_spkSetPeriod`), inventory on
  «يحتاج طلب شراء», a Shopify order's quick view (`openSpOrderPeek`). Conversation kept per user in
  sessionStorage. ⚠ Use `100%`, not `100vw`, for the panel width (the scrollbar made it 15px too wide on phones).
- **Analysis (Nov 22, same day)** — all in `assistant.service.ts`, read only:
  - **Why sales moved** (`explainChange`): orders vs average order, returns, discounts, and the 3 products whose
    sales moved most (`productProfits` by name). A running week compares with the same days last week.
  - **Sales speed** (`velocityRows`): units sold in the last 30 days ÷ 30 per product (sales lines, not cancelled/
    archived, matched by productId then code), days the ready stock lasts, expected run-out date.
  - **Reorder suggestions** (`reorderRows`): target = daily rate × (14 lead + 30 cover), never below the minimum;
    suggested = target − ready − incoming. ⚠ A suggestion only — creates no purchase order. Cost needs a purchase perm.
  - **Alerts** (`alertPoints`): last 7 complete days vs the 4 weeks before — sales drop ≥20%, cancellations ≥1.3×
    (+3), returns ≥1.5× (+2); Shopify orders pending >48h; products out within 7 days at their speed; out of stock
    but selling; negative balances. Each runs only if the asker may see it.
  - **Daily report** (`daily`): yesterday's net sales vs the 28-day daily average, today's Shopify orders, alerts,
    «يحتاج شراء الآن». Built at 08:30 Cairo by `@Cron` into raw `assistantdailyreports` (ar + en), or on first
    request; `GET /assistant/daily-status` (admin) feeds a counter on the header button and a «تقرير اليوم» card in
    the empty panel, cleared per user per day once read. No push notification (notification types are a fixed list).
- **Customers needing follow-up (Nov 23):** intent `followups` («العملاء الذين يحتاجون متابعة هذا الشهر», any
  «متابعه/follow up» wording; checked before cancel/orders words). Open follow-ups (not cancelled, status not in
  `FU_SETTLED` ⚠ = `FU_SETTLED_STATUSES` in index.html) opened in the period, grouped by customer phone (else
  name): count + every order number as its own link (table cell `{links:[…]}`, new in `assistant.js` `cell()`).
  `complaints` perm sees all; anyone else only follow-ups assigned to them. Test: 1 case in `assistant-intent.spec.ts`.
  Wording: `isFollowUpQuestion` / `FOLLOW_WORDS` (follow up, call, no answer, awaiting the customer…; never with
  «مورد»; ⚠ `' chase'` keeps its leading space or «purchase» matches). Order by delay
  (`followup-priority.util.ts`): waiting since `escalationBaseline` (else createdAt; a passed deferral restarts it) →
  urgent ≥48h · late ≥24h · due ≥12h · new · deferred (future `deferredUntil`, lowest); a customer takes their most
  urgent follow-up; «الأقل أهمية / الأقل تأخيرًا» → `reverse`. Tests: `test/unit/assistant-followups.spec.ts` (31 wordings).
- **«نسخ» on every answer (Nov 23):** a button in the answer footer (`data-copy` → `copyAnswer`) copies
  `answerText(a)` — the lead, KPIs, plan, table (` | ` columns), points and note as plain text, without source
  marks; textarea fallback on plain-http LAN (no clipboard API). The answer text is also selectable.
- **From the review log (Nov 22):** «تحليل …» is a sales question; an order number may come anywhere in a sentence
  about an order; «قارن أكتوبر بنوفمبر» (two named months) → `compare` (both reports side by side + why it moved);
  «آخر فاتورة شراء» → `purchases` (amounts only with `purchase-edit-price`); a product name shared by several
  products («oriva») lists them all (`findProducts`) instead of guessing one; «اتباع كام / موجود» are understood.
- **Reorder → purchase order (Nov 22):** the answer carries an `actions: [{kind:'createPo', lines}]` button for
  `purchase-create`; the dialog (`openPoDialog`) pre-selects the supplier most lines come from — ⚠ matched by id OR
  NAME (most products store the primary supplier by name only; by id alone every line looked supplier-less and was
  ticked) — and posts to the existing `POST /demand-planning/create-purchase-order`. Incoming (open POs) is deducted
  (`reorderPlan`): the table has its own «وارد» column, the answer states the pieces deducted and how many products
  are left out because incoming covers them, so a new PO immediately shrinks the next suggestion. Source marks are a
  link icon, not a number.
- **Incoming for the reorder analysis (Nov 22)** — `incomingDetail` (its own rules; the inventory page «وارد»
  still uses `inventory-breakdown.ts` and is unchanged): only open POs (converted = received; a cancelled PO is
  deleted — no cancelled/rejected status exists). ⚠ Orders are often received through a SEPARATE, unlinked purchase
  invoice: each such invoice line is deducted from the OLDEST open PO of the same supplier created before it, once
  (partial receipts; no double count across orders). Local data: PO-2026-013 matched #900024 (159/239), PO-2026-010
  matched #900019 (190/495) — so the inventory page's «وارد» is inflated by goods already received. «مستلم» but not
  converted = arrived, not recorded: counted neither as stock nor as incoming. Overdue = expected date < today.
  The suggestion formula is unchanged; the answer is drawn as cards by urgency (`plan.groups`) with «يكفي الآن»,
  «يكفي بعد الوارد», «العجز المتوقع», then the open POs (`link.kind:'po'` → `openPoDetailModal`).
- Tests: `test/unit/assistant-intent.spec.ts`; verified over the compiled API on a scratch copy (dropped after)
  and 33 browser checks (ar/en, dark, 390px, perms, every link destination). Not yet tried on live.

## Supplier Invoice Photos Uploaded to Cloudflare R2 — «رفع صورة الفاتورة» (Nov 16, 2026)

«فواتير المورد» on a purchase took pasted links only. Now a photo can be uploaded from the new purchase
form («رفع صورة الفاتورة» + a link icon beside it), the invoice edit window and the PO conversion form.
- Backend `backend/src/invoice-images/` (own module, writes only `purchaseinvoiceimages` + R2):
  `POST /api/invoice-images` (JWT; admin or `purchase-create` / `purchase-edit` / `purchase-edit-price`,
  checked in the service), `GET /api/invoice-images/:id.jpg`.
- Same rule as deposit receipts: `compressReceipt` (≤1600 px, metadata stripped, **≤180 KB** JPEG, text
  legible); 12 MB upload limit; the browser first shrinks to ≤1600 px. R2 key
  `purchase-invoices/<YYYY-MM>/<id>.jpg` when R2 is configured (Settings), else base64 in Mongo.
- ⚠ **The GET has no session on purpose**: `<img>` tags and the printed invoice cannot send a token. The id
  is 32 random bytes (64 hex), so the URL is a capability — never switch it to a guessable id.
- The purchase stores the photo as an **absolute URL** in `invoiceImages`, exactly like a pasted link, so
  every screen that already shows invoice links shows it unchanged. The row's link field is hidden by CSS
  (`input[type=url][value*="/api/invoice-images/"]`) and a thumbnail card stands for it.
- Frontend `invoice-image-upload.js` (`window.InvoiceImageUpload.pick(addRow)`); `_addInvoiceImgRow`,
  `_addConvInvoiceImgRow`, `_addEditInvoiceImgRow` now return the row. ⚠ All three saves refuse while a
  photo is uploading (`InvoiceImageUpload.busy(list)`), or the photo would be dropped silently.
- Backup/section/clear lists include `purchaseinvoiceimages`.
- **Expenses too** (Nov 16): «رفع صورة» beside the expense attachment link (`_expUploadAttachment`). Same
  endpoint with `purpose=expense` → perm `expenses` (the /expenses write boundary), R2 key `expenses/<YYYY-MM>/`,
  stored in the expense's single `attachment` field. One photo per expense (`pick(addRow, {purpose, single})`):
  a failed upload restores the field, the card has «إزالة»; a saved uploaded photo can be removed in edit
  (`_expClearAttachment`). ⚠ `busy(sel)` matches the container itself too — the expense section is its own
  row (the first version let an expense save mid-upload). The old disk route `POST /expenses/upload-attachment`
  is untouched and unused. Test: `test/browser/expense-image-upload.cjs` (14) + 1 case in the spec.
- Tests: `test/integration/invoice-images.service.spec.ts` (3; revert-checked: without compression 2 fail),
  `test/browser/invoice-image-upload.cjs` (18, ar/en dark/390). Not tried against a real R2 bucket.

## Barcode Page — Printed vs Not Printed (Nov 16, 2026)

`inventory-units.js` (إدارة المخازن ← الطباعة حسب الفاتورة). Frontend only; a piece's `printCount` (already on every unit row) decides.
- **Invoice KPIs** (`summaryHtml`/`labelCounts`): products · pieces · with codes N/M · «تحتاج تسجيل كود» only when > 0 · «ملصقات مطبوعة» N/M
  (pack lines count pack labels) with a thin bar · «متبقٍ للطباعة». One bordered strip.
- **Product card**: a partly printed product (not a pack line) shows «تحديد: غير المطبوعة N | كل القطع M». The checkbox defaults to
  the unprinted pieces (`selectUnprinted`: loads the whole line, keeps `printCount 0`, up to the batch room); the choice is kept in
  `state.ranges` `.mode`. The range inputs apply to «كل القطع» only.
- Selected-labels panel: each product states «N لم تُطبع · M سبقت طباعتها» (`printSplitHtml`). Preview: new labels first, then
  reprints, each under a heading (not in the batch-cover mode), and each label says «ملصق جديد» / «إعادة طباعة · طُبع N مرة».
- **Pieces window** (`viewLine` → `renderLineUnits`): loads the whole product (≤500 pieces, pages of 100; larger pages by 100),
  splits «لم تُطبع بعد» / «سبقت طباعتها» with heading rows, filter chips الكل / لم تُطبع / سبقت طباعتها, «تحديد غير المطبوعة».
  ⚠ One scroll area: `#iu-line-units` scrolls (table header pinned); the dialog and its body no longer scroll.
- Checked over a standalone harness with mocked API (KPIs, default unprinted selection, all, split, scroll, 390px, no page errors).
  ⚠ `inventory-packs.cjs` stops at a badge-colour assertion (`.iu-badge.is-available`), unrelated to these changes.

## Inventory Page — Ready to Sell / Reserved / Needs Attention / Incoming (Nov 15, 2026)

The single «الرصيد الحالي» number mixed facts: a sale deducts the balance when the invoice is created, so
it already excludes pieces sold but still on the shelf, and damaged/lost pieces stay inside it. Discontinued
products with a negative balance read «نفد». Now (owner-approved terms, ar/en):
- **صالح للبيع / Ready to sell** = max(0, balance − needs attention) — the lead figure and the default sort
  («الصالح للبيع أولًا»: active first, then most ready).
- **محجوز لطلبات / Reserved for orders** = confirmed sales not yet handed to the carrier (no `shippedAt`/
  `deliveredAt`, pickupStatus not Shipped/Delivered, no dispatched Bosta state, no after-sales shipment).
- **يحتاج مراجعة / Needs attention** = damaged + lost + awaiting inspection pieces still inside the balance
  (not in `inventorywriteoffs`; a damaged customer return is excluded — it never re-entered stock).
- **في المخزن / In stock** = balance + reserved (= ready + reserved + needs attention).
- **وارد / Incoming** = purchase orders not «مستلم» and not linked to an invoice (POs carry no warehouse).
- ⚠ **Unconfirmed Shopify orders are not counted anywhere** (owner: future, unconfirmed — not our concern).
- One state per product (`facts().state`): negative («رصيد سالب — يحتاج جرد») → discontinued (with/without
  stock) → out → low → in stock, all from **ready to sell**. «حالة التفعيل» column removed.
- Tabs: الكل · صالح للبيع · يحتاج طلب شراء (active, ready ≤ min and ready + incoming ≤ min) · يحتاج مراجعة ·
  رصيد سالب · متوقف (empty problem tabs hide). ⚠ `setInvFilter('low')` (dashboard link) maps to `reorder`.
  Summary cards (ready / reserved / needs attention / incoming) filter the list; counts open a popover
  (orders → `openOrderView`, POs → `openPoDetailModal`, pieces → `InventoryUnitLabels.openStockUnits`).
- Opening / purchases / returns / sales columns left the table (they remain in the product detail window).
- Backend: `transactions/inventory-breakdown.ts` (pure `buildInventoryBreakdown` + `loadInventoryBreakdown`),
  `GET /transactions/inventory/breakdown` (`cachedRead`, 5s, display only — the balance is unchanged, never
  decide a write on it). ~50ms on the local copy. Frontend: `inventory-overview.js/.css` (`window.InvOverview`);
  refreshed on page entry, `inventory:changed` and `tx:updated` (coalesced 1.2s).
- ⚠ Reserved is read from the ORDER's state, not the piece status: 598 local pieces still say «prepared»
  although their orders shipped long ago (piece status never advanced).
- **«القطع العالقة على «مُجهزة»» review** (admin only): notice above the inventory table → dialog
  (`inventory-stale-pieces.js/.css`) listing each piece, its date, order + order state, last history entry and
  the proposed status (`stale-prepared.util.ts` `classifyStalePrepared`: delivered / shipped from the ORDER;
  returned, cancelled, missing order or changed line → «تحتاج قرارًا», no checkbox). Nothing changes until the
  admin ticks pieces, writes a reason and confirms inside the dialog (⚠ a `<dialog>` is above `showConfirm`).
  `GET /inventory-units/stale-prepared`, `POST /inventory-units/stale-prepared/correct {unitId, expectedVersion,
  target, reason, operationKey}` → `correctStalePrepared`: admin only, re-checks the piece version and the
  order inside the write, writes `shipped` (+ `delivered`, key `:delivered`) events with
  `notes:'stale-prepared-correction'` and `details.order` (the order facts it relied on). Piece only — no
  product, order, stock or vault write (the integration test compares them byte for byte). Local: 555 →
  delivered, 39 → shipped, 4 returned orders for a person. Not run yet.
- Fallback: without `inventory-overview.js` the page still shows one state per product from the balance alone.
- **Ready-to-sell cell** (stock-system style): the figure, «من N في المخزن», and a thin 4px allocation bar
  (available / reserved / needs attention; parts named in the tooltip). Zero is red only for an active product.
- **Global search** product line uses the same figures (`InvOverview.productFacts(id)`, all warehouses):
  «صالح للبيع: N» + «محجوز · يحتاج مراجعة · وارد» when present, «لا يوجد صالح للبيع», «رصيد سالب»; the tooltip
  gives the full split. Before the breakdown has loaded it says «في المخزن: N» (the balance — `gsStockIn` no
  longer says «متوفر»), and an open search list redraws when the figures arrive.
- Summary strip is minimal: one bordered strip with hairline dividers, small figures, a coloured dot per figure
  (no icons/stripes); the admin money figures sit in it and open their explanation.
- **Row actions = one «⋮» menu** (`InvOverview.actionsHtml/openMenu`): «أكواد القطع» (LegacyStockLabels) and
  «جرد المنتج» (ProductStocktake), only those the user may run; ↑/↓, Enter, Escape returns focus. ⚠ A popover
  closes on scroll only when its anchor moved — a click that scrolls its row into view delivers that scroll
  event after the menu opened.
- **Read-only check on the local copy synced from live (Nov 15 00:12)**: real `getInventory()` +
  `loadInventoryBreakdown()` (compiled, `autoIndex:false`) vs an independent recount: reserved 10 pieces / 4
  orders, needs attention 28 (8 lost + 20 inspection; the 6 damaged pieces are customer damaged returns, already
  outside stock), incoming 820 from 3 open POs — 0 differences; all 120 products on the rendered page equal the
  data. ⚠ The movement log does not reconcile with balances for 32 products (pre-existing): 8 CUS-45 cushions
  (opening zeroed, not logged), 22 with May–Aug transactions that never got a movement row, 3 with a wrong
  `qtyAfter` on a logged row. The balance comes from transactions and is not affected by this page.
- Tests: `test/unit/inventory-breakdown.spec.ts` (4), `test/browser/inventory-overview.cjs` (23, ar/en, dark,
  390, fits at 1024/1280), `test/browser/inventory-stale-pieces.cjs` (19), 1 case in
  `inventory-unit-backend.spec.ts` (revert-checked: without the version check it fails); `inventory-loading.cjs`
  passes. `design-system.cjs` now takes `DS_PAGES=inventory` and `DS_HEADER_HEIGHT=56`: the app header is 56px
  (suite expects 64) and at 1024 the closed `#drafts-drawer` (fixed, off-screen) widens the document on every
  page — both pre-existing, not inventory.

## Purchase Receiving by Scan — «استلام بمسح QR المطبوع — جرد وفرز» (Nov 15, 2026)

On the new-purchase form the old «ربط QR مطبوع مسبقًا بعد الحفظ» checkbox became **«استلام بمسح QR المطبوع»**
(`#tx-scan-receive`, exclusive with «استلمت القطع سليمة — إنشاء باركود»). Scanning builds the lines: each piece
label adds 1, a pack label adds the whole pack, to its product's line. **One line per product** (owner, Nov 15 — two
lines of one product printed it twice): its quantity = scanned pieces + pieces **«بدون ملصق»**, which get new barcodes
on save and are printed afterwards like any receipt. «+» / «إضافة صنف» / the picker add an unlabelled piece.
The PO-conversion form (`conv`) keeps the old link-after-save checkbox — PO comparison is phase 3, deferred.

- **Server — one transaction or nothing**: `POST /inventory-units/purchases/receive-scanned`
  (`ManualPurchaseReceivingService.receiveScanned`, perms `purchase-create` + `inventory-units-receive`) runs inside
  `manualPurchaseOperation` → `write()`: invoice (vault, supplier ledger, stock movement via `TransactionsService.create`
  with the session) → `createReceiptUnits` for each line's unscanned remainder (same `lineId`; pack sizes read in the
  session) → `InventoryUnitsService.linkScannedPrelabels` for the scanned pieces → per line, linked + new must equal
  its qty exactly (`SCAN_QTY_MISMATCH`; revert-checked: ignoring pack sizes is refused). Any refusal rolls all of it back (revert-checked: creating the invoice outside the session
  fails the rollback test). Body: `invoice` + `tracking` (`inspectionPassed` must be true) + `scans[{lineIndex,
  unitIds, packIds}]` (a line without scans is entirely unlabelled). The scans are in the idempotency fingerprint:
  same key + same body replays the committed result, same key + other scans → 409.
- `linkScannedPrelabels` re-checks everything (a browser scan list is a claim): every code registered, `unused`,
  printed, same product as its line, product code still = batch SKU; a piece of a pack batch only through its pack;
  a piece scanned alone AND inside a scanned pack, or any id twice → `SCAN_DUPLICATE`; a line may hold more
  pieces than scans, never fewer (`SCAN_QTY_MISMATCH`). Unit `_id` = label `_id`; the label claim is a conditional `bulkWrite`
  (`state:'unused'` in the filter), so of two simultaneous receipts with one code exactly one commits. Packs are
  sealed with `sealLinkedPrelabelPacks`. Error codes `SCAN_*` reach the browser.
- `POST /inventory-units/prelabels/scan-check {unitIds, packIds}` — read-only state per code
  (`ok | linked | unprinted | in-pack | not-found | mismatch`), used to re-check a saved session.
- **Frontend** `purchase-scan-receive.js/.css` (`window.PurchaseScanReceive`): panel `#tx-purchase-scanner` above
  `#tx-items`, keyboard-wedge scanning anywhere on the form plus a code field; a line carries
  `_prelabelScans`; its unlabelled count is `qty − scanned`, shown as «N ممسوحة · M بدون ملصق». Unknown/invalid/linked/
  unprinted/in-pack/already-scanned codes are refused with a message and change nothing; removing a chip lowers the
  qty by that piece (the unlabelled ones stay). ⚠ The qty never goes below the scanned pieces —
  `PurchaseScanReceive.minimum(item)` is checked by `adjustTxItemQty`, `txItemChanged`, `pickerChangeQty`,
  `pickerSetQty` (and «−» is disabled at the floor); a duplicate line merges into one (`mergeDuplicateTxItems`
  carries `_prelabelScans`).
  ⚠ **Enter in `#psr-code` is claimed by the field** (preventDefault): the global `handleEnterToSubmit` clicks
  `#tx-save-btn` on the transaction page, so every scanner Enter used to press «Save» before the code was added
  («أضف صنف واحد على الأقل»). Any new input on the transaction form that must not save on Enter needs the same.
- **Session on the device**: `localStorage soulia-scan-receive:v1:<user>:session` (7 days), written on user
  actions only — ⚠ an empty form never erases it (that bug wiped the session the moment scan mode was switched on).
  A fresh form offers «استكمال / تجاهل». ⚠ **Every restored scan is re-checked with `scan-check` before it can be
  used** — resume, a page-refresh snapshot (`_txPageSnap`), or after a 404/409 save refusal (`verified` is per page
  load). Any changed code → «لا يمكن استكمال الجلسة المحفوظة» with the codes, scanning and saving blocked, only «بدء
  المسح من جديد». Cancelling the form writes nothing on the server.
- **Unknown outcome**: the request is stored as `:pending` before sending; a lost connection keeps it and the panel
  offers «إعادة محاولة الاستلام المعلق» (identical body, same key → the server never saves twice); a definite
  4xx clears it. While pending, a different invoice cannot be sent.
- **Scan feedback (Nov 29, 2026)**: three distinct sounds — accepted (bright two-note), «مُسح بالفعل» (two equal
  beeps), any other refusal (short low buzz; queue full and session-check refusals too) — plus a headline «مسحة صحيحة ·
  أُضيفت القطعة» / «ممسوح بالفعل · لم يُضف» / «مسحة مرفوضة · لم يُضف شيء» and a one-off flash of the line that got the
  piece. `#psr-code` carries `data-scan-input` (Arabic-layout keys become Latin by key code).
  ⚠ **Why the first scan was sometimes silent** (`barcode-input.js` `BarcodeScanSound`): the beep is ~0.25 s and was
  scheduled 15 ms after the audio woke; many Windows outputs drop/fade the first few hundred ms after silence. Now a
  sound never starts sooner than 0.28 s after the output came alive, an inaudible keep-alive (≈ −80 dB looping noise)
  holds it awake — started only by `warm()` (scan mode on, a key in scan mode) or `play()`, stopped 10 min after the
  last use or when the tab is hidden, never app-wide — and every sound goes through one gain → compressor bus (louder,
  no clipping; applies to the prep workspace too). Test: `test/browser/scan-sound-player.cjs` (10).
- After saving: summary window (per line: N scanned · M new barcodes) with «طباعة الباركود الجديد» →
  `openPurchaseReceiptLabels` (the normal receipt label path).
- **Receiving window (owner, Dec 11, 2026 — the prep-workspace idea)**: turning scan mode on opens `#psr-ws`, a full-screen
  layer (z 1250: under the product picker 1400 and every confirm) drawn by `renderWorkspace()` in purchase-scan-receive.js:
  header (supplier · warehouse from the form), one scan row (status · field · counters), the result + notices strip, a dotted
  work area with ONE card per product (square photo, «N قطعة» badge, SKU, purchase price + line total, «N ممسوحة», «بدون ملصق
  − n +» → `adjustTxItemQty`, removable code chips, × → `removeTxItem` after a question when it has scans), an «إضافة صنف»
  tile → `openProductPicker`, footer with the receipt value + «تم — مراجعة الفاتورة». Presentation only: every change goes
  through the same functions; nothing new is sent. Cards are keyed by product (`data-psr-key`) — an unchanged card keeps its
  node, so photos never reload on a scan. ⚠ Only ONE `#psr-code` exists: while the window is open the form panel shows just
  its bar + counts + «فتح شاشة الاستلام». Escape / × / «تم» close it (lines stay on the invoice); turning scan mode off,
  `reset()` and leaving the page hide it. Handlers are delegated once per container (`bindRoot`). Inside the window
  `addManual` writes to the result strip instead of a toast (the toast covered the scan field). API: `openWorkspace`,
  `closeWorkspace`, `workspaceOpen`.
  **Round 2 (owner, same day)**: the grid has no max-width — `auto-fill, minmax(262px,1fr)`, as many cards as fit, all the
  same height (name one line, codes in one fixed row at the foot). Up to 2 code chips; from the 3rd a button «N أكواد ممسوحة
  + latest code» opens a floating list (`#psr-ws-codes`, `renderCodes`, `codesFor`) with remove per code — Escape / outside
  click / board scroll close the list before the window. Price + line total = one quiet line (`dl.psr-ws-money` kept).
  A scan scrolls the board so its card is centred when not fully visible, rings it and shows «+N» on its photo. The result is
  a fixed slot (`wsFeedbackHtml`, `.psr-wsfb`: idle «بانتظار المسحة التالية» → photo, product, «+N · أصبحت M», the label's
  manual code — ⚠ never the raw QR text —, «عرض الكارت», «تراجع» = `undoLast` removes exactly that scan). ⚠ The result's
  text is built when shown (`feedbackText`) — it used to be frozen at scan time and mixed languages after a switch.
  «+N» runs are `dir=ltr` (read «1+» in Arabic).
  **Round 3 — one aligned top bar (owner)**: `.psr-ws-top` is a 3-column grid — title | centre column (≤680px: scan field,
  and the result slot exactly under it, same edges) | counters + ×. The «scanner ready» sentence is a status dot inside the
  field (text for screen readers + tooltip); «جارٍ التحقق · N بالانتظار» is a pill in the field. Notices sit full width
  below the bar (`.psr-ws-msgs` = `[data-ws-notices]`). ≤1180px the field + result take their own row; ≤760px the counters
  get a row too. The window sets `box-sizing:border-box` and `form{margin:0}` itself.
  ⚠ **The grid is updated in place, never with `replaceChildren`** (owner, Dec 11: «+» without a scan threw the work area to
  the top): swapping every child emptied the grid for a moment — in the real app the board's scroll fell to 0 (1952 → 0,
  measured) and the pressed button lost focus. Now only a changed card is replaced, nodes move only when the order changes,
  the scroll is restored only if it moved (never during a smooth scroll to a scanned card) and the focus goes back to the same
  control on the redrawn card. Real-app check in `purchase-form-layout.cjs` (revert-checked). Tests: 20 + 18 checks in `purchase-scan-receive.cjs` (window ar 1440, en dark 390);
  `purchase-form-layout.cjs` captures the window in the real app (`artifacts/purchase-form-layout/scan-window-*`).
- Tests: 5 cases in `test/integration/purchase-receiving.spec.ts` (mixed receipt + retry, 7 refusals leaving vault/
  stock/units/labels untouched, concurrent claim, scan-check, HTTP perms/DTO); `test/browser/purchase-scan-receive.cjs`
  (38, ar + en 390; revert-checked: dropping the duplicate guard fails); full-form case in
  `test/integration/manual-purchase-ui.spec.ts` through the real `saveTx`/`confirmTxSave`. That spec's harness had
  rotted (missing `suggestPurchaseWarehouse` / `_txSelectedSupplierId` stubs, 6 of 8 failing before) — repaired.
- Not run against the live API on a real copy yet; `crypto.randomUUID` falls back to `getRandomValues` (plain-http LAN).

### «حساب الدفع» has no default (owner, Dec 14, 2026)
`#tx-account` opens on «— اختر الخزنة —» (empty value), never «كاش». It is needed only when money leaves now: a deposit
> 0 without a vault is refused at the field (`#err-account`, `txAccountRequired`) in `validateTx` and in the edit save;
with no deposit the purchase is saved with `payment`/`depMethod` empty (the server's `|| 'كاش'` fallbacks run only where
money moves). Editing a saved invoice shows its vault only when it has a deposit; left empty, the edit keeps the stored
`depMethod` (no false «vault changed»). `manual-purchase-ui.spec.ts` now stubs `_txEdit` and reads the receiving window
for «مُسح بالفعل» (9/9; it hung on the window since Dec 11).

### Long item lists: count line and column titles stay on top (Dec 14, 2026)
`#tx-items` scrolls inside its 520px box. «الأصناف: N / M» (`.tx-items-counter`) was a see-through gradient — rows and
the line-number badges showed through it — and the column titles scrolled away: `.tx-items-table{overflow:hidden}` made
the table the sticky box. Now (purchase-form.css, applies to every transaction type) the count line is solid (34px,
z 6), the table is `overflow:clip` (same rounded corners, not a scroll box) and `.tx-items-thead` is sticky under it (z 5,
no letter-spacing on Arabic). Check in `purchase-edit-page.cjs` (list scrolled 600px: both on top, nothing under them).

### New purchase form layout (same day)
`purchase-form.css`. Supplier details are one compact grid on `#tx-fields.is-purchase` (class toggled by
`renderTxFields`): supplier · invoice no. · receiving warehouse / payment account · deposit · invoice links
(`.pf-*` grid areas; 2 columns ≤760px, 1 ≤420px). The supplier phone is a quiet line under the supplier
(`#tx-phone` kept, borderless). Static hints were removed; the deposit warning and errors stay. ⚠ Rows that can be
empty (`#tx-invoice-imgs-list`, `#tx-credit-row`) are `grid-column:1/-1`, not areas — an empty area still costs a gap.
The items section is the hero (`.tx-items-hero`: larger title, `#tx-items-count` «lines · pieces», primary «إضافة صنف»
with its own key `txAddItemBtn` — `addProduct` carries a «+» in its text and is used elsewhere; «خصم» uses a tag icon,
not a dollar sign). ⚠ The receiving method moved into the items section: `renderTxFields` writes
`purchaseReceiptFields('tx')` into `#tx-receive-mode` (falls back to the fields when the slot is absent, as in the
`manual-purchase-ui` harness) and empties it for sales/returns. It reads «باركود القطع» + two pill options with icons;
the real checkbox covers each pill (`opacity:0`), so ids, focus and `togglePurchaseReceiptFields` are unchanged.
Test: `test/browser/purchase-form-layout.cjs` (real app over a mocked API; ar 1440, en dark 1440, ar 390, sales form).

## Exchange Replacement Invoice — the Return Credit Is Shown, Never Charged Again (Nov 15, 2026)

A replacement sale's `deposit` holds the returned piece's value (`afterSales.creditApplied`), already paid on the
original invoice. Every renderer read «المدفوع» from the `deposits` log and fell back to `deposit` only when the log
was empty — so once a deposit on the difference existed (500), the 590 credit vanished and the invoice read
«2,462 total · 500 paid · 1,372 due», as if the exchanged product were billed again. The stored figures were right.
- `_exchCreditOf(tx)` (index.html, beside `isMovExchangeSale`) → `{credit, cash, collected, originalRef}`. The invoice
  page summary + payment card, the invoice window and the printed invoice show «رصيد المنتج المرتجع · #3095» on its
  own line; «المدفوع» is cash only (deposits on the difference + what the case collected). ⚠ The printed invoice used
  to print the REMAINING as «المدفوع» for any exchange sale with a balance (`isMovExchangeSale && remaining > 0`).
- «تحصيل من العميل» is not drawn on a replacement; `openCollectMovement` sends it to the case (the server refuses anyway).
- Test: `test/browser/exchange-invoice-credit.cjs` (10, the #3095 case).

## Movements: «استبدال» Tab + Return/Exchange Money From the Case (Nov 15, 2026)

- **Tabs**: «مرتجعات» now holds returns only; «استبدال» (`data-mov-type="استبدال"`, count `#mov-count-exchange`,
  server `tabCounts.exchanges`) holds an exchange's return document and its replacement sale (`afterSalesKind(tx,
  'exchange')`). The server filter for `مرتجع` excludes `exchangeReturn(tx)`; the in-memory fallback mirrors it.
- **Money**: an RT document is written once at receipt (deposit 0, remaining 0, «مكتمل»), so its row lied about
  refunds still owed. `shared/after-sales-money.util.ts` → `afterSalesMoneyOf(tx, case)`, attached as
  `tx.afterSalesMoney` by `buildMovementsPage` (`attachAfterSalesMoney`, cases = the `returns` it already loads):
  - exchange return: paid = credit applied to the replacement + refund paid; remaining = `refundDue − refunded`.
  - plain return: paid = refund paid; remaining = refund still owed (the fee is not owed).
  - replacement: its own `deposit` / `remaining`; state `with-carrier` once the waybill exists.
  - states: settled «مكتمل» · refunded «تم الرد» · refund-due «بانتظار الرد» (remaining in red = we owe) ·
    due «معلق» · with-carrier «تحصّله بوسطة». The status badge opens the case.
- ⚠ **Display/filter only — the stored `payStatus` is not rewritten.** `effectivePayStatus(tx)` is what the
  status filter, the status facet and the pending/completed KPI counts use, so «معلق» finds an exchange whose
  refund is still owed. Frontend `_movAsMoney(tx)` feeds the table row, the phone/grid card (which no longer
  offers «تحصيل» on these rows) and the row's pending tint.
- `SUMMARY_FIELDS` gained `afterSalesBundle`.
- Tests: `test/unit/after-sales-money.spec.ts` (6), `test/browser/movements-after-sales-money.cjs` (17, needs
  `nest build`). `movements-refresh-dedupe.cjs` times out at its Bosta live-update step with or without this change.

## A New Order Shipped Inside an Exchange Waybill — «طلبات تُشحن مع البديل» (Nov 15, 2026)

Scenario: a customer exchanges A (wrong colour) and at the same time orders B, paying a deposit on B
and getting a discount on B. Before this there was no path: the replacement sale is locked (no edit,
deposit or collection) and B shipped as a second parcel with its own COD. Now **B stays an ordinary
sale** (its own deposit, discount, offers, profit) and only its delivery rides the exchange waybill.
Owner's decisions: the deposit belongs to B (normal deposit path); discounts stay on B.

- Rules in `shared/after-sales-bundle.util.ts` (`saleBundleBlock`, `caseBundleBlock`, `sameCustomer`
  — last 10 phone digits, else exact name — `bundledShipmentCod`, `bundledTransactionIds`).
- Case: `workflow.bundledSales[{transactionId, ref, at, by}]`; sale: `afterSalesBundle {caseId, caseRef,
  originalRef, at, by, shipmentPending?, shipment?, deliveredAt?, collection?}` (schema prop, `type: Object`).
- Routes: `GET :id/bundle-candidates` (unshipped sales of the same customer, each with its block
  reason), `POST :id/bundle` / `:id/unbundle` {transactionId} (perm `shopify-prepare-ship`). Only on an
  exchange shipped by Bosta, before its waybill; ≤5; same customer and warehouse; never the original,
  the replacement, an after-sales sale, or a sale already sent/shipped. Cancel (and undoing the request)
  detaches every bundled sale.
- **Ship**: each B must be prepared (pieces complete) with no deposit waiting for a manager; then
  `w.shipment.bundled[{transactionId, ref, cod, total, shipCharged}]` and `w.shipment.cod` = exchange
  difference + Σ B remaining are frozen, and B gets `shipmentPending`. Bosta gets that COD, B's items in
  the drop-off spec and B's total in `goodsInfo`. A refused send gives `shipmentPending` back.
- The waybill is projected onto B like the replacement (`bostaStatus`, tracking, pickupStatus) under
  `afterSalesBundle.shipment` — ⚠ never `afterSales.shipments` (B's `afterSales` is null). B never gets a
  `bostaOrderId`. Delivery confirms B's pieces shipped/delivered with the replacement.
- **Carrier settlement** books ONE vault entry = (difference + Σ B cod) − Bosta's fee and closes each B
  (`deposit += cod`, `remaining 0`, `afterSalesBundle.collection`). The fee is compared with ALL shipping
  the customer paid (exchange fee + each B's `shipCost − shippingDiscount`) and booked once on the
  replacement (`shipLoss`/`shipSaving`).
- **Guards on B while bundled**: no cancel/remove (`performCancellation` + `assertNotExchangePendingCollect`),
  no `collect()`, no `confirmCodCollection`, no auto-settle, no Bosta `createOrder`; editing allowed only
  until the waybill exists (`assertNotExchangePendingCollect(tx, true)` in `update()`); deposits refused
  once the waybill exists (`saleDepositBlock`, mirrored by `_saleDepBlock`).
- Frontend: case window card «طلبات تُشحن مع البديل» + picker (`bundleSection`, `bundlePicker`,
  `unbundle` in after-sales.js), a «تجهيز الطلبات المضمومة» step, the waybill COD in the ship dialog,
  the settlement checkbox/net include B. B's invoice: `bundleNotice` banner; prep card says it ships with
  the exchange. `_bostaCaseId` includes `afterSalesBundle`, so B's «إرسال Bosta» opens the case and B is
  left out of bulk send; `openCollectMovement` sends to the case.
- Tests: `test/unit/after-sales-bundle.spec.ts` (4); 3 cases in `test/integration/after-sales.spec.ts`
  (full flow 950 − 300 deposit, 100 discount, difference 150 → COD 800 → vault 730 after a 70 fee,
  refusals, unbundle/cancel; revert-checked: settlement ignoring B, ship not waiting for B's prep, cancel
  keeping B bundled each fail 1); `test/browser/after-sales-bundle.cjs` (25, ar/en, dark, 390).
  ⚠ `after-sales.spec.ts` does not type-check before this change (complaint DTO fixtures) and its two
  complaint cases fail at runtime — run it with ts-jest `diagnostics:false`. `after-sales.cjs` fails
  «case centered ar/1440» on the committed files too.
- Not run against Bosta: a type-30 delivery whose COD includes another order. Try one before relying on it.
### Deposit on the exchange difference — «عربون على فرق الاستبدال» (same day)
The replacement sale already carries the difference as its `remaining` (its `deposit` is the return
credit), so a deposit on the difference is **a deposit on the replacement through the usual flow**
(receipt upload → OCR → manager approval, or «بدون صورة تحويل»; the vault moves on approval, «ديبوزت مبيعات»).
- `saleDepositBlock` (+ mirror `_saleDepBlock`) now allows `afterSales.role === 'replacement'` until its
  waybill exists (`shipmentPending` / tracking / shipped) and while the case has no `collection`; a return
  invoice never takes one. `reconcile()` caps it at what is left of the difference.
- `advanceRemaining(collectDue, replacement)` = difference − approved `deposits` with `source:'deposit-receipt'`.
  Ship freezes `w.shipment.exchangeCod` (= that) and `cod = exchangeCod + Σ bundled`; a request still waiting
  for a manager blocks the waybill. Carrier settlement collects `exchangeCod` (records `collection.advance`);
  direct collection takes only what is left. A difference paid in full gets `collection {amount:0, prepaid:true}`
  at delivery, so the case closes without collecting it again.
- `cancelAfterSalesReplacement` (cancel / undo approval) refunds each advance from its own vault
  (`cancellationDepositRefunds`, deposits marked `reversed`); refused while a request waits for a manager.
- Case window: «عربون على فرق الاستبدال» in the financial card (`advanceSection`, `row.advance` from
  `advanceView`): paid / left, deposits, waiting requests with «اعتماد» for an admin, «إضافة عربون» /
  «بدون صورة تحويل». ⚠ The deposit dialogs live in `#modal-overlay`, under the case `<dialog>`'s top layer:
  `addAdvance` awaits `closeDialog()` first and `openSaleDeposit(txId, mode, false, caseId)` reopens the case
  from `_saleDepAfter` (`_fromCase`). Reject/withdraw stay on the replacement invoice page.
- Tests: 3 more in `after-sales.spec.ts` (partial 100/150 → COD 50 → vault −20 net; full advance → COD 0 and
  closes; cancel refunds 100 to cash, refused with a waiting request; revert-checked: COD ignoring the deposit
  fails 2, cancel keeping it fails 1), 1 in `sale-deposit-requests.service.spec.ts` (approve on the
  replacement, cap, refused after the waybill and on a return invoice), browser `after-sales-bundle.cjs` now 37.

## Supplier Money — Payments, Undo, Cancel, Edit Audited and Fixed (Nov 15, 2026)

A full audit of supplier payments, the debt ledger, write-off, cancel and edit. The rules below are
now enforced; break one and an invoice, the vault and the supplier ledger disagree.

**The fact everything rests on:** `collect()` ADDS every supplier payment to `tx.deposit`, so on a
purchase `deposit` = opening deposit + live payments, and `depMethod` names only the opening
deposit's vault. `creditApplied` and `writeOff.amount` settle the invoice but are NOT cash.
Pure rules: `shared/purchase-settlement.util.ts` (`purchaseCancellationRefunds`,
`purchaseCancellationLedgerDelta`, `purchaseRemainingAfterEdit`, `openingPurchaseDeposit`).

- **Cancel** refunds the opening deposit to `depMethod` and each live payment to ITS vault; never
  credit or write-off as cash (it used to refund `(total − remaining) − deposit` = credit + write-off).
  Ledger moves by −(remaining + creditApplied): the consumed supplier credit comes back (it was lost).
  Legacy rows whose payments were outside `deposit` keep the old refund (`legacy-payment`).
- **Edit** of a written-off invoice keeps the waiver (any edit used to reopen it as debt and post it
  to the ledger again). The waiver never pushes the invoice into credit.
- **Write-off twice** (after an undo reopened the invoice) adds up, with `writeOff.history`.
- **Undo of a purchase payment is arithmetic** (remaining + amount), never the `snapshotBefore`
  restore — that wiped earlier undos and write-offs. Sales keep the snapshot path.
- **Ledger payment rows carry `meta.paymentId`**; an undo reverses exactly that row (old rows: same
  amount, newest; never a row of another payment). `reverseEntry` claims `reversed` atomically.
- **Deposit undo on a purchase** posts +amount to the ledger.
- **`POST :id/reverse-collect` is admin-only** (it had no guard) and refuses an already-undone payment.
- **Supplier-pay approval code is a budget**: `claimSupplierPayOtp` — verified, same supplier (invoice
  name or the supplier record's current name), ≤30 min after approval, `spentAmount` + payment ≤
  approved (+0.5); given back if the payment fails to save. It used to be reusable for any amount.
- **`collect()` on a purchase**: amounts rounded to the piastre (remaining < 0.005 = 0); saved with
  `tx.increment()` (version in the filter → two simultaneous payments: one passes, the other 409);
  a repeated `batchId` part on the same invoice → 409. Bulk pay distributes in piastres and, on a
  partial failure, shows paid/failed and retries only the failed (`_showBulkPayResult`).
- **Moving a purchase deposit to another vault** moves only the opening deposit and in the purchase
  direction (new vault pays, old vault gets it back) — it used the sale direction.
- **Changing a purchase's supplier** (`planPurchaseSupplierMove`): allowed only while no money moved
  (no deposit, payment, credit, write-off or completed supplier return); the open debt moves from
  the old supplier's ledger to the new one and `supplierId` follows. Otherwise 400.
- **Restore of a frozen (cancelled) transaction only un-archives** — no vault re-record, no stock rows.
- Ledger postings without a DB transaction are queued per supplier (`supplierQueues`);
  `findBySupplier` uses `dateWindowQuery`.
- Frontend: `getSupplierPurchases` matches by `supplierId` first (a rename no longer empties the
  profile); «المسدَّد للمورد» = cash only (`_purchaseCashPaid`), with «+ مُقفل / + من الرصيد» beneath.
- **A supplier return settled «خصم من المديونية» lowers the INVOICES too** (owner's decision, option
  أ). `SupplierReturnsService.complete()` → `applyReturnOffsetToInvoices` (same DB transaction as the
  ledger rows) spreads the offset with `allocateReturnOffset`: the invoices the goods came from first
  (up to `linkedInvoices[].allocatedTotal`), then every open invoice oldest first; what no invoice can
  absorb stays ledger-only (`settlement.unallocatedOffset`). Each share → invoice `remaining` (write
  conditional on the remaining read) + `supplierReturnOffsets[]` on the invoice +
  `settlement.invoiceOffsets[]` on the return. `reverseReturn` gives them back
  (`restoreReturnOffsets`, idempotent, after the ledger reversal).
  - The offset is real value in an edit (`purchaseOwedAfterEdit`: a total below it is owed back),
    never refunded as cash on cancel, and **a purchase with an active offset cannot be cancelled or
    moved to another supplier** — reverse the return first.
  - ⚠ Frontend `getSupplierReturnsAdjustment().debtOffset` now subtracts only the UNALLOCATED part
    (returns completed before Nov 15, 2026 have no `invoiceOffsets`, so all of it) — subtracting the
    full offset again would count it twice. The printed invoice lists «خصم مرتجع للمورد»; the
    «المسدَّد» card adds «+ خصم مرتجعات».
  - `supplierReturnOffsets`, `creditApplied` and `writeOff` are hidden from non-admins with the
    other purchase amounts (`purchase-mask.util.ts`).
- Existing data is not rewritten automatically — every fix applies from now on. The one correction
  for older data is a button (below).
- **«مطابقة الفواتير مع السجل»** (admin; supplier profile ← سجل المديونية): shown only when the open
  invoices exceed the ledger balance (`reconcile.gap`, measured against max(0, balance) so a
  supplier holding credit never triggers it). `POST /supplier-returns/backfill/invoice-offsets`
  (`backfillInvoiceOffsets`, admin, **dry run unless `{dryRun:false}`**): (a) spreads every old
  return's debt-offset that was never written onto an invoice; (b) spreads the manual negative
  ledger rows the admin ticks (`ledgerEntryIds`; candidates exclude rows posted by invoice
  edit/cancel/undo/move). Written as `supplierReturnOffsets` rows (`kind:'ledger-adjustment'` +
  `ledgerEntryId` for (b)); the printed invoice names them «خصم من المورد». Touches no vault entry
  and no ledger row; a rerun refuses already-applied rows and finds no unprocessed return.
  ⚠ Reversing a ledger row that was written onto an invoice does not restore the invoice.
- **Phase 0 audit (Nov 15, local copy synced from live 00:12):** no unexplained money anywhere. Known
  and already hand-corrected: the 2 Aug duplicate payments on #010/#011/#012 (+35,000 manual row),
  #900001 (MAN-007), two invoices sharing ref 013 (one cancelled duplicate). Only open item:
  **Talla Home invoices showed 127,009 open vs ledger 115,329** — 8,590 from SR-2026-0002…0005 and
  3,090 from four manual rows (510, 1,470, 750, 360). Applying the button with those four rows
  makes invoices = ledger (verified on a scratch copy: 900016 12,639 → 959; vault and ledger
  byte-identical). **Run it on live after deploy** (preview first — live may have moved since).
- Verified: `test/unit/purchase-settlement.spec.ts` (13); end-to-end over the compiled API on a
  scratch copy (credentials blanked), 45 checks in 13 scenarios — the same script on the pre-fix
  code fails 16 checks and stops at the unguarded reverse-collect. `transactions.service.spec`
  unchanged (98 pass / 57 pre-existing failures).

## Sync the Local Copy From Live — «مزامنة من النسخة الحية» (Nov 14, 2026)

A card at the top of Settings ← البيانات, **local copy only**: downloads a fresh full backup from
the live server, takes a safety backup of local data, then runs the same full restore as «استرجاع
كامل» (vault password required). Button only — nothing syncs on start.
- **Live** exports: `GET /api/settings/sync-export` (`live-sync-export.controller.ts`), no JWT —
  header `x-soulia-sync-token` must equal `LIVE_SYNC_EXPORT_TOKEN` (≥32 chars). Set it in Jenkins as a
  Secret-text credential `soulia-live-sync-token`; the Deploy stage passes it to docker-compose (a
  missing credential deploys normally with the export off). The server's `.env` also works. Unset → 404. Body = `SettingsService.buildBackupData()` (the same
  document `createBackup` writes; secrets stripped by `backupConfiguration`). Nothing written on live.
- **Local** imports: `LIVE_SYNC_URL` + `LIVE_SYNC_TOKEN` in `backend/.env`; `GET live-sync/status`,
  `POST live-sync` (admin + vault password) → `runLiveSync`. Rules in `live-sync.util.ts`.
  ⚠ Import is refused unless `MONGODB_URI` is loopback and `LIVE_SYNC_EXPORT_TOKEN` is unset — that
  is what keeps the live server from ever importing over itself. https required except to localhost.
  An empty reply (no transactions or no users) is refused before anything is touched.
- **Real progress 0→100%**: the server measures each step (`liveSyncProgress`, returned by
  `GET live-sync/status` while running): connect 0–5 · download 5–50 by bytes (size from the
  exporter's `x-soulia-export-bytes`, else uncompressed Content-Length, else the last sync's
  `bytes`) · safety backup 52–60 · restore 60–98 by records written (`restoreBackup`'s
  `onProgress`, per collection) · 100. The card polls every 500ms and ends on a «تمت المزامنة
  بنجاح» panel before reloading.
- Kept: `backup_live_*.json` (newest 3) + the safety `backup_*.json` + `backups/live-sync.json`
  (last sync, shown on the card). Local settings keep their own keys and vault password (restore
  never overwrites them); existing accounts keep their local passwords (`restoreUsersMerge`).
- Tests: `test/unit/live-sync.spec.ts` (8, revert-checked: dropping the loopback rule fails 1);
  end-to-end on two compiled instances over scratch copies — 18 checks (401 without/with wrong key,
  404 on a non-exporter, secrets absent, wrong password changes nothing, 1,076 transactions arrive,
  local-only rows replaced, safety copy kept; ~11s).

---

## Access Is Granted by Roles Only — One Place, One Vocabulary (Nov 13, 2026)

Two editors wrote the same `role`/`perms` on an account: the user window (84 checkboxes, 9 job
templates, any admin) and the Roles page (90 keys, 6 roles, owner only). An edit in the window
silently unlinked the account from its role, the six product/supplier write keys existed only on
the Roles page, and «مدير» meant three things. Now **the Roles page is the only place access is
granted** (owner's decision): an account gets its permissions by being given a role.

**Words** — مستوى الوصول (tier: مدير النظام / موظف / مشاهد) · **الدور** (role: a named set of
permissions) · **الصلاحية** (one key, one name, one group — `roles-permissions.js`) · المسمى
الوظيفي (job title: a label only, never access). The Users table's «الوظيفة» column shows the job
title or «—», never the tier; «الدور» shows the role name, «بدون دور» for an account not on one.

### Backend
- `PUT /users/:id` and `UsersService.updateUser` **drop `role` and `perms`**. `POST /users` needs
  `roleId`; the account is created with no grants and assigned in the same request (an unknown
  role fails before anything is written; a failed assignment deletes the new account).
- `/roles` writes are open to **every admin** (was owner-only). The owner account stays protected;
  **nobody can change their own role** (`assign/unassign(…, actorId)` → 403).
- 4 more default roles from the old job templates: `fulfillment`, `cashier`, `purchasing`,
  `marketing` (`DEFAULT_ACCESS_ROLES`, `$setOnInsert`, so existing roles are untouched).
- `GET /roles` also returns `unassigned` (accounts still on per-user grants). The old rule that
  counted every role-less viewer as «Viewer» was removed.
- **`POST /roles/migrate-legacy`** (admin, dry run unless `{dryRun:false}`): each active legacy
  account joins the role whose tier + permission set equals its own exactly, else a role is created
  for that set (identical sets share one, named «<name> (custom)»). Legacy alias `categories` →
  `categories-view`; `users`/`settings` (admin-only by policy) are reported as not grantable.
  Because the managed check refuses product edits / supplier writes without explicit keys, the
  move adds `products-edit` (had `products`), `products-create/-delete` (had `products-sku-manage`),
  `suppliers-create/-edit/-delete` (had `suppliers`) — staff only. **Disabled accounts and accounts
  with no permissions are skipped.** Writes are conditional on the account being unchanged since
  the read; a second run moves nobody.

### ⚠ The managed-role check broke the app for any account on a role (fixed here)
Measured in the real app on a scratch copy: after the move, three employees were refused startup
requests they always had — `/transactions/startup-overview` (boot-critical), `/products`,
`/transactions/inventory`, `/suppliers`, `/expenses`, `/purchase-orders`, `/supplier-returns`. No
employee had been on a role before, so nobody had hit it. Now in `managed-role-access.ts`:
- **GET `/products`, `/transactions/inventory`, `/transactions/startup-overview` are open to every
  account** — reference data every order screen reads.
- **`MANAGED_READERS`** names every screen that reads `/suppliers`, `/expenses`, `/purchase-orders`,
  `/supplier-returns` (e.g. `approvals` reads supplier returns and expenses; `products` reads
  suppliers). Writes keep their own key.
- `loadAllData` skips those four for an account on a role that holds none of their readers
  (`_BOOT_READERS` / `_bootMayLoad`) — a refused request would read as «failed to load». Accounts
  not on a role load exactly as before. ⚠ `_BOOT_READERS` ≡ `MANAGED_READERS`, pinned by
  `access-roles.spec.ts`.

### Frontend
- User window: the «الصلاحيات» tab became **«الدور والصلاحيات»**: pick a role (radio list), see a
  short read-only summary grouped like the Roles page, «تعديل الدور» opens it there. Own account
  and the owner are read-only. A legacy account says how many permissions it holds without a role.
  A job title only **suggests** its role (`UM_JOB_ROLE`). Removed: `PERM_MODULES`,
  `ROLE_TEMPLATES`, `JOB_TEMPLATES`, `renderPermSystem` and its CSS, `UM_ROLE_CARDS`.
- `window.SouliaRBAC` (roles-permissions.js) is the shared surface: `ensure/reload/roles/find/
  slugOf/roleName/roleDescription/tierName/permName/groups/open`.
- Roles page: a notice «N حساب بدون دور» → «مراجعة ونقل» (dry-run table → move); saving a role that
  has accounts names them first; the assign list shows each account's current role; numbers use
  Latin digits (`ar-EG-u-nu-latn`, they were Arabic-Indic).

### Verification
- `access-roles.spec.ts` 11 (any admin, own role refused, migration plan/skip/conditional write,
  guard readers, `_BOOT_READERS` mirror) — revert-checked (self-guard + conditional write → 2 fail).
  `pickup-permissions` / `shopify-prepare-ship` / `shopify-reassign` specs moved from the removed
  modal code to the Roles page `reconcile()` and `DEFAULT_ACCESS_ROLES` (revert-checked: 2 fail).
- Compiled API on a scratch copy (`soulia_rolescheck`, credentials blanked, dropped after): 23
  checks — dry run writes nothing, 3/3 active accounts moved, every held permission kept, account ≡
  role, rerun moves 0, PUT ignores perms, assign/role edit propagate, own role 403, create needs a
  role. **Real app as each moved employee, every allowed page, before vs after: 0 newly refused
  requests.**
- Browser: `users-roles-unified.cjs` 46 (ar 1440 / en 390 dark), `roles-permissions.cjs`,
  `expenses-users-layout.cjs`.
- ⚠ Pre-existing unit failures, not from this change: `header-refresh` (anchors a function that does
  not exist), `language-preference`, `shopify-peek-status`, `pickup-status-consistency`,
  `notification-setup`.
- **Not run on live.** After deploy: Roles page → «مراجعة ونقل» (it previews first).

---

## Frozen Sale-Line Cost, Average Cost & Supplier Prices — the Profit Fix (Nov 12, 2026)

Every profit figure costed each sale line at the product's **current** `buyPrice`, so editing
the purchase price on a product card rewrote the profit of every past month. Step 1 freezes
the cost on existing lines; step 2 saves it on every new sale; step 3 makes that saved cost a
moving average from purchase invoices; step 4 keeps per-supplier prices. All four are built.

### Step 3 — moving-average cost (`Product.avgCost`, `productcostevents`)
- `shared/avg-cost.util.ts` (pure): `currentUnitCost(p)` = `avgCost` if set, else `buyPrice`
  (⚠ mirrored by `_unitCostOf` in `index.html`); `averageAfterPurchase`,
  `averageAfterCorrection`, `purchaseLotsByCode` (invoice discount spread by line value).
- **Decisions:** the average starts from the card price (`avgCost: null` until the first
  purchase — no migration, no jump). **Only purchase invoices move it**; returns,
  cancellations, adjustments and supplier returns enter/leave at the current average.
  Stock ≤ 0 → the new price exactly. A purchase from before go-live is outside the average,
  so editing it changes nothing.
- `ProductCostService` (products module): `applyPurchase` (create, stock = the pre-invoice
  `_invSnapshotBefore`, after commit under a write context), `correctPurchase` (edit in
  `update()` and cancel in `performCancellation` — a **chronological replay**, see "Final
  requirements" below),
  `revalue` (admin, reason required, `POST /products/:id/revalue-cost`), `history`
  (`GET /products/:id/cost-history`, admin or `purchase-edit-price`).
- ⚠ The average is written with a compare-on-read (`avgCost` must equal what was read; 3
  retries), and each event has a unique `eventKey`, so a repeat never applies twice.
- ⚠ `avgCost` is in **no DTO** on purpose and is `@Prop({ type: Number, default: null })` —
  a nullable prop without `type` kills the API at load.
- Readers: sale stamping (create, `update`, Shopify approve, `currentUnitCosts`) now saves
  `currentUnitCost`; inventory value (screen + export, which gained «متوسط التكلفة»),
  stagnant-stock value, the inventory detail, and product analytics (cost from the lines'
  saved costs, sound returns subtracted). Report fallbacks for **unfrozen** lines still use
  `buyPrice`, so nothing moves before the step-1 backfill runs.
- UI: `.ac-row` under التسعير on the card (`_acRowHtml` / `_acLoadHistory`): the average, its
  gap to the card price, and a collapsed change log. The card's own margin still uses the
  card price — it is a pricing tool, not realised profit.
- Verified on a scratch copy through the real services (14 checks: weighted average after
  discount, stock-before logged, a sale stores it, edit and cancel corrections match the
  formula, earlier sale keeps its cost, pre-go-live purchase ignored, empty stock = new price,
  past months unchanged, revalue needs a reason) and 11 browser checks (1440 ar / 390 en).
  Revert-checked: without `applyPurchase` 5 checks fail. 9 cases in `test/unit/avg-cost.spec.ts`.

### Final accounting audit (same day)
- **Duplicate inventory loss.** A piece marked damaged/lost changes no stock; the manual
  adjustment (`adjustStock`) does. Two real double-counts existed: the same adjustment saved
  twice (double click / retry), and a −1 adjustment for a piece a customer returned damaged —
  that return already recorded the loss and never re-entered derived stock
  (`returnedItemQtyForStock`). Now: `requestKey` (unique partial index on
  `inventorymovements`) returns the same movement on a repeat; optional `unitIds` (negative
  only, count = |qty|) must be this product's pieces in status damaged/lost, are refused if the
  piece has a `returned` event while damaged, and are claimed in **`inventorywriteoffs`**
  (unique index on `unitId`, not `_id` — a restore converts string `_id`s) before the movement
  is written; claims are removed if the write fails. Each adjustment stores `unitCost` and
  `costValue` (display only — profit unchanged). The adjust window lists the product's
  damaged/lost pieces for a negative quantity and keeps one key per adjustment.
- **Untracked (Skip) sales.** Cost is saved when the line is created, before any scan, so a
  skipped piece costs exactly what a scanned one does, and no supplier is written on a sale
  line. ⚠ `knownUnitCost` returns **null** (not 0) when there is no average and the card
  price is 0: the line stays unstamped and reports as «تكلفة ناقصة»; the freeze tool skips
  such lines too (`linesMissingCost`). Sale lines now carry `costBasis: 'avg' | 'card'`.
- **Supplier returns.** Leaving at the average would drop the gap between the purchase cost
  and the average out of every figure. `applySupplierReturn` (on `مرتجع مشتريات` create)
  removes the pieces at their allocated purchase cost (`supplierReturnLots`) and recomputes
  the average; cancelling the return (`reverseSupplierReturn`) adds them back. Only products
  that already have an average; nothing historical is rewritten. The purchases KPI already nets
  `SupplierReturnOrder.total`; the cost difference now stays in stock value and future COGS.
- **Editing an old purchase invoice** (`openEditMovement`): a newly added product is priced
  from the invoice's supplier (`_editLoadSupplierPrices` / `_editPurchasePrice`), card price
  as fallback. Saved sale costs are untouched by any purchase edit.
- **Cost source in the profit report**: `getReports().costSources` — `frozen-history`,
  `sale-avg`, `sale-card`, `live-card`, `missing` (lines / qty / cost) + `zeroCostLines`,
  classified by `lineCostSourceKey`; the panel sits under the money-flow chart
  (`renderCostSourcesPanel`). Classification only — its cost total equals the cost the profit
  used (checked).
- Verified on a scratch copy: 19 scenarios (duplicate write-off, same key, damaged customer
  return refused, unflagged piece refused, count mismatch, simultaneous write-offs → one
  wins, untracked sale cost + no supplier, missing cost not 0, classification totals, supplier
  return out/in at cost, average untouched without one, purchase edit leaves sale costs, past
  months unchanged) + 7 browser checks. Revert-checked: without the write-off claim 4 fail.
- ⚠ `supplier-returns-complete/-reverse.service.spec.ts` fail before this change (their test
  module lacks `InventoryUnitsService`) — not caused here.

### Final requirements (same day)
- **A negative adjustment that names no piece** (`unitIds` empty) is refused with 409
  `UNIDENTIFIED_CONFIRM_REQUIRED` unless it carries `unidentifiedConfirmed: true` and a written
  `unidentifiedNote` (≥5 chars). The 409 body and the stored `movement.unidentified`
  `{note, confirmedBy, confirmedAt, unclaimedDamagedLost, customerDamagedReturns}` state how many
  damaged/lost pieces were not yet written off and how many came back damaged from a customer —
  the two ways a loss is counted twice. Legacy stock with no unit ids still works (confirm +
  note); positive adjustments are unchanged. `GET /inventory-movements/writeoff-candidates`
  (before `adjust`) lists the product's damaged/lost pieces with `selectable` / `blockedReason`
  (`written-off` | `customer-return`); the adjust window shows them, and the confirm block
  (`#inv-adj-unid`) when none is ticked. ⚠ `warehouse-routing.spec.ts` was updated to confirm.
- **Editing / cancelling a purchase after part of it sold** — `replayAverage` (avg-cost.util):
  every purchase is re-applied **at its original place in time** with its latest qty/cost (the
  edited invoice with the new values); stock recorded at each later event is shifted by
  (final qty − qty recorded then); supplier returns and revalues replay as recorded. Sales do
  not move a moving average, so this is exact however much was sold. The old method (remove at
  today's stock) was approximate: on the test case 314.58 vs the exact 320.56.
  ⚠ **Sales in between are never re-costed.** The edit event stores `method:'replay'`,
  `soldQtySince` and `costVariance` = Σ(correct average at the sale − saved cost) × qty, shown
  in the card history («فرق التكلفة … البيعات ماتغيّرتش»). A product added to the invoice in
  the edit enters the average now, as a `purchase` event with `method:'added-now'`.
  Accounting: profit already booked stays as booked; the variance is the size of the
  correction an accountant may post by hand (no automatic journal entry is made).
- **Mirrors** pinned by `test/unit/cost-mirrors.spec.ts` (reads the shipped `index.html`):
  profit-analysis frozen list = `LINE_COST_SOURCES`, `_REP_COST_SRC` = `LINE_COST_SOURCE_KEYS`,
  `_AC_KIND_KEY` = the event `kind` enum (supplier returns were labelled «فاتورة شراء»),
  `priceSource` labels (a purchase price with no ref read «يدوي»), `_unitCostOf` ≡
  `currentUnitCost` (a negative card price). Revert-checked: 2 fail.
- Verified on a scratch copy: 16 checks (`verify-final`: replay after 7 of 10 sold, sales
  unchanged, variance −101.67, qty edit, added product, cancel, the four unidentified rules,
  past months unchanged); revert-checked (replay ignoring the edit → 4 fail); 11 browser checks
  (ar 1440 / en 390). 7 replay cases in `avg-cost.spec.ts`.

### Primary supplier — the card's «المورد» field and the price table are one fact (same day)
The card had a free-text `product.supplier` (a name, no id) while step 4 added a per-supplier price
table: two places answering "who supplies this", able to disagree, and a renamed supplier left
every product on the old name. Now:
- **One source**: `productsuppliers.primary: true` — at most one row per product (unique partial
  index `product_primary_supplier_unique`). `product.supplier` (name) and `product.supplierId` are
  a display copy written **only** by `suppliers/primary-supplier.util.ts` → `setPrimarySupplier`.
  ⚠ `supplierId` is in no DTO; any new path that changes a product's supplier must call it.
- Callers: card save (`ProductsService.update/create`, via `syncPrimarySupplier`), bulk edit,
  Excel import, «اجعله الأساسي» (`PUT /product-suppliers/:productId/primary`), removing the
  primary row (product back to «— بدون —»), supplier rename (name follows on products and rows),
  supplier delete (its products cleared). Saving the card with the same supplier writes nothing.
- **First purchase** of a product with no supplier makes that invoice's supplier primary;
  ⚠ a later purchase from someone else **never** changes an existing choice.
- A primary chosen before any price has a row with `price: null` («بدون سعر») — never used to
  fill an invoice (`pricesForSupplier` and demand planning skip it); the card price is used.
- A name matching no supplier (old import) stays as text with `supplierId: ''`, and the card
  keeps an option for it («غير مربوط بمورد») so a save never wipes it silently.
- Migration: `POST /product-suppliers/backfill/primary` (admin, dry run by default). Local copy:
  80/80 named products matched, 0 unmatched. No effect on cost or profit (checked).
- UI: the card field is labelled «المورد الأساسي»; the table shows a «الأساسي» pill, the
  primary row first, a star to make another row primary (the card field follows without marking
  the form edited).
- Verified on a scratch copy: 22 checks (`verify-primary`: backfill, card ↔ table agree on every
  product, move / same / clear, make-primary, remove, first purchase vs later purchase, rename,
  delete, legacy text, two simultaneous changes → one primary, profit unchanged) + 13 browser
  checks (ar 1440 / en 390). Revert-checked: without the card-save sync it fails.

### Supplier price is derived from the invoices (same day)
- **One rule** (`ProductSuppliersService.recomputePrice`): a supplier's price for a product =
  its **latest valid purchase** (non-cancelled, by invoice date, ties by entry time), unless a
  manual price is newer (later date, or same day and entered after). `lastPurchase` is always
  the latest valid invoice. Nothing left → `price: null`, row kept. The manual price is kept
  apart in `manualPrice {price,date,at,by}` so it survives an invoice being edited away.
- `recomputeForPurchase(before, after)` runs after **every purchase edit** (price, qty, lines,
  or the supplier itself — both suppliers are recomputed) and **every purchase cancel**.
  Before this an edited or cancelled invoice left its old price on the card.
- ⚠ «استرجاع» (restore) only un-archives: `cancelled` stays true, so a restored purchase stays
  out of the average and the prices — correct. Pre-existing and **not touched**: restore
  re-records the vault entry of a transaction that is still cancelled.
- Backdated purchases enter the average in **entry order** (perpetual moving average); the
  stock on an old date is not recorded anywhere, so there is nothing to replay against.
- Verified: `verify-scenarios` — 38 checks, each against a hand-computed figure and the KPIs it
  reaches (card price change, discounted purchase, sale, second supplier, manual price, edit
  after sale with variance, moving an invoice to another supplier, newer purchase vs manual,
  cancel → fallback, cancel → replay, revalue, cost-source panel, product card, all past months
  unchanged). Revert-checked: without the recompute 5 fail.

### Product page — `#product/{id}` · `#product/new` (same day)
The product modal (nine sections in one 880px column) became a page: `renderProductPage()`
into `#page-product > #prd-root`. Header: back, photo, name, SKU, status, primary supplier,
then five figures (stock vs minimum, sell price, unit cost + its basis, margin, stock value —
cost figures need admin / `purchase-edit-price`). Main column: basic details → pricing & cost
(+ average row) → supplier prices → specifications → stock & storage → activity (edit history
· stock movements · performance, loaded per tab). Side column: status, organisation (primary
supplier, category, collection), media, system info. A sticky save bar shows only when
something changed (always on a new product). Below 1080px one column.
- ⚠ **Every field id is unchanged** (`#pm-name`, `#pm-sell`, `#pm-supplier`, …): `saveProduct`,
  the staff OTP / edit-request flows, SKU and name checks run as before.
  `openProductModal(id, draft)` is kept (13 callers) and routes to `openProductPage`.
- After a save the page **stays** and re-renders; a new product moves to its own URL
  (`replaceState`). Deleting leaves to the list (`_prdLeaveDeleted`, both admin and OTP paths).
- Unsaved changes are asked about on every exit: `navigateTo`, `_navConfirmTarget` (back
  buttons), and `_routeCurrentHash` (browser Back). ⚠ `closeModal()` no longer clears the
  product's dirty flag while on the page — a dialog closing over it must not drop the edits.
- Routing wired in the usual places: boot deep link, hash router, `validPages` (×2),
  `_canAccessPage` (parent `products`), `_startupPageDependencies`, `_navSnapshot`,
  `_NAV_FALLBACK`, `navBackTarget` named list, `syncNavBackButtons`, and the header breadcrumb
  (`#prd-breadcrumb`, read by `navigation-shell.js` — `?v=` bumped).
- The movement tab filters the log's substring search down to this product (`productId`/code).
- **Save bar** is a compact floating pill (max 460px), centred on the page column (never over the sidebar), inverted colours (`background:var(--text)`, text 17:1 light / 15:1 dark) with an amber unsaved dot. ⚠ Phones: `#main`/`.page` are `overflow-x:hidden` and that killed `sticky` (the bar sat at the end of the page) — `#main:has(#page-product.active),#page-product{overflow-x:clip}`, and the bar sits 92px up, above the mobile nav.
- ⚠ Supplier add row: the generic `.ps-input{width:auto!important}` comes later in the file and beat the column width, so the price box spilled over the dropdown — the rule is scoped as `.ps-row .ps-price-input`.
- `openProductPage` scrolls to the top: the window kept the products list's scroll, so a product opened mid-page. (Back restores the list position through the navigation history.)
- **The products list opens newest first** (`fxState.prod.sort = 'date-desc'` in the initial state and in `fxResetAll`, label «الأحدث أولاً»). `_fxSyncSortLabel(ctx)` renames the sort button on «إعادة ضبط الكل» — it used to keep the previous sort's name.
- **Supplier-price table** (same day): one shared column template on every row (`.ps-row`: name · 10rem price · 8.5rem date · 6.75rem actions) — rows sized by their own content made prices and dates drift. Prices end-aligned; under each price «الأقل» (strictly unique only) or «أعلى من الأقل بـ X (Y%)», plus the after-discount cost. The actions column always has three slots (filled star = primary, outline star = make primary), so icons never shift. The add form is the table's last row with the app's own select (`_pmEnhanceSelects`), not the OS list. ⚠ Figures in that line are `<bdi dir="ltr">` and the wording carries no +/− sign — a bare «+150» reversed to «150+» in RTL. 16 browser checks.
- Verified: 21 browser checks (ar 1440, en 390 dark): own URL and no modal, 5 figures, every
  field id, save bar, leave/Back guards, save stays, reload opens the same product, new →
  own URL, duplicate, unknown id state, list row still opens it, no overflow, no page errors.

### Sell price, invoice discounts and price offers (same day)
**A sell-price change on the card moves nothing historical**: every sale line stores its own
price; only new lines (the form, an edit's added line, a product swap) take today's price.

**The invoice discount was never subtracted** from «المبيعات» or gross profit in `getReports` /
`getDashboard` (the frontend «تحليل الأرباح» did subtract it — two profits for one month).
Measured on the local copy: 105,631 EGP over 460 invoices, profit overstated 8.6% (12.1% in
July). Now `shared/sale-discount.util.ts` is the one rule (stored discount, else inferred from
the totals — same as product analytics): net sales = items − discounts − returns; gross profit
uses each line's price × (1 − invoice discount ratio). Also moved to it: `productProfits` rev,
`avgOrderValue`, top customers, the daily series, the dashboard «نظرة على المبيعات» Mongo
aggregation, and «ملخص المدير» (it summed `total` incl. shipping).
⚠ **Returned profit now reverses the refund** (`ret.total`, what net sales subtract) minus the
cost of sound pieces back in stock — it used the pre-discount line price before. The report
returns `grossSales` and `totalDiscounts`; the sales card shows «بعد خصومات الفواتير X».
Verified (`verify-discount`, 25 checks): net sales + returns = what customers paid for goods
in every month and all-time; product revenue sums to it; the dashboard chart equals the report.
⚠ **This lowers past profit figures by the discounts** — owner-approved correction.

**Shopify lines are priced at what Shopify charged** (`mapItems`), the system price kept as
`listPrice`. Before, a matched SKU took the system's current `sellPrice` and the order total was
built from it («نحسب الإجمالي من أسعار النظام»), so a product on offer in Shopify was recorded and
collected at full price, the gap pushed into `discount` (#2537: Shopify discount 120, stored
1,995). Most of the 41 mismatched local lines are bundles split by hand (one Shopify product
«Bow dining (12 pieces)» → 6 × Code 42 + 6 × Code 43): after the discount fix their revenue is
the 1,550 charged. `shopify-item-removal.spec` updated to the new rule (it locked the old one).

**Price offers** (`shared/price-offer.util.ts`, `Product.priceOffers`, no DTO):
`POST /products/:id/offers` {price, from, to, reason} and `POST …/offers/:offerId/end` (admin),
`GET …/offers`. Rules: price below the base, `from ≤ to`, end not in the past, reason required,
no overlap; writes are compare-on-write; every change goes to the product's activity log.
Effective price on a Cairo day = the running offer, else `sellPrice` — computed when used, so an
offer starts and ends by itself (no cron). Stopping one sets `endedOn` = today (it stops now;
sales already made keep it); one not started yet is cancelled. Raising the base during an offer
keeps the offer, and the new base applies after it.
- Sale lines get `listPrice`, `priceSource` ('offer' | 'list' | 'manual' | 'shopify') and
  `offerId`, stamped by the server (anything sent by the client is discarded):
  `TransactionsService.create`, `approveOrder`; `update()` carries them (`carryLinePrices`) while
  the price is unchanged — an edited price becomes 'manual'. ⚠ The day comes from
  `transactionDate` (`saleDayOf`): the form saves `date` as the UTC instant, which is yesterday
  between midnight and 2 a.m. Cairo.
- Reports: `priceMarkdowns` (Σ (listPrice − price) × qty by source) + invoice discounts in a
  «الخصومات والتخفيضات» panel under the cost sources. Lines from before Nov 12 carry no
  `listPrice` and are not counted there.
- Frontend: `_effectiveSellPrice` (mirror, checked by `cost-mirrors.spec`) pre-fills the sale
  form (its business date), an edit's new lines (that sale's date) and Shopify product swaps;
  product page «عروض السعر» (`_poLoad/_poSave/_poEnd`) and «سجل سعر البيع» from the activity log;
  the header figure shows the running offer; a «عرض» chip in the products table and grid.
- **Editing**: `PATCH /products/:id/offers/:offerId` (admin) — price, end, name; the start only before it begins (a running offer's past days were sold at its price). Ended/stopped offers are not edited — «تشغيله تاني» opens a new offer pre-filled from them; the old record stays. Every edit is logged («تعديل عرض سعر» with what changed) and applies to new sales only.
- **Offer name** = `reason`, with suggestion chips (`PO_REASONS`). Running/upcoming offers on top, ended ones folded under «عروض سابقة».
- **One price display**: `_offerPriceHtml(p, day)` — offer price highlighted, base struck (`.po-pricepair`). Used by the products table/grid, the new-sale and edit pickers, the sale line (`_txLinePriceHtml`), the Shopify product picker and global search (admin price row, from the in-memory product). Dates use the system calendar (`sdp-input`).
- ⚠ When the offers block was rewritten, `_poSectionHtml` was dropped by the splice and the product page failed to open — caught by the browser check. Splice by function name, not by a range that may hold neighbours.
- **The offer is named where a line is handled** — `_offerNoticeHtml(p, linePrice, opts)`:
  a line at the offer price shows «tag · offer name · price ~~base~~» (`.po-notice.is-applied`);
  a line NOT at the offer price shows an amber «عليه عرض X بـ Y» (`.is-warn`), and in the Shopify
  edit window a «طبّق سعر العرض» button (`_spApplyOfferPrice(idx)`). Used by the Shopify items
  popover (which no longer flags «سعر مختلف» when the line is at the offer), the Shopify edit
  window's line rows, and the new-sale line (sales only, by the form's business date).
  Verified: 13 browser checks (ar/en) in `browser-notice.cjs`.
- **Order Summary names the offer like a discount code**: «الأصناف قبل العروض X» then «عرض
  [name pill] − saved» above «إجمالي الأصناف» — invoice page, invoice window, edit window, new-sale
  summary, Shopify edit-window bar and the Shopify quick view's payment chips. `_lineOfferOf(item,
  day, since)` / `_offerSummaryOf(items, day, since)` / `_offerTagHtml(name)`. Display only: the
  items total, profit and the stored lines are unchanged.
  - A stamped line names its offer (`offerId` + **`offerName`**, now in `LINE_PRICE_FIELDS` and
    written by the server, so the invoice still names an offer after it ends or is renamed). A
    Shopify line keeps `priceSource:'shopify'` but also gets `offerId`/`offerName` when its price is
    the running offer.
  - With a `day`, an unstamped line (a pending Shopify order, a line just added) is read against the
    offer running that day. A line stamped 'list'/'manual' is never re-read.
  - ⚠ **An offer speaks only for orders placed after it was created** (`_offerCoversOrder(offer,
    since)`, owner's rule): a Shopify order placed before it keeps its own price with no hint, no
    «apply» button, no chip. Shopify uses the order's own day and time (`_spOfferCtx(o)`), never today.
  - The «not at the offer» hint is blue (`.po-notice.is-hint`), not orange — it is information, not
    an error. The struck base price is the number alone (`.po-was .amt-cur{display:none}`); a line
    through the space after «EGP» read as «-650». The sale line's price box holds one price
    (`.po-line-now`); the name and the struck base sit under the product.
  - Verified: `browser-offersum.cjs` (25 checks ar/en: six summaries, an order from before the offer
    gets nothing, hint colour), `browser-linefmt.cjs` (10), `browser-notice.cjs` (13).
- **Round 4 (Nov 13)**:
  - A product added in the Shopify edit window carries `_addedAt` (display only — `validEditItems`
    drops it): it is sold now, so the offer running now speaks for it even on an order placed before
    the offer (`_lineOfferOf` uses today + `_addedAt`). The edit window's own summary
    (`_spDiscSummaryHtml`) now shows «الأصناف قبل العروض» + «عرض [name] −».
  - **Additional discount = one field** `#sp-disc-entry` («50» = amount, «10%» / «١٠٪» = percent) and
    one button. `_spDiscEntryInput` writes `_spDiscType` and the hidden numeric `#sp-disc-value`, which
    every reader (preview, preflight, save, dirty check) already uses; a type change resets the OTP
    like the old switch did. `_spSetDiscType` still exists (spec checks it).
  - **Offer mark is fluorescent lime** (`--po-neon` #e3ff3c / dark #d4f531, ink #1d2a00): `.po-tag`,
    `.po-notice.is-applied`, running-offer status pills. ⚠ Inside the neon notice the price inherits
    the ink — the dark-mode green `.po-now` was unreadable on it.
  - **Printed invoice** (`buildInvoiceHtml`) and the unsaved new-sale preview (`printTxInvoice` →
    `_buildInvoicePageHTML`): offer tag under the product, old price struck under the unit price, and
    «الأصناف قبل العروض» + «عرض X −» above «إجمالي الأصناف». The tag prints in colour
    (`print-color-adjust:exact`).
  - `shopify-order-edit.spec.ts` sandboxes stub `_spOfferCtx/_offerSummaryOf/_offerTagHtml`. Its
    «كل شريط يصرّف…» case fails before and after (it looks for `\nfunction _spRenderBulkBar`, which
    is declared with a leading space).
  - Verified: `browser-round4.cjs` (26 checks ar/en/dark: old order + added offer product, the four
    discount inputs, neon colour, print sheet and preview).
- **«أداء عروض السعر» in التقارير ← أكواد الخصم** (`renderOfferUsageReport(from, to)`, card
  `#rep-offers-section`, called beside `renderDiscountCodesReport`): per offer — name, product, offer
  price with the base struck, period, status, **times used = invoices** with a line stamped with that
  offer (`_lineOfferOf`, stamped lines only), pieces, sales at the offer (line price, before the
  invoice discount) and markdown = (base − offer) × qty. Same date rule as the discount-code table
  (`date`), cancelled invoices left out; an offer that ran in the period with no sale is listed with 0.
  Computed in the browser from `transactions` like the code table. Verified: `browser-offerreport.cjs`
  (19 checks: 2 invoices / 3 pieces with a full-price line and a cancelled offer sale ignored, ar/en/
  dark/390).
- **Shopify edit window footer** (`#shopify-edit-summary.sp-sumbar`): one labelled figure per fact
  (`.sp-sb-stat`: items · each offer · total · paid · remaining · unlinked warning), not one line of
  text. ⚠ The footer and the bar carried a hard-coded `direction:rtl`, so in English the segments ran
  backwards and wrapped mid-amount; both now follow the page direction, summary first, buttons at the
  end (stacked on phones). Verified: `browser-sumbar.cjs` (21 checks, ar/en, dark, 390).
- Not done (option ب): prices are not pushed to Shopify — an offer there is set in Shopify.
- Verified: `verify-offers` (17 checks, the 1000 → 800 → 1100 scenario), 12 unit cases in
  `price-offer.spec.ts`, 15 browser checks (ar 1440 / en 390).

### KPIs moved onto the same cost (same day)
- **Order analysis** (`order-audit.service`): a not-yet-confirmed Shopify order is costed with
  `currentUnitCost` — the cost it will be saved with on confirmation — so the estimated profit,
  total product cost and profit-after-advertising agree with what is booked later.
- **Product performance card**: `summary.netCost` (saved sale costs − sound returns, the cost
  the profit is computed from) and `summary.currentUnitCost`; the card shows both instead of the
  lifetime pre-discount `avgBuyPrice` (still returned, no longer displayed there).
- **Products and inventory tables**: `_avgCostSubHtml(p)` — a quiet «متوسط X» under the
  purchase price, only for admin / `purchase-edit-price`, only when it differs from the card.
  Not a new column, so no colspan or width changed. The inventory Excel export (both) carries
  «متوسط التكلفة»; global search shows it too (from the in-memory product, no backend change).
- **Demand planning**: `buildLastPurchasePriceMap` ends with the newest active supplier price
  (`productsuppliers`, by `priceDate`), else the last invoice price, else the card.
- **After-sales return fallback** (original line never frozen): `currentUnitCost`, not `buyPrice`.
- Verified on a scratch copy: pending-order cost = 2 × average (154, card would be 850),
  newest supplier price wins, `netProfit = netRevenue − netCost`; 5 browser checks (tables,
  card, no page errors). All order-audit specs pass (43).

- `backend/src/shared/line-cost.util.ts` is the one rule: `lineUnitCost(item, liveBuyPrice)`
  returns `item.unitCost` when `costSource` is in `LINE_COST_SOURCES`
  (`legacy-frozen` | `sale-snapshot` | `return-original`), else the live card price,
  **exactly as before**. A frozen 0 is a real value. ⚠ `index.html` mirrors that list.

### Step 2 — where the cost is written
- `TransactionsService.create` (type مبيعات): `stampSaleLineCosts` from the same
  `_invSnapshotBefore` the movement log uses. Covers manual sales, `scanned-sale` and the
  after-sales replacement (all go through `create`).
- ⚠ `ShopifyService.approveOrder` writes with `txModel.create` directly, so it stamps itself.
- `update()`: `carryLineCosts` then `stampMissingSaleLineCosts` — existing lines keep their
  cost (also when their qty changes), only new lines take today's cost.
- Return lines take the **original sale line's** cost (`returnLineCost`): `ReturnsService.create`
  and the after-sales case lines (they flow on via `...line` to receipt/damaged splits).
- ⚠ **The server always decides the cost.** Internal callers pass raw objects (no validation
  pipe), so `stampSaleLineCosts` strips any incoming cost first. Revert-checked: without it, a
  cost of 1 sent with the sale was stored as-is.
- A product unknown at sale time is left unstamped (live fallback, = 0 today).
- Readers switched: `getDashboard`, `getReports` (gross profit + `productProfits`),
  `computeReturnedProfitLoss`, `order-audit.service` (confirmed orders), and the frontend
  profit analysis (hand-kept mirror in `index.html`, ~line 58140). ⚠ A new place that costs
  a sale line must go through `lineUnitCost`, or two screens show two profits for one month.
- `POST /transactions/backfill/freeze-line-costs` (admin, `{dryRun:false}` to write) →
  `freezeLegacyLineCosts`. Same matching as the reports (code, first product wins). Covers
  cancelled/archived sales and `returnrequests` lines. Never re-freezes; a line whose product
  is missing stays unfrozen and is listed. Writes are conditional on the items being unchanged.
- ⚠ **Edits would have wiped the cost**: the DTO whitelist and Shopify's `validEditItems` both
  drop unknown line fields (`validEditItems` also drops `lineId`). `update()` calls
  `carryLineCosts(existing.items, dto.items)` right before the write: match by `lineId`, else
  by a code unique on both sides. **A cost sent by the client is always discarded.**
- Verified on a scratch copy (`soulia_costcheck`, credentials blanked) through the real
  services: 1,947 sale lines + 20 return lines frozen, gross/net/returned profit and
  per-product profit identical for all 24 months 2025–2026 and the dashboard, **unchanged
  after halving every `buyPrice`** (control: unfrozen, Oct 2026 would move 382,844 → 480,781),
  second run freezes 0, manual and Shopify edits keep the cost. Revert-checked: without
  `carryLineCosts` a Shopify edit loses it.
- Step 2 on the same scratch copy: a new manual sale, an edit adding a line (after changing
  the card price), a Shopify confirmation and a return request all stored the expected cost;
  this month's gross profit unchanged after halving every `buyPrice`; the return kept the
  original 295 after the card moved twice. 20 cases in `test/unit/line-cost.spec.ts`.
- Not run on live yet. Deploy, then run the step-1 endpoint (dry run first) — sales made
  between deploy and the run are frozen by it. One local line («عياشة») has no product.

### Step 4 — supplier prices on the product card (`productsuppliers`)
One row per (product, supplier): `price` (the invoice line price, before the invoice
discount), `priceSource` `purchase|manual`, `priceDate`, `lastPurchase {txId, ref, date, qty,
price, unitCost}` (`unitCost` after the line's share of the invoice discount), `activityLog`.
⚠ **A reference price only — profit never reads it.**
- `ProductSuppliersService` (suppliers module), routes `GET/PUT/DELETE /product-suppliers`.
  Read: admin, `purchase-edit-price` or `purchase-create` (the purchase form needs it). Write:
  admin or `purchase-edit-price` — same rule as editing the card's purchase price.
- `TransactionsService.create` (purchase branch) calls `recordPurchase` — after commit when a
  write context is present. ⚠ **An older-dated invoice never overwrites a newer price.**
  Remove = `active:false`; the next purchase from that supplier brings the row back.
- The purchase form now saves `supplierId` (from the option's `data-id`); the server also
  stamps it when it matches the name — 34 of 39 local invoices had only the name.
- `POST /transactions/backfill/supplier-prices` (admin, dry run by default): oldest invoice
  first, supplier matched by id or exact name (the ledger's rule), unmatched names listed.
  Local: 39/39 matched, 106 rows. ⚠ The earlier "41 products with several suppliers" counted
  name-only and id-linked invoices of one supplier twice; the real figure is **9**.
- Frontend: card section `#ps-sec` (`_psLoad/_psRender/_psSave/_psRemove`) — its input events
  stop at the section so they never mark the product form dirty. «الأقل» shows only for a
  strictly unique lowest price. The new-purchase form fills each line from the chosen
  supplier (`_txPurchasePrice`), falls back to the card price, tags the source under the
  line, and re-prices on supplier change **only** lines still at their automatic price.
  PO conversion fills and compares against the PO supplier's price (`_convReferencePrice`).
- Verified: compiled backend on a scratch copy (backfill, a name-only purchase stamping its
  `supplierId`, backdated invoice ignored, manual edit/remove, negative rejected) and 16 checks
  in a real browser against that backend (1440 ar / 390 en, no overflow, no page errors).

---

## Failed Delivery — Who Pays, Redelivery Fee, Carrier Compensation (Dec 6, 2026)

Owner's rules: customer-caused failure (refused / unreachable / wrong address) → the customer bears the
carrier fee and other costs (packaging…), deducted from what they paid; courier-caused (courier error / lost)
→ Soulia bears it, refunds the customer everything, and claims compensation from the carrier. No partial receipt.
Rules: `shared/failed-delivery-accounting.util.ts` (`faultOfOutcome`, `isDeliveredToCustomer`, `failedDeliveryEvents`,
`summarizeFailedDeliveries`, `redeliveryCharge`).
- ⚠ **Cash**: Bosta nets every fee out of its transfer, so a failed waybill's fee and a compensation paid inside the
  transfer are NEVER vault entries. The batch payout's expected = Σ net − return fees − failed-waybill fees
  (`shipmentAttempts[].carrierFee`, `failedDelivery.returnShipCost`) + wallet compensation; each claimed once by
  `carrierPayoutId` (`claimFailedDelivery` / `releaseFailedDelivery`, arrayFilters). Payout: `failedLegFeesBooked`,
  `compensationBooked`. Statement lines `failed-leg-fee`, `compensation`.
- **Close** (`closeFailedDelivery`): fault from the outcome; customer → refund = paid − carrier fee − `otherCharges`
  (+ `otherChargesNote`); courier → refund forced to everything paid (field locked in the dialog). Every close cancels
  the sale; «lost» also writes off every piece (`goodsLossCost` = line costs; untracked pieces via a confirmed
  adjustment, `requestKey fdlost:<tx>:<product>`). `shipLoss` is no longer written. Refused on a delivered order except
  «courier-error» (one delivered rule with the returns path: `isDeliveredToCustomer`).
- **Reship** (`reshipFailedDelivery`, DTO `fault` required, `carrierFee`, `carrierFeeSource`, `customerCharge`):
  customer → `redeliveryFee` += charge, inside total/remaining, NEVER in `shipCost` (carrier settlement bills
  `shipCost`; putting it there invented a saving); courier → nothing on the invoice. A second click → 409
  (conditional write). `redeliveryFee` is shipping in `invoiceShipCharged` ⚠ ≡ `_saleShipCharged` / `_redeliveryFeeOf`;
  shown as its own line on the invoice page, window, print and image; the edit window keeps it read-only in the total.
- **Compensation** (`carrier-compensation.service/.controller`, `transactions/:id/carrier-compensation`):
  claimed → approved (amount, channel `wallet` = inside the Bosta transfer | `direct`) → received (direct: ONE vault
  entry «تعويض من بوسطة», ref `<ref>-CMP`; wallet: at payout completion) or rejected. One open claim per order. Perms:
  claim `delivery-issues-close`; approve / receive / reject `carrier-settle-approve`. Frontend `carrier-compensation.js/.css`
  (`window.SouliaCompensation`, card in the invoice side column).
- **Loss = carrier fees + goods not returned − redelivery fees − kept from the deposit − accepted compensation**,
  per order and by fault, in التقارير («خسائر فشل التوصيل», `renderFailedDeliveryPanel`) and subtracted from gross
  profit in `getReports` / `getDashboard` (`failedDeliveries`). ⚠ **Only records written by this code count** (they
  carry `fault`); the start date is stored in `classificationchanges` key `failed-delivery-accounting`.
- ⚠ **Cancellation fixed (pre-existing)**: `performCancellation` saved «ملغي» BEFORE refunding the deposit, so a vault
  that could not cover the refund left the order cancelled with nothing refunded. Each refund segment is now checked
  first (`saleDepositRefundsByMethod` + `assertSufficientBalance`) — a refusal leaves the order untouched.
- Tests: `test/unit/failed-delivery-accounting.spec.ts` (11), payout case in `carrier-batch-payout.spec.ts`
  (revert-checked), mirror cases in `shipping-discount-mirror.spec.ts`, 1 case in `transactions.service.spec.ts`
  (revert-checked), `test/browser/failed-delivery-accounting.cjs` (57, ar/en dark/390). Compiled API on a scratch copy:
  59 end-to-end checks (refused 300 − 112.86 − 20 packaging = 167.14 back, courier refund 300, reship both faults +
  double click, lost parcel stock unchanged, compensation both channels, payout preview, report figures, delivered
  rule both ways, empty vault leaves the order untouched). **Not tried against real Bosta.**

## A Failed Delivery Attempt Is Not a Return — `shipIssueState: 'attempt'` (Nov 15, 2026)

A FAILED_ATTEMPT (customer not at the address, rescheduled for tomorrow) opened the same state as
RETURNED, so the invoice asked «هل وصلت الشحنة المرتجعة إلى المخزن؟» about a parcel the courier
was about to re-deliver, and locked collection. Rules in `shared/ship-issue-state.util.ts`:
- **'attempt'** = failed attempt, parcel still with the courier → follow up with the customer
  (blue banner with reason + retry date + «تواصل مع العميل», no warehouse question). Ends by
  itself: DELIVERED → `closed` with **no** `failedDelivery` (the order succeeded); RETURNED →
  `open`. Close / «لم تصل بعد» / reship are refused while 'attempt' (`assertNotStillWithCourier`).
- **'open'/'awaiting'** = RETURNED only (the old receipt question and its endings, unchanged). A
  failed return-leg attempt does not turn it back into 'attempt'; 'awaiting' survives a new event.
- Notification only on entering a state, not on every carrier update inside it.
- Old orders: `BostaService.onModuleInit` moves 'open'/'awaiting' opened by FAILED_ATTEMPT (not
  RETURNED, no failedDelivery) to 'attempt' once, 10 s after start (idempotent).
- **One carrier event saved once**: the same attempt arrived from Bosta's attempt list AND as the
  live update with different `key`s, so the history showed it twice. `carrierEventIdentity`
  (shipment + status + exceptionAt) + `newCarrierEvents` decide what to append; the invoice
  timeline (`index.html` carrierHistory loop, `invoice-timeline.js`) hides duplicates already saved.
- Tests: `test/unit/ship-issue-attempt-vs-return.spec.ts` (8; revert-checked: 5 fail without the
  rules); `bosta-tracking-followup.spec.ts` now expects 'attempt' for failed attempts.

## Editing an Order Before the Courier Collects It Updates Bosta (Nov 14, 2026)

Editing a sale in سجل المعاملات whose Bosta shipment is still «Created» (not picked up) now also
changes the delivery at Bosta: **COD** (= the new remaining), **receiver** (name + phone),
**drop-off address** (city + line), **notes**. Rules in `shared/bosta-shipment-edit.util.ts`.
- Endpoint: `PUT /deliveries/{bostaOrderId}` with any of `cod`/`receiver`/`dropOffAddress`/`notes` —
  from Bosta's official SDKs (bosta-python `Delivery.update`, bosta-nodejs `updateDelivery`).
  Bosta's help centre («Orders modifications»): Created → the business edits; picked up → only Bosta
  staff; out for delivery / exception → nobody. ⚠ This corrects the older note «Bosta has no endpoint
  to edit a live shipment» — true after pickup, not before.
- `TransactionsService.update`: when the edit touches money or any shipment field and
  `shipmentLocallyEditable` (bostaStatus CREATED, not Picked-Up/Shipped, no after-sales case),
  `BostaService.shipmentEditableNow` reads Bosta's LIVE state first. Editable → the live-shipment
  block (admin-only + confirmation) is skipped; anything else → that block applies as before.
- After the save, `updateShipmentAfterEdit` PUTs only what changed, re-reads the delivery to confirm
  the COD, then sets `bostaOriginalCod`, `codCollectionStatus`, `bostaShippedAddress`, clears the
  cached AWB (re-prefetched) and pushes `shipmentEvents` `updated`. ⚠ Never throws: on refusal the
  order stays saved and gets `bostaEditSync {status:'failed', error}` + an `update-failed` event; the
  settlement's COD-mismatch review still catches the difference.
- ⚠ `shippingBostaCity` was missing from both transaction DTOs, so the whitelist dropped it on every
  edit (and create): a changed city kept the old English name, which createOrder prefers. Added.
- **Must be done at Bosta → a notice with a link** (`_bostaLinkNotice`, stays 20s / until ×): opens
  the order on Bosta's business dashboard (`_bostaBizUrl`, business.bosta.co/orders/{tracking}).
  Shown when Bosta refuses the update, and when the server refuses a value edit on a collected
  shipment — that refusal is now coded `BOSTA_SHIPMENT_LOCKED` + `trackingNumber`
  (`_bostaLockedEditError`, in both edit-save catches).
- Frontend: `_bostaEditSyncToast` after the save (asks to reprint the label), the shipment log shows
  «عُدّلت الشحنة في بوسطة» / «تعذّر تعديل الشحنة» with the fields and the new COD.
- Tests: `test/unit/bosta-shipment-edit.spec.ts` (10; revert-checked: dropping the COD read-back
  fails 1). ⚠ **Not yet run against Bosta** — try one test shipment before relying on it.

## Bosta Pickup — One Request per Warehouse per Day; Late Orders Join It (Nov 14, 2026)

40 orders ready → a 40-parcel pickup request → 7 more prepared before the courier comes. Bosta refuses a
second request for the same warehouse and day, so those 7 must JOIN today's request.
- **Shipped column groups by the day the courier COLLECTED** (`shippedAt`, else the `SH-<day>` ref),
  not the day the order was sent to Bosta (`_puDailyShipment`) — 47 orders sent over two days but picked
  up together are one card. Orders still awaiting pickup keep the send day.
- The pickup dialog offers, per request on the chosen warehouse: `ext:<id>` «إضافة لطلب قائم وتحديث
  العدد في بوسطة» (existing `extendPickup`, PUT to Bosta, only while `canExtend`) and `att:<id>` «ضمها
  لطلب الاستلام دون تعديل العدد في بوسطة» → `POST /shipping/pickups/:id/attach-orders` →
  `attachToPickup`: **no Bosta call**, orders added to `orderIds` (the unique reservation) and to
  `extraOrderIds`, history `outcome:'attached'`. Allowed by `pickupCanAttach` (created, has a Bosta id,
  no unconfirmed update, `scheduledDate ≥` Cairo today) — so it works after the cutoff and after the
  courier is assigned, when `extendPickup` is refused. When an «ext» attempt is refused the dialog
  reopens on «att» for the same request.
- Board chip: joined orders read «مضافة لطلب الاستلام»; unjoined ready orders read «جاهزة بعد طلب
  الاستلام — ضمها له» when a joinable request exists (was «لم يُسجَّل طلب استلام»).
- Tests: 3 cases in `bosta-pickup-extension.spec.ts`; `test/browser/bosta-pickup.cjs` (option values
  are now `ext:`/`att:`) + a 40 + 7 case.

## Merging Prep Groups — Drag a «قيد التجهيز» Card onto Another (Nov 14, 2026)

With two or more prep cards, dragging one card's header onto another merges the dragged group INTO
the one it is dropped on (1 onto 2 → group 2 holds both).
- Backend `POST /transactions/pickup-orders/merge-prep {sourceRef, targetRef, ids}` →
  `TransactionsService.mergePrepGroups` (perm `pickup-orders-edit`). Moves only orders still
  `Preparing` under `sourceRef`; ⚠ refused (409) when the source no longer holds exactly `ids`
  (an order joined, left or went to Ready meanwhile) or the target is gone; a group onto itself → 400.
  The target keeps its identity (note, carrier, created at/by — same rule as joining a group);
  **each order keeps its `prepChecked`** (the picking already happened). History `merge-prep` with `fromRef`.
- ⚠ Live event action is **`merge-prep`**, not `preparing` — `_puApplyRealtimeEvent` clears
  `prepChecked` on `preparing`, which would wipe ticks on every other screen.
- Frontend: `_puIsPrepMergeDrag`, `puMergePrepGroups` (confirm names both groups and the merged size,
  warns when the source's note/carrier differs), `_puEndBoardDrag` (one cleanup for every drag trace).
  Hovered card: dashed outline + «أفلت للدمج هنا»; other cards get a faint dashed outline while a
  prep card is dragged (`body.pu-prep-merge-drag`). ⚠ `puBoardDragOver` returns BEFORE
  `preventDefault` for prep-over-prep, so the column itself never accepts the drop (only a card does).
  Dropping on its own card / cancelling the confirm changes nothing. Pending rows dropped on a card
  still join it as before.
- Tests: 4 cases in `transactions.service.spec.ts` (`mergePrepGroups`, revert-checked: without the
  source check 1 fails); `test/browser/pickup-prep-merge.cjs` (30 checks, ar/en: self-drop refused,
  hint, confirm text, one request, 3 orders in one group, tick kept 1/3, cancel, 409 keeps both).
- Not done: no touch path (HTML5 drag and right-click do not work on phones).

### Merging «جاهز للشحن» groups — drag a ready card onto another (Nov 15, 2026)
Same gesture as prep cards, plus right-click «دمجها في». `POST /transactions/pickup-orders/merge-ready
{sourceRef, targetRef, ids}` → `mergeReadyGroups`: moves only `pickupRef` (+ the target's `pickupDate`),
history `merge-ready`, live event `merge-ready`. ⚠ Nothing else changes — Bosta shipment, pickup-request
membership (`bostapickups.orderIds` is by order id), vault, stock.
- Refused (`shared/ready-merge.util.ts` `readyMergeBlock`, mirrored by `_puReadyMergeBlock`): a source order
  already with the courier (not `Ready`, `shippedAt`, or a Bosta state other than CREATED/VALIDATION_ERROR/
  DELETED/CANCELLED) · different carrier · different warehouse · each group under a DIFFERENT Bosta pickup
  request. Source changed since the read → 409. The hovered card turns red with the reason.
- Source with no pickup request onto a target that has one: allowed; after the merge it offers to open the
  pickup window («ضمها له») — `attachToPickup` needs every unreserved ready order, so it is not automatic.
- **One rule for both paths** (owner, Nov 15): `assertReadyMoveAllowed` in TransactionsService is used by the card merge AND `addToPickupRun` (edit-run window «تعديل العملية»). `addToPickupRun` used to accept `Picked-Up` orders and write them back to `Ready`, and answered every refusal with `{updated:0}`; now only `Ready` orders move and a refusal returns `READY_MERGE_BLOCKED` + reason. The window disables an order already with the courier, and a target group that cannot take the selection shows why (`.pu-edit-ticket-why`).
- **Verified over the compiled API on a scratch copy** (`soulia_readymerge`, credentials removed, empty Bosta/Shopify keys, own JWT secret, dropped after): `scripts/verify-ready-merge.cjs`, 26 checks — allowed merges (no request → group with one, same request, legacy order), every refusal with nothing written, stale 409, self/gone target, 403/401, the edit-run path, and no vault/stock/ledger row written. Revert-checked: disabling the block fails 8. ⚠ `bostapickups` has a unique index on (scheduledDate, businessLocationId) — test fixtures need distinct locations.
- Tests: `test/unit/ready-merge.spec.ts` (7), `test/unit/pickup-daily-shipping.spec.ts` (+1 edit-run refusal), `test/browser/pickup-ready-merge.cjs` (38, ar/en).

### Quick sort inside a prep group (same day)
One compact «ترتيب» button beside the workspace search (`#pw-sort-btn` in `#pw-sortbar`,
`pwOpenSortMenu` → the shared `_puShowCtxMenu`): ترتيب المجموعة · «الأقدم انتظاراً» · «الأحدث» ·
«الأعلى قيمة» · «الأقل قيمة» · «الأسرع تحضيراً» (fewest pieces, then fewest products, then oldest).
The button names the active sort (`.is-set`). (Was five chips — owner asked for a short menu.) The sort lives INSIDE
`_pwOrderForDisplay`, so completed orders still sink to the bottom and **auto-advance follows the
sort** (`_pwNextPending` reads the same order). Choosing a sort opens its top order still to pick.
Order time = `shopifyCreatedAt` → `date` → `createdAt` (`_pwOrderTime`); the age sorts add a
«منذ N يوم» chip on each card. Remembered per user (`_colsPrefKey('soulia_pw_sort')`), ⚠ read lazily
(`_pwLoadSortPref`) — at parse time nobody is signed in, so the key would lack the user id.
Test: `test/browser/pickup-prep-sort.cjs` (56 checks ar/en, incl. reload memory and auto-advance).

### «تحضير هذا الطلب» locked until every piece is handled (same day)
- For anyone who can scan (`inventory-units-view` + `-allocate`), the prepare button is **disabled**
  (`.is-locked`, grey, with a «handled / needed» counter, `data-locked="1"`) until every piece is
  scanned or marked «تجهيز بدون مسح». Then it turns solid green «اعتماد التحضير» with a tick that
  draws itself + one soft ring (`.pw-tick-unlock`, kept ~900ms via `pickState.unlockAt` because the
  summary reload re-renders twice). Full scan still auto-approves (`_pwAutoPrepareScannedOrder`);
  with skips the operator clicks it; then the usual Bosta dialog. Users without scan perms: unchanged.
- ⚠ `pucoTickOrder`'s busy reset sets `disabled = data-locked === '1'` (it used to force `false`),
  and `_pucoTickOrderImpl` refuses an incomplete order with `_pwWarnIncompletePicking` before any
  request — keyboard/console/stale render cannot approve.
- Test: `test/browser/pickup-prep-lock.cjs` (30 checks ar/en: locked 0/2 → 1/2 → unlocked, animation
  once, focus, one prepare request, Bosta dialog). ⚠ Puppeteer element/clip screenshots resize the
  page (re-render) unless `captureBeyondViewport:false` — the tick then looks undrawn.

### Compact order header + one-row scan station (same day)
Owner: the header and scan box were taller than the product cards. `prep-workspace-compact.css`
(loaded right after `scan-station-redesign.css`, so equal-specificity rules win) + `.pw-head-compact`:
- Header = two quiet lines: `#ref [copy] | name`, then status · carrier · employee · date and the money
  as plain figures (`.pw-cust-money` / `.pw-cm`: total, remaining in blue, paid, discount). The
  `.pw-money` tiles and the discount/paid chips are gone. «تحضير هذا الطلب» is a solid green 44px
  button (done = quiet outline); full width on phones.
- Scan station = one grid row: next item · «تم مسحها / مطلوبة» · scanner status + «إدخال باركود
  يدوي»; the duplicate «متبقية» box is hidden; progress is a 3px line along the bottom. Below 1100px
  the scanner row drops under. Measured at 1440: header 93px, station 56px, first product 206px below
  the header top.
- Tests: `test/browser/prep-workspace-compact.cjs` (32 checks: ar/en, dark, 1440/1024/390).
  `preparation-workspace.cjs` now reads the prepare button's background, and its scan wait read the
  «Required» counter (could never be 1) — fixed to «Scanned»; it then stops at a pre-existing
  `after-sales.js printOrderCase` stub error (`popup.close`). `pickup-preparation-flow.cjs` moves the
  mouse away before reading the send button colour (it was measuring a hover).
  ⚠ `picking-scan.cjs` fails on the committed code too: it extracts `items.map(it => {`, which is now
  `items.map((it, index) => {`.

### Send to Bosta later + exchange labels in the prep workspace (same day)
- A prepared Bosta order whose send offer was postponed («لاحقاً») shows **«إرسال Bosta»** in the
  workspace bottom bar (`_pwShipStateHtml` → `pwSendToBosta` → the same `_bsfMaybeOffer` dialog). Once
  sent: «أُرسل لبوسطة» + the tracking number (click copies it). Nothing for an unprepared order.
- ⚠ **Exchange labels**: an exchange ships from its after-sales case; the replacement sale gets
  `bostaTrackingNumber` but deliberately **no `bostaOrderId`** (`after-sales-shipment.ts`). Every
  print gate required `bostaOrderId`, so the label was never offered. `_bsfIsSent(o)` now also counts
  `bostaTrackingNumber` + an after-sales case, and the workspace print/preview buttons, the invoice
  ⋮ «طباعة بوليصة Bosta» and the label cache use it. The backend `getAwb` already printed by
  tracking number. An unshipped exchange's button opens its case («ملف الاستبدال»), as before.
- **Compact bottom bar** (owner: too crowded): one chip «✓ بوسطة | tracking» (click copies),
  then icon buttons — print label (green with a ✓/count badge once printed), invoice, and «⋯»
  (`pwOpenMoreMenu`, opens upward via `_above` in `_puOpenCtxPanel`): preview label · copy tracking ·
  TAG · move to a new prep group · back to pending. The primary «نقل … للجاهز» stays at the end.
  Before sending: the green «إرسال Bosta» button in place of the chip.
- ⚠ `_pwSiblingNoteHtml` guards `_unshippedSiblingsFor`: in the split runtime it is a lazy bridge
  that returns a Promise until the Shopify module loads; opening the workspace first threw
  «.filter is not a function» (seen intermittently; pre-existing).
- Test: `test/browser/pickup-prep-bosta-later.cjs` (36 checks ar/en, incl. one-row bar and «⋯»).
- Order cards in the group list (`_pwOrderCardHtml`) no longer print the phone or the «متبقي» chip
  (owner: crowding; the total is on the card and the remaining is in the header). Phone search still works. `preparation-exchange.cjs` and
  `pickup-preparation-flow.cjs` still pass.

### Scan sounds + wrong-product alarm in the prep workspace (same day)
- `_pwScanSound(kind)` (WebAudio, no files): `ok` a light two-note success chime (C6→G6) · `warn` one
  short soft low tone on any other rejected scan (already registered, quantity complete, other order, not
  found, queue full…) with its usual message · `alarm` a short «error buzz» (two quick ~150 Hz square
  buzzes, low-pass, ~0.25 s; peak 0.24, measured offline) on a product NOT in the order. ⚠ The owner
  rejected a long bass buzzer as annoying — keep it short.
- Once every piece is accounted for, «إدخال باركود يدوي» (and its field) is not drawn. `_pwScanSoundFor(feedback)`
  is called only where a scan outcome is decided (both scan functions, the queue drain), never on a
  render — a re-render plays nothing.
- Wrong product = `_pwScanError` sets `wrongProduct` when the reason is the server's «Barcode does not
  match one exact sale line» or the pack-path «Wrong product» (not «Assigned piece…»): solid red
  banner `.is-wrong-product` «منتج خطأ · لم يُضف» / «هذا المنتج غير موجود في الطلب» + a shake and a red
  outline on the station (`prep-workspace-compact.css`, dark-mode overrides needed — picking-scan.css
  tints dark error text pink). The next correct scan clears it.
- ⚠ **«Not in the order» is checked FIRST** (`pickUnitInSession`, code `WRONG_PRODUCT`; the browser's pack
  path in `pwScanAnyOrderUnit` too) — before pack membership, supplier return or «assigned to another
  order». Otherwise two wrong products scanned in a row got different messages and sounds, depending on
  each piece's own state. Test: «answers a product that is not in the order the same way» in
  `inventory-scanning.spec.ts` (revert-checked).
- Test: `test/browser/pickup-prep-scan-sound.cjs` (36, ar light / en dark; revert-checked). ⚠ The
  result fades in — a clip screenshot needs `captureBeyondViewport:false` or it captures mid-fade.

### Order edited while it is being prepared (same day)
Scenario: 4 products, A scanned, then the order is edited and A removed. Before, A's piece stayed
`picking` on a line that no longer existed — out of the picking summary and out of stock for good; a
lowered quantity made approval impossible (scanned + skipped had to equal qty).
- `inventory-units/picking-edit-reconcile.ts`, called at the end of `TransactionsService.update()`
  when a sale's items were sent (Preparing/Ready, not handed to the courier): pieces whose line was
  removed or now holds another product → `available` (event `picking-undone`, reason «Order edited
  during preparation»); a lower quantity drops «without scan» skips first, then the newest scans; skips
  on removed lines switched off; «تم التحضير» cleared only if the order is no longer fully covered;
  sale `unitTrackingRevision` +1 (a scan in flight retries). Stores `prepEditNotice {id, at, by,
  removed, added, changed, released:[{manualCode,code,name}], prepReset}` + pickupHistory
  `edit-during-prep`. Nothing touches stock balances or money. Needs the editor's user id:
  `update(…, actorUserId)` from the controller (`req.user.userId`) and Shopify's edit approval
  (`actor.id`). ⚠ A normal edit emitted NO live event before — now `tx:updated {_id, action:'edit'}`.
- `POST /transactions/pickup-orders/:id/prep-edit-ack {noticeId}` clears it (conditional on the id).
- Prep screen: `_pwPrepEditNoticeHtml` — amber card above the scan station: who/when, removed (struck),
  quantity from→to, added, and «أرجع هذه القطعة إلى الرف» with the U-code. Scanning AND approval pause
  only while a piece has to go back (`_pwPrepEditBlocks`); additions/quantity raises never pause. One
  warning tone when the notice arrives (once per notice). «تم الإرجاع — متابعة التحضير» resumes.
- Tests: `test/unit/picking-edit-reconcile.spec.ts` (7), `test/integration/picking-edit-reconcile.service.spec.ts`
  (4, scratch Mongo 27018; revert-checked: not releasing the piece fails 1), `test/browser/pickup-prep-edited.cjs` (34).
- Not done: a Ready order given a NEW line keeps «Ready» (only its released pieces are handled).

### Tag colours after a refresh + product photo fill (same day)
- TAG pills drew in the default green after a refresh: on a quick startup `/tags` is held back and the
  first paint ran with an empty `masterTags`. Now `masterTags` starts from a browser copy
  (`localStorage['soulia_master_tags']`, names + colours only) and every load goes through
  `_setMasterTags` (startup, background, `loadMasterTags`, promotions.js `?v=6`); the startup publishes
  tags as soon as their own request lands (index 7) and repaints the prep board / Movements.
  Test: `test/browser/pickup-tag-colour.cjs` (first load + a refresh with /tags slow; revert-checked).
- Prep cards: product photos fill their square (`object-fit: cover`, pickup-workspace.css line ~591;
  was `contain`, which left grey bands on non-square photos).
  **Nov 26, 2026**: the photo now fills the card's whole photo column edge to edge (full card height,
  touching its top/bottom/start edges, keeping the card's outer corners). End of
  `prep-workspace-compact.css`: card padding pinned to `--pwc-pad` (10px, 9px ≤600px) and the photo
  cancels it with negative margins — ⚠ change both together. The «N ×» badge stays on its corner.

### Right-click menus + TAGs on prep cards (same day)
- **Group card on the board** (`_puPrepGroupCtx`): فتح الطلبات · TAG لكل طلبات المجموعة · دمجها في
  <each other group> (→ `puMergePrepGroups`) · إرجاع المجموعة إلى المعلّق (`prepGroupBackToPending`,
  same rule as dragging to Pending).
- **Order card in the workspace** (`_pwOrderCtx`, `oncontextmenu` on `.pw-ocard`): نقله إلى مجموعة
  تحضير جديدة (`puSplitOrderToNewGroup`; disabled when the order is alone) · TAG · إرجاعه إلى المعلّق
  (existing `pucoRemoveFromPrep`).
- Split = `POST /transactions/pickup-orders/split-prep {sourceRef, ids}` → `splitPrepGroup`: the
  SERVER names the new group (RRR-DDMON, Cairo date, never a ref in use), the source must keep ≥1
  order, ids must still be in the source (409), carrier inherited, `prepChecked` kept, live event
  `split-prep` (handled like `merge-prep`).
- One menu component `_puShowCtxMenu` / `_puOpenCtxPanel` (`.pu-ctx`, on `<body>`, z 100001, above the
  workspace): ↑/↓, Escape (focus back), closes on outside click / scroll / resize / blur. Read-only
  users see actions disabled.
- **TAGs are the Movements TAGs** (`masterTags`, `PATCH /transactions/:id/tags`, one PATCH per order,
  partial failures named). Picker `_puOpenTagPicker(e, orderIds, subject)`: a tag on every target
  order = filled (click removes from all), on some = dashed «n/total» (click adds to all); a typed
  name creates the master tag. Shown outside as pills by `_puCardTagsHtml(orders, 3)` on the board
  card (a tag on only some orders reads «1/2») and on each workspace order card; +N beyond 3.
- Tests: 3 split cases in `transactions.service.spec.ts`; `test/browser/pickup-prep-context-menu.cjs`
  (38 checks ar/en). Screenshots `artifacts/pickup-ctx-*.png`, `artifacts/pickup-tags-*.png`.

---

## Invoice Edit Window — Locked Fields, Deposit Card, Another Deposit on a Confirmed Sale (Nov 14, 2026)

**Fields** («بيانات الطلب»): ordinary editable inputs (owner, Nov 14 — the per-field pencils were removed). `_efEnhance`
(run at the end of `openEditMovement`) only adds `.ef-flow` (widths follow the content, per-field `:has(#edit-tx-…)` bases),
`.ef-field` (on a soft `--surface2` panel; label above; white input, 1px #c3cbd4 border (#3d4d43 dark), hover darker, 8px radius, 42px, brand-green focus; values start-aligned,
right in RTL) and the amber dot on a changed field. ⚠ The base rule's `:not()` selectors outweigh plain `:focus`/RTL rules —
match the same selector. The city input is `readonly` (it opens a picker) and is exempt from the grey readonly look.
Every control keeps its id, so `saveEditMovement` is unchanged; a refused save focuses the field with the error
(`_efOpenInvalid`). The deposit card's amount pencil (`.ef-pen`) stays.
Opening: the window stays invisible until lines/totals are drawn, then rises in once at its final size (`.etx-ready` →
`etxIn`, 600ms fallback; ⚠ the hidden rule must outweigh window-system.css's generic fade-in), the
cursor shows progress while the full record loads. The window fits its content (max 85vh / 92vh phone) and stays centred (owner's call); «بيانات الطلب»
slides open/closed in `toggleEditMetaPanel`, so the window grows smoothly. «طريقة دفع المتبقي» uses the app's list
(`_pmEnhanceSelects`, `data-icons="pay-method"` → vault logos, a clock for «آجل»). The reference field shows `#` before it.
⚠ **Shipping cost could not be set to 100+ (fixed Nov 14):** its `oninput` cleanup regex `/(\..*?)\..*/` sat inside a template
literal, which ate the backslashes → `/(..*?)..*/`, cutting 145 to «1» (zone change and typing alike). Now a backslash-free
split on «.». ⚠ Never put a `\` regex escape in an inline handler inside a template literal. The deposit vault pickers
(amount editor + «تصحيح خزنة عربون») use the app's list with logos too.
«حفظ التعديلات» shows a spinner + «جارٍ الحفظ…» for the whole save and ignores further clicks: `saveEditMovement` is a
wrapper (`_editSaveBusy`, waits one frame so the spinner paints before the synchronous checks) around
`_saveEditMovementImpl`; the button is restored in `finally`.

**«العربون» card** (sales, `_editDepositCardHtml`): paid / remaining, each deposit with its vault logo, date, who,
vault entry no. and the receipt thumbnail (`_spReceiptPreviewHtml`); requests waiting for a manager; «تصحيح خزنة
عربون» (the existing per-receipt vault selects) and the amount behind pencils. ⚠ The amount opens for an **admin
only**, only when no deposit came from a receipt (the server refuses that change), and states the vault impact
(`_edcardImpact`: an increase enters the chosen vault; a decrease moves nothing — overpayment). ⚠ `.edcard-fix[hidden]
{display:none!important}` — `display:flex` beat the attribute and showed the hidden inputs (revert-checked).

**Another deposit on a confirmed sale** — owner's decisions: like Shopify (staff → a manager approves; a manager's
own is approved in the same call); amount edit admin-only.
- Backend (`DepositReceiptsService`): `submitSaleReceipt` (a receipt already uploaded/confirmed through
  `/transactions/deposit-receipts/upload` + `/:rid/submit`), `submitSaleNoImage` (same perms + manager OTP as Shopify;
  the OTP binds to the sale id), `approveSaleDeposit` (atomic claim `معلق → قيد التسجيل`, room re-checked, vault
  «ديبوزت مبيعات», then `deposit += amount`, a `deposits[]` row `source:'deposit-receipt'`, a `depositReceipts[]`
  snapshot, remaining/payStatus by `reconcile`, Shopify metafields queued), `rejectSaleDeposit`, `withdrawSaleDeposit`,
  `pendingSaleDeposits`. Routes `/transactions/:id/deposit-requests[...]` + `GET /transactions/deposit-requests/pending`.
- ⚠ **Pending/rejected requests live in `transaction.depositRequests`, never in `depositReceipts`** — every reader
  (invoice, receipt history, invoice image, metafields) treats a sale's `depositReceipts` as approved money.
- Blocked: not a sale, cancelled, after-sales case, carrier settlement, delivered, or nothing left once waiting
  requests are counted (`saleDepositBlock` ⇄ frontend `_saleDepBlock`).
- Frontend: the same dialogs (`openSpReceiptForm` manual mode, `openSpNoImageDeposit`) fed a stand-in order whose
  `_id` is the sale id (`_saleDepOrder`, `_saleDepBuildOrder`); its receipts = the sale's deposits + waiting requests,
  so the dialogs' own cap is the true remaining. ⚠ The dialogs share the modal with the edit window: «إضافة عربون»
  closes the edit window (asks if unsaved) and reopens it afterwards (`_saleDepAfter`). The invoice page lists waiting
  requests with approve/reject/withdraw (`_saleDepInvoiceHtml`) — a `tx:` approval notification opens it.
- Tests: `test/integration/sale-deposit-requests.service.spec.ts` (9, scratch DB; revert-checked: a non-atomic claim
  books twice), `test/browser/edit-window-deposit.cjs` (29). ⚠ `after-sales.cjs`, `navigation-shell.cjs` and
  `shopify-deposit-receipts.cjs` fail identically on the file from before this change; the integration
  `shopify-deposit-receipts.service.spec.ts` lacks `settleOfferRemovalsOrThrow` in its stub (Nov 13).
- ⚠ **«تعذّر تحديد الموظف» on every receipt (fixed Nov 14):** `TransactionsController.receiptActor` read `sub`, but
  JwtStrategy sets `userId` — every route above (and a new sale's receipt deposit) arrived with an empty actor. Test:
  `test/unit/receipt-actor.spec.ts`. The service tests passed because they build the actor themselves.
- «احفظ تعديل إجمالي الفاتورة أولًا، ثم صحّح خزن الدفعات» fired on a vault-only correction (#3148): the guard compared the
  window's totals with the in-memory list row. It now compares with `_editOpenBaseline` (`_editCurrentTotals`, taken when
  the window finishes opening) and logs `[edit] vault correction refused` with the numbers when it does refuse.
- **Not done:** a «الموافقات» row for these requests (managers get the notification → invoice page).
- **Phone stored without its 0** (Shopify «1007133065»): the edit window shows it normalised, so `_editHasChanges`
  read every such order as already changed («حفظ التعديلات» visible, «إضافة عربون» warned of unsaved edits). It now
  compares `cleanPastedPhone(tx.phone)` (revert-checked).

## Invoice Window Compact + Shopify Sync Line (Nov 14, 2026)
- **`showInvoiceDetail`** (the window from the movements list): CSS-only, scoped `#inv-detail-content`. No decorative
  circle; title/number/date together; status a thin strip; 32px avatar, name + phone on one line; totals one list with
  a bold total row (the big «الإجمالي الكلي» box removed); smaller chips. ⚠ The items table is `table-layout:fixed` with
  set column widths — it was 48px wider than the 520px window and cut the total column. ⚠ On phones the piece-identity
  column collapses to zero width, NOT `display:none`: the bundle heading row spans 6 columns, and removing one made a
  phantom column that squeezed the product names into the prices. Measured: 920 → 750px for a 3-line bundle invoice.
  `test/browser/invoice-window-compact.cjs` (7; revert-checked: without the fixed layout the phone check fails).
- **Piece identity in this window (Nov 29, 2026)**: the separate 74px «هوية القطعة» column wrapped «U-000220-2202-0»
  letter by letter over the product name (#3296). The window has no such column now: the code sits under the product
  (`.inv-line-piece`, full product-cell width, one line; ≤480px drops the scan icon). The bundle heading spans 5 columns.
  The full invoice page keeps its own column. ⚠ `InvoiceUnitIdentities.placeholder` renders only for a 24-hex `_id` —
  test fixtures need a real-looking id. Test: 6 more checks in `invoice-window-compact.cjs` (ar/en, dark, 390).
- **Shopify sync on the invoice page** (`mountShopifyOrderSync`, shopify-sync.js/.css `?v=20261114-compact`): was a
  full-width bordered card at the TOP of the page; now one small line at the END of the side column (icon · Shopify ·
  status · time, full text in `title`) with an icon-only button for «معاينة المزامنة / إعادة المحاولة». Admins only, as before.


---

## Shipping Discount Classification + Shopify Native Bundles (Nov 13, 2026)

### Phase 1 — free shipping is no longer a product discount
Shopify puts Free Shipping inside `total_discounts`, so 120 per order was booked in `tx.discount`
and reported as a product discount. **Gross profit was always right** (shipping is pass-through:
`collect()` deducts `shipCost`, gross profit adds back only `shipSaving − shipLoss`, and the 120
inside `discount` was effectively the absorbed carrier fee). Only the labels were wrong.
- `shippingDiscount` (+ `shippingDiscountSource`, `shippingDiscountCodes`) on Transaction and
  ShopifyOrder — **no DTO**. `discount`, `shipCost`, `total`, `remaining`, vault, Bosta,
  collection are never written by this. Rule `0 ≤ shippingDiscount ≤ min(shipCost, discount)`.
- **One rule**: `shared/sale-discount.util.ts` — `invoiceDiscount` = product discount,
  `invoiceShipCharged` = shipCost − shippingDiscount, `invoiceShippingSubsidyRatio` = the subsidy
  spread over lines, subtracted in gross profit so it is **identical** to the old formula.
  ⚠ Frontend mirror `_saleShipDisc/_saleShipCharged/_saleProductDiscount/_saleStoredProductDiscount`
  (index.html, after `_unitCostOf`) — pinned by `shipping-discount-mirror.spec.ts` (408 cases).
- Written at arrival (`handleOrder`, pending `handleOrderUpdate`) and confirmation (`approveOrder`,
  clamped by Shopify's own discount — manual/code discounts are never shipping); `update()` re-clamps.
- Reports: product revenue / product discounts / shipping collected / **shipping subsidy** / actual
  carrier cost (`actualShipCost` — the only carrier-cost field; shown with «known for N of M»).
  Per product: `profitBeforeShipping`, `shippingSubsidy`, `profit` (= after subsidy = the old figure).
  Effective date in `classificationchanges` (`$setOnInsert` on first start; local record is `build: dev`).
- Screens: «شحن مجاني −X» line on invoice page / window / print / image; badges, discount filter,
  refund cap (`returns-validation` + `getRetRefundCeiling`), profit analysis (subsidy column only
  when present), codes report («خصومات الشحن» for a shipping code), Excel columns, the invoice edit
  window keeps it outside the manual discount (`editShipDiscount`).
  ⚠ Verified byte-identical before/after for 1,082 renders of real orders without a shipping discount.
- **Historical correction**: `transactions/shipping-discount-correction.ts` (plan / apply / rollback,
  conditional writes, audit in `financialcorrections`). Apply needs the exact approved list
  (`onlyTxIds`); a Shopify order record is written only with its own sale.
  `APPROVED_SHIPPING_CORRECTIONS` (shipping-discount-approved.ts) run **once each at startup**
  (marker `_id` = runId): 257 invoices / 32,390 + 47 edited-in-Soulia / 5,890. Excluded by the
  owner: the four cancelled, #2341 (+200 TXN-003 → accountant), #2488, #2457 (voided in Shopify,
  active here). Rollback: `POST /transactions/backfill/shipping-discounts/rollback {runId}`.
  ⚠ Orders confirmed on production between Nov 13 and the deploy are not on the list.
- Scripts: `scripts/shipping-discount-dryrun.cjs` (scratch copies, credentials blanked, apply +
  rollback byte-check), `scripts/shipping-discount-approval-report.cjs` (read only).

### Phase 2 — Shopify native bundles (display + data; edit protections are Phase 3)
Real #3146: a bundle arrives as component lines with `sales_line_item_group_id`, each priced at its
share of the bundle (3000 × 1420/3270 = 1302.75). ⚠ REST `line_item_groups` has only `{id,
parent_line_item_id}` — name and quantity come from GraphQL `LineItem.lineItemGroup`.
- `shopify/shopify-bundles.util.ts` (pure): snapshot, verification, composition key, bundle-own-SKU
  conflict. `mapItems` stores `shopifyLineId/VariantId/ProductId`, `shopifyLineDiscount`,
  `bundleGroupId`, `priceBasis:'bundle'` (no «سعر مختلف» on bundle parts — Shopify's price stands).
- ShopifyOrder `bundleCurrent` + `bundleHistory` (follow Shopify), `bundleOriginal` (**set once**,
  verified only, and only if the composition equals `bundleFirstComposition`). Refreshed in the
  background after webhooks (`refreshBundlesSoon`); GraphQL asked only when unverified or changed.
- `approveOrder`: refuses a line carrying the bundle's own SKU/variant beside its parts; writes
  `tx.bundleSnapshot` once (verified, or `unverifiable:true` — «Unverifiable Bundle Composition»,
  never reconstructed); invoice line id = `'sh:' + shopifyLineId`.
- Edits: `shared/shopify-line.util.ts` `carryShopifyLineFields` copies the fields from the STORED
  line (validEditItems keeps `shopifyLineId` as a key only; `update()` carries by lineId / unique code).
  `itemKey` includes the bundle group. Report markdowns: `bundle` source («تخصيص باقة Shopify»).
- Frontend `_bundleMetaOf/_bundleStartsAt/_bundleLabelHtml`: a heading before the bundle's first part
  and marked parts in the invoice page, window, print, Shopify popover, quick view and edit window.
- Existing orders: `ShopifyService.onModuleInit` reads bundle data once (15 s after start) for orders with
  bundle lines and no data. ⚠ `onApplicationBootstrap` was never called in this app — use `onModuleInit`.
  ⚠ Query the array with `$elemMatch` — `$nin:[null]` on `rawData.line_items.<field>` drops any order
  that mixes bundle parts with ordinary lines.
- ⚠ **Orders that arrived before bundle support showed no bundle** (Nov 14): the start-up backfill stored
  `bundleCurrent` but never marked the lines, so #3146 rendered as two ordinary lines. `stampBundleItems(items,
  raw)` (shopify-bundles.util) marks them from the payload — by Shopify line id, else a code + qty + price
  unique among unmarked lines; ambiguous or edited lines are never guessed, prices never change. Called by
  `refreshBundles`; the backfill also picks orders whose lines carry no `bundleGroupId`. Local run: #3146 and
  #9999 marked. 4 cases in `shopify-bundles.spec.ts` (revert-checked: allowing a non-unique match fails 1).
- **Invoice edit = Shopify edit window (Nov 14)**: editing a confirmed sale (سجل المعاملات) shows the bundle like the
  Shopify window — heading + lock line, part price/qty `readonly`, «+» adds a separate line at the normal price,
  «−»/× breaks the bundle after a confirm priced on the ORDER's day (`_editBreakBundle`, sends `confirmBundleBreak`),
  discount note. ⚠ Load never merges a bundle part with another line (`!it.bundleGroupId` in the merge), and each line
  carries `lineId` + `shopifyLineId` on load and save — the server carries bundle fields by them; without them a part
  next to a separate line of the same product lost its bundle mark. Server: `TransactionsService.saleEditGuards`
  (raising a discount over `nonBundleSubtotal` → `BUNDLE_DISCOUNT_BLOCKED` unless admin/`shopify-bundle-discount-override`
  + reason ≥5 → `bundleDiscountOverride`; a Shopify sale whose total moves away from Shopify's →
  `SHOPIFY_DIVERGENCE_ACK_REQUIRED` with MSA change lines, `acknowledgeDivergence` → `shopifyDivergence`). ⚠ Shopify
  sales carry no `source` field — keyed on `shopifyOrderId`. ⚠ Shopify sales save through
  `PATCH /shopify/transactions/:id/edit`, which STORES a request before `update()` runs: `preflightSaleEdit` runs the same
  checks first, so the person editing answers them (`_editAnswerServerQuestion`, both save paths) and a request the
  approval would refuse is never stored. The difference dialog lists this edit's lines with photos (`_txDivergenceExplainHtml`,
  rows shared with the Shopify notice via `_spDxItemRows`).
- **Bundle price display (Nov 14)**: icon is «layers» (the box was the «ship together» mark). A part's price shows its
  own price struck under it (`_bundlePriceHtml`, `_bundleListPrice`: `listPrice`, else the card) on the invoice page,
  window, print, Shopify and Movements popovers, prep cards. `_offerSummaryOf(items, day, since, doc)` also counts bundle
  savings as a group `{bundle:true}` → «الأصناف قبل الباقة» + «باقة [name] −X» in every summary (`_sumBeforeLabel`,
  `_sumGroupLabelHtml`/`_sumGroupTagHtml`). Prep workspace + pickup cards show the heading and marked parts.
- Tests: `sale-edit-guards.spec.ts` (10), `shopify-bundle-display.cjs` now 36 (revert-checked: the «+»/«−» bundle branch).
  ⚠ `preparation-workspace.cjs` times out at its scan step with or without this change (pre-existing).
- **Look (Nov 14)**: one violet accent means «bundle» (`--bdl-ink/-bg/-bg-soft/-line/-chip`, light + dark) —
  green stays money, lime stays offers, amber stays warnings. The heading (`_bundleLabelHtml`: box icon in a
  violet square + «باقة» pill + name) and every part share a violet start rail and a faint tint, so the
  bundle reads as one block. Lists: `_bundleMarkHtml(doc)` puts a «باقة» chip (name in `title`) in the items
  cell of the Shopify table and Movements; the Movements items popover got headings too. Edit window:
  `_bundleLockNoteHtml()` states what is locked and what breaks it (was hover-only). Printed invoice: violet
  rail + name. A bundle whose name has not arrived reads «باقة · Shopify» (not «باقة باقة Shopify»).
  `shopify-bundle-display.cjs` 28 checks (+5) + screenshots `artifacts/shopify-bundle-display/lists-ar*.png`.

### Phase 3 — bundle protection on edits
One rule, `shared/bundle-guard.util.ts` (`bundleGuard`), used by `prepareOrderEdit` (Shopify edit window)
and `TransactionsService.update` (confirmed invoice):
- A part's price is locked and its quantity never grows (`BUNDLE_PRICE_LOCKED` / `BUNDLE_QTY_LOCKED`);
  more pieces = a separate line at the normal price (the window adds it on «+»).
- Removing/reducing a part breaks the bundle: without `confirmBundleBreak` → 400
  `BUNDLE_BREAK_CONFIRM_REQUIRED` with a preview; with it, the rest is repriced by the SERVER at the
  standalone price of the ORDER's Cairo day (`effectiveSellPrice`, offer of that day included), loses
  `bundleGroupId`, gets `priceBasis:'regular'`, `brokenFrom`. Any price the browser sent is ignored.
  After delivery → `BUNDLE_LOCKED_AFTER_DELIVERY` (returns / after-sales).
- Codes + extra discount ≤ the lines outside intact bundles (`nonBundleSubtotal`); more needs
  `shopify-bundle-discount-override` (admin passes) + a reason ≥5 chars → `bundleDiscountOverride` +
  history line, else `BUNDLE_DISCOUNT_BLOCKED`. Frontend `_spDiscBase` bases codes/percent on the same.
- Any edit leaving the total ≠ Shopify's `current_total_price` writes `shopifyDivergence`; `approveOrder`
  refuses with `SHOPIFY_DIVERGENCE_ACK_REQUIRED` unless `acknowledgeDivergence:true`
  (`_spApproveRequest` asks; bulk confirm never acknowledges for the operator). Cleared by a later
  Shopify update that makes the totals agree. Copied to the sale. Nothing is pushed to Shopify.
- ⚠ `shopifyDivergence` / `bundleDiscountOverride` are schema props — strict mode drops undeclared $set fields.
- Tests: `bundle-guard.spec.ts` (12), `shopify-bundle-edit.spec.ts` (6, real service code; revert-checked),
  `test/browser/shopify-bundle-edit.cjs` (13).

### Edit history window + «what changed» on the difference dialog (Nov 14, 2026)
- The pencil / edit mark (`openShopifyEditReview`) now opens **«سجل تعديلات الطلب»**: every edit, newest first,
  as a folded timeline (approved / direct / rejected with its reason / item & discount edits), each with the
  touched products' photos in its line and the full before→after comparison inside. A pending request is drawn
  first, from memory, with the approve/reject controls (`#sp-edit-rejection-reason` unchanged).
  ⚠ The list payload leaves out `editRequestHistory`/`editHistory`, so the history is read from
  `GET /shopify/orders/detail/:id`. An `editHistory` row that mirrors a request (same time) is skipped
  (`_spEditHistoryEntries`). Photos: `_spEditThumb` (Shopify page thumb, else `_pwItemImgUrl`, else initials).
- The «الإجمالي مختلف عن Shopify» confirm lists what changed since Shopify, with photos
  (`_spDivergenceExplainHtml`: the order before its first applied edit vs now — products added/removed/qty/price,
  manual/code discount, shipping); falls back to the server's change lines. The difference row is isolated
  (⁦+830⁩ — it read «830+»).
- Why «تغيّر الأوردر منذ إرسال الطلب» happens: approval compares `orderEditSnapshot` byte-for-byte, and any
  Shopify `orders/updated` on a pending order rewrites `items` (image URL, warnings, listPrice). Not changed yet.
- `test/browser/shopify-edit-history.cjs` (26, ar 1440 / en 390). `order-status.cjs` fails before this change too.

### A cancelled invoice showed «المتبقي عند الاستلام = الإجمالي» (#2636, Nov 14, 2026)
`performCancellation` sets `remaining = total` (the deposit is refunded) and keeps `deposit`, so both invoice
renderers printed «المدفوع 500 · المتبقي عند الاستلام 1,450» on a cancelled, refused order. Display only — the
vault was right (+500 deposit, −500 refund CAN-018, +500 kept as shipping SAL-1167). Now a cancelled sale/purchase
shows `_cancelledSettlementRows(tx)`: deposit paid → kept as non-refundable shipping (`failedDelivery.shipRetained`)
→ refunded (the rest), then «ملغي — مفيش مبلغ مستحق». Both `renderInvoiceViewPage` and `showInvoiceDetail`.
`remaining` on cancelled rows is unchanged in the data.

---

## «أداء الباقات» — Bundle Analytics (Nov 14, 2026)

- **Shopify bundles** (lines with `bundleGroupId`, named by `tx.bundleSnapshot`): `frontend/public/bundle-analytics.js/.css`
  (`window.SouliaBundleStats.compute(from,to)`), from the in-memory `transactions` like «أداء عروض السعر». Per bundle
  (identity: Shopify product id → title → its codes): invoices, bundles, revenue (line price, before the invoice discount),
  customer saving (list − bundle price), cost (frozen line cost, else card), profit, margin, the margin of the same codes
  sold separately in the period, and «فُكّت» (lines with `brokenFrom`; ⚠ excluded from the separate-sales margin).
  Cancelled sales out. Cost/profit/margin only for admin or `purchase-edit-price`.
- **«الباقات الذكية»**: the SERVER decides which bundle a sale used — `shared/smart-bundle.util.ts` →
  `TransactionsService.smartBundlesFor` in `create`, `update` (only an invoice already carrying the field) and Shopify
  `approveOrder`. A bundle is attributed only when its code is on the invoice AND its products meet the minimums
  (partial code → `kind:'partial'`). Stored as `tx.appliedBundles` (`@Prop({type:[Object], default: undefined})`, no DTO).
  ⚠ Owner's decision: counting starts with this change — an invoice without the field is never counted and nothing is guessed
  from its code. The card states the start date.
- Shown in التقارير (`#rep-bundles-section`, under «أداء عروض السعر») and العروض والخصومات (new tab «باقات Shopify» with
  30/90/all, rows open their invoices; «الاستخدام» column on «الباقات الذكية»). ⚠ `promotions-page.cjs` now expects 6 tabs.
- Tests: `test/unit/smart-bundle.spec.ts` (5; revert-checked: dropping the code rule fails 1), `test/browser/bundle-analytics.cjs` (20).
  Local data: «blanket with boho basket» margin 69.2% vs 65.9% sold separately; «طقم سلال Terra Red» 62.1% vs 68.1%.

---

## «بيانات المرتجعات» — Supplier Return Statements, Documentation Only (Nov 13, 2026)

A tab in the supplier profile (after «مرتجعات الموردين») to record defective goods found when a
delivery arrives, and send the supplier a printed statement — **without** entering the goods in
stock or making an accounting return. Named «بيانات المرتجعات» on purpose so staff never confuse it
with «مرتجعات الموردين», which moves stock, the ledger and the vault.
- Backend `backend/src/supplier-return-statements/` (raw collections `supplierreturnstatements` +
  `supplierreturnstatementimages`, in BACKUP/SECTION(customers)/ALLOWED lists). ⚠ **It writes only
  those two.** It reads suppliers/products/purchaseorders/transactions to check a reference and copy a
  name — never through another module's service. The integration test snapshots 11 other collections
  (products, transactions, inventorymovements, ledger, vault, POs, supplier returns, cost events…)
  and asserts they are identical after create/edit/photos/status/delete.
- Statement: `SR-00001` (`seq`, unique index, retried on a race), supplier, date (Cairo today by
  default), optional linked PO or purchase invoice (must belong to the supplier; a purchase matches by
  `supplierId`, else by the name in `client`), notes, lines `{lineId, productId, code, name, qty,
  reason, reasonNote, notes, attachments}`. ⚠ Code and name are copied at creation and kept when the
  product is renamed; photos are carried from the stored line, never from the client.
- Reasons (`code` stored, mirrored in the frontend): manufacturing-defect · shipping-damage ·
  wrong-color · wrong-size · material-quality · not-as-agreed · missing-parts · wrong-product ·
  damaged-packaging · other (description required, server and UI).
- Statuses draft → sent → received → resolved → closed, freely changeable by `-status`; leaving
  draft requires ≥1 complete line (`rsCompletenessError`). A draft may have empty qty/reason. Closed =
  no edits or photos until reopened. Edits are compare-on-write (`revision`); every action goes to
  `history` (created/edited/status/photo/printed/exported/deleted). Delete is soft (`deletedAt`).
  `requestKey` makes a retried create return the same statement.
- Photos: ≤6 per line. The browser shrinks each to ≤1600 px before upload (`shrinkPhoto`), the server
  to ≤1280 px / **≤90 KB** JPEG (`compressRsPhoto` — tighter than receipts' 180 KB; even pure noise
  lands at 89 KB, real photos 25–80 KB). Stored in R2 under
  `supplier-return-statements/` when R2 is configured, else as base64 in the images collection.
- **Round 2 — photo, highlighted reason, supplier price (same day).** Each line stores `imageUrl`
  (catalogue snapshot at creation) and a price snapshot `unitPrice` / `priceSource` / `priceRef`,
  set by the server (`priceLines`): linked purchase-invoice line → linked PO line → this supplier's
  row in `productsuppliers` → the card `buyPrice` (`'card'`) → `null` («بدون سعر», left out of the
  total and stated). Priced once; re-priced only for a new/changed product or when the linked
  document changes. ⚠ Prices are a documentation snapshot — nothing posts them. ⚠ They are stripped
  from every response (`present(doc, user)`, `pricesHidden`) for users without admin /
  `purchase-edit-price` / `purchase-create` (same rule as supplier prices), and an edit by such a user
  keeps the stored prices (carried from the stored line). Details window and print sheet show the
  photo, the reason as an orange tag, unit price × qty = total, the source, and a grand total; the
  list gains a «القيمة» column. Print page forces `color-scheme:light` + white background.
  Tests: +1 integration case (source order, re-price on unlink, no rewrite after a later supplier
  price change, hidden for staff, kept on their edit), browser checks now 45.
- Perms (both layers): `suppliers-rs-view/-create/-edit/-status/-delete/-export`; any of them opens
  the tab; the creator may edit their own **draft** with `-create` alone. Registered in index.html
  PERMS/PERMS_AR, roles-permissions.js, access-role-permissions.ts (viewer: `-view`) and the managed
  role boundary. `canSeeSupTab('statements')` asks the module, not `suppliers-tab-*`.
- Frontend `supplier-return-statements.js/.css` (`window.SupplierReturnStatements.render(host,
  supplierId)`), loaded lazily per supplier (refetched after 60s) — never at boot. Editor: searchable
  product picker, several lines, queued photos uploaded after save. Details: status change with note,
  history, print / PDF (A4 sheet in a hidden iframe, photos included, signature lines), download photos.
- Verified: `test/integration/supplier-return-statements.service.spec.ts` (7, scratch DB on 27018;
  revert-checked: dropping the «Other» rule or adding a product write fails 2) and
  `test/browser/supplier-return-statements.cjs` (36 checks: create/validate/photos/status/print/
  filters/delete/perms/English/dark/390px). Compiled API maps all 11 routes.

---

## FIFO Cost Layers — Phase 1 + 2 Only: Utility and Read-Only Preview (Nov 13, 2026)

The owner approved moving from the moving average (step 3 above) to FIFO by purchase batch, in
phases. **Only phases 1–2 exist. Nothing live uses FIFO; no data was written; no module imports it.**
- `shared/fifo.util.ts` — `FifoBook`, pure. Oldest layer first; an uncovered outflow is costed at a
  provisional cost (newest layer, else the fallback) and kept as a deficit that the next layer
  settles, the difference posted as a `variance` at that layer's time — **the outflow's own cost
  never changes**. `eventKey` idempotency; `release` returns qty to the SAME layers (newest first);
  `revalueLayer` (variance on consumed qty); `resizeLayer` refuses below consumed (`needsReplay`).
  19 cases in `test/unit/fifo.spec.ts` (the owner's 10 + returns/cancel/edit/adjust/purchase edit).
  Revert-checked: LIFO order fails 9, release to other layers fails 2.
- `inventory-costing/fifo-preview.ts` — `loadFifoHistory(db)` + `buildFifoPreview(h, {order, openingOverrides})`.
  Stock events mirror `getInventory()` exactly (115/115 products: FIFO balance = derived stock);
  "before" cost = `lineUnitCost(item, card)` and gross profit = the getReports formula — ⚠ not yet
  compared against the live endpoint. Opening stock: every candidate is listed (card at creation
  from `activityLog`, current card, supplier price, first purchase **as reference only**), and the
  recommendation is never the first purchase. Order = entry time (`createdAt`) by default.
- `scripts/fifo-preview.cjs --db <scratch>` — compiles the preview alone, writes
  `artifacts/fifo-preview/{preview.json,fifo-preview.xlsx,fifo-preview.html}` (gitignored),
  ⚠ refuses `--db soulia`. Scratch copy used: `soulia_fifocheck` (credentials blanked).
- **Owner's rules (round 2, Nov 13)**: every sale-line cost must trace to a purchase invoice or an
  APPROVED opening batch (`status: traced`); nothing else gets a default cost — `opening-pending`
  (proposed cost, marked) and `unresolved` (keeps today's cost unchanged, marked) stay listed and
  block approval. Decisions come only from the owner, through `fifo-decisions.xlsx` →
  `--import` → `fifo-decisions.json`: per-product opening approve/edit (+ optional qty), shortfall
  SKU → `opening-batch` (optional write-off of the remainder, default date = the day the opening was
  zeroed) or `historical-purchase` (qty, cost, supplier, ref, date), unknown code → map/accept.
  A decision with no cost is refused (`decisionErrors`). Decisions are simulated layers only.
- **Timing by the movement log**: a line leaves stock when `inventorymovements`
  (transaction-create/update) shows its full qty moved — a product added to a sale in a later edit
  left at that edit. This cleared the three "sold before invoice" cases (2751, 2787: lines added
  after invoices 900015/900016; units from 900016 scanned on 2787). A covered deficit counts only
  with evidence (units from that invoice on the sale, or shipped after the invoice was entered).
- **Opening history** comes from `activityLog` (`openingBalance` changes): the 8 `CUS-45-*` cushions
  had openings of 100/10–15 zeroed on 2026-11-01 when deactivated — that, not missing purchases,
  is their negative stock (−128). 21 products have opening edits; all are shown.
- Local result (no decisions yet): 1,785 lines traced, 58 on unapproved opening, 61 unresolved
  (cushions), 1 late entry verified (Code 45, shipped after invoice 900006); 32 opening products
  pending; 115/115 products reconcile. 9 preview cases in `test/unit/fifo-preview.spec.ts`;
  revert-checked 5 rules (pending counted as traced, unresolved at a fallback, card adopted
  without a decision, no movement-log timing, decision without cost) — each fails a case.
- **Owner decisions applied (Nov 13, scratch only)**: all 32 opening products approved at the card purchase
  price (6 whose card changed later take the price at creation); «عياشة» (deleted product, cost 0) accepted
  as is; the 8 CUS-45 cushions were **free gift samples** → resolution `gift` (explicit zero cost,
  sold qty only, 128 pcs, no supplier/payable). `gift` is the ONLY decision allowed a zero cost.
  Files: `artifacts/fifo-preview/fifo-decisions-owner-2026-11-13*.xlsx` (c = current).
  Result: 0 blockers, gross +13,332.43 (cushions now cost 0), 1,904 lines traced + 1 verified late entry, every month final, 115/115 reconcile.
  ⚠ Ran on a LOCAL copy: deploying the code changes no data. Phase 3 must re-run the preview on a
  scratch copy of the LIVE database with the same decisions file and be re-approved (quantities differ).
- Not built yet (phases 3+): apply/rollback, live consumption, reports. Apply must not proceed
  while `preview.blockers` is non-empty and without the owner's explicit approval.

---

## «العروض والخصومات» — Its Own Page Under الأصناف (Nov 12, 2026)

Settings ← العروض moved to `#promotions` (sidebar CATALOG group, after الأصناف), drawn entirely by
**`frontend/public/promotions.js` + `.css`** into `#page-promotions > #promo-root`. Tabs: عروض الأسعار ·
أكواد الخصم · الباقات الذكية · إدارة TAGs · سجل المراجعة (`#promotions/<tab>`, last tab remembered per user).
- **Offers tab** = every offer on every product: `GET /products/offers/all` (`listAllOffers`, status via the
  shared `offerStatusOn` — the product card's `listOffers` uses the same function). Actions: إيقاف (end),
  تفعيل الآن (upcoming → `PATCH from = today`), إلغاء, تعديل, تشغيله تاني, bulk stop (sequential, partial
  failure named), and a new-offer dialog with a product picker, −% chips and duration chips. Usage per
  offer = stamped sale lines (`_lineOfferOf`), cancelled sales excluded. After a load the in-memory
  `products[].priceOffers` are replaced so the sale form prices by the same offers.
- **Codes / bundles / tags** keep their old write functions in index.html (modals, toggles, deletes,
  `addMasterTag` — ⚠ it reads `#new-master-tag-*`, kept on the tags tab). `renderDiscountCodes /
  renderDiscountBundles / renderTagMgmt / renderDiscAuditLog` now only call `Promotions.refresh(tab)`.
  Tags gained a colour picker (`PATCH /tags/:id {bg}`) and a usage count.
- ⚠ **All clicks are `data-act` delegation** — code, bundle and tag names are typed by people and neither
  `esc` nor `escHtml` escapes `'`, so no name may go inside an inline `onclick` string.
- ⚠ Filter inputs are drawn once per tab; typing redraws only `#pr-tbl` (focus is kept).
- Offer names use the app's offer tag (`_offerTagHtml`), codes the discount badge (`discBadgeHtml`,
  `noClick`); the offer dialog's dates use the system calendar (`.sdp-input` inside `.dmy-date`, DD/MM/YYYY
  overlay kept in step when a duration chip writes the end date). Arabic copy on this page and in the
  offer-removal dialog is Modern Standard Arabic, not colloquial.

### Permissions — six `promotions-*`
`promotions-view` (open the page) · `-offers` · `-codes` · `-bundles` · `-tags` · `-audit`. Any of them opens
the page read-only (`promoPerm('view')` / backend `canViewPromotions`); actions without the perm stay
visible but disabled; the audit tab is hidden without `-audit`. Every write function starts with
`requirePromoPerm(area)`. Sidebar, first page, destination check and Back all use `_navItemAllowed(n)`.
- Backend: discount-code/bundle writes, `PATCH/DELETE /tags/:id` and the three offer writes moved from
  `@Roles('admin')` to `PermsGuard` + `@RequirePerms` (admins still pass). `POST /tags` stays open (the
  transaction form creates tags inline). Revalue-cost stays admin-only.
- Registered in `PERMS`/`PERMS_AR`/`PERM_MODULES`, `ACCESS_ROLE_PERMISSIONS` (+ implies `-view` in
  `normalizeRolePermissions`, `-view` allowed for viewers), the RBAC group in `roles-permissions.js`, and
  `managed-role-access.ts` (⚠ `/products/:id/offers` is matched BEFORE the products block, or a managed
  role with `-offers` but no `products-edit` could not stop an offer).

### Taking an offer off ONE invoice line (Nov 13, 2026)
An applied offer chip (`_offerNoticeHtml`) now carries a × (`opts.removeAct`) in the new-sale form
(`_txOfferOff`), the invoice edit window (`_editOfferOff` — that window showed no offer before) and the
Shopify edit window (`_spOfferOff`). It opens `_offerRemoveAsk` (on `<body>`, z 10050, above the
Shopify editor's 9999): the line price before → after, the amount added to the customer, a Shopify
warning when the order came from Shopify, and a required reason. The line goes back to the base price
and carries `offerRemoved {offerId, offerName, reason, by, at}`; the chip becomes «عرض X اتشال · السبب ·
مين» with «رجّع العرض». The offer itself is untouched. Invoice page + popup list removed lines under
the offer rows (`is-offer-removed`). Audit action `removed-from-invoice`.
- ⚠ **The server decides** — `settleOfferRemovals` (price-offer.util): by/at from the session; a NEW
  removal needs `promotions-offers` (403 otherwise); a stored one passes any later edit unchanged (match
  by `lineId`, else a code unique on both sides); a line at the offer price drops the record; an unknown
  offer or empty reason → 400. Called in `create` (before the deposit receipt is claimed), `update`,
  Shopify `prepareOrderEdit` and `approveOrder`. `callerPerms === undefined` = internal caller (after-sales).
- ⚠ The field had to be added in **four** pass-throughs or it vanished: `TransactionItemDto.offerRemoved`
  (whitelist pipe), `validEditItems`, `saveTx`'s item map, and `saveEditMovement`'s load + item map.
- Tests: `test/unit/offer-removal.spec.ts` (7, revert-checked: dropping the perm check fails 2),
  `test/browser/offer-remove-line.cjs` (18).

### The audit log is persisted
`_bundleDiscAuditLog` was browser memory — lost on reload and only ever this device's attempts.
`_logBundleDiscAction` now also `POST /promotions/audit` (fire-and-forget). `PromotionsModule` is
`@Global`; `PromotionAuditService.recordManage` is injected `@Optional` into the settings, tags and
products controllers and logs every successful create/edit/enable/disable/delete/start/stop/cancel.
Raw collection `promotionauditlogs`, employee and time from the token, capped at 5,000 rows. Read:
`promotions-audit`; clear: admin only (leaves a «مسح السجل» line). ⚠ Not in `BACKUP_COLLECTIONS`.

### Verification
`backend/test/browser/promotions-page.cjs` — 48 checks over the shipped files (summary figures, usage
excluding cancelled sales, stop / start-now / bulk / new-offer requests, inline validation, a code named
`O'NEIL` reaching delete intact, search focus, tag colour, audit filter, perms: view-only, codes-only, none,
the real guard refusing; no overflow at 1440/1280/390 ar+en+dark). `nest build` + `tsc` clean; the
compiled API maps `/api/promotions/*` on a scratch DB.

## Deposit → Shopify Order Metafields (Nov 12, 2026)

The ERP deposit is mirrored onto four EXISTING Shopify order metafields: `custom.deposit_amount`
(money), `custom.remaining_amount` (money), `custom.deposit_method` (single_line_text_field),
`custom.deposit_date` (date_time). Nothing creates a definition.

- `backend/src/shopify/sync/deposit-metafields.util.ts` — pure rules; `deposit-metafields.service.ts`
  — the queue (collection `shopifydepositmetafieldjobs`, one job per Shopify order id); controller
  `shopify/deposit-metafields` (admin: `status`, `config`, `orders/:id/retry`); switch in
  الإعدادات ← Shopify («إرسال العربون إلى حقول الطلب في Shopify», `shopify-sync.js`).
- ⚠ **Off by default** (config doc `deposit-metafields` in `shopifysyncconfigs`), like the shipping
  sync — a local copy with live credentials must not write. Enabling checks the four keys + types
  and the `write_orders` scope. Events queue while off; enabling sends the latest figure for each.
- **What counts**: before confirmation, approved receipts **with a `vaultEntryId`** («معتمد» without
  one is a booking in flight). After confirmation, the transaction's `deposits` log (not the
  `deposit` FIELD — `collect()` adds COD to it), minus `cancellationDepositRefunds`, capped at
  `deposit`; a cancelled sale = 0. Remaining = Shopify `currentTotalPriceSet` − deposit, floor 0;
  a non-EGP order goes to review. Method = distinct English labels first-paid first, joined « + »;
  date = the latest counted deposit's approval time (`reviewedAt`), never the send time. With no
  deposit left, method and date are deleted (`metafieldsDelete`).
- ⚠ **Values are recomputed from the DB when the job runs**, never carried in the event. A trigger
  only bumps `seq`; a running job is never flipped back to pending — its worker sees the new `seq`
  and runs again. That plus the atomic claim/lease is why an older value cannot land last.
- ⚠ **Every `metafieldsSet` is compare-and-set** (`compareDigest` from the read; `null` = must not
  exist yet). Shopify refuses the whole call if a field changed since the read → re-read and resend
  at once. The lease is re-asserted right before each mutation, so a worker that lost its lease
  never writes (`metafieldsDelete` has no digest — this is its guard).
- ⚠ **A half-finished booking is never sent**: «معتمد» without `vaultEntryId` or «مُسترد» without
  `refundVaultEntryId` → retry with backoff (`depositBookingInFlight`), not a guess either way.
- ⚠ **The webhook trigger queues each distinct Shopify total once** (`queuedTotalCents`). The first
  version re-queued any non-synced job on every `orders/updated`, which reset the backoff during an
  outage. Revert-checked: seq condition, vaultEntryId rule, compareDigest, lease re-check, in-flight
  rule and the webhook rule each fail a case when removed (21 cases).
- Triggers (all after the ERP write, never awaited on Shopify): `DepositReceiptsService.refreshDerived`
  (approve / refund / cancel-settle / auto-approve), `approveOrder`, `handleOrderUpdate` only when
  Shopify's total moved for an order already sent (`requestSyncIfTotalChanged`, no API call), and
  `TransactionsService` update / cancellation / deposit undo / restore (`queueDepositMetafields`).
- Retries: transient errors back off 1→30 min, 8 attempts, then «review»; userErrors and missing
  definitions go straight to review. Only differing values are written; values are absolute, so
  re-sending after an uncertain result cannot double anything.
- Tests: `test/integration/deposit-metafields.service.spec.ts` (21, real Mongo + the real receipt
  service, fake Shopify). Run with
  `TEST_MONGODB_URI=mongodb://127.0.0.1:27018/soulia_test_deposit_metafields?replicaSet=souliaDev`.
- **Not done**: no backfill of orders paid before enabling (a later deposit event, or a retry, sends
  them); manual-sale deposit receipts are not Shopify orders and are untouched.

---

## The Printed Invoice — Rebuilt as an A4 Commercial Document (Aug 28, 2026)

`buildInvoiceHtml` + `_invoiceSharedCss` — the sheet behind **every** print path
(`printInvoice`, `bulkPrintPDF`, the invoice page's printer button, the ⋮ menus).
Both function names and signatures are unchanged, so all six call sites were
untouched.

### It was a styled screen receipt, not a commercial document
The old sheet was internally consistent and looked fine, which is why it lasted.
It was missing the things that make paper a *record*:

- **No issuer block at all.** The header carried a logo and nothing else — no
  legal name, address, phone, tax card or commercial register. A customer holding
  the paper could not identify the seller, and the document had no standing.
- **No تفقيط.** The expected anti-tampering control on an Arabic commercial
  invoice, and entirely absent. A figure can be altered with a pen; a written
  sentence cannot.
- **No signature block**, so the printed invoice could not double as the delivery
  receipt it is used as.
- **`فاتورة مبيعات` was a small green pill** beside the logo. A formal document
  leads with its title and its number.
- **One unlabelled date.**
- **No page numbering** on a document that is normally two sheets.

### `@page` — the geometry was never declared
`.page` was a fixed `210mm` with **no `@page` rule**, so the print engine applied
its own default paper and margins and fought that width; a full invoice could
spill onto a third sheet. It is now `@page{size:A4 portrait;margin:0}` with the
sheet painting its own `14mm/13mm` padding — so the on-screen preview and the
printed page have identical geometry.

⚠ **`thead` is `display:table-header-group`.** Without it a long invoice printed
its second sheet as headerless rows — the columns could not be identified. `tr`
is `page-break-inside:avoid` so a line item never splits across sheets.

### The currency is stated once, in the column heading
`fmtJ()` emits an `EGP` run before **every** figure — six repetitions per column
on a document whose currency never varies. `.amt-cur{display:none}` hides that
run **inside the print sheet only**; the shared helper is not forked, so nothing
else in the app changes. The heading carries `سعر الوحدة / EGP` instead.

⚠ **The code column was deleted, not moved.** The old table printed the same code
twice — as a sub-line in column 2 *and* as column 3 — spending 64px of a 210mm
sheet to repeat itself. It now appears once, under the item name.

### التفقيط — `amountToArabicWords()`
⚠ **Arabic counted nouns inflect, and agreement is governed by the LAST number
spoken (`n % 100`), never by the whole amount.** Five distinct forms:

| Ends in | Form | Example |
|---|---|---|
| 1 | noun + numeral as adjective | `جنيه واحد` |
| 2 | dual — no numeral at all | `جنيهان` |
| 3–10 | plural (جمع قلة) | `ثلاثة جنيهات` |
| 11–99 | accusative singular (تمييز منصوب) | `أربعون جنيهاً` |
| round 100/1000 | **genitive** singular | `مائة جنيه` |

Three bugs this went through, all caught by the tests and all easy to
reintroduce:
- **`مائة ألفاً`** — a scale word is *itself* a counted noun, so `_arScaleWord`
  needs the same `% 100` rule. Testing `count` directly gets 100,000 wrong.
- **`مائة وواحد جنيه واحد`** — the `one`/`two` forms *embed* the numeral, so they
  may be used only when the amount **is** 1 or 2. For 101 the numeral is already
  spoken by the hundreds, and the noun must be the bare genitive.
  `_arNumeralSuppressed` is the only place that tests the whole number.
- **`واحد ألف`** — 1 and 2 are carried by the scale word (`ألف`/`ألفان`) and are
  never counted in front of it.

⚠ **Rounds to 2dp BEFORE splitting off the piastres** — reading the fraction off
an unrounded float prints 49 piastres where the total says 50.

### Company identity is data, not hardcoded text
Seven new optional `@Prop`s on `Settings` (`companyLegalName`, `companyAddress`,
`companyPhone`, `companyEmail`, `companyWebsite`, `companyTaxNumber`,
`companyCommercialReg`), a card in **الإعدادات ← الطباعة**, and `saveCompanyIdentity()`.

⚠ **Every line is omitted when its field is empty**, so an install that fills in
nothing prints exactly what it printed before (logo + `SOULIA`) rather than a
column of empty labels. **This is what makes the change deployable with no
migration and no backfill.**

⚠ The DTO fields are mandatory, not optional politeness — the whitelist pipe
**silently strips** any property the DTO does not declare, so the values would
have been dropped at save with no error.

### Data that was already stored and never printed
`payment` (terms), `carrierCode` → `carrierLabel()`, `shipZone`, `pickupRef` now
render in a terms strip. On a formal invoice these are **contract terms**, not
metadata. Each cell is omitted when its field is empty, so the strip disappears
entirely on a transaction that carries none of them.

### Other rules this sheet follows
- **Each document type names itself**: مبيعات / مشتريات / **إشعار دائن** for a
  return. A credit note is a different instrument from an invoice, so the old
  generic `فاتورة {type}` was wrong for returns.
- **`date` and `createdAt` are both printed and both labelled** — the business
  date can be backdated, and on a formal invoice they are different facts. The
  issue date is omitted when it equals the invoice date rather than printing the
  same value twice.
- **A cancelled document gets a ribbon and loses its signature block.** Nothing
  about a void invoice is meant to be signed for.
- **Notes sit beside the totals, not beneath them** — the space left of the
  totals box is otherwise dead, and using it keeps the signatures on sheet 1.
- ⚠ **Every numeric run is `unicode-bidi:isolate`** (`.num`, `.amt-num`, dates,
  phone, tax card). Latin digits inside Arabic prose reorder otherwise — the same
  class of bug as the write-off dialog and the vault journal. **Don't "fix" a
  mis-rendered figure by reordering the string.**
- The policy sheet gained an **acknowledgement paragraph** and both sheets carry
  «صفحة ١ من ٢».

### Verification
- **24 cases in `backend/test/unit/amount-to-words.spec.ts`.** ⚠ It **extracts
  the function from the shipped `index.html`** rather than copying it — a copy
  would keep passing after the real one broke, which is exactly what the
  pre-existing `returns.spec.ts` does wrong. Confirmed to fail (5 cases) when the
  `% 100` agreement rule is reverted.
- A sales and a purchase invoice rendered through the **shipped** functions, with
  every printed figure checked to reconcile: line `qty × unit = total`, subtotal =
  Σ lines, subtotal − discount + shipping = grand total, and paid + remaining =
  grand total. All match on both.
- Full suite: **615 tests, 31 suites, all passing** (was 591/30).
- `node dist/main.js` → *Nest application successfully started* — per the
  nullable-`@Prop` rule, `nest build` alone does not prove a schema change.

### Still open
- **The sheet is Arabic-only.** Every string is a literal, not a `t()` key. This
  matches the reports page and was deliberate — it is an accounting archive, not
  a view — but a foreign supplier cannot read it.
- **`printTxInvoice`** (the *unsaved* new-transaction preview, with its
  customer/shipping/warehouse tabs at ~line 34150) is a **separate builder** and
  was not touched. It still carries the old `.hdr`/`.info-bar` markup, so the two
  paths now look different for the same data.
- **No QR / e-invoice payload.** If ETA e-invoicing is ever required, the issuer
  fields added here are the prerequisite that was missing.

---

## Shopify Orders — Photos, Stock, Phone Toggle, Order Quick View (Oct 5, 2026)

### Product photos were never rendered
The items popover read `inv.imageUrl || i.imageUrl` — inventory rows carry no image
and most Shopify lines have no snapshot, so every item was a grey square (the same
defect the prep workspace fixed in Round 4). `_spItemImg(i, inv)` resolves: line
snapshot → inventory row → product by `inv._id` → `_pwItemImgUrl` (id/code/name),
trying both `shopifyName` and `name`. `_spThumbHtml` draws initials UNDER the
`<img>`, so a broken URL shows initials, never an empty tile.

### الأصناف cell — photos + a problem-only badge
Up to 3 stacked thumbnails, the count, and a badge **only when something blocks**:
red «N ناقص» (out of stock or short), amber «غير مربوط». No badge on a clean order —
same no-green-tick rule as before. `_spItemStock(i, idx)` is the one per-line state
(`na|missing|out|short|ok`) used by the popover and the quick view; `na` (inventory
not loaded) says nothing, as `_spStockBlock` already does.

⚠ `SP_COL_W.items` and `th.sp-c-items` are **150** — move together. The cell content
sits in `.sp-items-cq`, a **`<div>` size container** (containment does not apply to
a `<td>`), which sheds parts as `--sp-cw` compresses: extra photos → count on a
blocked row → chevron → tighter type → photo only below 54px. **The photo and the
badge are the last things to go** — verified visible with zero spill at 7 widths
1920→1024 (cw down to 0.547).

### Popover
Rows show photo, name, code chip, unit price, `× qty`, and stock as **have / need
with a bar** for short lines («0 / 1», «1 / 3») or a quiet «المتاح 12» for ok ones.
Header summarises «N جاهز · N يمنع التأكيد · N غير مربوط»; footer the items total.

### Phone under the client — optional
`{id:'phone'}` in `SP_COLS` toggles `[data-col="phone"]` from the الأعمدة menu.
⚠ It is **not** in `SP_COL_W` on purpose: it is a line, not a column, so hiding it
must not change widths or the day-separator colspan (a test checks this). Rendered
as a `tel:` link, `unicode-bidi:isolate`.

### Search
`_spMatchesSearch`: ref, client, tags, item name/`shopifyName`/code, and phone by
**digits only, from 3 digits up**. Goes through `_gsNorm`, so «٢٦٨١» finds #2681.

### Order # → quick view, not navigation
`openSpOrderPeek(id)` opens `#sp-peek` (a side panel) instead of leaving the page:
customer, phone, address, note, money (total/deposit/remaining/shipping/discount),
items with stock state, and the follow-up section.
- Follow-ups matched **exactly like `openShopifyOrderFollowup`** (shopifyOrderId,
  then normalised orderRef) — two rules would disagree about whether one exists.
- `followUps` is fetched here (≤1/min, `_spEnsureFollowUps`). **A failed fetch shows
  an error + retry, never «no follow-up»** (LOAD_FAIL rule). A late reply for a
  different order is dropped (`id !== _spPeekId`).
- When a follow-up exists the panel shows its status, owner, reason, calls n/3 and
  **the whole trail inline**, scrolled to the newest entry; the button opens the real
  `openFuCommentPopup` window. ⚠ No composer in the panel — one write path.
- ⚠ z-index **1150**: above the page, below `.fu-thread-overlay` (1200) and
  `#modal-overlay` (1300), so the trail, comments and confirm dialogs open over it.
  Escape closes the panel only when neither of those is open.
- `closeFuCommentPopup` and `_spRefreshOrderRow` refresh the panel, so a note added
  in the trail window or a comment count change shows without reopening.
- `openShopifyOrderFollowup` still exists (other callers); it is no longer on the ref.

### Comments window
Chronological, composer pinned at the bottom, opens scrolled to the newest, real
author photos via `_pwFindUser`. ⚠ The input id `inv-comment-text-<id>` is unchanged
— `selectMention` builds it.

### Verification
45 assertions in a real Chrome over the shipped `index.html` with a mocked API:
photos load, broken image → initials, badges (out/partial/unlinked/none), popover
stock figures, phone toggle + persistence + colspan, 6 search cases, quick view with
and without a follow-up, fetch failure + retry, z-order and Escape layering,
backdrop close, comments layout, 7 widths, 390px mobile, zero page errors.

### Round 2 (same day)
- **Stock is a mark, not a bar**: `_spStockMarkHtml(s, cls)` — ✓ «متاح 12», ✕ «غير
  متوفر» / «متاح 1 من 3», link icon «غير مربوط». ⚠ This reverses the earlier
  no-tick-on-every-row rule **at the user's request** (Oct 5) — inside the popover
  only; the table cell still badges problems only. The red/amber warn lines under the
  name were removed (the mark says the same); only «سعر مختلف» remains there.
- **«New»** is `.sp-new-badge` (pale pill), stacked UNDER the order number in
  `.sp-ref-cell` — inline it was clipped off the ~57px ref column.
- **Quick view shows the order's own comments** (`_spPeekCommentsHtml`) when there are
  any, separately from the follow-up trail — two different threads.
- **Assign**: `_spStaffCellHtml` — the name is the reassign button, an empty cell is
  «إسناد» (admin only, pending only). `openSpAssignModal(ids)` serves one or many;
  the selection bar has «إسناد». ⚠ Bulk = the existing per-order
  `PATCH /shopify/orders/:id/reassign` in a loop (that route owns the staff-only rule
  and `assignmentHistory`), and ⚠ a 200 with `{success:false}` counts as a failure.
  Failures are named; the selection is kept so they can be retried.
  `openReassignOrderModal` now delegates to it.
- **Filters**: the funnel used to open the DATE popover. It now opens `#sp-fpanel`
  (deposit · stock · status · staff · tags · has comments) on `<body>`, editing a
  DRAFT that «عرض N أوردر» applies (Escape/outside/Cancel discard). Groups AND,
  values OR. Applied after the cards and the star (`_spApplyPanel`), same counting
  rule. Stock options disable while inventory is not loaded. The date has its own
  calendar button (⚠ id `shopify-filter-icon-btn` kept — the date popover anchors on
  it) that names the active range. Every active filter is a chip in
  `#sp-active-chips` with «مسح الكل»; `#sp-result-count` says «عرض X من Y».
  `switchShopifyTab` resets `_spPanel`. The star chip moved into the toolbar.
- Verified: **73 browser assertions** (adds marks, New badge, assign single/bulk/
  partial failure, panel draft/apply/chips/OR/AND/Escape, date label, Clear all,
  comments in the quick view, names not clipped at 1440/1280).

### Round 3 (same day) — contact links, reassignment notice, «New» inline
- **WhatsApp / Vrobo / Call** from the customer's number: two icons on the phone
  line in the table (hidden with it), labelled buttons in the quick view.
  `_spIntlPhone` → `20xxxxxxxxxx` (⚠ wa.me with a bare `01…` opens a non-existent
  number). Vrobo is `https://merchant.vrobo.co/inbox?contact=<20…>&channel=whatsapp`.
  ⚠ The Vrobo icon is a file, **`frontend/public/vrobo.png`** — a **96px trimmed copy**
  of `Vrobo Logo.png` (1254px / 770 KB, kept as the source). Regenerate the copy if
  the logo changes; never point rows at the original. If it is missing the `<img>`
  removes itself and a red «V» tile shows.
  ⚠ The table icons are **grey at rest** (`filter:grayscale(1)`) and take their brand
  colour on hover / `:active` / focus — two saturated logos on every row out-shouted
  the name. The quick-view buttons stay in colour.
  The main-page contact window (`openCustomerContact`, `.fdc-btn.is-vrobo`) uses the
  same logo; its old purple tint was dropped (it clashed with the red mark).
- **A reassignment no longer announces itself as a new order.** `reassignOrder`
  called `notifyOrderAssigned` («أوردر جديد مُسند إليك»), and the client plays the
  new-order sound on «مُسند». It now calls **`notifyOrderReassigned`**: «تم إسناد
  الأوردر إليك» (assignee), «تم نقل الأوردر منك إلى X» (previous assignee), «تم إسناد
  الأوردر إلى X» (other admins), with `بواسطة` / `السابق` lines, and **skips the actor**
  (`changedById` from `req.user.userId`). ⚠ None of these lines may contain «مُسند».
  Client side, `_parseAssignLine` / `_assignTitle` are the one parser for all five
  first lines (card, toast, English localisation). 4 cases in
  `shopify-reassign-notify.service.spec.ts`, revert-checked (3 fail on the old call).
- **«جديد» is back on the order-number line.** Fits because `SP_COL_W.ref` 88 → **112**
  (with `th.sp-c-ref`), the cell padding is 4px, and an unstarred star no longer
  reserves 27px in the table (starring is in ⋮). Below 62px of content it becomes a
  green dot with the word in `title` — never clipped. Word at 1920/1440, dot at
  1280/1100 (measured).
  **Nov 26, 2026**: the order time was cut («9:27 p…») to make room for the pill. Now the time
  never shrinks, and `_spFitRefLines()` (after every table paint, in `_spFitOrderTable`, on resize)
  marks a ref line that overflows `.is-tight` → the pill becomes an 8px lime dot (word in `title`).
  Measured per row, not a width threshold — the line's width depends on what else it carries.
- 83 browser assertions; backend Shopify specs 45/45; `node dist/main.js` loads.

### Round 4 (same day)
- **The star is drawn on every row again**, beside the number (faint `.3` until starred,
  18px) — reverses Round 3's "unstarred star takes no space" at the user's request.
- **Product photos are optional** from الأعمدة: `{id:'thumbs'}` in `SP_COLS` toggles
  `.sp-ithumbs[data-col="thumbs"]`. ⚠ Like `phone`, it is **not** in `SP_COL_W`. With
  photos off the count is never shed on a narrow blocked row (`:has()` rule).
- **Column visibility is now per-user, not per-browser.** `MOV_COLS_KEY` and
  `SP_COLS_KEY` were bare `localStorage` keys — one shared PC used by several
  employees mixed everyone's hidden columns together. `_colsPrefKey(base)` appends
  `_myUserId()` (`__u<id>`); `_readColsPref`/`_writeColsPref`/`_clearColsPref` are the
  one shared implementation both `_getHiddenMovCols`/`_getHiddenSpCols` and their
  `_set*`/`reset*` siblings now call. ⚠ **`_myUserId()` returns `''` before login**, so
  the key falls back to the bare base — this is also how a pre-existing saved
  preference (set before this change, with no suffix) keeps working: `_readColsPref`
  reads the suffixed key first and falls back to the legacy unsuffixed one.
  `_clearColsPref` removes both. Add any future per-column-set table (or any other
  per-user UI prefs) through these same three helpers rather than a bare
  `localStorage.getItem`.

### Still open
- Widening الأصناف (+46) and the ref column (+24) makes every other column narrower at
  the same viewport; the time column still ellipsises below ~1440px.
- The mobile cards show photos but not the stock badge, and have no assign control.
- Filter-panel state is in memory only — a reload clears it.

---

## Shopify Table — Action Column, Discount Badge, Header Type, Tag Tone, Items Popover (Sep 8, 2026)

Four defects, each measured in a real browser against the shipped stylesheet before
anything was written.

### الإجراء overflowed its own column at every viewport but one
The cell is a flex row of three controls. Measured natural widths: the comments slot
**44px** (a FIXED reservation, so rows with and without a count stay aligned), «تأكيد
الطلب» **92.5px**, the ⋮ toggle **30px**, plus two 5px gaps = **176.5px** — inside a
column declared **148px**. Overflow measured at +11.5px (1600), +19.6 (1440), +27.7
(1280), +32.4 (1100). The button sat over its neighbour, which is what the screenshot
showed.

`SP_COL_W.action` and the `.sp-c-action` CSS width both go to **178**. ⚠ **They must
move together** — the JS map re-totals the visible columns to set the table's
min-width, so a width changed on one side only mis-sizes the whole table.

⚠ **Widening alone is not the fix.** `--sp-cw` compresses every column
proportionally, so the cell is routinely narrower than its declared width. The three
controls are therefore explicitly ranked: the ⋮ and the comments button **never
shrink** (an icon control shrunk is an untappable target), and «تأكيد الطلب» is the
one that yields — its label ellipsises while **its icon never does**. A check mark
reduced to a sliver is not a smaller icon, it is a different mark, and this is the
control that commits the order.

`total` went 88 → **94** for the same reason, found by the same sweep: at the 0.60
scale a 1100px viewport produces, `EGP 2,450` was clipping its own value by ~1px.

### The header carried Latin typography over Arabic words
`thead th` set `text-transform:uppercase` **and** `letter-spacing:.04em` on every
header, nearly all of which are Arabic.

⚠ **Arabic is unicameral** — `uppercase` does nothing to «الإجمالي». But Arabic is
also **cursive**, and letter-spacing pries the joins apart, so «الإجراء» rendered as
loosened glyphs rather than a word. Measured: **0.38px of tracking on every Arabic
header**. The size was also 9.52px — below where the dots that *distinguish* Arabic
letters (ب/ت/ث) resolve.

The base rule now carries no case transform and no tracking, at .74rem. **«Tags» is
the only genuinely Latin header**, so it opts back in via `.sp-th-latin` rather than
the treatment being applied to everything.

⚠ **The header font scales with `--sp-cw`**, exactly as the body font already did. A
fixed header size inside a proportionally-compressing column ellipsises — and a
header that has ellipsised no longer names its column, which is its only job.
Verified: 5/5 viewports with zero clipped headers.

⚠ `spColAssigned` is **«الموظف» / «Staff»**, not «الموظف المسؤول» / «Assigned To».
The 104px column compresses to ~62px and the long label clipped at every width below
1920px. The content is a short name (Reem/Gannh), so widening the column for the
*label* alone would waste space on every row.

### Tag tone — three tones, and only two of them coloured
Every tag rendered as the same muted grey pill, so «confirmed» — a state the whole
page is organised around — was typographically identical to any other label the store
happens to attach. `_spTagTone(tag)` derives a tone from the tag TEXT.

⚠ **Display-only, derived, never stored.** Shopify tags are free text written by
staff and by apps, so an unrecognised tag must keep working exactly as before: the
default branch is the existing neutral pill, **not** an error state. 15 cases lock
this, including `VIP`, `soulia`, the empty string and `null` all staying neutral.

⚠ **Matched on the text lowercased and with emoji stripped** — «✅ 🥇 تم التأكيد» and
«confirmed» are the same meaning in this store.

⚠ **Only three tones, two coloured.** Colouring every tag would restate the
categorical-palette mistake the vault strip documents: with every pill coloured, none
of them is a signal.

⚠ **Pre-existing dark-mode defect fixed here**: `.sp-tag` inks with
`var(--text-muted)` and had **no dark-mode override**, so it painted rgb(30,41,59) —
a near-black — on the rgb(30,40,32) card: **1.34:1**, against the 4.5:1 floor. An
untoned tag was effectively invisible. Confirmed against the unmodified file (same
two colours), so it is not a regression from the tone work. Now 4.95:1.

### The items popover closed when you scrolled it
`.mov-items-popover` is `max-height:340px;overflow-y:auto`, so a long order scrolls
inside it — and `_closeMovItemsPopover` was bound **directly** as a capture-phase
`scroll` listener. That inner scroll therefore closed the very panel being read: **an
order with enough items to need the scrollbar was the one order whose list could not
be read to the end.**

`_movItemsPopoverScroll` guards on the event's origin (`pop.contains(e.target)`),
exactly as `_movItemsPopoverOutside` already guarded mousedown. Page scroll still
closes it — the anchor moves away.

⚠ **Both registration sites and the removal must use the same reference.** There are
two `addEventListener` sites (Movements + Shopify) and one `removeEventListener`; a
mismatch leaks the listener instead of removing it.

### الأصناف popover — the code is a chip, and stock is stated
The code rendered as «كود CUS-K-MB» — a label word plus a value in ordinary muted
prose, so the code (the part actually copied, searched and matched against the
warehouse) had no more standing than the word in front of it. It is a bordered
monospace chip now.

⚠ **`unicode-bidi:isolate` on the code is required, not decoration** — it is a
Latin+dash run inside an Arabic line and its dashes reorder without isolation. Same
rule as the vault journal and the printed invoice. **Never "fix" a mis-rendered code
by reordering it.**

**Available stock is now stated** («المتاح 12»), which is what the picker used to
leave the screen to find out. ⚠ **This is NOT the green "in stock" tick round 1
rejected**, and the distinction is the point: that was a status BADGE repeated on
every row, which buries the row that blocks the order. This is the available NUMBER,
stated quietly beside the code — and it is shown **only when the inventory index is
ready and the item is linked**, or every item would read «المتاح 0» because the
stock had not loaded. The red/amber warning lines still carry every actual problem.

⚠ **`.mip-code` is shared with the Movements popover**, so both renderers emit the
chip — changing one alone leaves the other with an unframed code.

### عمود الخصم — the code became a mark, and the column gave back 40px

The column was **124px** but the badge that usually renders in it is «−6%». Measured
badge widths against that 124px:

| what the row has | badge | column unused |
|---|---|---|
| «−6%» | 43.2px | **80.8px** |
| «−38%» | 48.5px | 75.5px |
| «−EGP 190» | 66.9px | 57.1px |
| «−8% SAVE10» | 85.9px | 38.1px |
| «—» (no discount) | 12.7px | **111.3px** |

So the column was mostly empty on every row, and it was taking that width from
twelve other columns that `--sp-cw` compresses on any screen below ~1900px.

**The real problem is that the code is a variable-length string in a fixed narrow
column.** No width fits `SAVE10`, `BOWDINING` and `WELCOMEBACK2026`. Two fixes were
built and measured before the third; both are recorded because both look reasonable
until rendered:

⚠ **Wrapping the code to a second line is wrong.** `.disc-badge` is a capsule —
`border-radius:24px` with `overflow:hidden` — and a capsule reads as one object only
on one line. Dropped to a second line its rounded ends split into two half-pills and
the code pill (a solid dark fill) became a detached block hanging under the amount
and outside the cell. It also pushed the row 44px → **45px**, breaking the table's
rhythm for exactly the rows that had a code.

⚠ **Truncating the code is worse.** «BOWDINING» clipped to «BOWDIN…» reads as a
*different* code, and identifying which code was applied is the pill's whole purpose.

**What shipped:** the cell states the *fact* that a code was used, at a width
identical on every row — the code pill becomes a fixed-width tag glyph — and the
code's **text** lives in the badge's `title`/`aria-label` and in the detail panel,
which is where a reader who wants the identity is going anyway.

Measured after: `SAVE10`, `BOWDINING` and `WELCOMEBACK2026` all render at **64.8px**,
one line, inside the new **84px** column. The column gave back **40px** to the rest
of the table.

⚠ **Applied to `#mov-table` as well as the Shopify table.** سجل المعاملات has the same
variable-length codes in a 64px column; leaving it on the old rules would make the two
tables state the same fact in two different shapes — the drift this shared component
exists to end.

⚠ **The glyph is painted as a CSS `mask` in `currentColor`**, not as an `<img>` or an
inline SVG fill, so it follows the pill's ink in light and dark mode without a second
copy of the artwork and without a hardcoded fill that would go invisible on one theme.

⚠ **A multi-code row must stay distinguishable from a single-code one** — they were
two visibly different pills before. The count follows the glyph, fed by `data-n` on
`.db-multi`. The code *names* stay in the markup for the non-table contexts that
render them in full.

⚠ **The badge scales with `--sp-cw`.** It is a fixed-size object, so unlike the text
columns it did not compress with the table — measured 54px inside a 51.8px cell at the
0.616 floor, i.e. painting onto الإجمالي next door. Its padding, its figure's
font-size and the glyph all now follow the same `clamp(.86, var(--sp-cw,1), 1)` curve
the table-wide font rule uses.

⚠ `SP_COL_W.discount` and the `.sp-c-disc` CSS width must move together — 84 in both.

### Verification
- **61 browser assertions** over the SHIPPED code (Chrome, functions extracted from
  `index.html`, never copied): the scroll guard, the popover's code chip / stock line
  / warnings / 25-item scrolling, all three tag tones with **real composited-pixel**
  contrast in light AND dark, header clipping + tracking across 5 viewports, and the discount badge in BOTH
  tables (constant width whatever the code length, never two lines, code text still
  reachable in title/aria-label).
  ⚠ Contrast is measured from a **screenshot pixel**, not from the rgba() value — the
  pill fills are translucent, so the raw colour is not what the eye sees.
- **11 viewports swept, 2560px → 960px**: zero overflow across all 12 columns, zero
  document horizontal overflow, row height a constant 44px, `--sp-cw` 1.000 → 0.600.
- **JS/CSS width agreement checked mechanically** — all 15 `SP_COL_W` entries match
  their `.sp-c-*` rule.
- ⚠ **Revert-checked**: restoring the direct `_closeMovItemsPopover` scroll binding
  fails the inner-scroll case.

### Still open
- **The mobile cards show no tag tone** — `_spTagTone` is wired into the table
  renderer only, so the two views state the same tags with different emphasis.
- **The tone lists are Arabic/English keyword sets**, not a managed vocabulary. A
  store that invents a new confirmation wording gets a neutral pill until the list
  is extended — which is the safe direction, but it is a hand-kept list.

---

## Shopify Orders — Operational Filters + Shared Columns (Sep 8, 2026)

Two changes to صفحة شوبيفاي: the filter surface was replaced, and three columns
were folded into the components سجل المعاملات already uses.

### The old filters answered a question nobody was asking
The page carried **three** overlapping summaries: a four-card KPI strip (اليوم ·
أوردر صحيح / ملغي / الإجمالي / يحتاج متابعة), five status chips (الكل / يحتاج
تواصل / جاهز للتسجيل / متابعة مع العميل / طلب غير مؤكد), and a «جاهز للتسجيل /
يحتاج متابعة» priority row above the table. All three described **where an order
sat in the confirmation flow** — which the smart-status column on every row
already states — while the questions actually asked of this page («مين دفع؟ مين
لسه؟ إيه اللي واقف على المخزن؟») had no control at all.

Replaced by **`SP_FILTERS`** — four cards, each a toggle that also states its own
numbers:

| key | الفلتر | Lead KPI |
|---|---|---|
| `deposit-paid` | مدفوع ديبوزت | المُحصَّل — cash already in hand |
| `no-deposit` | بدون عربون | قيمة معرّضة + الأقدم |
| `cancelled-orders` | ملغية | قيمة مفقودة + مستحق ردّه |
| `stock-blocked` | متعطل على المخزون | قيمة موقوفة + وحدات ناقصة / غير مربوط |

⚠ **`key` is the stored/compared value** (`_shopifyStatusFilter`). Renaming one
silently disables that filter — it matches no definition and `test()` is never
reached. Same code-vs-label split as `CANCEL_REASONS` / `CARRIERS`.

### The counting order is load-bearing
`renderShopifyOrders` runs **tab → search → date → draw cards → apply filter**.
The cards count the list *before* the active filter. Counting them after would
make every inactive card read 0 the moment one filter is on, so the cards would
stop being a map of the work and become an echo of the click just made. A test
locks this; reverting it fails.

⚠ **An unknown filter key is CLEARED, not applied.** A renamed entry (or a value
from an older build) would otherwise filter the list to zero, which reads as «لا
توجد أوردرات» rather than «this filter is broken».

⚠ **`_spStockBlock` returns null while `inventoryCache` is empty.** Without that
guard every order reads as stock-blocked because nothing resolves — measured: 5
of 5 falsely flagged. Same class as the Bosta tracking-number echo check.

⚠ **The inventory index is built once per render** (`_spCtx.inv`) and handed to
all four cards; each card's `test()` and its KPIs both need it, so building it
per card walks `inventoryCache` 8× per render.

⚠ **`_spLookupInvItem` mirrors `_spValidateBulkSelection`** (code, then `_id`,
then lowercased name). If the two disagree, an order reads as stock-blocked here
and sends fine — or reads clean and is refused at send.

Deposit detection delegates to **`_spDetectDepositAndMethod`**, the same helper
the deposit chips and the bulk-send use. A second copy would drift and the filter
would disagree with what the send books into the vault.

### الأصناف / الشحن / الخصم now use the Movements components
Each column was its own inline template with its own type scale and its own idea
of an empty cell, so the same three facts had to be re-learnt between the two
tables. They now go through `discBadgeHtml()`, `.mov-items-btn` + a popover, and
`.mov-ship-cell`.

⚠ **`_spDiscountBase` reads the stored `itemsTotal`**, exactly as
`_movDiscountBadge` reads `tx.itemsTotal`. Summing the line items instead is
wrong — a Shopify line carries the unit price, and an order whose lines do not
add up to the order value gets a base far below the truth: a 100 EGP discount on
a 500 EGP order computed against a 100 EGP base prints **«−100%»**, i.e. "the
whole order was free". Caught by a test; reverting it fails.

⚠ **The badge is rendered `size:'sm'` and WITHOUT a `txId`.** `showDiscountDetail`
resolves ids against `transactions`, and an unconfirmed Shopify order is not in
that array — the panel would open empty. `showSpDiscountDetail` resolves against
`_shopifyOrders` and **hands off to the full Movements panel once the order has
become a transaction**, so the richer panel (code usage, audit log) is never
downgraded.

⚠ **The popover CONTENT is deliberately not shared.** `showSpItemsPopover` reuses
the Movements popover's markup, CSS and its single set of teardown listeners, but
renders its own per-item status line — reusing `showMovItemsPopover` directly
would look identical and silently drop every stock / SKU-mismatch warning, which
is the entire reason this column gets opened before confirming. There is
deliberately **no "in stock" line**: a green tick on every row buries the one row
that blocks the order.

⚠ **A Shopify order has no `actualShipCost`**, so the loss sub-line never appears.
That is correct — the customer already paid this figure; do not invent a tariff
to compare against.

### Proportional shrink clips shared components
`_syncSpTableMinWidth` deliberately lets columns shrink rather than scroll
sideways, so at ~1440px the discount cell computes to ~87px against the 124px it
asks for. Inside the badge both pills then shrank and the **code** lost —
«SAVE10» rendered as «SAVE…», and half a code reads as a different code. Fixed
with rules **scoped to `#shopify-orders-table-wrap`** (the shared `.disc-badge`
rules must not move — `#mov-table` depends on them): the amount pill yields
first, the code pill keeps its intrinsic width. The same shrink spilled the items
button over its column edge at 1024px; it now ellipsises its count while the
chevron and warning icon never shrink.

⚠ **`SP_COL_W` must be edited with the CSS widths** (items 82→104, discount
74→124, and discount moved from the shared `.sp-c-num` to its own `.sp-c-disc`).
That JS map re-totals the visible columns to set the table's min-width.

⚠ **`fmtJ` does not round** — the average printed «22,033.333», three decimals of
a currency whose smallest unit is the piastre, in a 74px slot. `Math.round` at
the call site.

### فلتر النجمة — مستقل عمداً، لا كارت خامس
`o.starred` كان موجوداً ويُرسم في عمود المرجع، لكن لم تكن هناك طريقة لعرض المميّز
وحده. أُضيف كـ**شريحة مستقلة** (`_spStarOnly` / `toggleSpStarFilter`) لا كعنصر في
`SP_FILTERS`.

⚠ **الفرق ليس شكلياً.** الكروت الأربعة تصف حالة يستنتجها النظام من البيانات، والنجمة
علامة وضعها موظف بيده. ولو كانت كارتاً خامساً لأقصت غيرها — «مدفوع ديبوزت» **أو**
«مميّز» — بينما السؤال الحقيقي غالباً «المميّزة **من بين** اللي لسه ما دفعتش». فهي
مفتاح يتقاطع مع أي فلتر نشط، وحالته في متغيّر مستقل (دمجه في `_shopifyStatusFilter`
يعني أن اختيار كارت يمسح النجمة والعكس).

⚠ **يُطبَّق بعد رسم الكروت**، فتظل أعدادها معبّرة عن النطاق كاملاً — نفس قاعدة ترتيب
العدّ أعلاه. و`switchShopifyTab` يصفّره مع الفلتر.

### نافذة فلتر التاريخ كانت مبتورة
كانت تظهر ناقصة من الأسفل: صفّا الأزرار يظهران ثم يُقطع حقلا التاريخ و«إلى».

السبب **سببان**، وكلاهما يجعل الحل السابق بلا أثر:
1. `#shopify-orders-table-wrap` يحمل `overflow:hidden` (مطلوب — الجدول يُقصّ عند
   زواياه المدوّرة)، فأي منبثق بداخله يُقصّ معه.
2. ⚠ `.page` تحمل `animation:pageEnter` التي تُحرّك `transform`، و**أي سلف بـtransform
   يصير كتلة احتواء لعناصر `position:fixed`** — فتُنسب إحداثياتها إليه لا إلى نافذة
   المتصفح.

لذلك كان تحويل `position` إلى `fixed` بعد الرسم — وهو ما كان الكود يفعله — عاجزاً:
العنصر ظلّ داخل المُقصّ وداخل كتلة الاحتواء. الحل هو **نقل العنصر إلى `<body>`** عند
الفتح وإعادته عند الإغلاق، بنفس نمط `toggleSpColsMenu`.

⚠ **يُنقل ولا يُستنسخ.** كل الدوال تقرأ `#shopify-date-from` / `#shopify-date-to`
بالـid؛ النسخة تعني حقلين بنفس الـid فيقرأ نصف الكود النسخة الخطأ.

⚠ **المستمع `mousedown` في مرحلة الالتقاط** لا `click`: أزرار الفترة تعيد الرسم، وقد
يُزال الهدف قبل وصول `click` فيُقرأ كنقر خارج النافذة وتُغلق فوراً.

النافذة الآن تنقلب لأعلى إذا ضاقت المساحة تحت الزر، وتُقيَّد داخل الشاشة بهامش 8px،
وتُغلق مع تمرير الزر خارج الشاشة، والزر يبقى مضيئاً بـ`.is-pop-open` (لم تعد النافذة
ابنته فلا توجد علاقة CSS تصف حالته).

### Removed, not left unreachable
The status chips, their mobile quick-buttons and dropdown, the KPI strip, the
priority row, the `_toggleShopifyItems` body-portal, and **13 translation keys**
that no caller could reach. `.sp-filter-dot` survives — `_shopifyStatusBadge`
still uses it.

### Verification
- **56 browser assertions** over the SHIPPED page (Chrome, real
  `renderShopifyOrders`): card counts, all 12 KPI figures, toggle/clear, the
  unfiltered-base counting rule, unknown-key self-heal, all three columns, the
  popover, the discount panel's two paths, English, and the two empty states.
  ⚠ **Revert-checked**: the `itemsTotal` base, the counting order, the inventory
  guard and the unknown-key clear each fail a test when reverted.
- **54 layout assertions** across 8 viewports (1920→380px): no document overflow,
  no card or cell spill, all KPI values render, legible type, plus dark-mode
  contrast ≥4.5:1 and reduced motion.
- **34 assertions** for the star filter and the date popover: the intersection with
  the card filters, that card counts keep describing the full scope, the empty and
  English states, and — for the popover — that it reaches `<body>`, escapes both the
  clipper and the transform containing block, is never duplicated across
  open/close, still applies a range from the portal, and flips up when there is no
  room below. ⚠ **Revert-checked**: removing the `appendChild(pop)` fails 3.
- Backend suite **1032/1033** — the single failure is the pre-existing
  `staff-dashboard.spec.ts` case, confirmed to fail identically with these
  changes stashed.

### Still open
- **The mobile cards do not show discount or shipping**, so the two views state
  different facts about the same order.
- **The date filter still scopes only the table**, not a period label anywhere —
  the old KPI strip was the only thing that named the active period.

---

## Prep Group Orders — Rebuilt as a Picking Workspace (Sep 8, 2026)

`#pu-card-orders-modal` was a 760px single column of order cards, each with a
6-column items **table** whose product image was a 38px thumbnail and whose
quantity was a small amber pill in the 4th column. A picker reading that table
fast has nothing to anchor on: the qty sits between two prices in the same type
size, and the image is too small to identify the product from. **The quantity is
the one number a wrong reading turns into a wrong parcel**, and it was the least
prominent thing on the row.

Rebuilt as `.pw-*` — a two-panel workspace: left navigator (all orders in the
group), right workspace (the one order being picked).

### The quantity is read-only *by construction*
`.pw-qty` is a `<div>`, never an `<input>`. This is a screen for an order that
already exists — the qty is what the customer bought, and the only correct
interaction with it is reading it. The old `puCardItemChange` inline qty/price
editor is not reachable from here.

⚠ **A test asserts the workspace contains zero `<input>`, `<select>` and
`[contenteditable]`.** Adding an editable control here is how a picking screen
silently becomes an order editor.

### `_pwSelId` is an `_id`, never an index
The list re-renders on search, on add and on remove, so an index would point at
a *different order* after any of those — exactly the class of mistake this
screen exists to prevent. `_pwVisible` holds the ids **in display order** and is
what ↑/↓ walk.

⚠ **Selection never wraps.** Running past the last order and silently landing on
the first is how an order gets prepared twice. `pwMoveSelection` clamps.

### Two renderers, one selection
`_pucoRenderOrders()` draws the LEFT panel; `_pwRenderWork()` draws the RIGHT.
`_pucoRenderOrders` calls `_pwRenderWork` — **don't call the right one alone**
after changing which orders exist, or the panels disagree about the selection.

⚠ **`pucoTickOrder` patches the DOM rather than re-rendering.** `_pwRenderWork()`
would rebuild the items grid and reset its scroll position, throwing away where
the picker had got to in a long order.

### The keydown listener is bound ONCE, on `document`
Not per open — a listener added on each open stacks, and one key press then
moves the selection several rows. It is gated on the modal being open, bails
while the invoice panel is on top, and **ignores keys typed into any input**.
The search box forwards ↑/↓ deliberately via its own `onkeydown`
(`pwSearchKeydown`); that is why the document listener must skip inputs, or a
single arrow in the search box steps **two** orders.

### `direction:ltr` moves an element's START EDGE — bidi bit us again
`.pw-item-code` was `direction:ltr`, which printed «كود 33» at the far side of
the card instead of under the product name. Same for the two phone lines. The
value is isolated with `<bdi>` / `unicode-bidi:isolate` and the **line keeps the
page's direction** — the identical rule the vault journal's metadata rows follow.
**Never fix a mis-placed Latin run by flipping its container's direction.**

⚠ Likewise `margin-inline-start:auto` on `.pw-abtn.is-go` threw the primary
action to the opposite end of the bar from every other button in RTL; on narrow
viewports it is reset to 0 and the prepare band takes the full row.

### Other rules
- **Opens on the first order still to be prepared**, not blindly on the first
  row — reopening a half-done group should resume, not restart.
- **Removing the selected order hands the selection to the one that took its
  place**, so the workspace is never empty beside a list that still has orders.
- Below 860px the nav becomes a *view you switch to* (`.pw-show-work`), not a
  squeezed column — shrinking both halves makes neither usable. `pwShowNav()` is
  the back path; the button only exists at that breakpoint.
- `auto-fill` (not `auto-fit`) plus `max-width:560px` per card, so a 1-item order
  gets the same card width as a 9-item one instead of one stretched panel.
- The group progress bar moved into the top bar so it is visible from every
  order. `#puco-progress-fill` / `#puco-progress-count` ids are unchanged, so
  `_pucoUpdateProgress` was not touched.

### Nothing about the workflow changed
Every action is the same function it was: `pucoTickOrder`, `pucoShowInvoice`,
`pucoRemoveFromPrep`, `pucoRestoreFromReady`, `pucoMoveGroupToReady`,
`pucoAddOrder`. Every input id (`#puco-search-input`, `#puco-add-ref-input`,
`#puco-add-suggest`, `#puco-count-badge`) is unchanged. The auto-move-when-all-
ticked, the backend `prep-check` PATCH and `_puSavePrepGroups` are untouched.
**This was a presentation rebuild, not a logic change.**

⚠ The old `#puco-footer` and its `#puco-move-ready-btn` / `#puco-move-prep-btn`
were **deleted** — per-order actions now live in the workspace's own action bar.
`pucoMovePendingToPrep()` survives as a global with no caller.

### Verification
- **85 jsdom assertions** over the SHIPPED renderers extracted from `index.html`
  (never copied): 1/2/4/6/25-item orders, read-only qty, selection, search,
  prepared state, ready-column variant, XSS, a 60-order group.
  ⚠ **Revert-checked**: making the qty an `<input>` and making ↑/↓ wrap fails
  **8** of them.
- **15 real-browser (Chrome headless) checks** of the document keydown listener,
  including "no double-step" from the search box and inertness once closed.
- **18/18 viewport combinations clean** (3 datasets × 500→1920px) on: no document
  overflow, panels inside the shell, internal scrollers, no item spill, actions
  never clipped, qty font ≥22px.
- 127 `.pw-*` rules parse; no emitted class lacks a rule; all 33 `t()` keys exist
  with real `en` values (no empty-string fallback trap).

### Round 2 — completion flow, «n ×», notes (same day)

**The quantity is now «2 ×» anchored to the product photo**, not a labelled QTY
block beside it. A picker reads «this product, this many» in one fixation; a
separate box made the count a third column with no stated relationship to the
image. `.pw-mult` sits on the photo's **outer** corner — `inset-inline-end`, not
`-start`, which in RTL lands it on top of the price column.

⚠ **`.pw-mult` is `direction:ltr` and that is correct here**, unlike on a text
line: the box **is** a Latin expression (digit then `×`), not Arabic prose with a
number in it, and being `inline-flex` its own start edge is all that moves. Left
in RTL flow the two spans swap and it renders «× 2».

**The prepare control moved into the header, beside the order number**, and the
footer band was deleted. Two controls for one decision is how an order gets
ticked by accident, so there is exactly one — a test asserts that.

### Completed orders sink; the next pending one opens
`_pwOrderForDisplay` puts still-to-pick first and completed last. A **single**
divider is drawn above the completed run.

⚠ **There is deliberately no «PENDING» heading.** The top of the list is the
default state, and naming a default costs a line and teaches nothing. Only the
exception group is labelled.

⚠ **The sort runs on a COPY and is stable.** `group.orders` is the stored
membership that `_puSavePrepGroups` persists — sorting it in place would rewrite
the saved group on every tick. Stability keeps entry order inside each half.

⚠ **The auto-advance target is computed BEFORE the re-render**, from the pre-move
list, so "the next one" means the next one the picker had in front of them — not
whatever slid into that row afterwards. It only fires when the order **just
completed was the selected one**: ticking some other order, or un-ticking, leaves
the picker where they are. `_pwNextPending` returns `null` on the last order
rather than jumping somewhere arbitrary.

⚠ **`_pwFlipRender` is FLIP, not a hand-rolled slide**: measure every card,
re-render, measure again, transform each back to where it was, release. The
browser animates a *real* layout change, so the cards below close the gap
themselves and nothing can drift out of sync with the list it is animating.
~340ms plus a one-shot ring on the finished card — `prefers-reduced-motion`
skips both. **No confetti: this is a daily operations tool, not gamification.**

### Order notes are shown where the packing happens
`notes` (the order's own note) and the last three `comments` render under the
customer chips. Both already travel with the order and neither is in
`LIST_EXCLUDED_FIELDS`, so this needed **no request and no backend change**. A
picker who cannot see «بدون كيس» packs it wrong, and that instruction used to be
two screens away. The order note is tinted (an instruction); comments stay
neutral (a conversation). Overflow is **stated** («+4 أقدم — افتح الفاتورة»), not
silently truncated.

### Hold Space to peek at the invoice
Calls the same `pucoShowInvoice` the button does — a shortcut, not a new
capability.

⚠ **Held, not tapped**, because Space is also how a focused button is activated,
and a tap must keep doing that. ⚠ **`e.repeat` is load-bearing**: the OS fires
keydown continuously while held, and starting a fresh timer on each one means the
invoice never opens. ⚠ **keyup, `blur` and `visibilitychange` all cancel** — a
keyup the page never sees would otherwise leave the timer armed and open the
invoice later, over whatever the user did next.

### Also fixed
- **«Code Code 28»** — the label was printed twice on the item code line.
- **`_PW_NOTE_SVG` was declared below its only consumer.** `const` is not
  hoisted; it now sits above `_pwOrderCardHtml`.

### Round-2 verification
- **57 new jsdom assertions** (142 with round 1): completion ordering, sort-on-a-
  copy, stability, `_pwNextPending` in five states, the multiplier's read-only
  markup, notes/escaping/Latin digits, the ready-column variant, selection
  surviving a reorder.
- **25 real-browser assertions** for the tick → reorder → auto-advance chain, the
  FLIP transforms, and every space-hold edge (auto-repeat, early release, blur).
- ⚠ **Revert-checked**: removing the completion sort and making auto-advance take
  the next *row* rather than the next *pending* fails **8** jsdom cases and the
  browser reorder case.
- 15/15 keyboard, 18/18 viewport-layout, 162 `.pw-*` rules, 36 i18n keys with
  real `en` values.

### Round 3 — the prepare button, authored comments, softer motion (same day)

**The Prepared button showed two ticks.** `puTickDone` was `'✅ تم التحضير'`
while the button also draws an SVG check — so the label spelled an icon the
control already had. The emoji is gone from both labels: **an icon is drawn,
never spelled.** A test asserts one `<svg>` and zero tick characters in that
button, because this is easy to reintroduce by "improving" a string.

The button also had no press response. It now depresses 1px on `:active`, the
check strokes itself in over 240ms, and the whole control settles once
(`pw-tick-fire`). ⚠ **The press class is added BEFORE the re-render**, on the
element the user actually clicked — the reorder replaces that node a frame later,
so an animation started after it would play on nothing.

### Comments were rendering with no author and no date
⚠ **Both writers store `employee` and `timestamp`** (`addComment` and the
invoice's `saveInvoiceComment`). Round 2 read `c.by`/`c.at`, which exist nowhere,
so every comment showed a blank byline. `createdAt` is a **time-only string**
(`'10:14 ص'`), so it is a display fallback only and must never be parsed as a date.

Comments now render as a thread: avatar, author, timestamp, text.
`_pwAuthorAvatar` uses the author's real photo when a matching user is loaded and
falls back to coloured initials. ⚠ **The match is by NAME, not id** — that is all
a comment stores — so an unmatched author still renders as initials rather than
vanishing. `_pwAvatarBg` is hue-only (fixed S and L), so no avatar out-shouts the
amber count or the green tick, and the same person keeps the same colour.

⚠ **EVERY comment renders, not a slice.** A truncated thread hides the newest
instruction behind a "+3 more" the picker has no reason to click. The list
scrolls instead, capped at 168px so the **items grid stays above the fold** —
notes are context, the products are the job.

The two panels are separate on purpose and each states its audience («واردة مع
الطلب» / «تظهر للموظفين فقط»): the customer's note is an instruction that came
with the order, the internal thread is the team talking to each other, and acting
on the wrong one is a real packing error.

### Motion
- **Switching orders fades and lifts** (`.pw-in`, 260ms, items 45ms behind the
  header) instead of snapping. ⚠ **Only `opacity`/`transform`** — anything
  animating height stutters on a long grid.
- ⚠ **A same-order re-render neither animates nor scrolls.** `_pwRenderWork`
  keeps `data-pw-order` and restores `.pw-items-wrap.scrollTop`, so ticking a box
  or a note arriving does not throw the picker back to the top of a long order.
- **Hold-Space is 550ms → 260ms.** Still unreachable by a tap (a deliberate press
  is ~90–150ms) but no longer reads as lag.
- **Releasing the key closes the peek**, fading out over 190ms. ⚠ Only when the
  hold is what opened it (`_pwPeekOpen`) — an invoice opened with the button must
  survive a stray Space. ⚠ The fade class is added and removed on the **shared**
  `#inv-detail-overlay`, so no other caller's timing changes.

### Round-3 verification
- **158 jsdom assertions** (85 + 73): author/timestamp fields, avatars, initials,
  colour stability, the untruncated thread, the count badge, both panels, and the
  single-tick guard.
- **30 real-browser assertions**, adding: the peek opens, marks itself the opener,
  closes on release, clears its flag, and does **not** close a button-opened
  invoice.
- ⚠ **Revert-checked**: restoring `c.by`/`c.at`, re-truncating the thread and
  putting the emoji back fails **4** cases.
- 15/15 keyboard, 18/18 viewport-layout, 199 `.pw-*` rules, 40 i18n keys with
  real `en` values and no orphans.

### Round 4 — product photos, comment photos, notes into the header (same day)

**كل صور المنتجات كانت مربّعات رمادية.** الشبكة وبطاقات التنقّل كلتاهما كانت تقرأ
`it.imageUrl` وحده — وهي **لقطة وقت البيع**، والحقل أُضيف للـDTO متأخراً فكل سطر
كُتب قبله وصل فارغاً لأن الـwhitelist pipe كان يحذفه بصمت (نفس ما يشرحه
`backfillItemImages`). والنتيجة أن **الشخص الوحيد الذي يعرّف المنتج بصورته لا
باسمه** — من يجهّز الطلب — كان يرى أيقونة بديلة على كل صنف.

`_pwItemImgUrl(it)` يحلّها: اللقطة أولاً، ثم كتالوج المنتجات الحيّ بالـ`productId`
ثم بالـ`code` ثم بالاسم. نفس ترتيب `_movItemProductImg` و`backfillItemImages`، حتى
لا يعرض جدول الحركات ومساحة التحضير صورتين مختلفتين لنفس السطر.

⚠ **اللقطة تسبق الكتالوج ولا تُستبدل به.** لو تغيّرت صورة منتج بعد البيع، الفاتورة
المطبوعة والمسلَّمة للعميل تبقى صادقة؛ الكتالوج يملأ الفراغ فقط.

⚠ **كود `SHOPIFY` نائب ولا يُطابَق.** سطور Shopify تحمله حرفياً، فمطابقته تعني أن
كل سطر Shopify يأخذ صورة أول منتج كوده كذلك. يُتخطّى ويُجرَّب الاسم بدلاً منه.

⚠ **بطاقات التنقّل كانت مصابة بنفس العلّة** — ثلاثة مربّعات رمادية متطابقة على كل
بطاقة، والصورة هي ما يميّز طلباً عن آخر في نظرة سريعة.

⚠ **`productThumbHtml` يقبل `http(s)` فقط** ولا يقبل `data:` رغم أن `sanitizeUrl`
يسمح بها. لم يُغيَّر — 14 موقع نداء يعتمد عليه، وصور المنتجات الحقيقية كلها `http`.
المهم للاختبارات: مُثبِّتة `data:` لن تُرسم.

**صور المعلّقين تعمل من قاعدة البيانات.** `_pwAuthorAvatar` كان صحيحاً بالفعل
(يطابق بالاسم على `users[].avatar`)؛ ما يظهر كأحرف أولى هو **موظف بلا صورة في
حسابه** — وهي النتيجة الصحيحة. ⚠ ولاحظ أن `users` تُملأ من `/users` للأدمن ومن
`/users/mentionable` لغيره، **وكلاهما يُرجع `avatar`** — فلا يوجد مسار يفقد الصورة.

### الملاحظات انتقلت إلى الهيدر كشريحة صغيرة
كانت لوحتين كبيرتين داخل الهيدر تأخذان أكثر من نصف ارتفاعه وتدفعان شبكة الأصناف
تحت الطيّة. **الأصناف هي العمل والملاحظات سياق له**، فالسياق لا يجوز أن يزيح
المهمة. صارت `<details>` بشريحة واحدة تحمل الأيقونة والعدد.

⚠ **ليست إخفاءً للمحتوى.** العدد ظاهر دائماً، و**وجود ملاحظة عميل يلوّن الشريحة
كهرمانياً** (`is-warn`) — «بدون كيس» تعليمة تُفسد الطلب إن فاتت، فوجودها يجب أن
يُرى قبل قرار الفتح. التعليقات الداخلية وحدها تُبقي الشريحة محايدة. المخفيّ هو
النص، لا وجوده.

⚠ **`<details>` أصلية لا لوحة يدوية**: توسيع بالكيبورد وحالة `open` مجاناً، ويقرأها
قارئ الشاشة كعنصر قابل للطي دون أي ARIA إضافي.

⚠ **حدّ الارتفاع على اللوحات لا على الشبكة.** وضعه على `.pw-notes-grid` كان يقطع
آخر تعليق في منتصف سطره — وسطر نصفه ظاهر يُقرأ كعطل لا كقائمة تُمرَّر. الحدّ الآن
على `.pw-cmt-list` و`.pw-note-body`، وهما يمرّران أصلاً.

#### التحقق (Round 4)
- **37 تأكيداً في المتصفح** على الدوال المشحونة: المطابقة بالـid/الكود/الاسم، أسبقية
  اللقطة، تجاهل كود `SHOPIFY`، أن الصور **تُحمَّل فعلاً** (`naturalWidth > 0`) لا أن
  الوسم موجود فقط، صور المعلّقين والأحرف الأولى، والشريحة (مطويّة ابتداءً، العدد
  ظاهر، التلوين الكهرماني، أصغر من اسم العميل، وأن الأصناف تبقى فوق الطيّة).
- ⚠ **مُختبَر بالرجوع**: إعادة القراءة من `it.imageUrl` وحده تُسقط **4** حالات
  وتُرجع **صفر** صورة — وهو بالضبط ما تعرضه لقطة الشاشة المبلَّغ عنها.

### Round 5 — التعليقات مرئية دائماً، وهيدر مكثّف، وحقل إضافة (same day)

**طيّ الملاحظات في الجولة السابقة كان خطأً وأُلغي.** «FAST DELIVERY» و«بدون كيس»
تعليمات تُغيّر ما يفعله المُجهّز، **وتعليمة خلف نقرة هي تعليمة لم تصل**. المشكلة
الحقيقية لم تكن ظهور الملاحظات بل حجمها، فالحلّ تكثيفها لا إخفاؤها.

⚠ **العتبة القديمة «هيدر < 260px» أُبطلت** — وُضعت والملاحظات مخفيّة. الشرط الصحيح
علاقة لا رقم: **الأصناف — وهي العمل — تأخذ مساحة أكبر من الهيدر**، وهذا ما يختبره
`test_prep.js` الآن. القياس بعد التكثيف: هيدر 339px مقابل شبكة 435px.

⚠ **السقف على اللوحات لا على الشبكة** (`.pw-cmt-list` / `.pw-note-body` = 104px).
وضعه على `.pw-notes-grid` كان يقطع آخر تعليق في منتصف سطره، وسطر نصفه ظاهر يُقرأ
كعطل لا كقائمة تُمرَّر.

⚠ **الخيط يفتح على الأحدث.** `_pwRenderWork` و`_pwRefreshThread` كلاهما يضبط
`scrollTop = scrollHeight`: أول ما يُرى عند فتح الطلب يجب أن يكون آخر تعليمة وصلت،
لا أول تعليق كُتب قبل يومين.

### البيانات الثانوية في الهيدر
- **الاسم والهاتف على سطر واحد** (`.pw-cust-idline`) — الهاتف بيان تعريفي يُقرأ مع
  الاسم، وإفراده بسطر كان يكلّف سطراً كاملاً لبيانٍ نادر الاستعمال أثناء التجهيز.
  صار رابط `tel:` بما أنه على الموبايل فعل لا نص.
- **الحالة · الشحن · الموظف صارت سطراً نصّياً بفواصل** (`.pw-cust-meta`) لا شرائح:
  هي **سياق لا قرار**، وحدودُ الشرائح كانت تمنحها ثقلاً يساوي المال والملاحظات.
- ⚠ **ما يحمل مبلغاً يبقى شريحة ملوّنة** (خصم / مدفوع): رقم يُقرأ في لمحة لا يصحّ
  أن يذوب في سطر رمادي.
- ⚠ **`unicode-bidi:isolate` على رقم الهاتف، لا `direction:ltr`** — قلب اتجاه
  العنصر ينقل حافته الأولى للطرف المقابل فيبتعد الرقم عن الاسم الذي يخصّه.

### حقل إضافة التعليق — نفس مسار الفاتورة
`pwAddComment` تكتب بنفس شكل `addInvoiceComment` (`employee` + `timestamp` +
`createdAt`) وعلى نفس النقطة `POST /transactions/:id/comments`، وتستدعي
`processMentionsInComment`. ⚠ **أي اختلاف في الشكل يعني تعليقاً بلا كاتب أو بلا
تاريخ في كل شاشة أخرى تقرأ نفس المصفوفة** — وهو بالضبط عطل `c.by`/`c.at` الموثّق
في الجولة الثالثة، من الاتجاه المعاكس.

⚠ **لوحة التعليقات تُرسم حتى بلا تعليق واحد** — لأنها تحمل حقل الكتابة. إخفاؤها عند
الفراغ يجعل أول تعليق على أي طلب مستحيلاً من هنا.

⚠ **`_pwRefreshThread` لا `_pwRenderWork()`**: الأخيرة تعيد بناء شبكة الأصناف
وتُصفّر تمريرها فتضيع نقطة المُجهّز في طلب طويل — نفس السبب الذي يجعل
`pucoTickOrder` تُرقّع الـDOM. **مُختبَر بالرجوع**: استبدالها يُسقط الحالة.

⚠ **عند فشل الحفظ يُعاد الاستعلام عن الحقل بعد إعادة الرسم.** `_pwRefreshThread`
استبدل `.pw-notes` كاملةً، فالمرجع الملتقط قبلها صار عقدة منفصلة عن المستند —
الكتابة فيه تنجح بصمت ولا تظهر، فيفقد المستخدم نصّه على عطل شبكة. **مُختبَر
بالرجوع**: استعادة المرجع القديم تُسقط الحالة.

⚠ **Enter يُرسل وShift+Enter سطر جديد، و`stopPropagation` إلزامي**: المودال يستمع
لـ↑/↓ والمسافة، وبدونه كل ضغطة أثناء الكتابة تُحرّك الاختيار أو تفتح الفاتورة.

⚠ **`box-sizing:border-box` + `width:auto`**: القاعدة العامة `input,select,textarea
{width:100%;padding:8px 12px}` بلا border-box تجعل الحقل يفيض خارج صفّه ويدفع زر
الإرسال خارج اللوحة. ونفس القاعدة على الموبايل (`min-height:40px`) تُبطل النموّ
التلقائي، فتُلغى صراحةً.

### Round 6 — عمود جانبي للتعليمات، وتأكيد المنشن (same day)

**الملاحظات كانت تمتدّ بعرض الهيدر كاملاً بينما يمين منطقة الأصناف فارغ** — إهدار
مساحة مرّتين: عرضٌ لا تحتاجه أسطر قصيرة، وارتفاعٌ يُقتطع من الأصناف. صار جسم
المساحة `.pw-body2` شبكة عمودين: `.pw-side` للتعليمات و`.pw-items-wrap` للأصناف.

⚠ **الفصل عمودي لا أفقي.** الحدّ بين «ما يُقرأ» و«ما يُجهَّز» صار حدّاً بصرياً
صريحاً بدل شريطين فوق بعضهما يتنازعان الارتفاع نفسه.

⚠ **`minmax(0,…)` على كلا العمودين**: العمود الشبكي الافتراضي `min-width:auto`
فيرفض أن يصغر تحت عرض محتواه، وبطاقة صنف عريضة كانت تدفع الشبكة خارج الحاوية بدل
أن تلتفّ.

⚠ **`.pw-side` يمرّر بنفسه.** لو مرّر الجسم كله لغابت التعليمات فور النزول لأصناف
طلب طويل — وهي المعلومة التي يجب أن تظل أمام العين طوال التجهيز.

⚠ **السقف بالبكسل على الخيط أُزيل** (`flex:1;max-height:none`). كان ضرورةً حين
كانت اللوحة داخل الهيدر؛ في العمود يملأ الخيط ما تبقى ويمرّر داخله، فلا يُدفع حقل
الكتابة خارج الشاشة مهما طال — مُختبَر بخيط من 30 تعليقاً. ملاحظة العميل تبقى
مسقوفة (170px) لأنها قد تكون فقرة كاملة ولا يجوز أن تزيح الخيط.

⚠ **268px للعمود و290px لأدنى بطاقة**، وهما رقم واحد لا رقمان: كل بكسل في العمود
يُقتطع من عرض الأصناف. عند 320px كانت بطاقة واحدة في الصفّ تترك نصف المنطقة
فارغاً؛ 290 تسمح ببطاقتين.

⚠ **تحت 1040px يتحوّل العمودان إلى صفّين** والتعليمات فوق — تُقرأ قبل بدء التجهيز.
عمود 268px داخل نصف شاشة يترك للأصناف عرضاً لا يكفي بطاقة واحدة.

### المنشن — يعمل، وله شرط غير بديهي
`pwAddComment` تستدعي `processMentionsInComment` كما تفعل الفاتورة. مُختبَر: منشن
واحد، عدّة منشنات، صيغة `@Name_With_Underscore`، وتجاهل منشن الذات.

⚠ **الشرط**: `processMentionsInComment` تُغادر صامتةً إن لم يكن الطلب موجوداً في
مصفوفة `transactions`. هو موجود عملياً — طلبات مجموعة التحضير مبيعات تأتي من
`/transactions/pickup-orders` وهي نفسها المحمّلة عند الإقلاع — لكن أي شاشة مستقبلية
تعرض طلباً **ليس** في تلك المصفوفة ستفقد الإشعار بلا خطأ. اختبار يثبّت السلوك.

### Round 7 — ملاحظة محايدة، وقت مختصر، وصورة الكاتب في كل مكان (same day)

**ملاحظة العميل لم تعد صفراء.** كانت `#fffdf5` بحدّ كهرماني وأيقونة كهرمانية —
لونٌ تنبيهي على لوحة تظهر في **كل** طلب، والتنبيه الدائم يتوقّف عن كونه تنبيهاً.
تُميَّز الآن بأيقونتها وعنوانها فقط، وهو فرق كافٍ لأن اللوحتين متجاورتان دائماً
ولا تُقرأ إحداهما بمعزل عن الأخرى.

### الوقت: مختصر، بلغة النظام، أسفل النصّ
كان «08 سبتمبر 2026 · 02:43 م» — 21 حرفاً تزاحم اسم الكاتب على سطر واحد داخل عمود
ضيّق، والسنة تُطبع على تعليق كُتب اليوم.

`_pwWhen` صار تصعيدياً: `الآن · 25 د · 5 س · السبت 20:23 · 30 يوليو · 4 مارس 2024`
(وبالإنجليزية `now · 25m · 5h · Sat 20:23 · 30 Jul`). ⚠ **كل مستوى يظهر فقط حين
يعجز الأدنى عن التمييز** — الساعة تكفي داخل اليوم، واسم اليوم داخل الأسبوع،
والسنة لا تُطبع إلا لسنة أخرى.

⚠ **`-u-nu-latn` إلزامي** — `ar-EG` وحدها تُخرج أرقاماً عربية-هندية، الفخّ المتكرّر
في هذا الملف. و**التاريخ الكامل يبقى في `title`** (`_pwWhenFull`) فلا يضيع.

⚠ **الوقت انتقل أسفل النصّ في نهاية السطر**، لا بجوار الاسم: هو أقلّ المعلومات
أهمية في التعليق فلا يصحّ أن يأخذ نصف السطر الأول، وفي عمود ضيّق كان يُقصّ الاسم
أو يُقصّ هو. `margin-inline-start:auto` + `align-self:flex-end` يتبعان اتجاه
الصفحة — ⚠ لا `right` ولا `left` مثبّتة، و`isolate` لا `direction:ltr`.

### صورة الكاتب — كانت تسقط لنصف المستخدمين
⚠ **`users.find(x => (x.name || x.username) === name)` تفحص حقلاً واحداً**: إن كان
للمستخدم `name` فالـ`username` لا يُقارَن أبداً. والتعليقات تُكتب بـ
`currentUser.name || currentUser.username`، فأي تعليق مخزّن باسم المستخدم لا يطابق
صاحبه ويظهر بأحرف أولى رغم وجود صورته. `_pwFindUser` تفحص القيمتين، بعد
`trim().toLowerCase()` لأن الأسماء تُكتب يدوياً.

⚠ **`onerror="this.remove()"` كانت تترك دائرة ملوّنة فارغة** — أسوأ من الأحرف
الأولى لأنها لا تقول من صاحب التعليق إطلاقاً. الاحتياطي الآن مرسوم تحت الصورة
ويظهر عند فشلها.

⚠ **بطاقة المنشن كانت تعرض أيقونة `@` واحدة لكل المُرسِلين**، بينما بطاقتها
الشقيقة («تعليق جديد على متابعة») في القائمة نفسها تعرض `userAvatarHtml` — بطاقتان
متجاورتان تصفان الحدث نفسه بشكلين. صارت تعرض صورة المُرسِل، **بالبحث بالـid ثم
بالاسم** لأن الإشعارات المخزّنة قبل وجود `fromUserId` لا تحمل id.

#### التحقق (Round 7)
- **31 تأكيداً** في `test_r7.js`: أن اللوحة لم تعد دافئة اللون (فحص RGB لا اسم
  صنف)، الشكل المختصر في اللغتين مع بقاء التاريخ في `title`، موضع الوقت أسفل النصّ
  وفي نهاية السطر وبخطّ أصغر، والصور — بالاسم، باسم المستخدم، بلا صورة، ولكاتب
  مجهول، ومع صورة معطوبة، وفي بطاقة المنشن بالـid وبالاسم.
- ⚠ **مُختبَر بالرجوع**: إعادة المطابقة بحقل واحد وإعادة أيقونة `@` تُسقط **4**
  حالات — أبرزها أن تعليقاً مخزّناً باسم المستخدم يفقد صورته تماماً.

#### التحقق (Round 6)
- **85 تأكيداً** في `test_prep2` (27 جديداً): بنية العمودين، أن الملاحظات غادرت
  الهيدر، أن العمودين يملآن العرض بلا فراغ، أن الأصناف تأخذ النصيب الأكبر، بطاقتان
  في الصفّ، وأن خيطاً من 30 تعليقاً لا يدفع حقل الكتابة خارج الشاشة — على 6 مقاسات
  مع تبديل التكديس تحت 1040px.
- **10 تأكيدات** في `test_mention.js` لمسار المنشن كاملاً.

#### التحقق (Round 5)
- **58 تأكيداً في المتصفح**: أن الملاحظات لم تعد `<details>`، أن كل تعليق يُقرأ بلا
  نقرة، تكثيف الهيدر (سطر واحد للاسم والهاتف، سطر نصّي للسياق، شرائح للمال فقط)،
  ومسار الإضافة كاملاً — الشكل المرسَل، الظهور الفوري، بقاء شبكة الأصناف كما هي،
  التراجع عند الفشل مع إعادة النص، Enter/Shift+Enter، وألّا تصل ضغطات الكتابة إلى
  اختصارات المودال — على 5 مقاسات.
- ⚠ **مُختبَر بالرجوع**: إعادة `_pwRenderWork()` مكان `_pwRefreshThread`، وإعادة
  المرجع القديم للحقل، تُسقط حالتين.

### Still open
- **`backfillItemImages` لم يُشغَّل** — الإصلاح هنا وقت العرض، فالمعاملات القديمة
  لا تزال تحمل `imageUrl` فارغاً في قاعدة البيانات. تشغيله يجعل الفواتير المطبوعة
  (وهي لا تمرّ بهذا الحلّ) تعرض الصور أيضاً.
- **صورة المعلّق تُطابَق بالاسم** — وهو كل ما يخزّنه التعليق. متطابقا الاسم يتشاركان
  الصورة، وتغيير اسم موظف يفصله عن تعليقاته القديمة.
- **The nav list renders every order in the group** — fine at the observed sizes
  (largest real group is a few dozen), but a 500-order group would want
  windowing.
- **`pucoAddOrder` does not select the order it just added**; it lands in the
  list and the picker clicks it.
- **A very long thread scrolls inside a 168px box.** That keeps the items visible,
  but a 40-comment order is a lot of scrolling in a small panel.
- **The hold-Space hint is desktop-only wording.** There is no touch equivalent
  for the peek; the «عرض الفاتورة» button is the touch path.

---

## The Dashboard Opened on a White Page (Sep 8, 2026)

Reported as «الصفحة بتفتح ببطء» on the online build. Three independent defects, measured before anything was written.

### The splash screen was lying
`#splash-screen` faded out on a **fixed CSS timer** — `animation-delay:1.6s` — and its percentage counter was a `requestAnimationFrame` loop counting to 100% over 1500ms. **Neither was connected to the data.** `showApp()` does `await loadAllData()` before rendering anything, so on any network slower than the animation the splash finished, revealed an empty shell, and the user sat on a **white page** with no indication anything was still happening. On a fast connection it looked fine, which is why it survived.

The `animation-delay` is gone. `_bootProgress(pct, step)` / `_bootDone()` are driven by the real load, and `dismissSplash()` is now the only thing that hides it.

⚠ **`minDelay` is a floor, not a cap.** A fast connection would otherwise flash the splash for 200ms — visual noise, not information. A slow load is never cut short; that is the entire point.

⚠ **The bar never moves backwards** (`_bootPct` is a monotonic floor). Progress that retreats reads as something breaking.

⚠ **A 20s safety timeout force-hides it.** An exception anywhere in the boot path before `_bootDone()` would otherwise leave the splash covering the app permanently — trading a slow page for a dead one.

⚠ **`BOOT_REQUEST_COUNT` must match the `Promise.all` in `loadAllData`.** Add or remove a request there without updating it and the bar stalls short of the end or jumps.

### `bostaRawResponse` was 77% of the boot payload
Measured against the real backup: `GET /transactions` is **9.45 MB over 587 rows**, and **7.26 MB of that (77%) is `bostaRawResponse`** — the carrier's raw API response stored whole per shipment — plus 0.49 MB of `bostaStatusIgnoredEvents`.

It is read by **exactly one screen**: the order timeline in `renderInvoiceViewPage` (`tx.bostaRawResponse?.TransitEvents`). The list never touches it, so every user downloaded it on every page load.

`LIST_EXCLUDED_FIELDS` projects both out of `findAll` / `findArchived` / `findPickupOrders`. Verified against the live database: **same 583 rows, 9.45 MB → 1.68 MB (82.2% smaller)**, with exactly those two fields dropped and no other field lost.

⚠ **`findById` is deliberately NOT projected.** The invoice page calls `_ivHydrateFull(id)` on open, which fetches the full record and merges it into the in-memory row. **The render does not await it** — the invoice paints immediately from list data and the timeline fills in when the response lands, guarded by a check that the user is still on that invoice so a late reply can't paint over a different one. `_fullyHydrated` marks the row so reopening costs no second request.

⚠ **Any screen needing these fields must go through `GET /transactions/:id`.** Do not "fix" a missing field by deleting the projection.

### Two awaits blocked the first paint for no reason
`await syncUsersStatus()` in `showApp` and `await refreshMentionsFromServer()` in `loadAllData` each added a full round-trip **before the first page render**. Neither result is needed to draw a page — one fills a presence strip the socket takes over anyway, the other a header badge. Both now run detached, with `buildNotifications()` called again when the mentions reply arrives.

### The loading state is now a skeleton, never a sentence
«جاري تحميل المستخدمين...» read as a stuck state and collapsed to nothing when the avatars arrived. Replaced by shaped skeletons, and data arrives through `revealData(el, {stagger:true})` — a 340ms rise that plays across children in sequence so a table reads as *being built* rather than snapping into place.

⚠ **Only `transform` and `opacity` are animated** — the two properties the compositor handles without re-layout. Anything animating `height`/`width`/`top` stutters on a table of hundreds of rows.

⚠ **`will-change` is cleared on `animationend`.** Left on hundreds of rows it holds a GPU layer per row and costs more memory than it saves.

⚠ **`prefers-reduced-motion` is honoured and is not optional.** Animation is disabled and content stays **visible** (`opacity:1`) — a reduced-motion rule that only removes the animation while leaving the `from` state would hide the data permanently. `countUp` writes the final value directly. Verified in a reduced-motion browser context.

### زر «آخر تحديث» — `refreshBtnHtml(page)` / `refreshPageData(page)`
Refetches the current page's data and shows when it last succeeded.

⚠ **It must never call `location.reload()`.** `index.html` is served `no-store` (see "Forced Update on Deploy"), so a reload re-downloads the whole ~4.5MB shell and discards filters, sort and page state. It refetches data and re-renders.

⚠ **The timestamp lives in memory, not `localStorage`.** "Last update" is a question about this session; persisted, a freshly-opened tab would claim «منذ ٣ دقائق».

⚠ `is-busy` sets `pointer-events:none` — verified that **5 rapid clicks fire exactly one fetch**. `finally` always clears it, so a failure can't leave the button stuck.

⚠ One shared interval refreshes the label, not one per button — per-button timers keep running after their button leaves the DOM.

### Verification
- Backend: **819/820 tests pass** (the one failure is in `staff-dashboard.spec.ts`, untracked pre-existing work — it fails **15** tests without these changes and 1 with them). A new case locks the projection: the list excludes the fields *and* `findById` does not.
- `node dist/main.js` → *Nest application successfully started* — per the nullable-`@Prop` rule, `nest build` alone does not prove a service change resolves.
- Browser-verified (Playwright, served over HTTP since `API_BASE` is relative): with data held open, the splash **stays visible at 12% showing «جارٍ التجهيز…» through 5 seconds** where the old build faded at 1.6s; with staggered responses the bar climbs 16→25→34→47→56→65→74→100%. Console errors compared against `HEAD`: **no new errors** once the mock returns correctly-shaped `duty-board` data.

### Still open
- **`/transactions` is still fetched whole** and paginated client-side, though now at 1.68 MB rather than 9.45 MB. The backend already supports `page`/`limit`; this remains the growth ceiling.
- **`renderDutyBoard` assumes `onDuty`/`nextUp`/`onLeave` are arrays** and throws on a malformed response. Pre-existing, not touched here.
- The reveal animation is wired into the dashboard only; other pages still snap in.

---

## Shopify Webhooks — Four of Six Were Thrown Away (Aug 28, 2026)

Six webhooks are registered in Shopify. `shopify.controller.ts` handled **two**. The other four
(`orders/edited`, `orders/cancelled`, `fulfillments/create`, `fulfillments/update`) arrived, passed
HMAC verification, and fell through to `return { received: true }` — **200 OK, so Shopify never
retried and nothing recorded the drop.** Same class as the `catch (_) {}` failures above.

Measured from the local log before building anything: **92 `orders/updated` against 24
`orders/create`** — ~4 updates per order. `handleOrderUpdate` is the hottest path in the module,
not an edge case. Zero of the other four appear, but that log stops in July on a machine with no
Docker, so it is not evidence of absence — hence the unhandled-topic `logger.warn`.

### The one rule all four fixes follow
**Record the event; never derive the financial decision from it.** A confirmed order has a
transaction behind it: stock deducted, vault moved, possibly a Bosta shipment. Reversing that runs
through `performCancellation`. A webhook must not trigger it.

### The address was overwritten on a shipped order
`handleOrderUpdate` wrote `shippingAddress` with no guard, **including onto a transaction already
handed to Bosta** — and `updateOne` pushed it to the invoice too. The system then displayed one
address while the parcel travelled to another, with nothing on screen showing the divergence.

⚠ **Bosta has no endpoint to edit a live shipment** — only `POST /deliveries` and
`PUT /deliveries/:id/terminate`. Auto-forwarding the new address is impossible, and attempting it
fails silently while implying the problem was handled. So: **before shipping → update; after
shipping → keep the shipped address and record `addressChangeConflict`.**

`bostaShippedAddress` freezes what Bosta actually received, set in `createOrder` beside
`bostaOriginalCod`. **Without it there is no way to detect a divergence at all.**

⚠ **The ShopifyOrder record still tracks Shopify.** The order row and the transaction diverging is
exactly what makes the conflict displayable instead of erased. Don't "fix" that into agreement.

### Items and totals are frozen after confirmation
The deposit was already frozen post-confirmation; `items`/`total`/`shipCost` were not — so a
confirmed order's stored value drifted from the transaction its stock and vault entries were built
on. (The transaction itself was never updated, so invoices were safe; the defect was the silent
disagreement.) Now `valueChangeConflict`, on the same rule as the deposit.

⚠ **`orders/edited` is a different topic from `orders/updated`.** It fires for the official Edit
order flow (add/remove line, change qty) and was never handled — so item edits reached nothing.
Its payload is an `order_edit` delta, not a complete order. `handleOrderEdited` fetches
the full order using `order_edit.order_id` (not the edit's own `id`) before routing to
`handleOrderUpdate`, which freezes rather than silently rewrites. Failed/mismatched
fetches return 503 for retry without applying partial data.

### Cancellation splits by whether a transaction exists
- No transaction → nothing moved; cancel directly, `cancelledBy: 'Shopify'`.
- Live transaction → **`shopifyCancelConflict`, and nothing is cancelled.** `shipped` is captured
  at detection because it changes the required action: a parcel already out must be stopped at
  Bosta first.

`SHOPIFY_CANCELLED_CODE` is a real code so "cancelled on Shopify" stays countable in the
cancellations report rather than blending into manual cancellations. It carries `systemOnly: true`:
filtered out of `cancelReasonsFor()` and **rejected by `resolveShopifyCancelReason`** — otherwise a
staff member could label their own manual cancellation as a Shopify one and corrupt the very count
the code exists for.

### Fulfillment webhooks are mostly our own echo
⚠ **`BostaService.createOrder` calls `shopifyAdmin.fulfillOrder` on success**, so the event bounces
straight back. Acting on it indiscriminately is a loop. `handleFulfillment` compares the tracking
number against `bostaTrackingNumber`/`bostaOrderId` and **writes nothing unless the shipment is
genuinely foreign** — created from the Shopify dashboard, outside the system's tracking.

⚠ **The tracking-number check is load-bearing on its own.** If the webhook wins a race against the
`bostaOrderId` write, a `bostaOrderId`-only check flags our own shipment as external — a false
alarm on every order shipped. A test locks this.

### Resolution is a human acknowledgement
`resolveShopifyConflict(id, kind, by)` — `address | cancel | fulfillment`. It sets `resolved` and
nothing else: **no address is edited, no transaction cancelled.** The system cannot know whether
someone phoned Bosta. A fresh conflict reopens the flag, because a second change is its own event.

⚠ Every handler is try/catch and **never throws** — an error makes Shopify retry and then disable
the webhook entirely.

### Verification
- 20 cases across `shopify-address-conflict.service.spec.ts` and `shopify-webhooks.service.spec.ts`.
- **Each fix was reverted and the tests confirmed to fail** (2, then 1 for the tracking-only echo),
  then restored — the `returns.spec.ts` trap is passing tests that never exercise the real code.
- ⚠ Both specs need **`export {}`**: same-named top-level helpers in two spec files collide as
  `TS2393` and neither suite runs.
- Full suite **672 tests / 35 suites** (was 652/33); `node dist/main.js` → *Nest application
  successfully started* — three new `@Prop`s, and `nest build` alone does not prove that.

### Still open
- **`fixCorruptedStatuses` and the pre-fix rows are untouched** — this is additive, no backfill.
- **The conflict banners are invoice-page only.** A manager who never opens the invoice sees
  nothing; routing them into الإشعارات (the assigned employee is already on the order) is the
  obvious next step.
- **No `orders/delete` or `refunds/create` handler** — neither is registered in Shopify today.

---

## Backup Lost Every Employee Account, and There Was No Auto-Backup (Aug 28, 2026)

Two independent defects in the same system.

### `users` was captured and then thrown away
`BACKUP_COLLECTIONS` has always included `users`, and a real backup file holds all 6 accounts with their `role`, `perms` and `jobTitle`. But **both** restore paths dropped them:
- `restoreBackup` step 1 filtered `users` out of the wipe list, and step 2 `continue`d past it.
- `SECTION_COLLECTIONS` had no entry for it, so selective restore could not reach it either.

So a restore onto a clean database produced the full transaction history with **no employee accounts at all** — and 470 `employeeperformancelogs` rows whose `employeeId` resolved to nobody, so the Performance Hub came back empty even though its data had been captured perfectly. The original comment («never restored — restoring it would clobber current accounts/passwords») described a real risk; the fix is to merge rather than to skip.

### `restoreUsersMerge` — the three rules that make it safe on a live system
Matched on **`username`**, not `_id`: that is what login and every `findByUsername` use, and it carries the unique index. Matching on `_id` alone would insert a duplicate for a user whose id differs between databases, and the unique index would then reject it — silently losing that employee.

1. **An account absent from the backup is left alone, never deleted.** Someone hired after the backup must not lose their login because last week's data was restored — and that could be the admin running the restore.
2. **Credentials are only written when CREATING an account.** `password`/`plainPassword`/`totpSecret` are never overwritten on an existing one: a restore is not a password reset, and reverting one hands back a credential the user believes is retired.
3. **Security state is never restored** (`loginAttempts`, `lockedAt`, `trustedDevices`, `lastLogin`) — it describes this machine's live session history, so writing a month-old lockout over it would either resurrect a lifted lock or clear a current one.

What *is* restored is identity and authorisation — name, role, perms, jobTitle, phone, avatar, isActive — which is exactly what was missing. On insert the backup's own `_id` is preserved: `employeeperformancelogs.employeeId` and `shopifyorders.assignedTo` store `User._id` **as a string**, so a regenerated id would orphan every point and assignment belonging to that person.

⚠ **The selective path needed the same guard.** It does `deleteMany({})` then `insertMany`, which on the accounts table would log everyone out for the duration and permanently if the insert failed. `col === 'users'` routes to the merge there too. **Any new restore path must do the same — `users` must never be `deleteMany`'d.**

⚠ `users` stays **out of `ALLOWED_COLLECTIONS`**: restoring is safe only because it merges, and clear-data has no merge path.

⚠ `migrateDoc('users')` defaulted **`active`** — a field the schema does not have (it is `isActive`). A backup predating the field restored an account every `isActive` check then read as inactive.

### There was no automatic backup at all
`ScheduleModule` was running three other crons; nothing scheduled a backup. A backup happened only when a human opened Settings and pressed the button, so a quiet week left no recovery point.

`@Cron('0 0 3 * * *', {name:'nightly-backup'})` — 03:00, outside working hours and an hour clear of the 07:00 order-audit cron so the two never contend for the database. It never throws: a scheduler that dies takes every later run with it.

### Pruning: `backup_auto_` is a filename prefix, not just a flag
`AUTO_BACKUP_KEEP = 10`. ⚠ **Only scheduler-created files are ever deleted.** A manual backup is usually taken deliberately right before something risky — rotating one away would destroy exactly the file the user wanted — and `resetSelectiveData`'s pre-wipe safety backup is manual for the same reason. The marker lives in the **filename** so the distinction survives a lost or hand-edited `registry.json`; the registry's `auto` flag is only a secondary signal.

Pruning is wrapped in try/catch: it is housekeeping, and its failure must not invalidate the backup just taken.

`getBackupList()` now filters to files that actually exist on disk — the registry is an index, not the truth, and a pruned or hand-deleted row was previously offered as restorable and failed only once picked.

### Tests
`settings-backup-coverage.spec.ts` asserted `expect(sectionCols).not.toContain('users')` — it was locking in the bug. Replaced by three cases: users must be backed up *and* sectioned; users must never be in `ALLOWED_COLLECTIONS`; and users must share a section with `employeeperformancelogs`/`employeeshifts`, since restoring points without the accounts they belong to yields a leaderboard of unreadable ids.

**Pre-existing, not caused by this and not fixed here:** 230 of the 470 performance-log rows belong to 4 deleted accounts. `getDashboardStats` only lists users who have a shift, so they never surfaced; the points remain in the append-only log.

---

## The Date-Window Bug — `date-window.util.ts` (Aug 28, 2026)

Found by the KPI drill-down's proof line on its very first run: June 2026 reported purchases of **22,860** against a true **61,300**. One invoice (ref `010`, **38,440**, dated 30 June) was invisible to the report.

### `date` is not reliably `YYYY-MM-DD`
It is written from whatever the client sends. `VaultService.addEntry` was `dto.date || new Date().toISOString().split('T')[0]` — **the fallback is truncated, the caller's value was stored verbatim** — and `TransactionsService.create` did `create({ ...dto, ...carrier })`, spreading the client's `date` straight through. So real data is mixed:

| Collection | ISO-timestamped |
|---|---|
| `transactions.date` | **326 / 521 (63%)** |
| `vaultentries.date` | 10 / 766 (every one a **manual** `MAN-*` entry) |
| `supplierledgerentries.date` | 5 / 19 |
| `expenses.date`, `supplierreturnorders.returnDate` | 0 (clean) |

### Both JS `<=` and Mongo `$lte` compare strings bytewise
```
'2026-06-30T00:39:12.745Z' <= '2026-06-30'   →   FALSE
```
The timestamped string is *longer*, so it sorts **after** the bare date. **The last day of every period silently dropped every timestamped row on it.** It reads as missing data rather than a date bug — the totals stay self-consistent and nothing looks broken, which is why it survived.

⚠ **The frontend was already correct.** `index.html` filters with `tx.date.slice(0, 10) < from` (and the same for expenses), so before this the two layers *disagreed*: صفحة الحركات and صفحة التقارير could list different transactions for the same month. The backend was the outlier — which is what makes this a correction, not a behaviour change.

### Two helpers, because half the callers are Mongo
`inDateWindow(value, from, to)` truncates and compares — for JS filtering.

`dateWindowQuery(from, to)` is for Mongo, which cannot truncate a stored field in a plain `find`. It widens the **bound** instead: `$lte` becomes **`to + '￿'`**, which sorts after every possible time suffix on that day but before the next day.

⚠ **Never "simplify" that back to a bare `$lte: to`** — that is the bug. A test asserts the two forms agree on all ten boundary probes; if they diverge, JS-filtered and Mongo-filtered reports scope different periods.

`normalizeDateOnly` is the write-side companion, applied in `VaultService.addEntry` and `TransactionsService.create` so **new** rows stop joining the mixed state. **Not a migration** — existing rows keep their format and both helpers accept either.

### Six read sites + two bucketing defects
`getReports` (JS) · both expense filters in `transactions.controller.ts` (JS — two byte-identical copies) · `getSettledSupplierReturns` (Mongo) · `VaultService.findAll` (Mongo — the main vault log) · vault analytics current+previous windows · vault cashflow.

Two **separate** defects in the same area, found while fixing the queries — including the row would have still lost it downstream:
- `getCashflow` keyed `dailyByDate[e.date]` on the **raw** date, so a timestamped entry got its own bucket that no day key ever matches — the amount vanished from the chart.
- `getAnalytics` did the same, which inflated `daysWithEntries` (the divisor for `dailyAverage`) and could print a raw ISO string as the `bestDay`/`worstDay` label.

Both now bucket on `dateOnly(e.date)`.

⚠ **`getDashboard` has no date window at all** (it is all-time), so it was never affected. Don't "fix" it.

### Measured purely additive — this is what made it safe to ship
Across all 12 months of 2026 against the real backup: **adds 1 row, removes 0.** It can only restore rows that were being dropped; it can never exclude one that used to count. June purchases went 22,860 → **61,300**; May, July and August are byte-identical.

Verified by 20 cases in `test/unit/date-window.spec.ts` (the June regression first), 34 assertions against the compiled helper over real backup data, and the full suite: **578 tests, 29 suites, all passing.** `node dist/main.js` confirms *Nest application successfully started* — per the nullable-`@Prop` rule, `nest build` alone does not prove this.

### Still open
The **historical rows are not migrated** — 341 of them still hold timestamps. Reads are correct either way now, so this is cosmetic rather than a correctness issue, but a one-off normalising script would let the helpers eventually retire. `supplierledgerentries.date` (5 rows) has **no** date-window reader today; if one is added, it must use these helpers.

---

## KPI Drill-Down — «الرقم ده جاي منين؟» (Aug 28, 2026)

Three KPI cards in التقارير (المصاريف / المشتريات / المرتجعات) now open the rows that produced their number. Before this, a card asserted `142,743` with no way to verify it: checking meant opening صفحة المصاريف, re-filtering by hand, summing, and then getting a **different** figure — because the card counts `معتمد` only and nothing on screen said so. **The click is the evidence, not a convenience.**

### The list must equal the card — that constraint drives everything
A drill-down that shows a total different from the number clicked is worse than none: it discredits both figures instead of explaining one. So every list ends with a **proof line** stating the row sum and whether it matches. The tolerance is 0.5 (decimal accumulation), and a mismatch renders red rather than being hidden.

### No new endpoint — and the cost of that
`transactions` / `expenses` / `returnRequests` / `supplierReturns` are all in memory from `loadAllData`, so the panel opens with **zero requests**. The price is that the filter rules are a **hand-kept mirror** of the backend's — same convention as `getRetRefundCeiling` and `CANCEL_REASONS`. Changing a rule in `getReports` (or the expense filter in `transactions.controller.ts`) without changing `_rd*Rows` desyncs the list from the card, and the proof line is what makes that visible.

### ⚠ Each card dates its rows by a different field. This is not an oversight.
| Card | Source | Date field |
|---|---|---|
| المصاريف | `expenses`, `status==='معتمد'` | `date` |
| المشتريات | `transactions` type مشتريات | `date` |
| … minus | `supplierReturns` مكتمل, `!reversal` | `returnDate` |
| المرتجعات | `returnRequests` معتمد, `!reversedAt` | **`createdAt`** |

`_rdReturnInPeriod` is separate from `_rdInPeriod` because the backend compares `createdAt` as a **`Date` against UTC bounds**, while transactions/expenses are compared as **raw strings**. Using one helper for both makes the rows stop matching the card.

### ⚠ It surfaced a real backend bug — since fixed
The proof line failed on its first run against June 2026. Cause: **63% of transactions (326/521) store `date` as a full ISO timestamp**, and raw-string compare made `'2026-06-30T00:39:12.745Z' <= '2026-06-30'` **false**, dropping the last day of every period. See **The Date-Window Bug** below for the fix.

`_rdInPeriod` now compares on the **day** (first 10 chars), matching the corrected backend. **The two must always move together** — that is exactly what the proof line detects.

### The panel
`openRepKpiDrill(key)` → header (the figure, period, row count) → **the rule, stated in words** → search → sortable table → proof line + pagination. Reuses the shared `renderPagination()` and the `.cxr-tbl` conventions.

- **المشتريات renders two groups** — الفواتير (+) and مرتجعات الموردين (−). The KPI is a *net* figure; showing one merged list makes the sum come out below the visible invoices with nothing explaining the gap.
- **Supplier-return value comes from `SupplierReturnOrder.total`, not the مرتجع مشتريات transaction** — that one is created with `total = refundAmount` only, so a return settled as debt-offset or credit has total 0 and would deduct nothing. Same reasoning as `getSettledSupplierReturns`.
- **A row opens its document and closes the panel** (`openOrderView`, which already handles the masked-purchase case for non-admins). Expense rows are **not** clickable: `openExpenseModal` refuses approved expenses, and every row here is approved by definition.
- **Return rows open `returnTxId`** — the transaction created at approval. An approved return has no standalone page.
- ⚠ **The ⓘ button carries `event.stopPropagation()`** — without it a click opens both dialogs.
- ⚠ **`_rdRenderTable()` redraws only `<thead>`/`<tbody>`/pager.** Re-rendering the card per keystroke blurs the search box. Same rule as `_cxrRenderTable`.
- ⚠ **Sorting runs on `.slice()`** — sorting `_rdRows` in place would permanently reorder the array the proof line reads from.
- ⚠ **Column order is duplicated** between the `<thead>` literal and the row template; reordering one alone shifts every column under the wrong header.
- ⚠ **`closeModal()` calls `_rdRelease()`.** Backdrop and ESC bypass `closeRepKpiDrill()`, so clearing state only there would retain hundreds of records. `_rdRelease` must **not** call `closeModal` — that direction is the recursion.
- Filtered-to-zero and no-rows are **distinct** empty states, per the `LOAD_FAIL` three-state rule.
- Cards are `role="button"` + `tabindex="0"` with Enter/Space; the affordance is a chevron at `.35` opacity, not a colour — it sits beside eleven non-drillable siblings.

### Only three cards, deliberately
The other nine (متوسط الفاتورة, الربح الصافي, …) are **derived from formulas, not backed by rows** — a list behind them would be meaningless. `REP_DRILL_KPIS` is the gate; adding a card there without a `REP_DRILL_META` entry renders a clickable card that opens nothing.

### Verification
Not spot-checked — the shipped `_rd*Rows` functions were extracted from `index.html` and run against real backup data across **18 periods (54 comparisons), all matching** the backend's own transcribed rules, plus 25 jsdom assertions covering render, search, sort, paging, row-click and state release. This is how the June discrepancy above was found.

---

## Carrier Registry — `CARRIERS` (Aug 28, 2026)

The shipping company was a **free-text name** (`tx.shipCo`) copied out of `settings.shipCos[].name`, and the three paths that create a sale disagreed completely:

| Path | Carrier | Tariff |
|---|---|---|
| سجل المعاملات (manual) | **required**, a name | read from settings, written as a bare number |
| `ShopifyService.approveOrder` | **never written at all** | `shipping_lines[0].price` — what the *customer* paid |
| `BostaService.createOrder` | **never read or written** | — |

So an order labelled «Mylerz» could be shipped through Bosta and nothing anywhere disagreed; and every confirmed Shopify sale carried no company, while the manual form refused to save without one.

### The reports were already written and starved of data
`order-audit.service.ts` **already** grouped shipping cost per company and reported the highest-shipping order. That code worked; its input was empty. Shopify is most of the volume, so the per-company breakdown was almost entirely one «غير محدد» row. ⚠ **Fixing the data fixed the panel — no new report was written.**

### `backend/src/shared/carriers.constants.ts` is the single source of truth
⚠ **`code` is the stored value** (`tx.carrierCode`) — it lands in Mongo, the shipping breakdown and the archive export. **Never rename one**; add a new code and leave the old one so historical rows keep resolving. `ar`/`en` are display-only. Same split as `CANCEL_REASONS`, `PRODUCT_COLORS.name` and `JOB_TITLE_GROUPS`.

⚠ **`index.html` carries a hand-kept mirror** (`CARRIERS` + helpers, just above `RET_VAULT_SEGMENTS`). The backend validates every submitted code against **its own** copy.

**`integration: 'bosta' | 'none'` is what makes the system aware of a *connected* carrier.** It decides whether the «إرسال إلى Bosta» action exists — **not** whether the carrier may be selected. A carrier with `'none'` is fully usable for recording and reporting; it is simply handed over manually. Adding a second integrated carrier means adding its code plus its own send path; **no existing branch changes.** This is what makes the system multi-carrier rather than Bosta-with-extras.

### `resolveCarrierForWrite` is the only place a carrier is resolved
In `TransactionsService`, called by both `create()` and `update()`. Its rules:
- **Only sales carry a carrier.** A purchase has no outbound shipment, and one would put supplier invoices into the shipping report.
- **An unknown *code* is rejected, an unknown *name* is not.** A rejected save leaves the operator on screen to fix it; dropping it files the shipment under «غير محدد» with nobody aware. But a legacy free-text name is data we cannot reject — it keeps `carrierCode: ''` and is bucketed as unspecified.
- **`shipCo` is DERIVED and still written.** Every consumer that renders it verbatim (invoice view, pickup prep group, archive export) keeps working untouched, so **no backfill is required**.

⚠ **`update()` re-freezes the tariff**, falling back to the stored values for fields absent from the DTO — an unrelated edit (e.g. the client name) must leave the shipping record exactly as it was.

### `shipTariff` — why the price is frozen on the transaction
`shipCost` alone is a bare number with no explanation: editing a carrier's price in Settings left old invoices at the old figure and new ones at the new one, with **nothing recording that a rate change had happened**. Two invoices, same carrier, same zone, different cost, and no answer to "why".

`source` is the load-bearing field: `'settings'` (the configured tariff) · `'manual'` (an operator override — **visible in reports instead of hidden**) · `'shopify'` (what the *customer* was charged, which is a different quantity from what the carrier costs us).

⚠ `@Prop({ type: Object })` is mandatory — an object `@Prop` without it throws `CannotDetermineTypeError` at module load and takes the whole API down.

### The picker is shown before sending, with a default pre-selected
`settings.defaultCarrierCode` pre-selects, so the ordinary single-carrier case stays **one click** while a second carrier is one click away. The picker is **always rendered** — the default decides only what starts selected, never that the question is skipped.

- It shows **each carrier's tariff for this order's zone**, so the operator sees the cost *before* confirming. Same "state the impact before the click" rule as the cancellation dialogs.
- ⚠ `cityToShipZoneFront()` mirrors the backend's `cityToShipZone` — **keep the two in agreement**, or the operator is quoted one figure and the invoice records another.
- ⚠ `.cpk-opt input` is `position:absolute;opacity:0`, not a bare radio — see [[global_input_width_breaks_radios]].
- **Bulk send takes one carrier for the whole batch, and the dialog says so.** Read **before** the button is disabled, so a rejected pick leaves the dialog open. Same rules as bulk cancel.
- A settings row whose name matches no registry entry is **not offered** in the pickers (the backend would reject it) and is marked «غير معروفة» in the settings table instead of silently failing at save.

### Where the shipping price comes from — two sources, never mixed
The confirm dialog showed **«Shipping EGP 120»** in the summary (from Shopify) while the carrier tiles below offered **145 / 135** (from the Settings tariff) — none of which would ever be written. Two numbers on one screen and nothing saying which wins.

| Entry path | The price is | Behaviour |
|---|---|---|
| **Manual** (سجل المعاملات) | the carrier's tariff in Settings for the selected zone | **per-carrier** — changes as you pick, because that figure *is* what gets charged |
| **Shopify** | `shipping_lines[0].price` — what the customer already paid at checkout | **fixed** — identical for every carrier; `approveOrder` writes `order.shipCost` through untouched |

`_carrierPickerHtml(idp, code, zone, priceOpts)` takes `fixedPrice` (Shopify: one true figure on every tile) or `hidePrice` (bulk: each order keeps its own amount, so any single figure would be wrong for most rows), plus a `priceNote` naming the source. **Never render per-carrier settings tariffs on a Shopify order** — no tariff replaces what the customer already paid.

⚠ **`priceOrigin` on `resolveCarrierForWrite` exists for the edit path.** A Shopify amount is not drawn from any tariff, so comparing it against one is meaningless — without the override, editing an unrelated field (the client's name) re-ran the check, found 120 ≠ 110, and relabelled `shipTariff.source` as `'manual'`: **fabricating an operator override that never happened** and corrupting the one signal reports use to spot genuine off-tariff pricing. Scoped to `tx.source === 'shopify'`, so a manual sale still reports a real override. 4 cases in `transactions.service.spec.ts`.

### `shipRowPrice` — one resolver, and why `??` is load-bearing
`getShipCost` (new transaction) and `updateEditShipCost` (edit modal) each carried their own copy of:

```js
co.cairo || co.cairoPrice || settings.cairoPrice || 0
```

⚠ **`||` treats 0 as "missing"**, so a carrier deliberately priced at **0** — free shipping, or customer pickup — silently inherited the global default and **charged for a shipment that was free**. A configured 0 is a real tariff. Both now call `shipRowPrice(co, zone)`, which uses `??` at every step, so the two can no longer drift. Same falsy class as the `t()` empty-string trap.

### Deliberately additive
`carrierCode` defaults to `''` on every pre-existing row, and reports bucket those under `LEGACY_CARRIER_CODE` («غير محدد») rather than dropping them — **so shipping totals always equal what actually shipped**, and a shrinking «غير محدد» bucket is the adoption metric. `SettingsService.getSettings()` backfills `shipCos[].code` and `defaultCarrierCode` from the legacy names on read.

⚠ `ShopifyModule` now imports **`SettingsModule`** (not `forwardRef` — Settings does not depend on Shopify, so this adds no cycle). `nest build` does not prove this resolves; **only `node dist/main.js` does.** Verified: *Nest application successfully started*.

### Still open (measured, not fixed)
- **`shipCost` still conflates two quantities**: what the customer was charged (Shopify) and what the carrier costs us (manual). `shipTariff.source` now records *which* it is, so the split into `shipCharged` vs `shipCost` is the next step and is no longer blind.
- **`actualShipCost` is read but never written on the sales path.** `order-audit`'s `shipCostOf` prefers it, so that branch is always false and the report measures the estimated tariff while calling it actual.
- **`cityToShipZone` is still Cairo/Giza vs everything else**, while the city picker stores a precise `shippingBostaCity`. Finer zones are possible; changing the zone keys would invalidate every stored `shipZone`, so they must be added, never renamed.
- **Bosta still does not check `carrierCode`.** Gating the send on `integration === 'bosta'` (and stamping the carrier on success) is stage 5.

---

## Structured Cancellations — `CANCEL_REASONS` (Aug 28, 2026)

There are **two** ways an order dies, they had nothing in common, and neither could be counted:

| Path | Where | Reason field | Was |
|---|---|---|---|
| `shopify` | صفحة شوبيفاي, order still `pending` | `cancelReason` | free text, **optional**, usually empty |
| `transaction` | سجل المعاملات (direct admin, or request→approve) | `cancelReason` | free text, required, unconstrained |
| `transaction` (bulk) | شريط التحديد في الحركات → «إلغاء» | `cancelReason` | a bare `showPrompt` — no list at all |

Free text on both sides means «العميل غير مستجيب», «عميل مش راد» and «لا يرد» are **three rows** in any report that groups by reason — so the question "why do we lose orders?" had no answer at all. The reason is now a **code**; the Arabic label is derived at render.

### The stage is the expensive part, not the count
The two paths cost different amounts, so they are counted separately and never merged into one number:
- **`shopify`** — nothing moved. No stock deducted, no vault entry, no invoice. The cost is the lost sale.
- **`transaction`** — `performCancellation` had to *reverse* real effects: refund the deposit out of (or back into) the vault, write reversing inventory movements, and unwind the supplier payable.

A rising `transaction` share means orders are being caught **too late**, which is the one operational reading this panel exists to give. `cancelStage` is stored on the transaction for exactly this.

### `backend/src/shared/cancellation.constants.ts` is the single source of truth
18 reasons in 5 groups. Each carries `stages: ['shopify'|'transaction']` — **a reason is not valid everywhere**: `test-order` is shopify-only (by the time it is a transaction it has moved cash, and calling that a test files a real loss as noise), while `delivery-failed` / `data-entry-error` / `supplier-cancelled` are transaction-only. The service validates the code *against the stage*, not just against the list.

⚠ **`code` is the stored value** — it lands in Mongo, the reports breakdown and the archive export. **Never rename one**; add a new code and leave the old one in the list so historical rows keep resolving to a label. `ar`/`en` are display-only. Same split as `PRODUCT_COLORS.name` / `JOB_TITLE_GROUPS`.

⚠ **`index.html` carries a hand-kept mirror of the list** (`CANCEL_REASONS` / `CANCEL_REASON_GROUPS`, just under `RET_VAULT_SEGMENTS`). The backend validates every submitted code against **its own** copy, so a code added on one side only is either un-choosable or rejected at save with «سبب الإلغاء غير معروف». Same convention as the global-search scorers and `getRetRefundCeiling`.

### Additive, not a migration — this is what makes it deployable
`cancelReason` (the free-text field) is **still written**, now DERIVED via `cancelReasonSummary(code, note)` → `«الصنف غير متوفر — الفرع أغلق»`. Every existing consumer that renders it verbatim — the invoice view, the archive export, the vault note — keeps working untouched, and **no backfill is required**. The new `cancelReasonCode` / `cancelReasonNote` / `cancelStage` sit alongside it.

A caller that sends **only free text still works** and lands with an empty code; the report buckets those under `LEGACY_CANCEL_REASON_CODE` («غير محدد») rather than dropping them, **so the reason totals always equal the number of cancellations that actually happened**. A shrinking «غير محدد» bucket is also the adoption metric. Internal callers that pass only prose (the failed-delivery close-out, `performCancellation`'s COD path) were deliberately left alone for this reason.

### The reason must survive approval
`requestCancel` validates **at submission**, not at approval — a bad reason must be rejected while the requester is still on screen to fix it — and stores the code on `cancelRequest`. `approveCancel` then carries it through to `performCancellation`. **The approver decides *whether*, not *why*.** Dropping the code here would send every request→approve cancellation to «غير محدد» and turn the report into a measure of which path was used rather than of what went wrong.

### `other` requires a note
An «سبب آخر» with no detail is precisely the unusable row this system exists to stop, so it is the one code where the note is mandatory — enforced on **both** layers, and inline at the field rather than as a toast (the dialog is what the user is looking at).

### The dialogs now state the impact *before* the click
`cancelImpactHtml(tx)` mirrors `performCancellation`: it names the vault movement, the stock reversal and the removal from reports. Two rules it follows:
- **Only the `deposit` moves.** The unpaid remainder was never collected, so it must not be shown as if it were — the same lesson as the `payStatus`-vs-cash incident above.
- ⚠ **Every amount is wrapped in `<bdi>`.** `fmtJ` emits a Latin run inside Arabic prose; without isolation the sign attaches to the currency. Never "fix" that by reordering the string.

The Shopify dialog's message was «سيُستبعد من الإحصائيات», which understated it in one direction and overstated it in another; it now says plainly that nothing touched stock or the vault and the order can be restored.

`_shopifyActionModal` gained an opt-in **`reasonStage`** — it renders the structured picker and hands `onConfirm` a `{code, note}` object instead of a string. The legacy `showReason` free-text path is untouched, because that modal is shared with non-cancellation actions on the same page. Validation runs **before** the button is disabled and the modal removed, so a rejected pick leaves the dialog open with its error rather than vanishing having done nothing.

### Who may cancel a Shopify order — `shopify-cancel` / `shopify-cancel-request`
Cancelling a pending Shopify order was `@Roles('admin')` on both layers, so it could not be delegated at all: either someone held the admin account or nobody could cancel. Now two perms, and they are **different levels of authority, not two names for one**:

| Perm | What the click does |
|---|---|
| `shopify-cancel` | Cancels immediately. The order is gone. |
| `shopify-cancel-request` | Files a request. A manager decides in الموافقات. |

`canCancelShopifyOrder()` wins when a user somehow holds both — the stronger authority already contains the weaker, and routing such a user through approvals would send a manager a request they could have skipped. `shopifyCancelMenuLabel()` switches the menu text accordingly: **«إلغاء الأوردر» on a button that only files a request is the wording that makes staff believe an order is cancelled when it is still live.**

⚠ **A pending request does NOT cancel anything.** `cancelled` stays false and the order keeps its `pending` status, so it remains in everyone's list. Letting the request itself remove the order from view would hand the requester the exact effect of the permission they were not granted. A `.sp-status-badge` on the row says a request is pending, so nobody works an order that is awaiting a decision.

⚠ **`approve-cancel` / `reject-cancel` stay `@Roles('admin')` and are deliberately NOT derived from `shopify-cancel`.** The request→approve step exists to put a second person between a staff member and the cancellation; if approval used the same perm, a holder could approve their own request and the gate would be decorative. Same rule supplier-returns' approve/reject already follows.

- The **requester's reason is carried through approval unchanged** — the approver decides *whether*, not *why*. `cancelledBy` is set to the requester (they made the operational decision) while `cancelRequest.reviewedBy` records who authorised it. Dropping the code here would send every approved request to «غير محدد» in the cancellations report.
- The reason is **validated at submission**, not at approval, so a bad reason is rejected while the requester is still on screen. `resolveShopifyCancelReason` is shared by the direct and request paths so the two cannot drift into accepting different reasons for the same action.
- `restoreOrder` clears `cancelRequest`, or a restored order keeps an 'معتمد' request and الموافقات keeps listing a cancellation that no longer exists.
- Approvals integration: a new `shopify-cancel` kind in `buildApprRow`, its own filters, and the count folded into the existing «طلبات إلغاء» KPI and the sidebar badge. ⚠ The sort comparator special-cases which kinds carry `_status`/`_sortDate` — a kind omitted from `_hasOwnStatus` silently falls back to `a.status`/`a.createdAt`, which a Shopify order does not have for its request.
- ⚠ **The approvals page fetches `/shopify/orders` itself on entry.** `_shopifyOrders` is filled by the Shopify page, which a manager arriving straight at الموافقات may never have opened — without this the requests are simply invisible.
- Tests: `test/integration/shopify-cancel-approval.service.spec.ts` (13 cases). It `jest.mock`s `employee-scoring.service` and `require`s ShopifyService lazily — ts-jest type-checks every transitively imported file under stricter settings than the build tsconfig, so an unrelated typing issue there would fail this suite for reasons that have nothing to do with cancellations.

### Bulk cancel was the worst offender
The selection-bar «إلغاء» called the generic `showPrompt('أدخل سبب الإلغاء:')`, so **every bulk cancellation landed with an empty code** — and bulk is how large clean-ups happen, so that one call site could have swamped the entire «غير محدد» bucket on its own. It is now a real modal with the same picker.

- **One reason applies to the whole selection, and the dialog says so.** A single confirmation cannot honestly ask "why?" per row; if the reasons differ, they are separate actions. Leaving that unstated would let the operator assume each invoice kept its own reason.
- The impact panel is **aggregated and split by direction** — purchases return cash to the vault while sales pay it back out, so netting them into one figure would describe neither. Same rule as the single dialog: only the `deposit` moves.
- Transactions in the selection that cannot be cancelled are **counted and named as skipped**, not silently dropped.
- **Partial failure is reported** (`cxbDonePartial`). The loop cancels one at a time; a bare success toast would hide that some rows moved vault and stock while others did not.
- `lockDismiss: true` — a multi-row irreversible action with a required field is exactly what must not die to a stray backdrop click.

### Every cancel dialog names its subject — `cancelSubjectHtml`
All three dialogs used to open with a title and a paragraph and **never showed the order number**. On a page of 25 rows that is one misclick from cancelling the wrong order, and the confirmation could not catch it because it never said which order it meant.

`cancelSubjectHtml({ref, name, total})` is one component shared by all of them: the **reference leads at 1.15rem** — it is the identity, not the fourth label on the second line — with the customer/supplier and value as muted meta beneath. It replaced the transaction dialog's 2-line label/value block, which said the same things in the wrong order of importance.

⚠ **Bulk cancel deliberately does not use it.** It has no single subject and its title already states the count; a subject header there printed the same number three times on one screen. The `count` branch and its `cxsCount` key were removed rather than left unreachable — a key no caller can reach reads as a live feature.

`cancelActorHtml()` adds a small muted «بواسطة {name}» at the foot. `cancelledBy` was always recorded, so this is not new data — it makes the attribution visible **at the moment it is created** rather than only afterwards in the report.

The Shopify lead line was cut from a full sentence about statistics and restorability to «لا أثر على المخزون أو الخزنة — يمكن استرجاعه.» The full vault/stock effect is in the الأثر panel directly below, so the lead no longer has to carry it in prose.

### The picker is radio cards, not a `<select>`
The entire point is that the operator **sees** the standard list instead of typing whatever comes to mind, and a dropdown hides the options behind a click. ⚠ `.crp-opt input` is `position:absolute;opacity:0` rather than a bare radio — the global `input,select{width:100%}` rule crushes bare radios; see [[global_input_width_breaks_radios]].

### The report — tab «الإلغاءات», perm `reports-cancellations`
`buildCancellationsReport(from, to)` in `TransactionsService`, returned as `cancellations` on `GET /transactions/reports`. No new endpoint and no extra request — the panel is a pure function of the report already fetched.

⚠ **`getReports` filters `transactions` to `cancelled: {$ne:true}`, so the rows this panel needs are absent from that array by construction.** It runs its own query. Do not "optimise" it by reusing the caller's list — it would always return zero.

⚠ **Cancellations are dated by `cancelledAt`, not `date`.** A cancellation is an event in the period it *occurred* in; bucketing an August cancellation of a June order into June makes the current period look clean and silently rewrites a closed month. Rows with no `cancelledAt` fall back to `date` rather than being dropped.

- `ShopifyOrder` is registered **schema-only** in `TransactionsModule` (same pattern and same reason as `SupplierReturnOrder`): orders cancelled on the Shopify page never become a transaction, so they are invisible to every other query in the service. ⚠ **Adding it means adding it to `transactions.service.spec.ts`'s test module too** — otherwise all 91 tests fail to compile a module, exactly the `FollowUpsService` trap documented above.
- `refunded` is hard-coded `0` for shopify-stage rows rather than read from a field — nothing was ever taken, so nothing can be returned, and that is what keeps the "cost of cancelling late" comparison honest.
- Reasons are ranked **by count, not by value**: the question is what keeps going wrong, and one large cancelled invoice is not a bigger problem than ten small recurring ones.
- Rendered as a **table with a share meter**, not a pie — 18 ranked slices are unreadable, and the reader needs the exact count and the money beside each. The meter is single-hue for the same reason as the vault strip's: a share of one total is a ratio against a limit, not a categorical palette.
- Wrapped in try/catch — a reporting panel must never take the whole report down.

#### The «آخر الإلغاءات» table
Paginated (25/50/100), sortable on 6 columns, filterable by stage, and searchable — all **client-side**, over data the report already returned. It never refetches.

⚠ **The backend returns the full list, not a top-25 slice.** Paging and sorting a truncated payload would make page 2 and every sort silently wrong — they would reorder 25 arbitrary rows rather than the period's actual cancellations. `MAX_CANCEL_ROWS = 500` bounds the response, and when it bites `recentTruncated` makes the UI **say so** («تُعرض 500 من 640») instead of presenting a partial list as complete.

- **State (`_cxrPage`/`_cxrSortKey`/`_cxrSearch`/`_cxrStageFilter`) lives outside the renderer**, so paging and filters survive a re-render (tab switch, language flip).
- ⚠ **`_cxrRenderTable()` redraws only `<tbody>`, `<thead>` and the pager** — the card shell, filter tabs and search box are written once by `renderCancellationsReport()`. Re-rendering the whole card per keystroke would blur the search input mid-typing.
- ⚠ **Sorting runs on `.slice()`.** Sorting `_cxrRows` in place would permanently reorder the array the KPI and reason panels read from.
- **Search matches the reason's LABEL, not its code** — searching for text you can see must return something (same rule `renderUsers()` follows for job titles).
- **Filtered-to-zero ≠ no cancellations.** The empty state distinguishes them and offers `resetCxrFilters()`, per the `LOAD_FAIL` three-state rule.
- **The operator's note renders as a sub-line, not a tooltip** — it is the only part not derivable from the code, and hover-only text is unreachable on touch. The derived `summary` stays in `title`.
- Reuses the shared **`renderPagination()`**; sort headers follow the vault table's `.is-sorted`/`.is-asc` convention, with the label in its own `<span>` so the indicator survives a text update.

**Column alignment and dividers.** ⚠ **`.cxr-tbl thead th` must not set `text-align`.** It did, and at (0,1,1) it outranked the bare `.cxr-num` (0,1,0) — so القيمة and نقد مُرتجع were `start`-aligned in the header while their values were `end`-aligned in the body: the label did not stand over its own column. Alignment is now declared **once per column on `th` and `td` together** (`.cxr-tbl th.cxr-num, .cxr-tbl td.cxr-num`), which makes the two physically unable to disagree. Add a new aligned column the same way — never by styling the `th` alone.

- **`table-layout:fixed` with an explicit width per column** (`.cxr-c-*`). Without it the browser sizes columns from each page's content, so the column boundaries **shift on every page change** — the table looks unstable even though the data is right. Only السبب is `auto`; it is the one variable-length column and carries the note sub-line.
- ⚠ **The fixed widths must be budgeted against the card, not guessed.** A first pass used 462px of fixed columns + 128px of padding + 28% in percentage columns; inside a ~900px card that left السبب **58px**, and below ~840px it computed negative. Fixed columns are now 424px with 7px gutters, keeping السبب ≥87px at 820px and ~300px at 1100px. `min-width:720px` is a **floor** (below it, scrolling beats crushing), never the default — an earlier `min-width:900px` is what pushed the last column off-screen and made sideways scrolling the normal state.
- **Column order is duplicated in two places** — `_cxrRenderTable()`'s `<thead>` and its `<tbody>` row template. They are separate string literals with nothing tying them together, so **reordering one without the other silently shifts every column's data under the wrong header**. Change both together and re-count.
- Consequence: a long value **overflows instead of widening**, so العميل and بواسطة are `.cxr-ell` (ellipsis + full text in `title`).
- **Vertical dividers** via `th + th` / `td + td` — eight columns with none read as one block, worst of all the two adjacent money columns. A hairline, not a full grid: the goal is separating columns, not turning the table into a spreadsheet.
- The two money columns carry a **`.cxr-money` tint** running the full height, which ties each header to its values vertically and compensates for the deliberately light horizontal rules. Same idea as the vault log's hero amount column.
- `applyLang()` re-renders it (every label is in a JS template literal, and `cancelReasonLabel()` reads `currentLang`).

⚠ `reports-cancellations` had to be added to **all three** `hasAnySubPerm` arrays, not just `PERMS`. Those decide the legacy-full-access fallback, so a user granted *only* the new perm would otherwise read as "has no sub-perms" and be handed every tab.

### Not changed
Reasons are **not** editable from Settings. Making them user-editable would let two branches invent different taxonomies for the same event and re-open the drift this closed; if that is wanted it needs a real managed list with codes that outlive their labels.

---

## The Vault Followed `payStatus`, Not Cash — #900001 (Aug 27, 2026)

Purchase #900001 was created with **total 0**, then edited to 7,940. The edit **deducted 7,940 from the vault for a payment that never happened** — while the invoice itself still said `deposit: 0`, `remaining: 7940`, i.e. the whole amount was owed to the supplier. It was corrected by hand (`MAN-007`), so the balance is right; the defect was in the code.

### `payStatus` cannot answer "was this paid?"
`payStatus` is derived: `remaining = max(0, total − deposit)`, then `payStatus = remaining <= 0 ? 'مكتمل' : 'معلق'` — in **both** writers ([index.html](frontend/public/index.html) `saveTx`, and `update()`'s own recompute). So a **zero-total** invoice saves as `مكتمل` with `deposit: 0`: not because anyone paid, but because there is no amount at all. `update()` read that flag as "دُفع للمورد كاملاً" and posted `−totalDelta` to the vault.

**The invariant: the vault moves by cash actually settled (`deposit`), never by what is owed (`total`), and never by a status derived from their difference.**

`isCompleted` now requires `oldDeposit > 0 && oldTotal > 0 && previousRemaining <= 0`, and both branches post **`cashSettledDelta = newDeposit − oldDeposit`** instead of `totalDelta`/`depositDelta`. This also closed a second hole the old code had in the *fully-paid* branch: raising the total on a paid invoice posted the whole difference as cash even when `deposit` never moved — the difference is **new debt**, and it belongs in the supplier ledger (`adjustSupplierLedgerForPayableChange`, measured on `remaining`), which already handled it correctly. Sales had the mirror bug: a 0 → 5,000 edit *added* uncollected cash.

⚠ **`effOldDeposit`/`effNewDeposit` clamp the deposit to the invoice total on a fully-paid invoice** — a paid invoice cannot settle more than it is worth, so a total drop from 5,000 → 4,000 returns 1,000 to the vault rather than reading as an unchanged deposit. The delta is rounded to 2 decimals so float drift can't open a zero-value entry.

The purchase branch's existing recompute of `remaining`/`payStatus` is what makes the bad state **self-healing**: editing such an invoice now flips it to `معلق` with the correct `remaining`.

### Notes
- Vault note wording changed to name what moved — «زيادة سداد مشتريات» / «إضافة تحصيل مبيعات» with `المسدَّد/المحصَّل قبل ← بعد`, not `الإجمالي قبل ← بعد`, which described a figure that no longer drives the entry.
- 9 regression cases in `transactions.service.spec.ts` (`update() — vault follows cash actually settled, never payStatus`) lock in the incident itself, the ledger's 7,940, the `معلق` correction, partial settlement, both fully-paid directions, and the two sales mirrors.
- ⚠ **The spec file was silently uninjectable**: `FollowUpsService` had been added to the service constructor but never to the test module, so all 71 tests in it failed to compile a module. `createMockFollowUpsService` in `test/helpers/mocks.ts` fixes it — **add a mock there whenever a dependency joins `TransactionsService`.**
- **Not changed: zero-total invoices are still creatable.** Blocking them is a separate product decision (a draft/quotation state), and the vault is now correct either way.

---

## Shopify Sales Were Missing From سجل حركة المخزون (Aug 9, 2026)

Orders confirmed from the Shopify page appeared in سجل المعاملات and correctly reduced the stock **balance**, but wrote **no row** to سجل حركة المخزون. Reported against refs `2313` and `2274`.

### Stock balance is derived; the movement log is not
These are two different systems and they fail independently:
- **Balance** — derived on read by `getInventory()`: `opening + purchases + returns − sales + adjustments`. Any non-cancelled `مبيعات` transaction reduces it automatically, whoever wrote it.
- **The log** — a real collection (`InventoryMovement`) whose rows are only ever written by `InventoryMovementsService.record()`, called from **four** places, all inside `TransactionsService`: `create()`, `update()`, `performCancellation()`, restore.

`ShopifyService.approveOrder` creates its transaction with `this.txModel.create({...})` — **it never goes through `TransactionsService.create()`**, so none of those four ran. It hand-replicated every *other* side effect (vault entry, `tx:created`, `inventory:changed`), which is precisely why nothing looked wrong: the emitted `inventory:changed` refreshed the on-screen stock number, so the balance was right and only the audit trail was empty.

⚠ **Any code path that writes a transaction straight to `txModel` inherits this bug.** If you add one, either route it through `TransactionsService.create()` or replicate the movement-logging block — there is no third option, and the UI will not tell you which you chose.

### The snapshot must be taken before the write
`recordInventoryMovementForSale(tx, snapshotBefore, employee)` mirrors `create()`'s block. `snapshotBefore` **must** be the `getInventory()` result captured *before* `txModel.create`, or `qtyBefore` already contains this order's own deduction and every row is off by its own quantity.

Unmatched line items are **named in a warning** here rather than skipped silently as in `create()`: Shopify line items are copied verbatim, so a SKU that matches no product `code` is the likely failure mode and would otherwise be invisible. The whole method is try/catch — the sale and its vault entry are already committed, and a logging failure must not fail the order.

### Backfill: `qtyBefore`/`qtyAfter` are reconstructed, not recovered
`POST /shopify/backfill/inventory-movements` (admin) `{refs:[...], dryRun:false}`. The historical balance was never recorded anywhere, so it is rewound from the present:

```
qtyAfter  = current stock − (Σ qtyDelta of every movement logged after this sale)
qtyBefore = qtyAfter + qty sold
```

⚠ **Do not use `getInventory()` directly as `qtyBefore`** — current stock *already* includes these sales, so that double-counts. The rewind is exact only if no untracked movement happened after the sale, which is why every backfilled row carries a `notes` string saying it was reconstructed. **`sumDeltaAfter` must sum all movement types, including `تسوية مخزون`** — manual adjustments are a term in derived stock (`getManualAdjustmentQtyByProductCode`), so omitting them would skew the rewind.

`dryRun` defaults to **true** (`dryRun !== false`) — a bare `{refs:[…]}` previews and writes nothing. Idempotent: a ref that already has any movement row is skipped, never duplicated.

### Wiring
`ShopifyModule` now imports `InventoryMovementsModule` and `TransactionsModule`, both `forwardRef` — those two were already a cycle and Shopify joins it. `nest build` does not prove this resolves; only starting `dist/main.js` does (see the nullable-`@Prop` section below for why). Verified: *Nest application successfully started*.

**Still open:** cancelling a pre-fix Shopify sale writes a reversing `+qty` row via `performCancellation` with no original `-qty` to match it. Backfilling the ref first avoids this.

---

## A Nullable `@Prop` Without `type` Kills the Whole API (Aug 8, 2026)

`ReturnRequest.reversedAt` was added as `@Prop({ default: null }) reversedAt: string | null`. `nest build` passes — this is **not** a compile error. It throws at *module load*:

```
CannotDetermineTypeError: Cannot determine a type for the "ReturnRequest.reversedAt" field
```

A `T | null` union erases to no usable design-time metadata, so `@nestjs/mongoose` cannot infer the SchemaType and throws while the file is being `require`d — **before `NestFactory` ever binds a port**. Every route dies with it. The visible symptom was «خطأ في الطلب» on login, which reads as an auth bug and is not: `auth.controller.ts` and `app.module.ts` were byte-identical between the working and broken revisions.

**The rule: every nullable `@Prop` states its type.** All six pre-existing ones already did (`product.categoryId`, `product.collectionId`, `category.parentId`, `collection.categoryId`, `settings.startDate`, `settings.endDate`) — `reversedAt` was the only new field that broke the pattern. Object-valued nullables use `type: Object` (`transaction.writeOff`, `supplier-return.settlement`).

⚠ **`npm run build` does not catch this.** The only check that does is actually starting the compiled output — `node dist/main.js`. Do that once before pushing anything that touches a schema.

### The health check was asking the wrong question
`restart: unless-stopped` in [docker-compose.yml](docker-compose.yml) resurrects the container after every crash, so `docker inspect -f '{{.State.Status}}'` reports **`running`** while NestJS is dying in a loop. Deployment readiness uses **GET `/api/health` through nginx**, requires HTTP 200, and checks MongoDB with a read-only ping. Never probe `/api/auth/login` with dummy accounts (`__hc__`, `__healthcheck__`): those requests correctly create failed-login security events and notify administrators. Jenkins jobs with an inline Pipeline must replace that legacy login probe or switch to the repository's `Jenkinsfile`.

After the readiness and Shopify webhook checks succeed, `Notify live release` runs `backend/scripts/notify-release.cjs`. It verifies that the live frontend build matches the deployment, then records the **New Version Is Live** announcement with a stable `release:<build>` event ID. Retrying this stage does not create a duplicate announcement. Real failed logins continue to be audited; release events must never be relabelled as login failures.

---

## Trust & Data-Loss Hardening (Aug 8, 2026)

Three systems whose primitives already existed but were barely adopted: 66 `showConfirm` calls (excellent) against only 11 skeletons, 13 filter-aware empty states, and **178 empty `catch (_) {}` blocks**.

### `LOAD_FAIL` — "couldn't load" is not "there is nothing"
Every boot resource was fetched with `.catch(() => [])`, converting **failure into an empty array**. A backend outage therefore rendered a fully-drawn, entirely-empty app with no error surface anywhere, and the Movements page — which has no fetch and no skeleton of its own, it renders straight off the in-memory array — announced «لا توجد معاملات». Staff read that as *the transaction history was deleted*.

**The rule is three states, never two: loaded-and-empty ≠ filtered-to-zero ≠ failed-to-load.**

`fetchOr(key, promise, fallback)` still returns the empty array (so no `.length` guard downstream changes) but records the failure. Any renderer can then ask `loadFailed('transactions')` and draw `loadErrorState(key, onRetry)`. **The flag clears on a successful retry** — otherwise a page keeps showing an error after the data came back. Applied to Movements, Vault, Complaints and Follow-ups.

⚠ **The vault opens on the current month by default** (`resetVaultFilters`), so an empty vault log is almost always a *filter* result. `_vltEmptyHtml()` now offers `resetVaultFilters()` — which already existed in the code and was never surfaced — instead of claiming the ledger is empty. Complaints had the worst copy: «ستظهر شكاوى العملاء الجديدة هنا تلقائياً» was printed even under an active filter.

### Silent failures that lose real work
`POST /mentions` after an invoice comment and after a follow-up assignment both ended in `catch (_) {}`. The comment saved and appeared, so the user believed they had escalated something — **the tagged colleague was never notified**. `_warnMentionFailed(targets)` names who didn't get it. The wording is a *warning*, not an error: the underlying action genuinely succeeded.

`clearMentionNotifications` / `markAllMentionsRead` cleared local state regardless of the server result, so the badge silently resurrected on next load. Both now bail with a toast instead of faking success.

### `beforeunload` — there was none, anywhere
`txDirty` guarded `navigateTo` only, so F5 / tab-close / browser-back discarded even the protected transaction form. The guard is a **registry** (`registerUnsavedGuard(key, fn)`), so adding a form means registering a predicate — don't edit the listener.

⚠ **Deliberate reloads must call `allowUnload()` first** — the forced-update dialog, backup restore, selective import and selective delete all reload on purpose, and would otherwise hit the browser's "Leave site?" prompt during an operation the user just requested. All five sites are wired.

### `_pmWatchDirty` was never protection
Despite the name, it flipped the save button's label from «حفظ» to «تحديث» and then **removed its own listeners** — no flag, no guard. The app's longest form (~20 fields) was lost to a stray Cancel click or refresh. Now a real `_pmDirty` flag that stays readable for the modal's whole life, guarding Cancel/X (`_pmCancel`, which asks only when something would be lost) and page unload. It runs in **create mode too** — a fully typed new product was the most painful loss and had no watch at all. `_pmClearDirty()` is called from `closeModal()` rather than from each of `saveProduct`'s several exits.

⚠ **Both close buttons must point at `_pmCancel()`, not `closeModal()`.** The header `.modal-x` was still calling `closeModal()` directly after the guard was written — and since `closeModal()` calls `_pmClearDirty()`, the X wiped the flag and destroyed the form with no prompt, defeating the entire feature while «إلغاء» looked like it worked. `lockDismiss:true` already covers the backdrop and ESC paths, so those two need nothing. **Any new dismiss control on this modal goes through `_pmCancel()`.**

⚠ `showConfirm(question, opts)` returns a **Promise&lt;boolean&gt;** — it is not an options object with an `onConfirm` callback.

### Boot: 8 sequential round-trips → 1
`loadAllData` ran 8 requests in parallel and then **7 strictly sequentially**, each awaiting the last for no reason. All 15 are now one `Promise.all`. `isAdmin()` reads only `currentUser` (set at login), not the batch results, so the admin-only fetches join safely. ⚠ `settings.darkMode` and `handleLangPolicy({force:true})` must stay **after** the await — both read the settings loaded in it.

**Still open (measured, not fixed):** `/transactions` is fetched whole — 437 records / ~5MB in the current backup — and paginated client-side, while the backend already supports `page`/`limit` ([transactions.service.ts](backend/src/transactions/transactions.service.ts) `findAll`). This is a growth ceiling, not just latency.

### Removed: «نسخة كاملة» on the invoice page
The `openArchiveExport('invoiceView')` button was dropped from `renderInvoiceViewPage`'s header. Its `EXPORT_REGISTRY` entry and the `xpResInvoice` translation key were deleted with it — a registry entry no button can reach is dead code that reads as a live feature. Everything else in `EXPORT_REGISTRY` is unaffected; **re-adding the button means restoring the registry entry too**, since the engine is driven entirely by that map.

---

## Navigation Trail — `NAV_TRAIL` (Aug 8, 2026)

Every back button in the app carried a **hardcoded** destination: the invoice page always returned to «الحركات» even when opened from the vault, and the supplier profile always to «الموردون». Three links had no back button at all — Shopify order # → متابعة الطلبات, vault ref → invoice, supplier ledger → vault. The root cause: `_doNavigateTo` — the only place `currentPage` changes — recorded nothing, and there is **no `history.back()` anywhere in the file**.

### Why a private stack and not `history.back()`
Three reasons, all binding:
1. **The previous entry cannot be read** from `history`, so the button could not say «الرجوع للخزنة» — and the name is half the value. A back button that doesn't name its destination is a jump into the dark.
2. **A shared link or F5 leaves the browser history empty**, so `history.back()` would eject the user from the app entirely.
3. **`openShopifyOrderFollowup` navigates inside a `setTimeout` and never calls `pushState`** — the real path was never in the browser stack to begin with.

### The one architectural rule
**`_doNavigateTo` is the only place that records.** Do not call `_navTrailPush` from anywhere else. Stateful pages (invoice / supplier / category / collection) record automatically because every deep-link entry (`openOrderView`, `openSupplierProfile`, `openCategoryProfile`, `openCollectionProfile`) routes through `_doNavigateTo` — verified, all four. The push happens **before** `currentPage = page`, because the snapshot is of the page being *left*.

### `restore` is the whole idea — not just the page id
Returning from an invoice to «ملف مورّد» must reopen **that** supplier on **that** tab, not an empty supplier page. Recording the page name alone produces a button that lands somewhere *resembling* where you were — worse than nothing, because it looks correct. `_navSnapshot(page)` captures `currentSupplierId` + `_spActiveTab`, `currentCategoryId`, `currentCollectionId`, `_invoiceViewTxId`/`Ref`, and vault/Shopify page + filter. `restore()` runs **before** the navigation, because `onPageEnter` reads those globals while drawing.

The snapshot also carries a **real name**: the supplier's own name rather than the generic «مورّد», so the button reads «الرجوع لـمورّد النور». Returning `null` (e.g. `supplier-profile` with no `currentSupplierId`) skips recording — there is no page to go back to.

**To cover a new stateful page: add one `case` to `_navSnapshot`. Nothing else.**

### Two button flavors
- **`navBackBtnHtml({forPage})`** — for pages that already had a back button (invoice view). Falls back to `_NAV_FALLBACK`, which holds **exactly the old hardcoded destination**, so a shared link behaves precisely as before: no regression, and the button never disappears.
- **`<span data-nav-ctx-back="vault"></span>`** — for pages that are ordinary sidebar destinations (vault, follow-ups). A permanent back button there is meaningless, but arriving from elsewhere left no way back. The slot fills **only when a real trail exists** and stays empty on a normal visit. It deliberately does **not** fall back — «الرجوع للوحة التحكم» in the vault is an invention nobody asked for. **To cover a new page: add the `<span>` to its header, and no JS.**

### زر «للأعلى» — `#to-top` (Aug 8, 2026)
One global button in `<body>` (not per page), shown after scrolling past two viewports.

⚠ **The page scrolls on `window`, not on `#main`.** `#main` has no `overflow-y` and no fixed height — it is a plain block with `margin-top`. A pre-existing `main.scrollTo({top:0})` in the file is therefore a **no-op**; don't copy it. `scrollToTop()` uses `window.scrollTo`.

- **The threshold is relative** (`innerHeight * 2`, floor 600px), not a fixed pixel count: "have I actually travelled far from the top?" is a relative question. A short viewport reveals the button sooner, a tall one later. The 600px floor keeps it off pages that barely scroll.
- ⚠ **Measured inside `requestAnimationFrame`, never in the listener.** A scroll handler that reads `scrollY` directly forces layout on every frame — on a table with hundreds of rows that is a visible stutter. `{passive:true}` for the same reason.
- **`_ttTick()` is also called from `_doNavigateTo`** — switching pages fires no scroll event, so a button left visible would linger on a short page.
- Deliberately quiet: 42px circle, `opacity:.92`, no label, no brand colour. A coloured FAB competes with page content permanently in exchange for occasional utility.
- Positioned with **`inset-inline-end`** so it follows page direction automatically — never hardcode `left`/`right` here (same rule as the back-arrow component above). On mobile it clears the 104px reserved bottom strip.
- The label lives in `title`/`aria-label` and is owned by **`syncToTopLabel()`**, called from `applyLang()`. It carries no `data-i18n-title` on purpose — the icon-only button would otherwise be re-labelled by the sweep.

### Traps this had to handle
- **`popstate` pops, it does not push.** Without that line the browser's own back button grows the stack every press, and the in-app button starts pointing at where you just came from.
- **A←B←A does not grow the stack.** If the destination equals the top of the stack, that is an implicit back — pop instead of push. Depth is capped at 5.
- **`_navTrailSuspended` during `navBack`** — a return is not a departure and must not be recorded as one.
- ⚠ **The three static back buttons carried `data-i18n-title`**, so the `applyLang()` sweep would overwrite the dynamic label. `_navSyncBackBtn` **removes both i18n attributes** on first sync and becomes the sole owner of that text. It is called from `_doNavigateTo` (after `onPageEnter`, covering navigation, deep links and browser-back in one line) and from `applyLang()`.

---

## Reports Charts — Rebuilt as a Design System (`REP_VIZ`) (Aug 8, 2026)

The المبيعات والمشتريات tab drew four charts, each with its own hardcoded hexes (`#16a34a` / `#1565c0` / `#6d28d9` / `#dc2626`), 9px axis ticks and the default black tooltip with no currency. Rebuilt around **`REP_VIZ`** — one palette, one set of axis/tooltip builders, three canvas plugins — plus two form changes and one real data bug.

### `chart-low` («المنتجات الراكدة») was drawing data it could not contain
`lowItems` sorted **`productProfits`** ascending and took ten. `productProfits` is accumulated in `getReports` from **sold line items**, so a product with zero sales is absent from it *by construction* — the genuinely dead stock was structurally invisible, and what rendered was the ten worst *sold* items: in practice ten identical full-width bars on a 0→1 axis.

Replaced by **`stagnantStock`** (`TransactionsService.buildStagnantStock`), which starts from **inventory**, not sales:
- Stock comes from **`getInventory()`**, not a third derivation. That method and `getAvailableQtyByProductCode` are the only two places stock is computed (see the comment at `returnedItemQtyForStock`); a third would drift from both.
- **`allTx` is captured before the `from`/`to` filters rebind `transactions`.** «آخر بيع» is a lifetime fact — scoping it to the period reports every product as never-sold the moment the user picks «اليوم».
- Filters to `current > 0`: a discontinued item at zero stock ties up no cash and needs no decision.
- Sorted by **`frozenValue`** (stock × buyPrice), because the question the panel answers is "which pile of dead cash do I clear first", not "which sold fewest".
- Wrapped in try/catch — a reporting panel must not take the whole report down.
- The panel renders as a **table**, not a chart: `renderStagnantStockPanel` shows stock, age (`.rv-tag.is-cold` at ≥90 days or never) and value. Ten equal bars were never a chart.
- Locked in by 5 cases in `transactions.service.spec.ts` (`getReports — stagnant stock`).

### Two three-bar charts became one waterfall
`chart-salesvspurch` and `chart-profit` spent half the viewport on six numbers, shared a meaningless «المبلغ» legend, and the first plotted **الفرق** — a value derived from the other two bars — as their peer. `renderMoneyFlowChart` replaces both: المبيعات → −تكلفة البضاعة → =إجمالي الربح → −المصاريف → =صافي الربح.
- **`kind` is read off the direction of each span**, never hardcoded, so a period where the margins invert cannot paint a rising bar in the "money left" colour.
- **`repWaterfallLinks` takes an explicit `links` array.** A subtotal bar restarts at zero, so consecutive bars do not simply chain — inferring the connector height from the data is wrong for two of the four links.
- `borderRadius` is **per bar**: 4px on data ends only. A checkpoint bar is anchored to the baseline, so rounding its foot floats it off the axis; a floating drain bar rounds both ends.
- The **هامش الربح الإجمالي / هامش صافي الربح** ratios beneath it exist nowhere else in the page and are the reading of the chart.

### The palette is validated, not chosen
`REP_VIZ_PALETTE` holds **two selected sets** (light + dark) checked against the actual card surfaces (`#f8fafb` / `#161d18`) for lightness band, chroma floor, CVD separation, normal-vision separation and contrast. Worst adjacent CVD ΔE is 20.7 light / 22.0 dark against a target of 8. **The dark column is stepped for the dark surface — it is not the light hexes reused.** Change one and both must be re-validated.

⚠ **The palette lives in JS because it is painted onto a `<canvas>`, which cannot read CSS custom properties.** Anything rendered as DOM (`.rv-*` tables, tags, share bars) stays on the app tokens. This is also why **`toggleDarkMode()` re-renders the tab** — canvases do not inherit a theme class.

### Canvas has the same bidi trap as the DOM
`repValueLabels` sets **`ctx.direction = 'ltr'`** before drawing. The canvas inherits the page's RTL direction, and a leading `−` is bidi-neutral, so `'− 236,412'` painted as `236,412 −` — the same class of bug the write-off dialog fixed with `<bdi>`, one layer down. **Don't "fix" this by reordering the string.**

### Other rules this layer follows
- **A label that would overflow is dropped, not clipped** (and neighbouring vertical labels drop on collision) — the value stays reachable in the tooltip and the table view.
- **Every canvas chart has a table twin** via `rvToggleTable(key, btn)`, which also `resize()`s the chart on the way back: a canvas that was `display:none` has no measurable box.
- **`.rv-toggle[hidden]` etc. must be listed in the `[hidden]{display:none}` rule** — `[hidden]` is only a UA `display:none` and loses to `display:inline-flex`. This is the same specificity trap as [[global_input_width_breaks_radios]].
- **Single series → no legend** (the card title names it); two series → legend always.
- Truncation is **stated in the UI** («تُعرض أعلى 6 صنف من 23») rather than silent.
- Product names **wrap to two lines** (`rvWrapLabel`); the old `substring(0,12)+'...'` destroyed them outright.

### Not done
The reports page is **not localized** — new strings here are raw Arabic, matching the rest of the tab. If Reports is localized later, this section and the `stgs*`-style key convention are the model.

---

## Vault Page Chrome — Compacted (Aug 8, 2026)

Everything above the log took **~660px**: a 5-card KPI grid (136px for five numbers), an always-open manual-settlement form (214px), and a filter card (199px). On a 1080p screen the log started below the fold. Now **~160px**.

### Five equal cards had no hierarchy and hid the ratios
`.seg-card` rendered all five at `font-size:1.4rem`, so «إجمالي الرصيد» looked exactly as important as فودافون كاش (11,673). And the four segments are **parts of one whole** with nothing in the design saying so. `.vb-strip` is one row: the total is the lead figure, and each segment carries a 3px **meter of its share of the total** (`--primary-pale` track, `--accent` fill).

⚠ **The meter is deliberately single-hue, not a colored stacked bar.** The four-hue categorical version was built and **failed the validator**: blue↔violet, adjacent, scored CVD ΔE 4.5 and normal-vision 15.0 — indistinguishable. Reordering fixed it but would have forced the segment order to change in every dropdown in the app. A share-of-total is *one ratio against a limit*, which is a meter — no categorical palette needed. Don't "improve" this into a stacked bar without re-running `validate_palette.js`.

The tile values use **proportional figures, not `tabular-nums`** — they sit in a row, not a column, and tabular digits make a large standalone number look loose.

### `renderVaultSegs` built its labels as hardcoded Arabic
That is why «كاش / تحويل بنكي / إجمالي الرصيد» stayed Arabic on the English UI while the rest of the page translated. Labels are now `t()` keys (`paymentMethodCash`, …). The same sweep covered the tabs, the toolbar buttons, the lock screen, and the whole settlement form — all previously untagged. `applyLang()` now also re-runs `renderVaultSegs()` and `_vltSyncPeriodLabel()`.

### Manual settlement moved to the toolbar
A rare action held 214px of the page's best space permanently. It is now a `#vault-settle-btn` in `.vault-actions` opening a one-line panel. **Every field id is unchanged** — `addVaultEntry` and `_validateVaultAmountInput` read the same DOM; this was a layout move, not a logic change. The admin gate moved from the panel to the button (the panel is `[hidden]` by default, so gating it with `style.display` no longer means anything).

«الطريقة» has exactly two values, so it is a segmented toggle; **`<select id="vault-method">` survives, `hidden`, as `addVaultEntry`'s single source of truth**, written by `_vltSetMethod`. `.vb-settle select[hidden]{display:none!important}` is required for the same reason as the user modal's role select — see [[global_input_width_breaks_radios]].

### `--fw-num` is what number weight means here
`.amt-num` sets `font-weight:var(--fw-num)` (**500**), so every `fmtJ` figure in the app renders at 500 regardless of the weight on its container — the vault strip's `.vb-t-val{font-weight:700}` never reaches the digits. The log's amount column had `font-weight:700` written directly on `.amt-num`, which is why it read heavier than the KPI figures. It now uses `var(--fw-num)` too; the column's emphasis comes from its tinted band, its two borders, its larger size and its red/green — not from extra weight. **Don't hardcode a weight on `.amt-num` anywhere.**

### «المبلغ مطلوب» was an alarm, not a correction
`_validateVaultAmountInput` runs on `oninput`, so clearing the field mid-edit painted it red and shouted "required" before the user had made any mistake. It now takes **`strict`** — only `addVaultEntry` passes it, so "required" appears on a save attempt. Format and value errors stay immediate because those *are* errors. **The return value is unchanged in both modes** (empty is still invalid), so no caller's control flow moved. The three messages went through `t()`; they were hardcoded Arabic.

The toolbar button's `$` icon was replaced — the currency here is EGP, and a dollar sign described a foreign currency instead of the action. Its open state is a light `.is-on` tint rather than `btn-primary`: a full green fill made it shout beside four outline siblings for what is not the toolbar's primary action.

### Field widths are explicit because the global rule fights them
`input,select{width:100%}` (~line 428) is why `0.00` sat in a 430px box. Every control in `.vb-settle`/`.vb-filters` sets `width:auto` plus an explicit width sized to its content (amount 118px, segment 150px, description/note flex).

### The filter row, and why the date control owns the Search button
Search / status / segment / type are **client-side** (`renderVaultTable`); only the date range hits the server (`loadVaultLog`). So the five preset buttons, both date inputs and «بحث» — a whole row — collapse into one period dropdown, and «بحث» becomes its Apply. The card's title and subtitle were deleted: 34px that repeated what the fields already said.

⚠ `.vault-quick-btns` / `.vault-quick-btn` and the `.vault-filter-card` class are **kept**: `_clearVaultQuickBtns`, `resetVaultFilters` and `unlockVault`'s non-admin gate all select on them. `_vltSyncPeriodLabel` mirrors the active preset onto the button, and **removes `data-i18n` when a custom range is showing** so the `applyLang` sweep can't overwrite the dates with a stale key.

`cashPulseAll`'s anchor moved from `#vault-segs .seg-card:last-child` to `.vb-tile.is-total` (old selector kept as a fallback).

---

## Vault Log Table — Rebuilt Around the Amount (Aug 8, 2026)

`#vault-table` had **11 columns and no running balance**. Two of them (`METHOD`, `SEGMENT`) printed the same value on nearly every row, the description — the only column carrying meaning — was clipped at `max-width:200px`, and the header rendered half English / half Arabic. Now **9 columns**, with المبلغ as the hero.

### `SEGMENT` was a duplicate of `METHOD`, not a coincidence
`addSystemEntry` computes `const seg = resolveVaultSegmentFromPaymentMethod(method)` — the segment is a *function* of the method, so the column carried zero information for every system-generated entry. But `addEntry` (manual) takes `seg` and `method` as **independent inputs** (`method: dto.method || 'يدوي'`), so they *can* differ. The merged «الخزنة» column therefore shows the **segment** and adds the method as a sub-line **only when the two differ** — lossless, and collapsed to one line in the normal case. **Don't re-add a second column for this.**

### The date column was hiding backdated entries
It stacked `v.date` (business date) over `v.createdAt` (posting date) with no labels, so an entry made 12 days after the fact looked identical to a same-day one. Now: business date on top, and either the posting *time* or a **«قُيّد بعد N يوم»** badge when they differ.

⚠ **`_vltDayGap` reads UTC parts, not local ones.** The backend generates `date` via `new Date().toISOString().split('T')[0]` — a **UTC** date — so comparing it against a locally-read `createdAt` put a false "1 day late" badge on every entry posted after UTC midnight. A plain `YYYY-MM-DD` string is parsed from its digits (`new Date('2026-08-07')` is UTC midnight, which shifts a day in any negative-offset zone).

### `الرصيد بعد` is admin-only, and it is the *total*
`balance` is written as `settings.vaultBalance` — the **total across all four segments**, not the segment's own balance (`balCash`/`balVodafone`/… hold those). The header tooltip says so. `openVaultTransactionDetail` already gated this figure behind `isAdmin()`, so the column would have been a way around that: `renderVaultTable` toggles **`#vault-table.no-bal`**, which hides `.vlt-bal-col` in CSS. Hiding via CSS rather than omitting the `<td>` keeps the column count fixed at 9.

### The hero column
`.vlt-hero` on the amount `<th>` and `<td>`: hairline borders both sides, a neutral tint, larger tabular numerals, and **`.amt-cur{display:none}`** — `fmtJ` emits `EGP` on every row, so 683 repetitions were replaced by one `المبلغ (EGP)` in the header. This also fixed `−EGP 33`, where the sign attached to the currency instead of the number. The totals bar keeps its `EGP` but puts the sign **inside** `.amt-num`.

### Other rules
- **The first cell must stay the plain-text txNo** — `_applyPendingVaultTx` (the arrival point from the supplier-ledger link) matches `tr.cells[0].textContent`.
- **A sortable `<th>`'s label goes in its own `<span data-i18n>`**, never on the `<th>` — `applyLang` sets `textContent` and would delete the `.vlt-sort-ind` arrow.
- `vaultSortKey` starts as `''` = **server order**, so nothing about the initial render changed; sorting begins only on a click. The comparator runs on `data.slice()` — without it, an unfiltered sort would permanently reorder `vaultLog` itself.
- The totals bar sums **`data`** (the whole filtered result), not `pageData` — an in/out total over 30 of 683 rows is worse than none.
- «مكتملة» is ~99% of rows, so it renders as a `.vlt-ok` dot with a tooltip; **only non-completed statuses get a full badge**.
- `accountingJustification` moved from a 160px column of truncated text (auto-generated narration mixed with free-typed junk) to a ⓘ tooltip in the البيان cell.
- **Filter `<option>` values stay Arabic** — `renderVaultTable` compares them to `v.source`/`v.status` directly. Only the labels carry `data-i18n`. Display goes through `_vltSrcLabel` / `_vltStatusLabel` / `_vltSegLabel`, following the "never translate a value that is also logic" rule.
- `applyLang()` now re-renders the vault page; every row string is built in a JS template literal.
- Two pre-existing bugs fixed alongside: the mobile card computed its sign from `v.amount` instead of `normalizeVaultSignedAmount`, so a **«رد مرتجع» showed green (+) on mobile and red (−) on desktop for the same entry**; and `openVaultTransactionDetail` extracted the amount by running `/>(.+?)<\/td>/` over `formatVaultAmountCellHtml`'s HTML — it now calls the new **`formatVaultAmountHtml(v)`**, which returns the span alone.

### Round 2 — journal entry, single-line rows, modal (same day)

**The garbled «الإثبات المحاسبي» was never a text problem.** The stored string is `الخزنة (Instapay) ترتفع 2750 ج — …`; it *rendered* as `… (Instapay) الخزنة`. Cause: on the English UI `applyLang` sets `document.dir = 'ltr'`, so every stored Arabic string is laid out in an LTR paragraph and its runs reorder. The same bug put the colon on the wrong side of every `المبلغ:` label. **Fix by isolation, never by editing the text** — `dir="auto"` on each container holding stored prose, `<bdi>`/`unicode-bidi:isolate` around Latin and numeric runs. Same rule as the write-off dialog above.

**`_vltJournal(v)` builds a double-entry journal from the data, not from the stored sentence.** The prose is written at creation time and cannot be improved retroactively; deriving the entry at render time makes it work on all 683 legacy rows with **no migration and no backend change** (`generateVaultTexts` is untouched). The stored text survives underneath as a historical note.

The key simplification: **the vault side is always decided by the sign of `normalizeVaultSignedAmount`** — cash in ⇒ vault is debited, cash out ⇒ vault is credited. The source type only picks the *counter-account*, so `VLT_COUNTER_ACCOUNT` is one flat map instead of nine debit/credit pairs. This is what makes «رد مرتجع» correct: it is stored **positive** but is a real cash outflow, and the normalizer already flips it, so the journal comes out `Dr مردودات مبيعات / Cr الخزنة` without a special case. Account names are `t()` keys and follow the UI language (ar: `ح/ ذمم مدينة — عملاء`, en: `Accounts receivable`); `vltAcctPrefix` is the `ح/ ` prefix, empty in English. An unmapped source returns `null` and falls back to the stored text.

**The ⓘ icon read as an error.** `ICONS.info` in this file is a circle + vertical line + dot — pixel-identical in shape to an alert. Replaced with `ICON('note')` (a document), muted to `opacity:.4` and lifted on row hover. It is now shown on **every** row (the journal is always derivable), not only when `accountingJustification` is non-empty.

**Rows are single-line.** البيان and التاريخ each stacked two `<div>`s, doubling row height. Both are now one flex line; only `.vlt-stmt-desc` flexes and ellipses, everything else is `flex-shrink:0` so the badge never gets clipped before the text. The backdating badge shortened to `+12d` / `+12 يوم` with the full sentence in its `title`.

**An empty ref cell is deliberate.** Manual entries have no reference by definition; a `—` on every one of them is noise.

### Round 3 — two falsy/aliasing traps (same day)

**`t()` cannot express "empty in English".** `vltAcctPrefix:{ar:'ح/ ',en:''}` looked correct but `t()` evaluates `entry[currentLang] || entry.ar` — `''` is falsy, so English fell through to Arabic and every English account name printed as `ح/ Vault — Instapay`. The prefix is now baked into the Arabic strings themselves. **Never define a translation key whose value is legitimately the empty string in one language**; a scan confirms no other key in the file does this.

**`entityLabel` is not a supplier name.** The backend writes it as `customer || supplier` (`vault.service.ts`), so `_vaultTxSupplierLinkHtml`'s `tx.supplier || tx.entityLabel` put the label «المورد / Supplier» in front of customer names. `customer` and `supplier` are separate schema fields: `_vaultTxPartyLabel(tx)` reads them in order and falls back to the neutral «الطرف / Party» only when the name came from `entityLabel` (whose type is genuinely unknown). The supplier-profile link is now built **only** when the name actually came from `tx.supplier` — a customer whose name coincides with a supplier's must not open that supplier's file.

**`المرجع` links to the invoice.** A vault entry stores `ref` as text, not a transaction id, and not every ref is a transaction ref (`012` is a supplier-ledger doc, `900001-SRET` a supplier return). `_vltRefHtml` resolves against the boot-time `transactions` global and renders a link **only on a match** — otherwise plain text, never a dead link. The `<a>` carries `event.stopPropagation()` so it doesn't also fire the row's detail modal.

**The journal renders as a real journal**: an `الحساب | مدين | دائن` header, the amount placed **under its column** (the other side shows a muted `—`), the credit account indented, and a `الإجمالي` proof row showing both columns equal. The earlier version put مدين/دائن as a 44px side label, which left a gap between the label and the account and never showed that the entry balances.

⚠ **In a metadata row, isolate the value with `<bdi>`; never set `direction:ltr` on the cell.** Flipping the cell's direction moves its *start edge* to the opposite side, so `#2340` shot to the far end of the row, away from its label. `<bdi>` (`unicode-bidi:isolate`) renders the Latin run correctly while alignment stays tied to the row's direction. This is the same isolation rule as the write-off dialog, applied to layout rather than text.

**Amount / Balance after now sit before Statement**, and the sign lives inside `.amt-num` in *all three* renderers (`formatVaultAmountHtml`, the modal hero, the totals bar) — `'−' + fmtJ(x)` produced `−EGP 12,000`, attaching the sign to the currency. The table's frame and hairline column dividers are on `#vault-log-table-wrap`, not `<table>`: a `border-radius` on the table itself does not clip its content during horizontal scroll. The backdating badge is grey, not amber — it is context, not an alert.

**The detail modal was rebuilt around why it gets opened** — amount (hero) → what it was → the journal → identity metadata → actions — replacing an eight-field `grid grid-2` in arbitrary order. `_vtxRow(label, value, ltr)` renders each metadata row as flex label/value, which is what removed `المبلغ:EGP 2,750`: the colon and the value were in the same text run. `#${tx.ref || '—'}` used to print a literal `#—`; the row is now omitted when there is no ref. `_vaultTxSupplierLinkHtml` returns **the value only** now — the caller supplies the label.

---

## User Modal — Rebuilt as a Three-Band Frame (Aug 8, 2026)

> ⚠ **Superseded Nov 13, 2026** — the permissions tab, role cards and `JOB_TEMPLATES` described
> below were removed. Access is granted by roles only; see «Access Is Granted by Roles Only».

`openUserModal` put account fields, an avatar URL row, a role `<select>` and all 51 permissions in one scrolling column. On an account with twelve modules expanded, both the title and the save button were off-screen — the two things the user came for. Rebuilt around `.um2-*`: **fixed head / tabbed scroll area / fixed foot**, with `.um2-scroll` as the only scroller.

### `.modal` had to stop being the scroller
`.modal` ships `padding:24px; max-height:90vh; overflow-y:auto`. A sticky head/foot inside a scrolling parent drifts, and the two scrollbars fight. The modal is therefore opened with **`'max-width:760px;padding:0;overflow:hidden;max-height:none'`** so `.um2` (`height:min(86vh,720px)`) becomes the frame. `.perm-sys-body` carries its own `max-height:min(60vh,520px)` for other contexts, so `.um2 .perm-sys-body` resets it to `none` — otherwise the permissions list gets a second, nested scrollbar.

### The role `<select>` icons never rendered
Each `<option>` embedded an SVG; browsers strip markup inside `<option>`, so all three icons were dead code. Replaced by `UM_ROLE_CARDS` → three `.um2-role` radio cards. **The `<select id="um-role">` still exists, `hidden`, as `saveUser`'s single source of truth** — `_umPickRole()` writes it and then calls `applyPermTemplate(role, false)`. `applyPermTemplate`'s `syncRoleSelect` branch now also lights the matching card, since the select it used to update is invisible.

`.um2 select[hidden]{display:none!important}` is deliberate: the global `input,select{width:100%}` rule (~line 428) makes a bare `[hidden]` fragile — the same class of trap as [[global_input_width_breaks_radios]], which is also why `.um2-role input` is `position:absolute;opacity:0` rather than a bare radio.

### `refreshPermModules` is the one update path
It already recomputed the master checkbox and per-module count; it now also toggles **`.some`** (partially granted → tinted head) alongside the existing `.full`, and updates the tab badge, footer count and coverage meter. All four lookups are null-guarded because `renderPermSystem` may render outside this modal. **Add any new permission counter here, not to a second listener.**

`.some`/`.full` tint the module head with `--primary-pale`. Twelve identical grey rows differing only by a `2/3` badge made "what can this user do" a reading task across twelve counters; colour answers it at a glance.

### Validation must reveal the field it names
The form is tabbed, so a toast saying «اسم المستخدم مطلوب» while the Permissions tab is open points at an input the user cannot see. `saveUser`'s five guards go through a local **`fail(msg, tab, focusSel)`** that switches tabs, focuses and scrolls the field, then toasts. **Any new validation here must use `fail`, not a bare `toast`.**

### Job templates — `JOB_TEMPLATES` (Aug 8, 2026)
`ROLE_TEMPLATES` answers *how much authority* (staff/viewer/admin); `JOB_TEMPLATES` answers *which job*. A محاسب and an أمين مخزن are both `staff` yet need disjoint permission sets, and picking those by hand out of 51 checkboxes is where mistakes get made. Nine presets: `operations` · `sales` · `support` · `warehouse` · `fulfillment` · `accountant` · `cashier` · `purchasing` · `marketing`.

The old `.perm-sys-templates` strip held viewer/staff/admin — which the role cards now own — so it was **replaced** by the job chips rather than extended. Each entry carries `role`, the tier it implies, so `applyJobTemplate` also moves the role card via the shared **`_umSetRole()`**; the two controls can never contradict each other. `applyPermTemplate` clears `.perm-tpl-btn.is-on` for the same reason — a tier preset is not a job preset.

**Rules for adding a preset:**
- Every string must exist in `PERMS` or it is silently dropped on save.
- Grant the READ tab any write action depends on — `suppliers-pay` without `suppliers-tab-invoices` is a button onto a page the user cannot open.
- **`suppliers-*` money actions and `users`/`settings` stay out of every preset below `admin`.** Cash movement is a deliberate per-account grant; see "Supplier Account Permissions".

### Job titles — Arabic labels, English values (Aug 8, 2026)
`JOB_TITLE_OPTIONS` was 19 flat English strings in an all-Arabic UI. Now `JOB_TITLE_GROUPS` — five `<optgroup>`s (الإدارة / المبيعات وخدمة العملاء / المخزن والتشغيل / المالية والمشتريات / التسويق والمحتوى).

⚠ **`value` stays English and is what Mongo stores.** It is already on every existing account, feeds the users table, and is what `isCustomJobTitle` matches against — translating it would orphan every saved `jobTitle`. `ar` is display-only, resolved by **`jobTitleLabel(v)`**, exactly the `PRODUCT_COLORS.name` / `PM_COLOR_AR` split. `JOB_TITLE_OPTIONS` is now derived (`flatMap`) so the old flat list keeps working.

Applied at all three display sites (users table cell, mobile card badge, header/profile-menu) — and **`renderUsers`' filter matches both the stored English and the Arabic label**, or searching for the text you can see would return nothing.

`_umOnJobTitleChange` keeps the custom free-text toggle and adds a suggestion strip (`#um-job-tpl-hint`). It **offers** the preset behind an «تطبيق» button and never applies it silently — the admin may have hand-tuned the checkboxes, and a job title is a label, not an authority decision. It stays hidden when the modal opens on an already-saved title; it is a prompt about a change you just made, not a standing nag. Note the three top titles map to `tpl:'admin'`, which lives in **`ROLE_TEMPLATES`, not `JOB_TEMPLATES`** — `_umOnJobTitleChange` resolves both, so don't assume `tpl` is always a `JOB_TEMPLATES` key.

### Other notes
- **`lockDismiss: true`** plus a `.modal-x` header button — same rule as the product modal: a long form must not die to a stray backdrop click. Both implicit paths (backdrop `_onModalOverlayClick`, global ESC) already honour the flag.
- Live avatar preview: `_umSyncAvatar()` on the URL and name inputs keeps **both** circles (header + form row) in step; `_umAvatarFallback()` swaps a broken `<img>` for initials. It uses `escHtml` (encodes `"`), not `esc`, because the URL lands in an attribute.
- `autoSetPerms()` is now unreferenced by this modal (its `<select onchange>` is gone) but is kept as a global.
- Every field id (`#um-username`, `#um-name`, `#um-password`, `#um-phone`, `#um-avatar`, `#um-jobtitle-*`, `#um-role`) and the `.perm-cb` markup are unchanged — **`saveUser` reads the same DOM it always did.** This was a layout rebuild, not a logic change.

---

## Customer Returns — Phase 0 Hardening (Aug 8, 2026)

The return pipeline had a validation service that never ran, an unbounded refund, and no way to undo a return in the reports. All three tiers of the audit were fixed; the exchange module is a separate phase.

### `ReturnsValidationService` was 213 lines of dead code
It was registered as a provider **and exported**, and injected **nowhere** — so every check it advertised with a `CRITICAL` comment was inert. `ReturnsService.create()` now calls it. Two of its methods were **deleted rather than wired**: `validateExchangeInventoryAvailability` always reported `available: 0`, and `generateApprovalAuditReport` returned hardcoded `true` flags. Both read as verification while verifying nothing — worse than absent.

**The load-bearing rule: ceilings come from the stored invoice, never from the payload.** `computeRefundCeiling` values each returned line at the original invoice's unit price (`total/qty`, not `price` — a line discounted at entry has the concession baked into `total`). Submitted prices are sanity-checked within 10% and otherwise ignored. Fabricated items were previously accepted **and added to stock**, so this was a stock-inflation primitive, not just a bad record.

### The refund was whatever was typed
Only `> 0` was checked. `assertRefundWithinCeiling` caps at `min(effectiveItemsValue, amountPaid − alreadyRefunded)`, with `REFUND_ROUNDING_TOLERANCE = 1` because line totals round independently of the invoice total. **An invoice-level discount is allocated proportionally** (the Shopify/Odoo rule) — refunding the undiscounted line total hands back money never collected, and the reports then subtract that inflated figure from net sales.

### Reversal: `reversedAt`, not `status`
Cancelling a `مرتجع` transaction gave the stock back (inventory is derived from non-cancelled transactions) and reversed the vault — but left the `ReturnRequest` at `معتمد`, so **both** report queries kept subtracting it from net sales forever. A reversed return **keeps status `معتمد`**; `reversedAt` is what excludes it, mirroring `SupplierReturnOrder.reversal`. The status check alone is not enough — this is the same trap documented for supplier returns.

`markReturnRequestReversed` lives in **`TransactionsService`**, writing through the `ReturnRequest` model it already injects. It cannot call `ReturnsService`: `ReturnsModule` imports `TransactionsModule`, so that direction is a module cycle. It matches on `returnTxId` first, then `returnTxRef` (written at creation, so it survives a failed second save), and **never throws** — a cancellation whose money already moved must not fail on a back-reference update.

### Approval order is deliberate — do not "simplify" it
`validate → flip status → create transaction → revert status on failure`.
- Old order (flip, then create, no compensation) left `معتمد` with no transaction: counted by reports, backed by nothing.
- **Creating the transaction first is worse**, not better: cash and stock would already have moved while the request still read `معلق`, so a retry refunds twice.
Everything is **re-validated at approval**, because the request may have sat pending while another return consumed the same units.

### Partial returns, and why the ref is sequenced
The old `create()` blocked *any* second return on an invoice, so a 5-item invoice was one-shot forever. Replaced by the cumulative per-item rule (`assertQtyWithinRemaining`) — which was already written in the dead file. Consequence: `{ref}-RET` would now collide, and `assertRetailRefForPersist` **skips uniqueness entirely for type `مرتجع`** (it early-returns for anything that isn't مبيعات/مشتريات), so nothing downstream would catch it. Refs are therefore `-RET`, `-RET-2`, `-RET-3`… from `sequence`, recomputed at approval so two requests created before either was approved cannot both take `-RET`.

### `condition: سليم | تالف` is logic, not a label
A تالف unit is refunded but **must not re-enter sellable stock**. Both derived-stock loops (`getAvailableQtyByProductCode`, `getInventory`) go through **`returnedItemQtyForStock`** — they are the only two places stock is computed, and if they disagree the oversell guard and the inventory screen report different on-hand figures for the same product. Empty/absent condition means سليم, so every pre-existing return keeps its behaviour.

Profit follows: `computeReturnedProfitLoss` (extracted from two byte-identical copies) charges a سليم return the **margin** and a تالف return the **whole price** — the cost is lost too, since the goods never came back. No expense record is created: cash left the vault and no stock returned, so the loss is already recognised by the vault + derived-inventory figures. That is why `ExpensesModule`/`ExpensesService` — injected and never used — were removed.

### `returns.constants.ts` is the single source of truth
Reasons, conditions, the vault label map and `normalizeVaultAccountLabel` lived in **three** files, and had already drifted: the DTO accepted six reasons while the service accepted three, so the three exchange reasons passed DTO validation and were then rejected generically. `RETURN_ONLY_REASONS` / `EXCHANGE_ONLY_REASONS` are separate on purpose — a refund justified by «رغبة العميل بصنف آخر» is a contradiction.

### Exchange is refused explicitly, not downgraded
`requestKind: 'exchange'` now throws. Silently coercing it to `'return'` would refund a customer who asked to swap an item. **The real blocker is `assertRetailRefForPersist`**: `create()` calls it unconditionally ([transactions.service.ts](backend/src/transactions/transactions.service.ts)) and a `مبيعات` ref must be digits-only, so a `-EXC` replacement sale **cannot be created at all**. That is why the frontend still renders `-EXC`/`isExchangeSalePendingCollect` for legacy rows while nothing can create one.

### Frontend
`GET /returns/returnable/:transactionId` reports sold/returned/remaining per line plus refundable cash. It is declared **before** `:id` — Nest matches in declaration order.

`getRetRefundCeiling()` mirrors `computeRefundCeiling` (⚠ **keep both in sync**, same convention as the global-search scorers). It exists so the operator sees the cap *before* submitting; the server re-derives and is the authority. Eligibility moved from "a return exists" to `isInvoiceFullyReturned(tx) || _retRefundableCash(tx) <= 0` — in **three** places: `isSaleEligibleForReturnShortcut`, `selectReturnInvoice`, and the invoice-card list (that third one was still blocking on the old rule after the first two were fixed). `_retActiveRequestsFor` must filter `reversedAt` exactly as the backend does.

`renderReturnItems` re-renders on every toggle, so it reads the typed refund back and keeps it when it still fits the new ceiling — otherwise changing a condition silently wiped the amount. Removed the orphan `#ret-exchange-summary` div (rendered, never filled).

`damagedValue` is **discount-adjusted, on the same basis as the refund** — it is the slice of the refund that bought back nothing sellable. Reporting it gross while capping the refund net made the two disagree (100 vs 90 at a 10% discount).

### Tests
- `test/integration/returns.service.spec.ts` (29 cases) — each rule in isolation, against the **real** services.
- `test/integration/returns-flow.service.spec.ts` — one invoice, **cumulative**: two partial returns then a reversal, over a stateful in-memory store. This is not redundant with the above: the `damagedValue` basis bug passed all 29 isolated cases, because none combined an invoice discount with a تالف unit. Keep a cumulative case when adding rules here.
- Reversal, damaged-stock and the report query shape are in `transactions.service.spec.ts`.

⚠ The pre-existing `test/unit/returns.spec.ts` / `returns-extended.spec.ts` (and `inventory-stock`, `dashboard-kpi`) define local helper functions and assert on **those** — they pass whether or not the service works. Don't trust them as coverage.

### Still open (deliberately not in Phase 0)
- **Customers are keyed by `tx.client` (name), not phone** ([index.html](frontend/public/index.html) `renderClients`) — same name merges, spelling variants split, and returns don't affect customer totals at all. Changing the key touches every customer figure and needs a merge/migration plan; it is Phase 4 with `CustomerLedger`.
- `actualShipCost` is **recorded and displayed, not charged** — deducting it from the refund is a policy decision.
- `vaultCollectAccount`, `exchangeItems`, `exchangeTotal`, `priceDifference` remain writer-less until the exchange module.

---

## Supplier Ledger ↔ Vault Cross-Link (Aug 7, 2026)

A statement row saying «خرجت 12,000 من خزنة كاش» with no verifiable trace is unusable for an audit. The two records are now linked in both directions.

### `vaultTxNo` is denormalised on purpose
The entry already carried `vaultEntryId`, but a Mongo id is unreadable on a printed statement and would cost one lookup per row. `VaultEntry.txNo` (e.g. `TXN-007`) is assigned once at creation and never changes, so copying it onto the ledger entry cannot go stale. Set in `postBalanceAdjustment` (from the vault doc it just created) and in `postReturnSettlement`.

**The refund row is the one that needed it most.** `refund-paid` is `amount: 0` — the return already offset the debt — so it renders with «—» in *both* the debit and credit columns: a line that says cash moved while showing no figure and no reference.

Its cash moves through a مرتجع مشتريات transaction created deep inside `TransactionsService`, so the caller never holds the vault doc. `postReturnSettlement` therefore takes **`refundTxRef`** and resolves the vault entry itself via `VaultService.findLatestByRef` — **SupplierLedgerService already injects VaultService, while SupplierReturnsService does not**, and adding VaultModule there would have risked an import cycle. The lookup is wrapped in try/catch: a missing back-reference must never fail a settlement whose money has already moved.

### Not in the المرجع column — deliberately
That column shows `refNo || sourceRef`, i.e. the **document** the row belongs to (invoice / return / the supplier's own receipt or cheque number, per `refNo`'s schema comment). The vault operation number is *our internal* identity. Merging the two loses one of them the moment a real supplier receipt is entered. The link lives in the description's sub-line instead, beside «من خزنة كاش» where the vault context already was.

### Navigation
`openVaultTx(txNo)` sets `_pendingVaultTx` and navigates; **`loadVaultLog()` applies it after the fetch**, because the click arrives before the vault page has any rows to filter. This also handles the locked vault for free — the request simply stays pending until the unlock triggers a load. `_applyPendingVaultTx` filters, flashes the row (`.vault-row-flash`) and scrolls to it; if the operation is outside the loaded date range it says so rather than landing the user on an empty table.

Reverse direction: the vault transaction detail modal links back to the supplier profile (`_vaultTxSupplierLinkHtml`). Vault entries store the supplier **name** (`supplier`/`entityLabel`), not an id, so the match is by name — an unmatched name renders as plain text rather than a dead link.

### Backfill
`POST /supplier-ledger/backfill/vault-tx-no` (admin, `{dryRun:false}` to commit) copies `txNo` onto rows written before the field existed. It touches no amount, balance or date; a row whose vault entry no longer exists is **reported**, never guessed at.

---

## Write-off Dialog — Redesigned (Aug 7, 2026)

`openWriteOffModal` (إقفال متبقي الفاتورة) posts an irreversible `invoice-write-off` ledger entry. It was styled like a notification: a **success-green** panel, the amount buried mid-sentence, and the one line that actually prevents a wrong click («لا يخرج أي مبلغ من الخزنة») rendered as the smallest, lowest-contrast text on screen. Rebuilt around the decision:

- **The remaining amount is the hero** (`.wo-hero-amt`), in the same red the invoices table uses for المتبقي so the two screens stay visually linked, with invoice total + paid beneath it and the supplier name above.
- **No green before the fact.** Green is for "done", not "about to". The panel is now neutral (`--bg-alt` + border); `--primary` survives only on the vault icon.
- **`<bdi>` around every amount.** `fmtJ` emits a Latin run (`EGP 1,392`) inside Arabic prose, and neutral characters (`.`, `:`) resolve to the edge of that run — which is why the old dialog rendered `1,392 EGP .` with a space before the period. The source string never had that space; **do not "fix" this class of bug by editing the text**, isolate the run.
- **Reason field**: four quick-pick chips (`_woPickReason`) plus free text, because the reason lands in the debt ledger and pure free text makes it un-groupable in reports. The `<input>` stays the single source of truth, so `confirmWriteOff` reads one value. Validation is now **inline at the field** (`#write-off-err`), not a toast, and the field autofocuses.
- **`lockDismiss: true`** — a required field plus a non-undoable ledger write is the worst possible thing to lose to a stray backdrop click.
- The confirm button carries the figure («إقفال 1,392 EGP»), the standard safeguard for irreversible amounts.

`.modal-head` / `.modal-x` are the generic header + close-button classes (renamed from `.pm-modal-x`); reuse them on any dialog that sets `lockDismiss`.

---

## Product Modal — Dismiss Lock & Duplicate (Aug 7, 2026)

### `openModal(html, style, {lockDismiss:true})`
`#modal-overlay` used to close on any backdrop click (`onclick="if(event.target===this)closeModal()"`), which silently discarded the longest form in the app. The overlay now calls **`_onModalOverlayClick(event)`**, which honours a `_modalDismissLocked` flag.

- **The lock is on the dismiss path, not on `closeModal()`.** Every X/Cancel button calls `closeModal()` directly and is deliberately unaffected — do not "fix" this by guarding inside `closeModal`, or the buttons stop working too.
- **`closeModal()` clears the flag.** Every modal in the app reuses this one overlay, so a lock left set would make the *next*, unrelated modal undismissable. `openModal` also re-sets it from `opts` on every open.
- A locked backdrop click **shakes the modal** (`.modal.is-locked-shake`) and toasts `modalLockedHint` once per open. Doing nothing at all reads as a frozen app; the shake is the feature, not decoration. `void box.offsetWidth` between class removal and re-add is what restarts the animation on repeated clicks.
- The product modal also gained a header **`.pm-modal-x`** — with backdrop dismissal gone, the only other exit was the Cancel button, which is below the fold on a long form.

**There are exactly two implicit close paths, and both must go through `_modalRejectDismiss()`:** the backdrop click, and the **global ESC handler** (~line 63007, the `keydown` listener whose last branch is `qs('#modal-overlay').classList.contains('active')`). Locking only the backdrop leaves the form one keystroke from being wiped. Any new implicit path must call `_modalRejectDismiss()` rather than reimplementing the shake.

`closeReferenceDetail()` and `closeProductCard()` used to hide the overlay with a bare `classList.remove('active')`, skipping `closeModal()` — that leaves the `.pm-sel` dropdown panel (which lives on `<body>`) orphaned and the dismiss lock set. Both now call `closeModal()`. **Never hide `#modal-overlay` directly.**

### التصنيف والمجموعة اختياريان (Aug 7, 2026)
`saveProduct` used to hard-block on `!categoryId` / `!collectionId`. Both are now optional, like Supplier — the `*` is gone from the labels, the empty option reads «— بدون —» (`optNone`) in both the template and `_pmPopulateCollections`, and the two guards plus their `errCategoryRequired`/`errCollectionRequired` keys were deleted. The backend already had both as `@IsOptional()`, and `syncCollectionLink` only runs when a collection is set, so an untagged product simply shows «—» in the taxonomy columns and never appears under a category profile. Clearing the category still resets and disables the collection select (`_pmOnCategoryChange` → `_pmPopulateCollections('','')`), so no orphan `collectionId` can be saved.

### `openProductModal(id, draft)` — duplicate mode
`duplicateProduct(id)` **opens a prefilled form; it never POSTs.** Writing directly would bypass the name/code uniqueness checks and the staff OTP-approval flow in `saveProduct`.

The function separates two previously-conflated things:
- **`p`** — the render source (existing product *or* the draft). Every field, `<option selected>`, color/feature pill and the collections dropdown populate through the normal template path.
- **`isEdit`** — `!!source` alone. It drives `isLocked`, the system-info + history panels, the title, the save-button label, `_pmWatchDirty`, and the id passed to `saveProduct`.

Prefilling by typing into the DOM *after* `openModal` (as `_ssPrefillProductModal` does) does not work well here: `_pmEnhanceSelects` replaces every `<select>` with a custom button whose label is built at open time, so a later `sel.value = …` leaves a stale visible label. Rendering from `p` avoids the whole class of problem.

A copy inherits specs but **not identity**: `code` is emptied (unique — the server generates it on save), `openingBalance` is 0 (stock is not duplicated), and `activityLog`/`editRequest`/`createdBy`/timestamps are stripped. `_pmCopyName()` appends "نسخة" and then " 2", " 3"… because product names are unique in Mongo. `draft._sourceName` only feeds the `.pm-dup-banner` — `saveProduct` builds its body from the DOM, so nothing from the draft object reaches the API.

---

## Product Palette & Features — `PRODUCT_COLORS` / `PRODUCT_FEATURES` (Aug 7, 2026)

The 9-color palette became **31 colors**, and a new **المميزات (`features`)** multi-select was added to the product modal.

### Waterproof is a feature, not a material
`PRODUCT_MATERIALS` is a list of *substances* — each has an icon (`PM_MATERIAL_ICONS`) and a care line (`PM_CARE`), and a product has exactly **one**. Putting `Waterproof` there would make a product either Cotton *or* Waterproof and would leave it with no care instructions. Features are a separate `string[]` that **co-exists** with `material` and accumulates without limit. **Don't add properties (waterproof, anti-slip, machine washable) to `PRODUCT_MATERIALS`.**

### One entry, four derived things
`PRODUCT_COLORS` entries are `{key, name, ar, abbr, hex, light?, group}`:
- **`name` is the stored value** — it goes into MongoDB, into the filter `Set`s, and into the generated product code. **Never translate it.** `ar` is display-only, resolved at render by `_pmColorLabel()` / `_pmFeatureLabel()`.
- `PM_COLOR_AR` and `PM_COLOR_ABBR` are now **`Object.fromEntries(PRODUCT_COLORS.map(…))`** — adding a color is one line, not three.
- **`key` exists because `name` can contain a space.** The old pill id was `pm-color-${name}`, which `querySelector` cannot look up once "Off White" exists. `_pmToggleColor(name, checked, el)` now takes the element from `onchange` and only falls back to the id.
- ⚠ **`COLOR_ABBR` in [products.service.ts](backend/src/products/products.service.ts) is a hand-kept mirror of `abbr`.** The server generates the real code, the client only previews it (`_pmSlugPreview`) — if a color is missing server-side, both fall back to `name.slice(0,3)` *differently* and the saved code won't match what the user saw. Abbreviations must stay unique.

Colors and features both render through `_pmColorPillsHtml(selected, mode)` / `_pmFeaturePillsHtml(selected, mode)` — `mode:'pm'` for the product modal (enforces the 3-color cap via `_pmToggleColor`), `mode:'ss'` for the manufacturing spec sheet (free selection, read from `.ss-color-chk` / `.ss-feat-chk`). Both group the pills by `PRODUCT_COLOR_GROUPS` / `PRODUCT_FEATURE_GROUPS`; 31 chips in one flex row is unreadable.

### Filtering: features are AND, colors are OR
In `_fxMatchSpecs`, selecting two colors matches a product carrying **either** (one product is sold in several colors), but selecting two features requires **both** — "waterproof *and* anti-slip" is a conjunction. `fxState.inv/prod` gained a `feature: new Set()` which must be added in **all five** places the state is constructed (init, `resetFxFilters` ×2, `fxResetAll` ×2), plus `_fxOnDrawerChange`, `fxRemoveChip`, `_fxBuildChips`.

### The store description prints features grouped, in its own language
`_pmBuildDescription` emits **three sections** — `المواصفات` (material/size/colors/pattern/code), `المميزات`, then `تعليمات العناية`. Features are **one line per group**, built by `_pmFeatureGroupLines(features, lang)`:

```
المميزات

أداء وحماية: مقاوم للماء - مقاوم للبقع
عناية: قابل للغسل بالغسالة
استخدام: مناسب للاستخدام الخارجي - آمن مع الحيوانات الأليفة
صحة واستدامة: صناعة يدوية - صديق للبيئة
```

- ⚠ **Group labels come from `PRODUCT_FEATURE_GROUPS[].ar/.en` keyed on the `lang` argument, never from `_pmGroupLabel()`** — that helper follows `currentLang` (the UI), while the description has its own language (`_pmDescLang`). An Arabic-UI user generating an English store description is the normal case, not the edge case. The same rule already governs colors (`PM_COLOR_AR`) and materials (`PM_MATERIAL_AR`).
- Order comes from `PRODUCT_FEATURE_GROUPS` / `PRODUCT_FEATURES`, **not from click order**, so two products with the same features produce byte-identical blocks.
- Values not in `PRODUCT_FEATURES` (a CSV import can carry anything) are collected under `أخرى` / `Other` rather than silently dropped.
- Each section header is printed **only when it has lines under it** — a product with features but no material/size used to emit a bare `المواصفات` heading with nothing beneath it.
- English group labels are Title Case to match the other description labels (`Available Colors`, `Product Code`); those same strings are the pill-picker captions.

### Where `features` had to be wired
Product modal + `saveProduct`, store-description generator (`_pmCollectSpecs` → `_pmBuildDescription`, `PM_DESC_L10N.features`), filter drawer, inventory item detail (`.inv-spec-feat` chips), print field-picker (`_pmPrintFieldRows`, `show` is per-product so the bulk picker unions them), Excel export/import (`المميزات` column), spec sheet + `_ssPrefillProductModal`, edit-history formatting, and backend: schema, **all four DTOs** (unknown props are stripped by the whitelist pipe, so a missing DTO field silently drops the data), both `TRACKED_LABELS` maps, `importProducts`' inline type, the restore defaults in `settings.service.ts`, and `searchProducts` (`w: 0.28`, so searching "waterproof" finds them).

---

## Global Search — Relevance Ranking (Aug 7, 2026)

The header search (`#global-search` → `GET /api/search`) went from **boolean matching + a hardcoded section order** to a scored relevance engine. Searching `mar` used to list COMPLAINTS first (matched mid-word inside a customer name) above products literally named `Marronella` / `Marina` / `Maroon`.

### What was actually wrong
1. **Section order was a constant array**, not a function of match quality — `renderSearchDropdown`'s `preferred = ['nav','complaint','product',…]`. Complaints were pinned second regardless of how weakly they matched. (Deleted; do not reintroduce a fixed priority list.)
2. **Every backend search was boolean.** `matchesTokens(blob, tokens)` joined all fields into one blob and asked "does it contain every token?" — a hit in `notes` counted exactly as much as an exact `code`.
3. **`searchProducts` / `searchOrdersByText` `break`-ed at 50 matches in DB order.** The best match could be record #51 and never appear at all. Both now collect every match, sort by score, then `topN()`.

### The engine (`backend/src/search/search.service.ts`)
`scoreFields(fields, ctx)` takes `{v, w, primary}` per field. Per token it takes the best `tokenFieldScore × weight` across fields, then averages over tokens. **Returns 0 unless every token matched something** — the same AND semantics `matchesTokens` had, so *recall is unchanged; only ordering changed.*

Match grades: field-exact 100 · word-exact 88 · field-prefix 78 · word-prefix 60 · after-`ال` prefix 54 · contains 34. `primary` fields (ref, code, complaintNo, phone) that equal the whole query get `+150`, which pins an exact ref/code to the very top. Multi-token queries get `+15×w` when the query appears as a contiguous phrase.

Small additive adjustments break ties without ever overturning a better textual match (the 78-vs-34 gap dwarfs them): type priors (`TYPE_PRIOR_TEXT` / `TYPE_PRIOR_NUMERIC`, max 9), `recencyBoost` for orders/complaints, `log1p(orders)` for customers, `-8` for inactive products.

**Fuzzy is a fallback, not a mode.** `search()` runs a strict pass; only if it returns *nothing* does it retry with `fuzzy:true` (bounded Damerau-Levenshtein ≤1, or ≤2 for tokens ≥7 chars). **Numeric and phone queries never fuzzy-match** — a ref one digit off is a different order, and opening it would be worse than "no results".

### Frontend mirror — keep the two in sync
`index.html` has `_gsTokenFieldScore` / `_gsScoreFields` with **identical constants**, because nav items (`buildNavSearchItems`) never touch the endpoint and still need comparable scores. **Changing a weight or grade on one side without the other desyncs the "الانتقال إلى" section against every other section.** Both files carry a `⚠` comment saying so.

### `_gsRankResults` must produce the display order
It groups by type, sorts items by score, orders groups by their best score, and returns a **flat array that `searchResults` is replaced with**. This is load-bearing: `handleSearchKeydown` indexes `searchResults` directly, so if array order ≠ visual order the arrow keys jump around. `renderSearchDropdown` therefore just walks the array and emits a `.search-category` header when `item.type` changes — it no longer groups anything itself.

The one exception to pure score ordering: the `nav` section is pinned first when its best score ≥ `_GS_NAV_PIN` (70 — i.e. a prefix match or better). Typing a page name should go to that page; a weak partial match shouldn't outrank real records.

### Arabic specifics
- **`ال` is not part of the word.** `tokenFieldScore` retries each word with the article stripped (grade 54), so `مخزن` matches `المخزن`.
- **`٠-٩` / `۰-۹` → `0-9`** via `toLatinDigits`, applied to both query and fields, so `٢٢٥٤` finds ref `2254`. Frontend uses `_gsNorm` (= `normalizeUiSearch` + digit conversion) rather than editing `normalizeUiSearch`, which many other search boxes share.

### Match highlighting
`_gsHighlight(text, tokens)` wraps matched spans in `<mark class="search-hl">`. It can't just `indexOf` on the raw string — normalization *deletes* characters (diacritics, tatweel) and substitutes others, so match offsets don't line up. `_gsNormMap` builds the normalized string alongside an index map back to the original. Tokens shorter than 2 chars are skipped so a short query doesn't highlight the whole line. Output is still `esc()`-ed per segment — never pass raw text through.

### Tests
`backend/test/unit/search-relevance.spec.ts` (14 cases) mocks the Mongoose chain and locks in the `mar` regression, exact-match pinning, Arabic-Indic digits, fuzzy fallback, and AND semantics.

---

## Movements → Order Detail Navigation & Full-Page Invoice View (Jul 31, 2026)

**Customer name is clickable again (Aug 3, 2026).** Both the transaction/order number (ref column, mobile card ref badge, grid card ref) and the customer name (`.mov-client-name`) open order details — across the desktop table (`renderMovementTxRow`), mobile card, and grid card renderers. All route through `openOrderView(id)`. On the desktop table, the client name cell is an `<a>` with its own `stopPropagation` click handler (the row itself has no click behavior — `handleMovRowClick` is a no-op, selection happens only via the checkbox).

### Route & deep-linking
`#movements/orders/view/{type}-{ref}` — e.g. `#movements/orders/view/sales-2254`, `purchase-2254`, `return-2254-RET`. The type prefix (`sales`/`purchase`/`return`, via `_ORDER_TYPE_SLUG`) makes the URL self-descriptive. Built by `_orderViewSlugFor(tx)`, parsed by `_parseOrderViewHash(rawHash)` (extracts the slug segment) + `_resolveOrderViewSlug(slug)` (strips the type prefix — matches by `indexOf('-')`, not `lastIndexOf`, so refs that themselves contain a dash like `2254-RET` still parse correctly). Old bare-ref links (`.../view/2254`, no recognized type prefix) still resolve, for backward compatibility with previously shared/bookmarked URLs.

**This sub-route is parsed in three places that must stay in sync** — all three set `window._invoiceViewRef` + `window._invoiceViewTxId = null` and route to `'invoice-view'` with `updateHash: false` (critical — passing `true`/default here overwrites the descriptive URL back to a bare `#invoice-view`, because `_doNavigateTo` normalizes the hash whenever it doesn't match the plain page id):
1. `showApp()` (~line 15783, inside the boot sequence) — handles hard refresh / first load. This was a real bug until Jul 31: the sub-route parsing existed in `popstate` but not here, so refreshing the page while on an order-detail URL landed on the Movements table instead.
2. `window.addEventListener('popstate', ...)` (~line 19312) — handles browser back/forward.
3. `openOrderView(id)` itself — the origin of a fresh navigation, pushes the hash via `history.pushState`.

The same three-place pattern also applies to `supplier-profile/{id}` — if adding a new deep-linkable sub-route, wire it into all three, not just `popstate`.

### `renderInvoiceViewPage()` (~line 34222)
The single full-featured invoice view, ported to full parity with (and now superseding, for Movements-table entry) the legacy `showInvoiceDetail()` modal — repeat-customer badge/history, pickup/Bosta status chips, manual-delivery notice, supplier attachments, discount badge with percentage/code, order timeline (مسار الطلب), payment timeline (سجل المدفوعات), comments (التعليقات), edit history (سجل التعديلات). The old `showInvoiceDetail()` modal still exists and is used by other flows (notifications, admin briefing, collections table, pickup cards, discount deep-links) — not removed, only detached from the Movements table's primary click paths.

**Layout**: Two-column dashboard (`.inv2-*` CSS classes), full-width (`#inv-view-content` is `max-width:1280px`, no longer the old 660px receipt-style cap). Breadcrumb + "الرجوع لـ{nav label}" both read the Movements nav label live via `_movementsNavLabel()` (looks up `NAV_ITEMS` — don't hardcode this string, it has been renamed before). All action buttons (icon-only نسخ الرابط/طباعة via `.inv2-btn-icon`; تعديل المعاملة; Update/Send Bosta; تحصيل/سداد; تأكيد/تراجع التسليم اليدوي) live in the top header row, not a bottom footer.

- **Main column** (`.inv2-col-main`): Customer Information (party card — no avatar circle, client name is font-weight 400) → Order lines (items table) → Order Summary → سجل النشاط ("Active Log", one tabbed card merging مسار الطلب/المدفوعات/التعليقات/التعديلات via `switchInvLogTab()`).
- **Side column** (`.inv2-col-side`): الحالة (Status) → حالة التسليم (Delivery Status, sales only) → بيانات الدفع (payment method + deposit amount with `payMethodIcon()`) → بيانات الشحن (shipping company + cost, sales only) → supplier attachments.

**Prices**: formatted as `1,000.00 EGP` (two decimals, English digits, currency suffix) via a local `fmt(v)` helper — every price/amount in this page goes through it. Don't reintroduce ad-hoc `.toLocaleString('en', {maximumFractionDigits:2})` without the EGP suffix/fixed 2-decimal minimum.

**Dark mode**: the whole page is theme-aware via `body.dark-mode` (this codebase's dark-mode mechanism — a class toggle, not `prefers-color-scheme` or `data-theme`; see `:root`/`body.dark-mode` CSS variable definitions near the top of `index.html`). Hardcoded hex colors were replaced with `var(--text)`/`var(--muted)`/`var(--border)`/`var(--bg-alt)` throughout. Semantic pastel status colors (deposit=green/collected=blue/owed=red rows, cancel-reason box, city badge) use new reusable classes with their own `body.dark-mode` overrides: `.inv2-status-row.is-success/.is-info/.is-danger`, `.inv2-badge-green`, `.inv2-text-green`, `.inv2-status-banner.paid/.cancelled/.pending`. When adding new colored UI to this page, follow this pattern (a class + explicit `body.dark-mode .class{}` override) rather than inline hex.

**Gotcha**: `toLocaleTimeString('ar-EG', ...)` / `toLocaleDateString('ar-EG', ...)` without the `-u-nu-latn` suffix renders Arabic-Indic digits (٠-٩), not Latin ones — a recurring trap in this codebase when copying date-format snippets. This page uses `'ar-EG-u-nu-latn'` everywhere (dates, Bosta sync timestamp).

**Refreshing after an action**: action functions that used to call `showInvoiceDetail(txId)` to redraw (comment add/edit/delete, `undoManualDelivery`, `syncBostaStatus`, `sendToBosta`) now call `refreshInvoiceView(txId)` — a dispatcher that redraws whichever view (this full page, via `currentPage === 'invoice-view'` + `window._invoiceViewTxId` match, or the legacy modal) is currently showing that transaction. New actions added to the invoice detail should call `refreshInvoiceView(id)`, not `showInvoiceDetail(id)` directly.

### Editing from the order page
`openEditMovement(id)` — the existing, fully-validated edit modal (stock checks, discount-code bundles, server-side edit lock, non-admin OTP-approval flow) — is reused as-is, unmodified. The "تعديل المعاملة" button is gated by the same lock rule as the Movements row (`_editLocked = isExchangeSalePendingCollect || cancelled || isStatusCancelled || isStatusCompleted`). The only change made anywhere in the edit flow: `_applyEditTxBody`'s success path and the non-admin OTP-request path in `saveEditMovement` now check `currentPage === 'invoice-view' && window._invoiceViewTxId === id` — if true, they call `renderInvoiceViewPage()` (refreshing this page with saved data) instead of only `renderMovements()`. This works because `openEditMovement` opens as an overlay on top of whatever page is active — it never navigates away — so "return to the same page after save" only required refreshing the right thing, not building a second edit UI. **Do not duplicate `openEditMovement`'s validation/locking/OTP logic elsewhere**; if a future page needs edit-from-here behavior, extend this same `currentPage`-aware refresh pattern rather than rebuilding the editor.

---

## Offline Archive Export — "نسخة كاملة" on Every Resource (Aug 6, 2026)

Every module now has a **تصدير نسخة كاملة** button producing one multi-sheet `.xlsx` — a browsable offline archive, not a flat table dump. 20 resources, one generic engine.

### Why a new engine rather than more `writeExcel` calls
The 26 pre-existing exporters each emit **one row per record**, so a transaction's items, payments, shipping, and audit trail were unreachable. A transaction has 7 levels of nested data; one row cannot hold them. The archive splits them across joined sheets (الملخص / الفواتير / الأصناف / المدفوعات / الشحن / المرتجعات / السجل), keyed on **المرجع**.

### The registry is the only thing you edit
`EXPORT_REGISTRY` (just below `writeCsv`) has one entry per resource: `title`, `titleKey`, `dated`, `all()`, optional `filtered()`/`selected()`, `dateOf(r)`, `build(rows, meta)`, optional `stats(rows)` / `fileTitle()` / `adminOnly`. **The button, modal, scope/period filtering, OTP gate and file writer are all generic** — adding a resource means adding a registry entry plus `archiveExportBtn('key')` (or an inline button calling `openArchiveExport('key')`). Do not write per-resource export functions.

`build()` returns `[{name, header, rows, numeric:Set<colIndex>}]`. `header` is an explicit Arabic array — **never `Object.keys()`**, or column order silently depends on which optional field the first record happened to have.

### UI follows the language; file content never does
Buttons/modal go through `t()` (ar/en). **The workbook is always Arabic** — headers, sheet names, values, and the الملخص sheet. It is an accounting archive, not a view.

`_xpLabel(key, fallbackAr)` exists because **`t()` returns the key itself when missing**, so the idiomatic `t(k) || fallback` is dead code. Seven registry titles (`invoice`, pickup, pending-sync, complaints, follow-ups, Shopify, approvals) had no `TRANSLATIONS` entry — the sidebar builds those labels from `NAV_ITEMS.label/labelEn`, not `t()`. They now have real `xpRes*` keys; use `_xpLabel` for any new title that might not be translated.

### What the free SheetJS build actually honours — verified, not assumed
The CDN build is **not** SheetJS Pro. Measured by writing files and reading back the sheet XML:
- ✅ `!cols`, `!merges`, `!autofilter`, cell `.z` number formats, and **`wb.Workbook.Views = [{RTL:true}]`** (produces `rightToLeft="1"`).
- ❌ **`ws['!views'] = [{RTL:true}]` is silently dropped** — per-sheet RTL does nothing. RTL must be set at the **workbook** level. Don't "fix" this by adding it back per sheet.
- ❌ `ws['!freeze']` / `!pane` — ignored entirely.
- ❌ **All `ws[addr].s` styling** (the fills/bold/borders in the older `writeExcel` at ~line 62300 and `writeExcelFormatted`) — inert. Those colours have never rendered.

Numbers are written as real numbers (`t:'n'`) with `#,##0.00`, so `SUM()` works in the exported file. Dates use `'ar-EG-u-nu-latn'` — the plain `'ar-EG'` locale emits Arabic-Indic digits (٠-٩), the recurring trap in this codebase.

### Security
- Reuses `requireExportOtp()` — non-admins still need manager approval. No new bypass.
- `users` export is `adminOnly` and **deliberately omits `password`, `plainPassword`, `totpSecret`**. Keep it that way.
- Non-admins get purchase-masked data from `GET /transactions` (`maskTransactionsForRole`). Rather than let a short archive look complete, the الملخص sheet **states this in the file** when the exporter is not an admin.
- `_xpRelease()` nulls `window._xpCtx` on every close/success path — the context holds full record arrays and `closeModal()` only hides the overlay.

### OTP gates must outrank modals — `z-index:1500`
A staff member exporting from the archive dialog saw **only the dimmer**: the OTP prompt opened *behind* the export modal, so the code could not be typed.

Cause: `#export-otp-modal` and the other eight OTP overlays are `.modal-overlay` (`z-index:1300`) declared **early** in the document (~lines 9700–10050), while the generic `#modal-overlay` that `openModal()` reuses is declared **last** (~line 14780). At equal z-index the later DOM node wins, so *any* gate opened from inside a modal lost.

All nine OTP overlays are now pinned to `z-index:1500` (above `.modal-overlay` 1300 and the in-modal `.inv-over-modal`/`#tx-picker-overlay` 1400). **This is not archive-export-specific** — it fixes every "approve from inside a modal" flow. If you add a new OTP/approval overlay, add its id to that rule.

Note the two overlays stay independent (`closeExportOtpModal` touches only `#export-otp-modal`; `closeModal` only `#modal-overlay`), and `_xpRun` reads every modal input **before** calling `requireExportOtp`, so the callback closes over captured values and never re-queries a dialog that may already be gone.

### Two pre-existing bugs fixed along the way
1. **`exportPickupExcel` was dead.** It called `exportToExcel(...)`, a function that **never existed anywhere in the file** — every Pick-Up Orders export threw `ReferenceError`. Now writes via `XLSX` directly, like its working sibling `exportPickupRun`.
2. **`exportClientsCsv` bypassed the OTP gate** that its Excel twin enforced, exporting identical data with no manager approval. Now gated.

---

## Forced Update on Deploy (Aug 6, 2026)

Every deploy now makes each open session show a blocking "يوجد تحديث جديد" dialog whose single button reloads the page. Nobody keeps working on stale JS against a changed API.

### The version comes from CI — it cannot be forgotten
`BUILD_NUMBER` (Jenkins, auto-incrementing) → `--build-arg` → written to `/version.json` **inside the image** by [frontend/Dockerfile](frontend/Dockerfile) at build time. It is **not a committed file**, so there is no manual bump step to skip; rebuilding necessarily changes it. Both Jenkins stages pass it ([Jenkinsfile](Jenkinsfile) build stage via `--build-arg`, deploy stage via the `BUILD_NUMBER=` env prefix consumed by `args:` in [docker-compose.yml](docker-compose.yml)). Local builds fall back to `dev`.

In dev, [frontend/server.js](frontend/server.js) synthesizes the same endpoint from `index.html`'s mtime, so editing the file bumps the version and the dialog can be exercised without Docker. Use `Math.floor(mtimeMs)` — `| 0` wraps it negative (32-bit).

### gzip is now load-bearing too
Because the shell is `no-store`, its full ~4.5MB is re-sent on **every** open and every forced refresh — there is no cached copy to fall back on. [nginx.conf](frontend/nginx.conf) therefore enables gzip (measured: 4,716,601 → ~1,090,000 bytes, **77% less**; verified lossless by SHA-256 round-trip). `server.js` mirrors it with built-in `zlib` (no new dependency, matching its hand-rolled `.env` parser). **Do not remove the gzip block** — nothing will look broken, it just silently costs every user ~3.5MB per page load. `text/html` is deliberately absent from `gzip_types` (nginx always gzips it; listing it warns about a duplicate MIME type).

### The cache fix is load-bearing, not incidental
`index.html` had **no `Cache-Control`**, so browsers applied heuristic caching and a reload could re-serve the *old* build — the dialog would then reappear forever. [nginx.conf](frontend/nginx.conf) now serves both `= /index.html` and `= /version.json` with `no-store`; `server.js` mirrors it for dev. **Do not remove those two `location` blocks** — the whole feature depends on the reload actually fetching new bytes. (The app is one big file with no bundler/hashed assets, so no-store on the shell is sufficient; no Service Worker is involved.)

### Client side (`APP UPDATE / FORCE REFRESH` block, right after `toast()`)
`initAppUpdateWatcher()` is called from `showApp()` **above the deep-link routing block** — that block `return`s early on several paths and would otherwise skip it. It records the version the tab booted with, then re-checks on a 60s interval, on `visibilitychange`, and on window focus. `checkForAppUpdate()` swallows network errors (a blip must not nag; the next tick retries) and only fires when the remote value *differs* from the boot value.

`showUpdateDialog()` appends straight to `<body>` with an inline `z-index:2147483647` rather than going through the modal helpers — it must cover open modals/drawers/toasts. **Deliberately non-dismissible**: no close button, ESC is `preventDefault`ed, Tab is trapped on the one button, and `body.overflow` is locked. `_updDialogShown` is a one-way latch so it never re-shows or flickers.

The reload writes `sessionStorage['soulia_update_reloaded']`; on next boot `_updShowReloadedToast()` consumes it and shows the green "تم التحديث بنجاح — الإصدار X" toast via the normal `toast()`.

**Socket `app:new-version` is an optimization, not the guarantee.** Polling is what makes this work with the socket down; the event just removes the wait. Its payload is ignored — the handler re-reads `/version.json` and compares, so a stray event can't reload an already-current tab. **No backend emitter is wired yet** — see below.

### If you want instant (rather than ≤60s) notification
Emit `app:new-version` from `PresenceGateway.emitEvent()` after a deploy — same mechanism as `settings:lang-policy`. Without it the feature still works fully, just on the poll interval.

### i18n
Six `upd*` keys in `TRANSLATIONS`; the dialog is built in JS so it uses `t()` (not `data-i18n`) and reads `currentLang` for `dir`. It renders in whichever language the user is on — no re-render needed, since it's created at show time and the page reloads immediately after.

---

## Supplier Credit on the Invoice — `creditApplied` (Aug 7, 2026)

A purchase paid from «رصيد لك عند المورد» read as **«تم السداد بالكامل · طريقة الدفع: كاش»** — a cash movement that never happened. `tx.depMethod` still carried whichever vault the *form* had selected, and the settlement block didn't render at all (deposit and remaining are both 0), so `creditApplied` was invisible everywhere.

- `_creditUsed` / `_noCashMoved` in `renderInvoiceViewPage`, mirrored as `_creditUsedM` / `_noCashMovedM` in `showInvoiceDetail` — **two independent renderers, keep both in sync.**
- When nothing left the vault, the payment method is **suppressed, not defaulted** — the same rule the supplier-return branch already stated in a comment: defaulting to a vault "would fabricate a cash movement that never happened". It shows «سداد من الرصيد» instead.
- The `.inv2-credit-note` panel is **blue, not green** (matching `.sl-bal-neg`, the supplier-ledger color for credit). Green means cash was paid; that is exactly what did not happen.
- Validation had the same blind spot: `validateTx` demanded the debt-acknowledgement checkbox from `purDeposit` alone, ignoring credit — so a fully credit-covered invoice was **unsavable**, because `_updatePurchaseDebtState` (which is passed `dep + creditApplied`) had already hidden the checkbox it was asking for. It now computes `creditApplied` with the same triple clamp as `calcTxSummary`/`saveTx`.

---

## Supplier Account Permissions — `suppliers-*` (Aug 7, 2026)

The supplier profile went from **one blanket `suppliers` perm + hard `isAdmin()` gates** to twelve fine-grained perms, enforced on both layers. Same convention as `categories-*` below.

### What was actually broken
1. **Paying a supplier had no gate at all.** `openBulkSupplierPayModal` («سداد دفعة») and the per-invoice «الدفع» (`openCollectMovement`) carried no check, and **`POST /transactions/:id/collect` was JWT-only** — any authenticated user could move cash out of a vault to any supplier. This is the hole the split exists to close.
2. **Everything else was `isAdmin()`**, so a manager could not delegate any of it without handing over the admin account.
3. **All six profile tabs were visible to anyone** who could open the page — سجل المديونية and سجل المدفوعات expose the supplier's full financial position.

### The twelve perms
Reads (one per tab): `suppliers-tab-invoices` · `-pos` · `-sreturns` · `-payments` · `-ledger` · `-activity`
Actions: `suppliers-pay` · `suppliers-deposit` · `suppliers-ledger-adjust` · `suppliers-write-off` · `suppliers-reverse` · `suppliers-returns`

Grouped as the `supplierAccount` module ("حساب المورد (الصلاحيات المالية)") in `PERM_MODULES` — deliberately **split out of `customers`**, which keeps the plain `suppliers` (list/nav) perm: granting "الموردون" and granting "who may move cash to a supplier" are different decisions. `ROLE_TEMPLATES.admin` is `PERMS.slice()`, so it picks all twelve up automatically.

### Actions disable, tabs hide — and that asymmetry is the design
- **An action the user may not perform stays visible but `disabled`**, with a `title` explaining why. A missing button reads as "this feature doesn't exist"; a dimmed one reads as "you need authority", which is the true statement and the one that tells the user to ask a manager. `supLockAttr(allowed)` for template-literal buttons, `supLockEl(el, allowed)` for static markup. CSS: `.btn:disabled,.btn[disabled],.is-perm-locked`.
- **A tab the user may not read is hidden AND not rendered.** Rendering-then-hiding would leave the rows one devtools inspection away, and `renderSpLedgerPanel()` would fire a request that now 403s. `renderSupplierProfile()` therefore computes `_spAllowed` and calls only those panel renderers; the rest get `innerHTML = ''`.
- In `renderSpSupplierReturnsPanel`, **status decides whether an action exists; perm decides whether it's enabled** (`canComplete = r.status === 'معتمد'`, then `supLockAttr(canManageSupReturns())`). Collapsing them back into one flag hides the workflow state from users who can still legitimately see it.

### Frontend helpers (one block under `SUPPLIER ACCOUNT PERMISSIONS`, after `requireCatPerm`)
`supPerm(action)` + `canPaySupplier()` / `canDepositSupplier()` / `canAdjustSupplierLedger()` / `canWriteOffSupplierInv()` / `canReverseSupplierPay()` / `canManageSupReturns()` / `canSeeSupTab(tab)`, plus **`requireSupPerm(action)`** — the in-function guard. Every mutating function starts with it, including the `save*`/`confirm*` half (the `open*` guard only protects the UI path; the save is a separate global). **Add `requireSupPerm` to any new write action here.**

`_spActiveTab` falls back to the first allowed tab when the remembered one is forbidden, and `setSpTab()` refuses a forbidden tab outright — the hidden button is not the guard.

### Two endpoints are type-dependent and cannot use a route decorator
`POST :id/collect` and `POST :id/payments/:paymentId/undo` serve **both** customer collection (money in) and supplier payment (money out). Only the loaded transaction distinguishes them, so the rule lives in `TransactionsService`: `collect()` and `undoSpecificPayment()` take `callerRole` + `callerPerms` and throw `ForbiddenException` on the purchase branch. **Do not "simplify" these into `@RequirePerms` on the route** — it would gate sales collection behind a supplier perm. Undo additionally keeps the *original* admin-only rule for the sales branch, so `suppliers-reverse` never silently widens into sales. Locked in by 6 cases in `transactions.service.spec.ts`.

### Back-compat: the legacy `suppliers` alias
The old blanket string keeps granting the **six read tabs** — exactly what a non-admin holding it could already see — so **no existing account loses access**. It is never an alias for an action: every action was admin-only before, except payment, which is the point. Frontend: `SUP_TAB_ACTIONS` + the last line of `supPerm()`. Backend: six entries in `LEGACY_PERM_ALIASES` ([perms.guard.ts](backend/src/core/guards/perms.guard.ts)). Both must move together.

### Backend
- [supplier-ledger.controller.ts](backend/src/supplier-ledger/supplier-ledger.controller.ts): `PermsGuard` + `@RequirePerms`. The entries list is `suppliers-tab-ledger`; balance-adjustment is `suppliers-deposit`; manual adjustment is `suppliers-ledger-adjust`. ⚠ The **two balance-summary routes stay ungated** — they return one aggregate the KPI strip and suppliers list already show, and gating them blanks those numbers for a user who merely lacks the ledger *tab*.
- [supplier-returns.controller.ts](backend/src/supplier-returns/supplier-returns.controller.ts): writes on `suppliers-returns`; **`approve`/`reject` deliberately stay `@Roles('admin')`** — the submit→approve step exists to put a second person between a staff member and a stock/ledger movement, and folding approval into the creation perm would let one holder approve their own return. GETs stay JWT-only because `GET /supplier-returns` is a boot-time load that also feeds the approvals page.
- `write-off-remaining` → `suppliers-write-off`.

**Not changed:** [suppliers.controller.ts](backend/src/suppliers/suppliers.controller.ts) is still JWT-only for create/update/log — supplier *record* CRUD was outside this change's scope, and it remains an open hole worth closing separately.

---

## Categories Permissions — Fine-Grained `categories-*` (Aug 6, 2026)

The التصنيفات module (Categories / category-profile / collection-profile) went from **all-or-nothing `isAdmin()`** to six granular perms, enforced on both layers.

### What was actually broken
1. **`perm:'categories'` was an orphan.** `NAV_ITEMS` referenced it, but it was absent from `PERMS`, `PERMS_AR` and `PERM_MODULES` — so it had **no checkbox in the users UI and could never be granted**. Categories was admin-only by accident, not design.
2. **12 UI gates were `isAdmin()`, and UI-only.** None of the 8 mutating functions re-checked; all are global and reachable from the console.
3. **Backend read routes were JWT-only** — any logged-in user could `GET /categories`, `/collections`, `/collections/:id/products`. Deep-links `#category-profile/<id>` / `#collection-profile/<id>` bypassed perm checks on **boot and popstate** (the popstate fallback checked `validPages` but not `hasPerm` — for *every* page, not just these).

### The six perms
`categories-view` · `categories-create` · `categories-edit` · `categories-delete` · `categories-assign-products` · `categories-link-suppliers` — grouped as the `categories` module ("التصنيفات والمجموعات") in `PERM_MODULES`, so `renderPermSystem()` renders the accordion/master-checkbox/search for them with **no new UI code**. `ROLE_TEMPLATES.staff` and `.viewer` both gained `categories-view`; `admin` is `PERMS.slice()` so it picks them up automatically.

### Frontend helpers (one block under `CATEGORIES PERMISSIONS`, after `hasPerm`)
`catPerm(action)` + the `canViewCategories()` / `canCreateCategories()` / `canEditCategories()` / `canDeleteCategories()` / `canAssignCatProducts()` / `canLinkCatSuppliers()` wrappers, plus **`requireCatPerm(action)`** — the in-function guard that toasts and returns false. Every mutating function starts with it (`openCategoryModal`, `saveCategory`, `deleteCategoryFromGrid`, `openCollectionModal`, `saveCollection`, `deleteCollection`, `openAssignProductsModal`, `confirmAssignProducts`, `removeCollectionProduct`, `openLinkSupplierModal`, `confirmLinkSupplier`, `unlinkCollectionSupplier`). **Add `requireCatPerm` to any new write action here** — hiding the button is not the guard.

The helpers are `const` arrows (no hoisting) defined ~line 20179; all 44 call sites run later, so there's no TDZ issue — but **don't move the block down**.

### Row menus are per-action, not per-role
`_catRowMenuHtml(c, inline)` / `_colRowMenuHtml(col)` build the ⋮ menu from `canEditCategories()` / `canDeleteCategories()` independently and return `''` when neither applies (dropping the ⋮ entirely). A user with only edit still gets a working menu — don't collapse these back to a single `isAdmin()` ternary.

### Backend (mirrors the `csp-*` convention)
Both controllers now use `@UseGuards(JwtAuthGuard, RolesGuard, PermsGuard)` + `@RequirePerms(...)` on **all 17 routes including GETs**, replacing per-route `@Roles('admin')`. `PermsGuard` bypasses unconditionally for `role === 'admin'`, so admin behaviour is unchanged. JWT carries only `{sub, username}` and `jwt.strategy.ts` refetches the user per request — **perm changes apply without re-login**.

`GET /collections/search-products/:partial` is behind `categories-assign-products` (it only feeds the assign picker); `GET /collections/product-links` stays on `categories-view` because the **Products page** taxonomy chips use it too.

### Back-compat: the legacy `'categories'` alias
Both layers treat the old string as an alias for `categories-view` **only** — never a write. Frontend: the last line of `catPerm()`. Backend: `LEGACY_PERM_ALIASES` in [perms.guard.ts](backend/src/core/guards/perms.guard.ts). Both must move together, or the UI shows a page whose API 403s. That map is the place to add future read-only legacy aliases (it's keyed required-perm → older strings); **do not add write perms to it**.

### Cross-page callers that needed gating
`loadProductCollectionMap()` (Products page) and `_ensureSupplierTagSources()` (supplier modal tag picker) both hit categories endpoints for users who may lack `categories-view` — both now bail early rather than firing doomed 403s. `openCategoryProfile()` / `openCollectionProfile()` are gated at the entry point because the **Products page taxonomy chips** deep-link into them. `loadCategoriesPage()` has a `canViewCategories()` backstop since `navigateTo`/`_doNavigateTo` never check perms themselves.

---

## i18n — Settings Page Localized (Aug 6, 2026)

All seven Settings tabs (عام / الشحن / الأمان / الطباعة / العروض / الإعلانات / البيانات) were localized — 218 `stg*` keys, 228 `data-i18n*` bindings. Same two mechanisms as the Products/Categories/Inventory work below; the notes there apply here too.

**`applyLang()` now re-renders the Settings page.** The static markup is covered by the sweep, but the shipping-companies table, discount-code and bundle rows, the tag manager, and the bundle audit log are built in JS template literals. `applyLang()` therefore calls `renderSettings()`, `renderDiscountCodes()`, `renderDiscountBundles()`, `renderTagMgmt()`, `renderDiscAuditLog()` when `currentPage === 'settings'`. **Add new JS-rendered settings sections to that list.**

**`#settings-lang-hint` stays untagged — deliberately.** `syncLangControls()` owns its text (it swaps between `settingsLangHint` and `settingsLangLockedHint`); a `data-i18n` binding would let the `applyLang()` sweep overwrite the locked message. The inline Arabic is the pre-`applyLang` fallback. See the "Language Policy" section below.

**Bosta status text is JS-written.** `_updateBostaKeyStatus()` / `_updateBostaWebhookStatus()` replace their container's `innerHTML`, so the container can't carry `data-i18n` (it would wipe the SVG). Their four messages now go through `t()` (`stgBostaKeySaved`, `stgBostaKeyUnset`, `stgWebhookSaved`, `stgWebhookUnset`); the initial "جاري التحقق..." is a nested `<span data-i18n="stgChecking">`.

**Direction, not just words.** The Bosta API-key and webhook instruction boxes had hardcoded `direction:rtl` / `text-align:right`, which left English text right-aligned. They now use `dir="auto"`. Watch for this on any settings block that hardcodes direction.

**`data-stg-keywords` is search data, not a label.** Those attributes feed `stgSearch()` and are intentionally bilingual — **do not translate or tag them**, or settings search breaks in one language.

**Two slider defaults were Arabic-Indic** (`١٢`, `٤` in `#ann-font-size-val` / `#ann-speed-val`) while `annCtrlUpdatePreview()` writes Latin digits on every change — an inconsistency until the first interaction. Now `12` / `4`.

---

## i18n — Products / Categories / Inventory Localized (Aug 6, 2026)

The الأصناف / التصنيفات / المخزن modules (including the product edit modal, manufacturing spec sheets, category & collection profiles, and the stock-movement log) were fully localized. ~1030 keys now live in `TRANSLATIONS`.

### The two mechanisms — pick the right one
1. **Static markup** → `data-i18n` / `data-i18n-placeholder` / `data-i18n-title` / `data-i18n-aria-label` / `data-i18n-html`, swept by `applyLang()`. **Keep the Arabic text inline** as the pre-`applyLang` fallback — don't delete it.
   - The aria attribute is **`data-i18n-aria-label`**. `data-i18n-aria` (line ~9629, Movements) is a typo `applyLang` never reads — that binding silently does nothing.
   - `applyLang` sets `textContent`, which **wipes child elements**. On a button containing an SVG icon, put the label in its own `<span data-i18n="…">` instead of tagging the button.
2. **JS-generated strings** → `t('key')`. `t(key, params)` fills `{n}`-style placeholders (`t('catCountLabel',{shown:3,total:12})`). The older `tf(key, vars)` does the same and still works.

### Rendered-in-JS pages must be re-rendered, not patched
Rows, cards, badges, chips and toasts are built inside template literals, so a `data-i18n` sweep can't reach them. `applyLang()` therefore re-calls `renderProducts()`, `renderInventory()`, `renderInventoryLog()`, `renderCategories()`, `loadCategoryProfile(currentCategoryId)`, `loadCollectionProfile(currentCollectionId)`. **Add new JS-rendered pages to that list** or they'll keep the old language until navigation.

### Module-level `const` label maps freeze at parse time
A `t()` call inside a top-level object literal evaluates once and never re-translates. Store a **key** and resolve at render:
- `FX_SORT_OPTIONS` entries carry `labelKey` (not `label`), resolved by `_fxSortLabel(opt)` at each render site. The `mov` context still uses legacy `label` — the helper falls back to it.
- `COL_STATUS_KEY` / `COL_TYPE_KEY` + `colStatusLabel(v)` / `colTypeLabel(v)` replaced the old `COL_STATUS_LABEL` / `COL_TYPE_LABEL` maps. Safe to translate because MongoDB stores **English enums** (`draft|active|archived`, `permanent|seasonal|…`).
- `INV_KPI_META` (~line 22410, the KPI "i" explainer) is **still hardcoded Arabic** — deferred, same pattern applies when it's done.

### Never translate a value that is also logic
Some Arabic strings are data, not labels. Translating them breaks behavior:
- **CSS class names**: `#page-inventory .inv-status-badge.متوفر{…}` (~lines 4337-4342) uses *Arabic class names*. In `renderInventory` the mobile card keeps raw `status` for the class and a separate `statusLabel` for the visible text. Same split in `_fxBuildChips` (values stay `ok`/`low`/`zero`) and `_fxSpecsSectionsHtml`.
- **API comparisons & params**: `r.status === 'منخفض'`, and movement types (`مبيعات`, `تسوية مخزون`, …) sent as `?type=`. `INV_LOG_TYPE_KEY` + `_invLogTypeLabel()` translate these **for display only**.
- **API error-contract literals**: `msg.includes('معلق بالفعل')`, `'الكود موجود'` — translate the message shown, never the compared literal.
- **DB content**: product/category/collection/supplier names, `a.by`, and the `'موظف'` `requestedBy` fallback.

### `t` shadowing — a real trap in this file
Callbacks like `movTypes.map(t => …)` shadow the global `t()`; any `t('key')` inside then throws. One such bug was fixed in `openFxDrawer` (param renamed to `mt`). **Check the enclosing callback's parameter names before adding a `t()` call.**

### Server-persisted Arabic is out of reach of the client
Collection **activity-log** entries (`سجل النشاط`) are written into MongoDB by `backend/src/collections/collections.service.ts` (`logActivity`) at action time, and rendered verbatim via `esc(a.action)`/`esc(a.detail)`. Backend service errors (`collections.service.ts`, `categories.service.ts`) reach the user through `t('errorPrefix',{v:e.message})` the same way. These **cannot** be translated by a key lookup — fixing them needs structured events (`{actionKey, params}`) or error codes, plus a legacy fallback for existing rows. `update()` also leaks raw enums into Arabic detail text (`الحالة: draft → active`).

---

## Language Policy — Admin Enforcement vs. Staff Preference (Aug 6, 2026)

Language is **two levels, deliberately separated**. Before this change it was a single shared `settings.lang`, so any employee switching language changed it for the whole system.

| Level | Where | Who writes it |
|---|---|---|
| System default | `settings.lang` (Mongo) | **Admins only** — `PUT /settings` is `@Roles('admin')` |
| Per-device preference | `localStorage['soulia_lang_pref']` | Staff, on their own device only |
| The policy switch | `settings.langEnabled` | Admins only |

`langEnabled` already existed in [settings.schema.ts](backend/src/settings/schemas/settings.schema.ts) / [settings.dto.ts](backend/src/settings/dto/settings.dto.ts) as a **dead field** — this wired it up. It is **`!== false`-checked everywhere**, never `=== true`: absent/undefined means permissive, so pre-existing installs and restored old backups (there is no settings migration block) keep the previous behaviour until an admin opts in.

### The core helpers (all in `index.html`, one block under `LANGUAGE POLICY`)
- `langLocked()` — `settings.langEnabled === false && !isAdmin()`. **The admin is never locked**; they're the one setting the default.
- `resolveLang()` — locked → `settings.lang` wins; otherwise device pref → `settings.lang` → `'ar'`.
- `syncLangControls()` — hides `#pm-lang` (profile menu), disables `#set-lang`, swaps the hint text, and shows the admin-only `#stg-lang-enforce-row`. Called from `applyLang()` **and** the settings-page render.
- `handleLangPolicy({force})` — re-evaluates and re-renders; used at boot and on the live socket event.
- `changeLang()` — guards on `langLocked()` first, so a staff member who re-enables the disabled `<select>` via devtools still gets rejected. Admin writes `settings.lang`; staff writes localStorage only.

### Gotchas
- **`#settings-lang-hint` deliberately has no `data-i18n`.** `syncLangControls()` owns its text (it swaps between the normal and locked variants); adding `data-i18n` back would let the `applyLang()` sweep overwrite the locked message.
- **Live enforcement** rides `settings:lang-policy`, emitted from [settings.controller.ts](backend/src/settings/settings.controller.ts) via the already-injected `PresenceGateway.emitEvent()`, and **only** when `lang`/`langEnabled` were in the request — unrelated settings saves must not churn every open session.
- When enforcement turns on, the socket handler calls `clearLangPref()` — otherwise the staff member snaps back to their stale preference the moment enforcement is later lifted.
- Boot calls `handleLangPolicy({force:true})` instead of the old `if (settings.lang) {…}`; it sits after several `await`s so the `const LANG_PREF_KEY` is long since initialized (no TDZ issue).

---

## Users Page — Table Redesign (Aug 6, 2026)

The Users page (`#page-users`, المستخدمون) was redesigned from a `.user-card` grid to a proper data table, matching the `.ent-table` conventions used elsewhere (Movements). The old card grid is gone; `.user-card` CSS was removed as dead code.

**Structure**: `#users-table-wrap.ent-table-card > .overflow-x.ent-table-scroll > table#users-table.ent-table` — same shell classes as Movements, so it inherits sticky header, borders, and dark mode for free. Toolbar above it (`.users-toolbar`) has a search box (`#users-search`, placeholder starts with "بحث" so it auto-inherits the global small-font rule) and a role filter (`#users-role-filter`). Both call `renderUsers()` on `input`/`change` — filtering happens client-side in `renderUsers()`, not via a separate function.

**Columns**: avatar+name+@username (`.users-avatar-sm`/`.users-name-cell`), job title (+phone as a sub-line), role pill, status pill, password (admin-only reveal toggle), joined date (relative, e.g. "منذ 3 أيام", with the exact date as a `title` tooltip), and a `⋮` actions column.

**Role/status pills**: `.user-role-badge` (`.user-role-admin`/`.user-role-staff`/`.user-role-viewer`) and `.user-status-pill` (`.is-active`/`.is-inactive`) — deliberately scoped class names, not the shared `.badge` class. **Gotcha**: this file has two competing `.badge{}` base rules (~line 94 pill-style, ~line 326 the one most existing code actually uses) that silently collide by source order. Don't add a third meaning to `.badge` — give new badge-like UI its own scoped class + explicit `body.dark-mode` override, as done here.

**Password reveal**: `_userPasswordCellHtml(u)` stores the plaintext in a `data-pw` attribute (escaped via `escHtml()`, which encodes `"` — `esc()` does not, and does NOT belong here) and toggles visibility via a delegated handler, `toggleUserPasswordVisibility(this)`. **Do not** inline the eye-icon SVG swap directly into an `onclick="..."` string — the SVGs use double-quoted attributes (`stroke-width="1.5"`), and embedding that inside a double-quoted HTML `onclick` attribute truncates the row's HTML at the first internal `"`, corrupting every cell after it in that row. This exact bug shipped once during this redesign; the delegated-function pattern avoids the whole class of mistake.

**Count label**: use `fmtN(n)` for plain counts (e.g. "5 مستخدم"), never `fmtJ(n)` — `fmtJ` returns HTML markup with an "EGP" currency suffix (`<span class="amt-cur">EGP</span> <span class="amt-num">...</span>`), meant for money amounts. Using it for a plain count renders literal "EGP" text and stray markup.

**Action menu**: reuses the Movements `.actions-dd`/`.dd-toggle`/`.dd-menu` + global `toggleActionMenu()`/`closeAllMenus()` portal pattern verbatim (see "Movements ⋮ action-menu pattern" — no new JS needed). Built via `_userActionsMenuHtml(u, isSuperAdmin, isInactive)`: تعديل always shown; تفعيل/تعطيل and حذف hidden for the `admin` super-admin account (existing backend rule — the super-admin can't be deactivated or deleted).

**Mobile fallback**: `#users-table-wrap` is hidden below 768px; `#users-grid` (repurposed — no longer a CSS grid, just a container id) becomes `.users-cards-mobile`, a flex column of `.users-mcard` cards built by the same `renderUsers()` call, one row-shaped card per user with the same data as the table row.

---

## Access Control & Security (Apr 25, 2026)

### Admin-Only Features
**Restricted Access**: Only users with `role === 'admin'` can access:

#### 📊 Reports (التقارير)
- Navigation item hidden from staff
- Page inaccessible to non-admin users
- Protected with password lock
- Contains all financial analytics and performance data

#### 💰 Sensitive Financial Data
**Purchase Prices (سعر الشراء)**:
- Hidden in Inventory table for staff
- Excluded from Excel exports for staff
- Only visible to admins
- Implementation: `.inv-buyprice-col { display: none }` for non-admins

**Stock Depletion Alerts** (🚨⚠️):
- Only shown to admin users
- Notifications for:
  - Items out of stock (current = 0)
  - Low stock items (current ≤ minStock)

#### 🔔 Administrative Notifications (Admin Only)
- **Expense Approvals**: معلق expenses
- **Return Requests**: طلب استرجاع/استبدال معلق
- **Cancellation Requests**: طلب إلغاء حركة معلق
- **Collection Reminders**: فرق استبدال بانتظار التحصيل
- **Complaints**: شكاوى معلقة

### Implementation Details
**Navigation Control** (`buildSidebar`, `findFirstAllowedPage`):
- NAV_ITEMS entries can have `adminOnly: true` property
- Items with `adminOnly: true` are filtered out for non-admin users
- Access is controlled via `isAdmin()` check

**Notification Filtering** (`buildNotifications`):
- Stock alerts: Only built if `currentUser?.role === 'admin'`
- All approval notifications: Already restricted with `currentUser?.role === 'admin'` checks

---

## Transaction Management System

### Transaction Types
1. **مبيعات (Sales)** - Customer sales with optional shipping and payment terms
2. **مشتريات (Purchases)** - Supplier purchases with payment terms
3. **مرتجع (Returns)** - Return requests from customers

### Transaction Form Features (Latest Update - Apr 24, 2026)

#### 1. **Improved Items Display** (Invoice-Style Layout)
- **Structure**: Product dropdown + Name/Code display + Price/Qty/Subtotal columns
- **Product Dropdown**: Searchable, shows code and name
- **Product Info Row**: Code and product name displayed below dropdown for clarity
- **Three-Column Grid** (aligned with labels):
  - **السعر (Price)**: Formatted with Arabic numerals, font-weight:600
  - **الكمية (Quantity)**: Number input, center-aligned, editable
  - **الإجمالي (Subtotal)**: Calculated (qty × price), highlighted in primary color, font-weight:700
- **Stock Info** (Sales only): Shows available stock with warning if oversold
- **CSS**: Rounded borders, background color (var(--bg-alt)), 12px padding, consistent spacing

#### 2. **Purchase Deposit Logic** (Critical Fix - Apr 24, 2026)
**Business Rule**: When deposit = 0 or empty → Full amount is debt (not paid)

**User Guidance** (Helper Text):
- Label: "العربون (دفعة مقدمة)" (Earnest/Deposit - Advance Payment)
- Helper: "اتركه 0 لاعتبار الكل ديناً للمورد — أدخل المبلغ المدفوع من الخزنة الآن"
  - Translation: "Leave it 0 to consider the full amount as debt to supplier — Enter the amount paid from the vault now"

**Frontend Calculation** (index.html:2859):
```javascript
const dep = Number(qs('#tx-deposit')?.value) || 0;
const paid = dep > 0 ? dep : 0;  // Key: 0 means no payment made
const rem = Math.max(0, total - paid);
```

**Display Logic**:
- Paid Now (العربون المدفوع الآن): Shows 0 if deposit empty, otherwise shows deposit amount
- Remaining (المتبقي للمورد لاحقاً): Shows amount owed to supplier
- Fully Paid (مدفوع بالكامل): Shows checkmark only when remaining = 0

**Saved to Database**:
- `body.deposit = paidNow` (0 if empty, X if has value)
- `body.remaining = purRemaining` (total - paid)
- `body.payStatus = purRemaining <= 0 ? 'مكتمل' : 'معلق'`

#### 3. **Save Button Protection** (Double-Click Prevention)
- Button disabled during save operation (opacity: 0.6)
- Re-enabled automatically after success or error via finally block
- Prevents accidental duplicate submissions

#### 4. **Animated Toast Notifications** (Apr 24, 2026)
**Success Messages**:
- Sales: "تم حفظ حركة المبيعات بنجاح ✅"
- Purchases: "تم حفظ حركة المشتريات بنجاح ✅"
- Returns: "تم إرسال طلب استرجاع معلق..."

**Toast Styling**:
- **Success**: Linear gradient(135deg, #10b981 0%, #059669 100%)
- **Error**: Linear gradient(135deg, #ef4444 0%, #dc2626 100%)
- **Animation**: slideIn 300ms + slideOut 300ms
- **Display**: Flex layout with icon (✅/❌) + message

---

## Approval & Cancellation Workflow

### Cancel Request Flow
1. Employee requests cancellation with reason
2. Manager receives notification (type: 'urgent')
3. Manager reviews and approves/rejects
4. Upon approval: Transaction marked cancelled, vault impact recorded

### Freeze/Archive Functionality
**Purpose**: Archive cancelled transactions for organization (similar to trash/archive)

**When Available**: Only for cancelled transactions (tx.cancelled === true)
- **Who**: Admin users only
- **Where**: Action menu (⋮) in Movements table
- **Label**: "تجميد" (Freeze)
- **Condition**: Button appears only when transaction.cancelled === true

**What Happens**:
- Transaction moves to "الحركات المجمدة" (Frozen Transactions) section
- Does NOT affect vault balance (no reverse operations)
- Does NOT affect inventory
- Transaction just becomes hidden from main view (archived)
- Can be unfrozen later if needed

**Confirmation Message**: 
"سيتم تجميد هذه الحركة الملغاة — لا تؤثر على المخزون أو الخزنة ويمكن فك التجميد لاحقاً"
(Translation: "This cancelled transaction will be frozen — does not affect inventory or vault and can be unfrozen later")

### Vault Messages (Purchase vs. Sales)
**For Purchases** (مشتريات):
- Color: Green (#10b981)
- Message: "سيتم **رد** {amount} **إلى** خزنة {method}"
- Meaning: Money returns TO the vault

**For Sales** (مبيعات):
- Color: Red (--red)
- Message: "سيتم **خصم** {amount} **من** خزنة {method}"
- Meaning: Money deducted FROM the vault

---

## Vault (Treasury) Section

### Tabs removed (Aug 8, 2026)
**The Vault page has no tabs.** The التحليلات tab — both charts, its state (`vaultAnalytics`, `vaultCashflow`, `vaultCharts`, `cashflowDays`), `loadVaultAnalytics`, `renderVaultCashflowChart`, `renderVaultSourceChart`, `setCashflowDays` — was deleted, and with one panel left the tab strip and **`switchVaultTab` went with it**. `.vault-toolbar` is `justify-content:flex-end` now: with `.vault-actions` as its only child, `space-between` would have pushed the buttons to the start.

⚠ **`GET /vault/analytics` is still live and must stay** — `loadDashboardTreasury` (the dashboard's treasury card) is its remaining caller. **`GET /vault/cashflow` now has no frontend caller** and is dead server-side; it was left in place rather than removed unasked. Chart.js is still needed (3 other `new Chart(` call sites).

The section below describes the historical two-tab layout and is kept for context only.

#### (historical) Tab 1: نظرة عامة (Overview)
- **Vault Segments**: 4-card display showing account balances (كاش, فودافون كاش, Instapay, تحويل بنكي)
- **Total Balance**: Fifth card showing aggregate balance
- **KPI Cards**: Key metrics (monthly net, trend, daily average, cash velocity)
- **Manual Adjustment**: Form to manually add/withdraw funds with accounting justification
- **Transaction Log**: Full audit trail table with filters and pagination

#### (removed Aug 8, 2026) Tab 2: التحليلات (Analytics)
**Unified Analytics Card** with organized layout

**Charts Included**:
1. **التدفق النقدي (Cash Flow)**
   - Time period filters: 30/60/90 days
   - Shows inflow/outflow trends
   - Height: 300px for better visibility

2. **توزيع مصادر السيولة (Liquidity Distribution)**
   - Shows distribution across vault segments (كاش, فودافون, Instapay, بنك)
   - Legend alongside chart
   - Color-coded by segment

**Layout**: Full-width card with internal 2-column grid for side-by-side chart viewing

### ~~Tab Navigation Function~~ — deleted Aug 8, 2026
~~**`switchVaultTab(tabName, btn)`**~~ (no longer exists — see "Tabs removed" above)
- Manages switching between Overview and Analytics tabs
- Animates tab content with fade-in effect
- Updates button styles (active state indicator with accent color)
- Supports dynamic tab switching with visual feedback

---

## Dashboard & Reporting

### Expense Filtering (Apr 24, 2026)
**Approved Expenses Only**: Dashboard and Reports sections now filter expenses with `status === 'معتمد'`

**Dashboard** (transactions.controller.ts:53):
```typescript
const expenseTotal = expenses
  .filter(e => e.status === 'معتمد')
  .reduce((s, e) => s + e.amount, 0);
```

**Reports** (transactions.controller.ts:68):
```typescript
const expenseTotal = filteredExpenses
  .filter(e => e.status === 'معتمد')
  .reduce((s, e) => s + e.amount, 0);
```

---

## API Configuration

### Backend Base URL
- **Development**: `http://localhost:4000/api`
- **Socket.io**: `http://localhost:4000`

### Frontend Proxy (server.js)
- Routes `/api/*` requests to backend at `http://localhost:4000`
- WebSocket support enabled
- Error handling with 502 response on backend failure

---

## Key File Locations

### Frontend
- **Main Application**: `frontend/public/index.html` (~8400 lines)
  - Transaction form: Lines 2662-2684 (renderTxItems)
  - Deposit calculation: Lines 2859-2881 (calcTxSummary)
  - Save function: Lines 3233-3289 (saveTx)
  - Toast function: Lines 1747-1758

- **Proxy Server**: `frontend/server.js`

### Backend
- **Transactions Controller**: `backend/src/transactions/transactions.controller.ts`
- **Transactions Service**: `backend/src/transactions/transactions.service.ts`
- **Transaction Schema**: `backend/src/transactions/schemas/transaction.schema.ts`

---

## Locale & Formatting

### Arabic Numerals
- Function: `fmtJ(value)` - Formats numbers with Arabic numerals (٠-٩)
- Used in all price/amount displays

### Date Formatting
- `fmtDate(d)` - Full Arabic weekday + date (non-today/yesterday dates)
- `fmtDateTime(d)` - Arabic date + HH:MM format

---

## Staff Announcements — «رسائل للموظفين» (Oct 13, 2026)

Settings ← الإعلانات now opens with a composer (admin only) that sends a message to
**all employees or chosen ones**. Each recipient gets a popup inside SOULIA until they
press «تم الاطلاع», plus an instant Web Push on phones with notifications enabled.
Separate from the ticker below it: the ticker is a passive banner with no recipients;
an announcement has recipients and a read state.

### Where it lives
- Backend: `backend/src/announcements/` — raw collections `announcements` and
  `announcementconfig` (no Mongoose schema, same style as `NotificationsService`).
- Frontend: `frontend/public/announcements.js` + `.css` (own file, own `text(ar,en)`
  helper — no `TRANSLATIONS` keys). index.html only carries the two slots
  (`#an-section-label`, `#an-composer`), the bell-badge term, and the notification-centre tab.
- ⚠ `ANNOUNCEMENT_CATEGORIES` (backend) ↔ `ANN_CATEGORIES` (frontend) is a hand-kept
  mirror. `code` is stored — never rename one.

### Routes
`GET config` (any user) · `PATCH config` (admin, `maxLength` 50–2000, default 500) ·
`GET mine` · `GET /` (admin history) · `POST /` (admin, optional `sendAt`) · `POST :id/cancel` (admin) ·
`POST :id/ack`. ⚠ `config`/`mine` are declared before the `:id/…` routes.

### Rules that matter
- **Recipients are a snapshot taken at send time** (`recipients[{userId,name,ackAt}]`), so
  «قرأه X من Y» stays true. «كل الموظفين» = every active admin/staff/viewer **except the
  author**. A selection naming an inactive or unknown account is **refused, not trimmed** —
  the author would believe that person was told.
- **`mine` projects only the caller's own entry** (`$elemMatch`): a recipient never sees
  who else got it or who read it.
- **Scheduling** (`sendAt`, 2 minutes to 60 days ahead): `status` is `scheduled → sending → sent`, or
  `cancelled` / `failed`; a row with no `status` is a pre-scheduling `sent`. ⚠ **A scheduled row has NO
  `recipients`** — they are resolved at delivery, so a new hire gets «كل الموظفين», a deactivated
  chosen person is skipped (`skippedCount`), and `mine()` cannot leak it (it matches
  `recipients.userId`). The selection is still validated at scheduling time, strictly, while the
  author is on screen. `deliverDue` (@Cron every 20s) **claims each row atomically**
  (`findOneAndUpdate` scheduled→sending); a claim older than 10 minutes is retried; nobody left to
  receive it → `failed` with a reason, never an endless retry. Cancel is an atomic
  `scheduled→cancelled`, so a row already claimed cannot be cancelled. Recipients see the
  **delivery** time (`sentAt`), and the author's list refreshes via `announcement:read`.
- **The socket ping carries the id only** (`announcement:new` via `emitToUser`); content is
  re-fetched from `/mine`. Never put the message in a broadcast.
- **Idempotent**: `requestKey` + a unique partial index on `{createdById, requestKey}`. The
  client keeps the same key across a failed retry and drops it when the content changes.
  Push jobs are deduped too (`eventId = announcement:<id>`).
- **Push** rides the existing queue as type `announcement`. It is in `TYPES` but **not in
  `DEFAULTS`** and is listed in `MANDATORY_TYPES`: `eligible()` checks only the master switch for it,
  and `PATCH /notifications/preferences {announcement:false}` is rejected as an unknown key (400).
  Management messages are not optional per type. `enqueue`'s `onlyUser` now also accepts an array. Title is
  `📢 SOULIA Announcement` / `📢 إعلان من SOULIA` (no « · SOULIA» suffix); body = category
  label (unless generic) + message, ≤160 chars. Tap → `?pushRecord=announcement:<id>` →
  `window.souliaOpenAnnouncement(id)`. Staff push language is the admin-managed employee
  language, not the staff member's own choice.
- **Popup** is a native `<dialog>` (top layer, Esc = «لاحقاً»). ⚠ The dialog is a **full-screen
  transparent layer** that centres `.an-dlg-card` with flexbox, on phones too. Sizing the dialog to
  its content (`margin:auto` + `height:fit-content`, bottom sheet on phones) looked right in Chrome
  but on iPhone Safari collapsed the message to one clipped line: a `flex:1` (basis 0) body inside
  an intrinsically-sized column resolves to ~0 there. The body is `flex:1 1 auto; min-height:0` and
  scrolls; head and foot never shrink. The position reads «1 من 2» (a «1 / 2» run reversed in RTL).
  ⚠ **Bump `?v=` on both `announcements.*` links in index.html when they change** — static
  CSS/JS is not served no-cache, so phones kept the old file. It **waits** while another dialog, a confirm, `#modal-overlay` or the invoice
  overlay is open (a live arrival then shows a toast), so it never interrupts a form.
  «لاحقاً» hides it **for this session only**; unacknowledged ones return on next open and are
  always listed in مركز الإشعارات ← الإعلانات. A backlog shows oldest first as «1 / 2».
- The composer renders **once** after its data loads (skeleton before) — a second render
  wiped what the admin was typing and the inline error.
- Message cleaning keeps line breaks, strips control and bidi-override characters.

### Verification
- Scheduling: 7 more cases in the same spec (held back, delivered once with 3 concurrent workers,
  resolution at delivery, failure, stale-claim retry, cancel, time bounds) — **revert-checked**: a
  non-atomic claim delivers twice; the mandatory-push rule in `notifications.spec.ts` fails when
  removed. 20 browser assertions for the schedule UI, live delivery at its time, and cancel.
- `test/integration/announcements.service.spec.ts` — 11 cases on a scratch DB with the real
  `NotificationsService`. **Revert-checked**: the array `onlyUser` filter (4 fail) and the
  idempotency index (1 fails).
- HTTP over the compiled API: staff 403 on send/config/history, 400 over the limit, duplicate key
  → same id, author excluded, ack → 1/11.
- 35 browser assertions (Puppeteer, real UI + API): compose/validate/confirm, live arrival,
  «لاحقاً» → returns after reopen, ack → author's count updates live, notification-centre tab,
  all-employees + login backlog, push deep link (and a non-recipient is refused), dark/English,
  390px, centred/bottom sheet, composer hidden for staff. Zero page errors.

### Still open
- No withdraw/edit of a **sent** announcement (a scheduled one can be cancelled and re-created).
- Delivery can lag its time by up to ~20s (the worker interval).

---

## Shopify Orders — Period KPIs + Report Image (Oct 13, 2026)

A strip above the orders table (`#sp-kpi`, **`frontend/public/shopify-kpis.js` + `.css`**,
own file like announcements) with a period switch **اليوم / أمس / آخر 7 أيام** and five tiles:
الأوردرات الواردة · مؤكد (with its split «N بعربون · N بدون عربون») · متابعة · ملغي · نسبة التأكيد. «تقرير»
opens a preview of a 1080px PNG with **تحميل الصورة**, **نسخ النص** (the team's WhatsApp
text format, emojis included) and **مشاركة** where the browser can share files (phones).
Read-only — no request, no write.

### The buckets (first match wins, so they always add up to «الواردة»)
cancelled (`cancelled` or status `rejected`) → **confirmed**, in two halves counted apart:
with a deposit (`_spHasDepositRecorded`: approved OR in review) and **without** one
(`_spShipsWithoutDeposit`, or already recorded — status ≠ pending — with none) →
**follow-up** = an open follow-up (`_spFollowUpsFor` + `!_fuIsSettled`) and nothing else →
**open** (no action yet). «open» has no tile; when > 0 it is stated beside the period
(«N لم يُتخذ فيها إجراء بعد») and as a line in the report — never dropped silently.
⚠ Reuse those helpers; a local copy of any rule would make the strip disagree with the row marks.

- ⚠ **An order shipping without a deposit IS confirmed** — the owner's rule (Oct 13, 2026). It
  has no tile of its own; it is part of «مؤكد» and shown in its split (sub-line + `title`, since
  the sub-line is hidden on phones). The copied text lists it as indented `💰` / `⏳` lines.
- **Rate = confirmed ÷ received**, cancelled in the denominator. The tile's sub-line states it
  («3 من 9») and its `title` the formula.
- **Period is its own** — independent of the table's search/date/filters (the counting
  comment in `renderShopifyOrders` says so). Days are local calendar days built with
  `new Date(y, m, d + k)` (DST-safe), dated by `shopifyCreatedAt || createdAt` like the table.
- **The received delta compares at the same clock time** (today 11:00 vs yesterday up to
  11:00), or every morning would read as a drop.
- States: skeleton while the first load runs, «تعذّر تحميل الأوردرات» on failure (no zeros),
  and a warning when `loadFailed('followups')` — «متابعة» would otherwise undercount silently.
  Wired by three one-line calls in `loadShopifyOrders` and one in `renderShopifyOrders`.
- The image is drawn on a canvas in the UI language (`ctx.direction`, logical-x helper `X()`),
  light theme always, after `document.fonts.load` for Cairo + Inter.
- **Period picker = one calendar icon beside «تقرير»** (Oct 14, 2026 — the five-tab strip
  plus the custom-dates bar took two rows). `_spkPeriodHtml()` → `#spk-period-btn` opens
  `#spk-period-menu`: Today / Yesterday / Last 3 days / Last 7 days / Custom range; the
  custom date fields live INSIDE the menu and «تطبيق» closes it. The applied period is
  named in `.spk-range` («**Today** · Wednesday 14 October») and in the button's
  `aria-label`; the icon is tinted (`.is-set`) when the period is not today. ↑/↓, Escape
  (focus back to the button) and outside click (one capture `mousedown` listener) close it.
  ⚠ `_spkMenuOpen` survives live re-renders. ⚠ `_spkSetPeriod` must always re-render
  itself — `_spkCloseMenu()` returns early when the menu is closed, so routing through it
  left the old figures on screen. ⚠ The menu anchors to `.spk-actions` (the outer edge of
  the button group), not the icon — anchored on the icon it ran 22px off a 320px screen.
- **Hide / show**: `#sp-kpi-toggle`, an icon button in the page header beside refresh/export —
  not inside the strip, which it hides. The choice is saved in `localStorage` under
  `_colsPrefKey('soulia_sp_kpi_hidden')`, so it survives a reload and is **per user** on a
  shared PC. A hidden strip renders nothing (no counting) and stays hidden through live updates.
- ⚠ Bump `?v=` on both `shopify-kpis.*` links when they change (static files are cached).

### Verification
`backend/test/browser/shopify-kpis.cjs` — 37 checks over the shipped page: today 9 / 3 / 4 / 2
and 33% (the owner's example), without-deposit counted as confirmed (3 = 1 + 2 → 60%), the
split on the tile, settled follow-up not counted,
rejected = cancelled, 8-days-ago excluded, table search does not move the strip, image
1080px, copied text line-for-line, download name, ar/en, dark, 390px (3 columns, labels
wrap, no spill), loading/error states, hide → reload → still hidden (and per user), zero page errors from this code.

---

## Shopify Quick View — Compact, Follow-up First (Oct 13, 2026)

`#sp-peek` was compacted and reordered: **follow-up → comments → delivery
(address + note) → ship together → items → payment**. Presentation only — every
write still goes through the same functions.
- **The customer moved into the head** (`custTopHtml`: name, phone + copy, the
  three contact buttons) so the body can open on the two threads. Address + note
  are their own `.sp-pk-cust` section (`custFactsHtml`), omitted when both are empty.
- **Follow-up facts are one row of chips** (`.sp-pk-fchips`: owner · reason · calls ·
  opened), not a 2×2 grid; each chip's label is in `title` + a `.sp-pk-sr` prefix.
  The trail button reads «Add note or call» and still opens `openFuCommentPopup`.
- **Comments are always drawn** (`.sp-pk-cmt-sec`, empty state + «Add comment»),
  because the footer «Comments» button was removed — it duplicated the section.
  The footer now holds only «تأكيد الطلب» and is omitted when the order can't be confirmed.
- **Threads have no inner box** and larger text (.86rem). Stored prose uses
  `.sp-pk-txt` (`unicode-bidi:plaintext` + alignment pinned to the panel), so an
  Arabic note in an English panel stays left-aligned instead of drifting right.
- **Payment meter**: approved money solid, money in review striped amber
  (`i.is-pend`), and المتبقي adds «بعد الاعتماد X». Remaining itself stays on
  approved money only — that is what confirming records.
- ⚠ **Blank Vrobo button fixed**: `.sp-pk-contact.is-compact .sp-ct-btn>span` (the
  visually-hidden label rule) also matched the logo's `<span class="sp-vrobo-ic">`
  wrapper and clipped it to nothing. Now `>span:not(.sp-vrobo-ic)`.
- `shopify-deposit-receipts.cjs` asserted the old customer→items→payment order; it
  now asserts customer-in-head and follow-up → comments → items → payment.
  ⚠ That suite already failed before this change at unrelated stale table/mobile
  assertions («empty order deposit cell says no deposit», «mobile main action adds
  a deposit»), so it does not reach this check today.
- Verified: 28 browser assertions over the shipped page (en light 1440, ar dark 1440,
  en 390): section order, customer in head, Vrobo visible (17px, no clip), striped
  pending + «after approval 250», single footer action, 4 chips, no spill, trail
  alignment per language, zero page errors — 3 consecutive clean runs.

---

## Shopify Quick View Redesigned + One «Orders» Chip (Oct 7, 2026)

`#sp-peek` (order # → quick view) and the table's customer-orders marks were
redesigned. **Presentation only** — confirm, follow-up, comments and print go
through the same functions as before.

### The panel
480px, one column: fixed head (ref + state pill, date, assignee avatar, print and
close as icon buttons) → body of section cards on `--surface` → fixed foot
(Comments + a full-width «تأكيد الطلب»). Order of the cards is the order of the
decision: **customer → اشحنهم معاً → الدفع → الأصناف → التعليقات → المتابعة**.
Each section head has one line icon (`_SP_PK_ICO`, muted) — no colour per section.
- Customer: initials avatar, name in `<bdi>` (⚠ not `dir="auto"` on the block — that
  also flips its alignment and threw an Arabic name to the far side of an English
  panel), repeat-count badge, grouped phone + copy (`_spPeekCopyPhone`), three
  equal contact buttons, address and customer note as labelled icon rows.
- Payment: total as the lead figure, a single-hue meter of deposit/total, an
  العربون | المتبقي pair, shipping/discount chips only when non-zero. The pill
  (`_spPeekPayState`) is derived from the money, never a status field.
- Items: 46px photo, name, code chip, stock mark, `× n`.
- ⚠ The print button is no longer the first `.sp-pk-x`; auto-focus on open targets
  `.sp-pk-close`.
- `_spPeekRender` keeps scroll and does not animate when re-rendering the SAME
  order; switching orders starts at the top and fades the cards in (`.is-in`).

### The split layout was removed
The 760px split (main + grey sibling rail) usually showed one small card above an
empty column. Replaced by the **«اشحنهم معاً» card** (`_spPeekTogetherHtml`) under
the customer: this order numbered 1 and marked «هذا الطلب», every unshipped sibling
(pending Shopify AND recorded-but-unshipped sales, same `_unshippedSiblingIndex`),
the combined value, a per-row confirm, and «تأكيد الطلبين».
⚠ **«تأكيد الطلبين» is not a new write path.** `_spPeekConfirmBoth` opens the normal
confirm dialog and ticks its existing `#shopify-confirm-both` chain box. Offered only
with exactly ONE confirmable Shopify sibling — the dialog chains exactly one.
Removed: `_spPeekSiblingRailHtml`, `_spPeekFocusRail`, the «+N» header chip and all
`.sp-pk-sib-*` / `.is-split` CSS.

### One chip in the table — `_spCustOrdersChipHtml`
The client cell carried a grey «طلبان» pill AND a blue box icon, which in the
ordinary case counted the same two orders twice in two shapes. Now one control:
unshipped siblings → blue `.sp-cust-chip` (box + count that can share a parcel,
opens the popover); otherwise the grey repeat count as before.
⚠ With siblings the chip states the **unshipped** count, not the lifetime one
(«📦 5» would read as five parcels); lifetime moves to the tooltip and popover foot.
⚠ Shopify table only — Movements and the prep workspace keep
`_unshippedSiblingBadgeHtml`, whose payload now also carries `stage`.

### The popover (shared)
`_openShipTogetherPopover` gained a head (icon + «اشحنهم معاً»), numbered rows with
the stage in words (`_shipTogetherStageLabel`), a direction-aware chevron, and —
when the caller passes `data-self` (the Shopify chip) — «هذا الطلب» first, the
combined value and «فتح الطلب». It anchors to the chip's start edge in RTL too.

### Verification
52 browser assertions over the shipped `index.html` (en/ar, light/dark, 1440/390):
card rows, combined 1,665, pay pill, repeat badge, grouped phone, trail, no
horizontal overflow, panel width, single chip with no second mark, popover rows +
open button in view, sibling row → its own quick view listing the first back, and
«تأكيد الطلبين» ticking the chain box. Zero page errors.

---

## Automatic Bosta Settlement — «تسويات بوسطة» / «كشف حساب بوسطة» (Oct 7, 2026)

Every Bosta delivery settles itself a minute after DELIVERED: the real fee Bosta charged is read
from the API, the net enters the vault, and a frozen statement is kept on the order. Older orders
settle by selection («جلب السعر الحقيقي وتسوية»). The Excel importer (`carrier-settlement.service.ts`)
and manual collection are untouched.

### Where Bosta's price lives
`GET /deliveries/:id` → `log[]`. The closing entry carries `actionsList.pricing.{after}.priceAfterVat`;
mid-route changes appear as flattened `pricing_priceAfterVat: {before, after}` (e.g. the hub
reclassifying Normal → Large, 108.30 → 114). **The LAST closing price wins.** Measured: 341/341
Bosta-delivered orders carry it; #2638 = 114.00, matching Bosta's dashboard «مستحقات بوسطة».
`parseBostaPricing` / `decideSettlement` in `backend/src/shared/bosta-pricing.util.ts` are pure.

⚠ **`bostaMaterialFee` is never read.** It is 55 on every order, outside `priceAfterVat`, and absent
from the dashboard — the plan's packaging price, not a deduction (18,755 EGP of phantom expenses).

⚠ **A webhook body is not a substitute** — it may lack `log`. The settlement always re-fetches.
⚠ **Wait 60s** (`autoSettleReadDelaySec`): on #2638 the final price was written 232 ms AFTER the
delivery event. The wait is a `carrierSettlement.status:'pending'` marker in Mongo plus a
minute cron — never a `setTimeout`, so a restart loses nothing. No retry beyond that one read.

### The one rule
`net = remaining − priceAfterVat`. net ≥ 0 → `collect()` with **`opts.carrierActual`** (an internal
argument, never a DTO field), which deducts the fee EXACTLY and credits a cheaper carrier to the
vault as `shipSaving`. net < 0 (prepaid order, or fees > what Bosta collected) → the gap leaves the
vault as one `مصروف` entry. Manual collection still deducts the full billed tariff (unchanged).

Decision table (first match): no price → skip · not delivered → skip · Bosta COD ≠ our remaining
(> 0.5) → review · open conflict / ship issue → review · prior collection → review · overcharge >
`autoSettleReviewLimit` (20, inclusive) → review · else settle. A negative net is NOT a stop.
Approval overrides only the price limit.

**Two review reasons a Bosta reading now clears by itself (owner, Dec 6, 2026)** — measured on the 65
reviews: (1) an overcharge read from the WALLET (`feesSource:'wallet'`, already deducted) settles and
books the gap as shipping loss; only a log price (may still change, e.g. #3320 Normal → Light Bulky
+100 = 213.18 before the wallet deducted) waits. Every one of the 31 wallet-confirmed reviews equalled
the deduction; Bosta's dashboard «تقدير مستحقات بوسطة» (#3320: 82 + VAT = 93.5) is the base price
before re-measuring and insurance — not what is deducted. (2) A customer who paid ONLINE through
Bosta at delivery (`paymentInfo.capturedStatus: SUCCEEDED`, Flash / ValU / Visa) has `cod` 0 and
`cashCycle.cod` 0; `bostaOnlinePayment` adds it to `pricing.cod` (= `carrierCod`), stored as
`carrierOnlinePaid/Method`, and it arrives with the ordinary transfer (owner). 25 of 30 «cod-mismatch»
reviews were this. ⚠ An amount that differs (#3017 paid 910 vs 860) still reviews.
`runDue` re-reads review rows with those two reasons hourly (`trigger:'recheck'`, 10 per run,
`recheckAt`); a row still held keeps its review untouched (no repeat notice). Tests: 5 cases in
`bosta-pricing.spec.ts` (revert-checked). Still held for a person: COD changed by Bosta staff
(#2693 120→1, #2748 789→1, #3047 1624→624, #02636 950→830), COD set to 0 by our own staff (#2725, #3098),
#3017, and #3104 (open conflict).

### Safety
- **Single-flight** via `carrierSettleLock` (top-level string, atomic `findOneAndUpdate`; Mongo cannot
  `$set` inside a null `carrierSettlement`). Stale after 10 min.
- **No retroactive sweep.** `autoSettleSince` is stamped server-side on the first switch-on.
- **Manual collect is refused** while `pending`/`review` (frontend toast + server guard), and
  `confirmCodCollection` excludes any order with an active settlement.
- **Undo** = `TransactionsService.reverseCarrierSettlement` — outflow entry first (by id, via
  `VaultService.removeSystemEntryById`), THEN `reverseCollect`. Order matters: reverseCollect deletes
  the newest تحصيل row. `performCancellation` calls it first and reloads, or its COD reversal would
  subtract the gross COD (510) where the net (396) was booked.
- `reverseCollect` now also restores `shipSaving` and `codCollectionStatus` from the snapshot (old
  snapshots without them are left as they were).
- **Entries are dated**: automatic → delivery date; selection/approval → today (never rewrites a
  closed month).

### «كشف حساب بوسطة» and transfers
Derived on request: + COD collected, − fees, − return-leg fees (`failedDelivery.returnShipCost`
after activation), − transfers, − transfer fees, − booked differences. ⚠ **A Bosta transfer is not
vault income** (each order entered on settlement). `CarrierPayout` books only: the fee as an
approved expense (`رسوم تحويل`, default 25), the return-leg fees not yet in the vault, and — if the
user ticks it — the unexplained difference.

### Frontend
Vault tabs (`switchVaultView`, `_vview`): سجل الخزنة / تسويات بوسطة / كشف حساب بوسطة, shown with
`carrier-settle-view`. Perms: `-view`, `-run`, `-approve`, `-reverse`. `csInvoiceCardHtml` in BOTH
invoice renderers. Settings card in الإعدادات ← الشحن. The failed-delivery dialog pre-fills the return
fee from Bosta (`_csPrefillReturnFee`). Vault choice is per default, per batch, per approval, per
transfer. Reports add `shipSaving` back to profit (backend + both frontend calculations).

### Invoice page: live Bosta data
`GET /carrier-settlements/:txId/bosta-details` reads the delivery LIVE (cached 2 min, read-only,
no customer phone/address) because the stored `bostaRawResponse` lacks `wallet` on most orders.
- **Settlement card** (side column, under الشحن والتسليم): hero = `wallet.cashCycle.deposited_amt`
  (net in the Bosta wallet) with `deposited_at` and `next_cashout_date`; then collected, Bosta fees
  broken down (shipping, insurance, every non-zero extra fee, VAT, discounts/credits), package size,
  tariff and variance. Falls back to the log price when the wallet record is absent.
- ⚠ **Insurance rate comes from `insurancePlanInfo.orderValueFeePercentage`**, not cashCycle's
  `insurance_fees_percentage` — that one is rounded to 2dp (0.005 → "0.01" = a false 1%).
- ⚠ The wallet figure is the authoritative fee: #2205's log says 125.40, the wallet charged 119.70;
  #2191's log says 125.40, the wallet 114.00 after 11.40 of Bosta credits.
- **«من بوسطة» in الشحن والتسليم**: confirmed/delayed, attempt and call counts, last call, hubs,
  package (pieces · type · weight · description), may-open, each attempt (time, courier, hub, COD,
  succeeded/failed with Bosta's `exception.reason`), and package-size changes.

### Round 2 — both cards split into primary / details (Oct 7, 2026)
- **الشحن والتسليم** shows: carrier, الوجهة (zone · governorate on one row), cost, Bosta status,
  the tracking number as a copy button, a **package tile** (`_bszTier` → icon + 4-step scale per
  Bosta size: Normal / Large / Bulky / Heavy, plus weight · pieces · type), and two facts:
  delivery attempts (with the last result) and opening the package. Everything else — pickup
  status (once sent to Bosta), confirmed/on time, calls, hubs, contents, each attempt and size
  changes — sits behind «تفاصيل الشحنة».
- **تسوية شركة الشحن**: the net, then a two-step track (in the wallet → to the bank), collected,
  and «مستحقات بوسطة» as a `<details>` whose summary is the fee and whose body is the breakdown;
  under it the tariff on the invoice with «أقل/أعلى بـ X». The fees are the real cost, so it is
  not printed twice.
- ⚠ **A size change is stated in words** (`_bsdSizeChangeHtml`: «من Normal إلى Light Bulky»,
  «التكلفة من 108.30 إلى 222.30 · زادت 114.00»). The old row had a `←` beside a `→`, i.e. two
  arrows pointing opposite ways, because an Arabic arrow and a Latin price run do not share a
  direction. Do not reintroduce an arrow there.
- Facts row is three icon tiles: attempts · **calls** (accented blue when > 0, moved out of the
  details) · opening the package.
- ⚠ **One collection control for a Bosta delivery.** `_csCollectViaCard(tx)` decides it; when
  true the header's «تحصيل من العميل» (full page AND legacy modal) is not drawn, and the card
  shows «تحصيل وتسوية مع بوسطة» (→ `openCsSettlePreview`) with the expected net
  (`remaining − fees`) and a quiet «تحصيل يدوي بدلاً من ذلك» link (→ `openCollectMovement`,
  which deducts the full tariff). Without `carrier-settle-run` it returns false, so the header
  keeps its button. Keep its condition identical to when the card draws the action.
- ⚠ The open/closed state of both `<details>` lives in `_ivMore` — the live Bosta fetch
  re-renders the whole invoice page, and a bare `<details>` would snap shut.

### Order timeline rebuilt
Steps are collected as specs and ordered by the time each one SHOWS (date-only values sit right
after the previous step of that day). Journey read from `bostaRawResponse.timeline[]` —
`TransitEvents` existed on 0 of 358 orders. Delivery time is `state.deliveryTime`, never «last sync».
New steps: deposit, Bosta settlement (replaces the COD step), failed-delivery close, cancellation.
«تم الإرسال للشحن» is dropped once the shipment log exists. Measured: out-of-order 291/358 → 0/370.

### Verification
22 unit cases (`bosta-pricing.spec.ts`, real #2638 fixture; revert-checked); 41 end-to-end checks
on real services against a scratch DB copy (settle, single-flight, approve, undo, cancel, cron,
transfers); 31 browser checks over the shipped `index.html` wired to the real services (timeline
over every order, tabs, preview, vault switch, review, statement, transfer, settings, English,
dark, 390px). `node dist/main.js` starts. Suite 1115/1119 — the 4 failures are pre-existing
`index.html`-extraction specs (staff-dashboard, shopify-order-edit), identical before this change.

---

## Stock Demand Analysis — Rebuilt Answer-First (Oct 5, 2026)

The «تحليل احتياج المخزون» modal (`#demand-planning-modal`, opened from the Shopify page
and from Movements) was redesigned from a canvas mock-up. **Presentation only** — the
server analysis, `_dpBuildOrderPivot`, the PO dialogs, Excel and print are untouched.

- **Seven KPI tiles became one answer** (`.dpx-hero`): «N من M طلب جاهزين للشحن الآن»
  with one block per order (solid = ready, red stripes = waiting), and beside it what
  to buy, the estimated cost (admin-only, as before) and the purchase actions.
  ⚠ **`_dpBuildOrderPivot()` now runs BEFORE the summary** (its later call was removed) —
  the headline is the pivot's ready/missing split. Past 40 orders the blocks become one
  proportional bar, because 40+ blocks are slivers.
- ⚠ **`#dp-new-po-btn` / `#dp-add-po-btn` moved from the footer into the hero**, with the
  SAME ids: `renderDemandPlanning` still enables/disables them by id after rendering the
  summary. Footer keeps Excel + Print only. «إنشاء أمر شراء» is the primary action;
  «أضِفها لأمر شراء قائم» is a link beside it.
- **Required/available/SKU columns became one coverage bar** (`_dpCoverageHtml`):
  `freeToUse` against `required`, shortage striped red. A negative `freeToUse` draws as
  0 available; the detail row states the deficit in words. Sort on that column uses
  `freeToUse`. The table is 6 columns now — **detail and empty rows use `colspan="6"`**.
- **The calculation is one chain of chips** (`_dpCalcBreakdown`): في المخزن − محجوز =
  متاح │ المطلوب ← الناقص + أمان = يُشترى. Each number is its own chip with the operator
  between, so no sign is mixed into RTL prose. The arrow flips with the language.
- **Notices are quiet lines with a drawn icon** (`.dpx-note`); the leading emoji in the
  `dpNotice*` strings is stripped at render, not edited out of the strings.
- Product placeholder is a drawn icon with the photo laid over it (a failed load removes
  the `<img>`), instead of a 📦 emoji.

Verified in Chrome against the real `index.html`: light, dark and 390px mobile — the
headline, block split and tab counts agree with the pivot, no page errors, no overflow.

**Unlinked orders out of «جاهز للشحن» (Nov 22, 2026).** An order with a line that has no
`productId` showed as «ready» (the server skipped only that line) and was then refused by the
bulk confirm; an order whose every line was unlinked appeared in no tab.
- `analyzeShopify` returns `unlinkedOrders [{transactionId, ref, client, date, orderTotal,
  items[{name, code, qty}]}]` — same rule as `_spValidateBulkSelection` (`!productId`).
- `_dpBuildOrderPivot` skips those orders **before** allocating, so they claim no stock another
  order could ship with; `_dpOrdersPivot.unlinked` feeds a 4th tab «غير مربوط» (hidden when 0),
  amber blocks + a line in the headline, and a link from the unmapped notice.
- Tab: oldest first, one chip per unlinked product with its order count (filters the table;
  passes an index, never the name), «ربط الأصناف» → `editShopifyOrder` (its picker links each
  line). When the edit window closes, `_dpRefreshAnalysis` re-reads the same orders
  (`persistLog:false`) without resetting the window; a linked order moves to ready/short.
  ⚠ For a staff edit that needs approval the order stays unlinked until a manager approves.
- Test: `test/browser/demand-unlinked.cjs` (26).

**Oldest first, all or nothing, three kinds of stock (Nov 22, 2026 — owner's rules).**
- `demand-planning/order-allocation.util.ts` (pure, `allocateOrders`): queue by the order's
  CREATION date (`shopifyCreatedAt`, else `createdAt` — never the last edit), ties by id. An order
  is ready only if every product is covered; otherwise it takes NOTHING (the old per-product
  pivot let a blocked order starve a newer one). Unlinked orders claim nothing. Recomputed from
  live data on every call, so a cancel or a quantity change redistributes by itself.
- Shopify analysis shares stock over **every pending Shopify order** (selected + not), MAIN
  warehouse only (orders are confirmed into MAIN; the bulk confirm reads MAIN). An older unselected
  order claims first → `reservedOlder`. ⚠ This replaces the earlier «selection only» scope.
- Line terms (`stockFigures`): `onHand` = balance before these + held · `reservedConfirmed` =
  confirmed sales still in the warehouse (`saleAwaitingDispatch`) — **display only, already out of
  the balance** · `notSellable` = damaged + lost + inspection (`loadInventoryBreakdown`) ·
  `sellable` = max(0, balance − notSellable) · `freeToUse` = sellable − reservedOlder.
  ⚠ Fixed a double reservation in the سجل المعاملات analysis: other open orders were subtracted
  again although the balance already excluded them (3 + 2 − 4 = «short 1» on a shelf holding 5).
- Response gains `orderPlan [{…, state: ready|short|unlinked, position, items[{qty, missing,
  freeAtTurn}]}]` + `queueSize`; `_dpBuildOrderPivot` reads it (per-line loop kept as fallback).
  Order tabs open oldest first with «الدور N»; the calculation chain names each kind of stock once.
- Live: while the window is open, tx/inventory/shopify events → `_dpScheduleLiveRefresh` (1.5 s
  debounce, one in flight) → `_dpRefreshAnalysis` (`persistLog:false`), «تغيّر توزيع المخزون» when
  the ready set changes; a ↻ button in the header. ⚠ Marking a piece damaged/lost emits no live
  event — the ↻ button covers it.
- `_dpBulkSendReadyOrders` now awaits the dialog (its old listener never attached — the dialog is
  built after an await); sent orders leave via the live refresh. `bulkSendShopifyOrders` sorts the
  batch by creation date before its stock check (`_spCreatedMs`).
- Tests: `test/unit/order-allocation.spec.ts` (9; revert-checked: no all-or-nothing → 6 fail, no
  date sort → 3 fail), `test/unit/demand-planning-fifo.spec.ts` (3, real service over fakes;
  revert-checked: subtracting held again → 3 fail, all warehouses → 1 fail),
  `test/browser/demand-fifo.cjs` (16).

**«يحتاج إجراء» tab (same day).** `confirmBlocks(order, dupRef)` in demand-planning.service.ts
mirrors `ShopifyService.approveOrder`'s refusals, read-only: `cancel-request` · `edit-pending` ·
`item-conflict` · `deposit-review` · `deposit-booking` · `deposit-over` · `divergence` (single confirm
with acknowledgement, never bulk) · `dup-ref` (a transaction already carries the number — the page's
own check). ⚠ Keep it in step with approveOrder, or an order looks «ready» and fails at confirm.
- `orderPlan[].blocks`; a blocked order **keeps its turn and its stock** in the allocation (the reason
  is administrative), but leaves «ready»/«short» for the action tab (unlinked still wins).
- Tab grouped by the most urgent reason (`DP_ACT_ORDER`), each group says what to do; a row shows
  whether its stock is held, other reasons as chips, and one button (`_dpAct`): divergence →
  `approveShopifyOrder`, edit → `openShopifyEditReview` when the order is in memory, else the order
  panel (`openSpOrderPeek`; closing it re-reads the plan). Blue stripes in the headline.
- Live list also listens to `shopify:deposit-changed` and `shopify:order-cancel-conflict`.
- Tests: +1 case in `demand-planning-fifo.spec.ts` (each reason), `demand-fifo.cjs` now 30.
- **Where the difference is**: `orderPlan[].divergence {shopifyTotal, erpTotal, diff, by, at, changes}`
  (`divergenceOf`, from `shopifyDivergence`). The row states both totals and the gap in words
  («النظام أقل/أعلى بـ X» — a bare signed figure reads either way in RTL); «ما الذي تغيّر؟»
  (`_dpDivToggle`) shows who/when + the stored change lines at once, then reads
  `/shopify/orders/detail/:id` once and swaps in `_spDivergenceExplainHtml` (photos) when it has
  something; open rows survive live re-renders (`_dpDivOpen`).

**Assistant suggestions in MSA (same day).** The six chips in `assistant.js` were colloquial
(«مبيعات النهارده», «علينا كام للموردين»…). Now «مبيعات اليوم», «أفضل شهر في المبيعات», «أرباح هذا
الشهر», «المنتجات التي قاربت على النفاد», «المستحق للموردين». `assistant-intent.util.ts` learned
«قارب / وشك / منخفض» (low) and «نفاد» (out); 1 case in `assistant-intent.spec.ts` pins every chip.

**Round 2–3 (same day).** ⚠ The panel carried `direction:rtl`, which reversed every English
sentence; it now inherits the document direction. ⚠ Headers were `text-align:right` while
cells followed the document — alignment is now declared on `th` AND `td` together (measured
0–2px in both languages). The modal is a centred ~1120px window (full-screen only ≤820px).
English plurals go through `_dpPluralW` and `{ordersW}/{itemsW}/{unitsW}` placeholders that
the Arabic strings simply do not use.
- **Loading:** `_dpRunAnalysis` opens the window at once in `.is-loading` with a skeleton
  shaped like the answer, and puts the clicked button in a busy state. ⚠ `_dpLoading`
  makes it single-flight — a second click during the request started a duplicate
  analysis (verified: 1 request). On failure the window closes rather than leaving a
  skeleton standing in for an answer that is not coming. Entry points take the button:
  `openShopifyDemandPlanning(this)`.
- **Tabs:** one `.dpx-ink` underline slides to the active tab (`_dpMoveInk`, measured from
  `offsetLeft`, so RTL/LTR both work); panes fade in. Reduced motion disables both.
- **PO dialogs:** their buttons used `.bd-actions`, whose spacing exists only inside
  `.bulk-discount-panel`, so they sat flush against the items box. Now `.dpx-dlg-actions`.

---

## The Printed Invoice — Rebuilt Again, Customer-First (Oct 5, 2026)

Sheet 1 of `buildInvoiceHtml` was redesigned with the owner from a canvas mock-up
(`.iv-*` classes). The policy sheet, `amountToArabicWords` and every call site are
unchanged. **This supersedes parts of "The Printed Invoice — Rebuilt as an A4
Commercial Document" below** — read the reversals before restoring anything from it.

### A real bug: every sales invoice said «لم يُحصّل أي مبلغ»
`paid` came from `exchangeSalePaidDisplayAmount(tx)`, which returns **`fmtJ()` HTML**,
not a number — so `paid > 0` was always false on a sale. Invoice #2545 (300 deposit
on فودافون كاش, 2,130 due) printed "nothing collected" directly above a balance that
had already subtracted the 300. `paid` is now numeric, using that helper's own
exchange-sale rule. ⚠ **Never compare the output of a `fmtJ`-based helper as a number.**

### Reversed on purpose (owner's decision)
- **The terms strip is gone.** «شروط الدفع» printed the same value as «طريقة السداد»,
  and «رقم التتبع» printed `tx.pickupRef` — the **prep-group** ref (601-12SEP), not a
  carrier tracking number. The shipping zone code (`gov`) is internal. The carrier
  now rides on the address label («الشحن مع Bosta»).
- **The signature block is gone**, and so is the operator's name from the footer —
  an internal fact that stays on the transaction.
- **No «SOULIA» beside the logo.** `_invIssuerHtml` no longer falls back to the brand
  name; a legal name that *differs* from the brand still prints when set.

### What the sheet states now
Logo · title · number/dates row · اسم العميل / الهاتف / عنوان التسليم · items with a
**product photo** (`_pwItemImgUrl`: line snapshot first, then the catalogue), qty,
unit price and total · totals + التفقيط · a **payment strip**: total / paid (+ method)
/ remaining. The chip is derived from the money, never from `payStatus`:
`unpaid` (paid 0) · `partial` · `full` (nothing remaining) · `cancel`.
- The method shows only when something was paid. A purchase settled from supplier
  credit names «الرصيد لدى المورد», never a vault.
- ⚠ **A failed photo removes its `<img>`** and the placeholder icon beneath it shows —
  never a broken-image glyph on a customer document.
- ⚠ **`_invPrintTrigger()` replaced the fixed 400/500ms `print()` timers** in
  `printInvoice` and `bulkPrintPDF`: it waits for the images and the web font, capped
  at 4s so a dead URL can never block printing. A fixed timer printed empty thumbnails.
- Font is IBM Plex Sans Arabic for the whole printed document (both sheets).
- ⚠ The CSS lives inside a JS template literal — **no backticks in its comments.**

### Verification
Five invoices rendered through the SHIPPED functions in Chrome (sale partly paid / fully
paid / unpaid, purchase, cancelled): each fits one A4 sheet, no overflow, no errors, the
correct chip and cells. `amount-to-words.spec.ts` 24/24.

---

## Bosta AWB Prints at Its Real Size — A6 (Oct 5, 2026)

The backend requests `requestedAwbType:'A6'` and re-requests when the cached copy
(`bostaAwbType`) is from an older size. The print side was the gap: the PDF opened in
the browser viewer, whose print dialog falls back to the printer's default paper
(A4) and "fit to page", so the label came out scaled.

`printBostaAwb` now renders the PDF with **pdf.js (cdnjs 3.11.174, lazy-loaded)** at
300dpi and prints from a page with `@page{size:<PDF's own size>;margin:0}`, one label
per page, 1:1.
- ⚠ **The size is read from the PDF, never hardcoded**, then snapped to the nearest
  standard (A6 105×148, 100×150, 4×6", A5, A4) within 1.5mm. PDF points round A6 to
  105.2×148.2mm, and that sliver makes some thermal drivers print a blank second label.
- ⚠ pdf.js gets `bytes.slice()` — it can detach the buffer, and the fallback needs it.
- If pdf.js cannot load (offline), it falls back to the raw PDF as before; the user
  then picks «الحجم الفعلي / Actual size» in the print dialog.
- Verified in headless Chrome on the code in `index.html`: an A6 PDF → `@page{size:105mm 148mm}`.

### «خطأ غير متوقع في الخادم» on print — Bosta's reason was being swallowed
`getAwb` rejected its https promise with a plain `Error` on any non-2xx or unparseable
reply, and the global filter turns every non-`HttpException` into a generic 500. Now:
- `requestAwbPdf` makes one call; `getAwb` converts every failure into a
  **`BadRequestException` carrying Bosta's message** and logs each attempt.
- Per Bosta's docs (`/docs/how-to/print-awbs`): `requestedAwbType` is `"A6"` (Zebra)
  or `"A4"` (original), `lang` is `"ar"`/`"en"`; send trackingNumbers OR ids.
  Attempts: **A6/ar → A6/en → A4/ar**; the type received is cached in `bostaAwbType`
  and returned as `awbType`, and the UI toasts when it is not A6.
- If every attempt fails but an older cached copy exists, that copy is returned.
- 5 cases in `test/unit/bosta-awb.spec.ts`. ⚠ It stubs `require('https').request` —
  `jest.spyOn` on an `import * as https` namespace throws «Cannot redefine property».

### The «جارٍ تحميل بوليصة الشحن…» wait
Measured cold, all in sequence: Bosta ~600ms (first print of an order only) + pdf.js
load 250ms + worker start 290ms + `toDataURL` 120ms. Now:
- **`_awbWarm()`** loads pdf.js and one long-lived `PDFWorker` at idle time, called from
  both templates that draw the «طباعة بوليصة Bosta» button. Render: 643ms → **83ms**.
- The label request and the pdf.js load run **in parallel**; `toBlob` + blob URLs
  replace `toDataURL`; the tab prints when its images load, not on a fixed timer.
- `_awbBytesCache` keeps an A6 label per order for the session (reprint = no request).
- **`createOrder` prefetches the label** 4s after a shipment is created
  (`setTimeout` → `getAwb`, never awaited), so even the first print is a cache hit.
  ⚠ Shipments created before this have no cached label until their first print.

### Print log, reprint warning, and «prepared → Bosta → print» in the prep workspace
- **`tx.bostaAwbPrints [{at, by, byId}]`** (`@Prop({type:[Object]})`), appended by
  `POST /shipping/awb/:id/printed` → `recordAwbPrint`. ⚠ The client calls it when the
  print page is READY (`_awbRecordPrint`), never on fetch — the server prefetches labels.
- One log feeds: the timeline step «طباعة البوليصة» (`stepAwb` in
  `buildOrderTimelineSection`, one sub-line per print, counted in the step badge),
  `_awbPrintedMarkHtml` in `_movShipCell` (عمود الشحن), `_pwAwbChipHtml` on prep cards,
  and the reprint warning (`_awbConfirmReprint` → `showConfirm` with date/by/count).
  `printBostaAwb(id, {skipWarn})` now resolves **true/false**.
- **`_bsfMaybeOffer(o)`** — the `#bsf-overlay` dialog (z 1450): ask → sending → sent
  (tracking + «طباعة البوليصة») → printed → closes ~1.4s after the window regains
  focus. Called from BOTH tick paths (`pucoTickOrder`, `puCardPrepTick`) via
  `setTimeout 0` so the list has already advanced. Only for Bosta orders
  (`carrierCode` integration, or a legacy `shipCo` naming Bosta); an order already
  sent but unprinted opens at the print step; sent + printed → no dialog.
  ⚠ The all-prepared «move to Ready» waits on `Promise.all([savePrepCheck, bostaFlow])`.
  ⚠ The prep keydown listener bails while `#bsf-overlay` or a confirm dialog is open.
- ⚠ **`createOrder` moves the order to `Ready` on the server**, so a prep group can
  hold Preparing+prepared AND Ready orders. `confirmPickup` accepts that mix
  (`mixedPreparedAndReady`, an `$or` filter) and still refuses an unprepared order.
  Locally the sent order is NOT moved to Ready, so it stays in its group.
- Tests: `bosta-awb.spec.ts` (+`recordAwbPrint`), `confirm-pickup-mixed.spec.ts` (3).
  18 browser assertions over the shipped `index.html` (dialog states, A6 label, log
  write, both in-memory copies, no repeat offer, non-Bosta skip, reprint cancel, marks,
  timeline).

### Round 3 — printing moved IN-PAGE; the mark moved to the Bosta column
- ⚠ **The label is printed from a hidden `<iframe>` in this page, never a new tab.**
  With a tab, this window went to the background as the tab opened, Chrome throttled
  it, and the tab sat on «جارٍ تحميل بوليصة الشحن…» until the user switched back.
  `_awbPrintInFrame` writes the label page into the frame, waits for the images to
  decode, calls `print()`, and resolves on **`afterprint`** — that is when the
  «تمت طباعة البوليصة» toast shows and the print is logged. Only the pdf.js-offline
  fallback still opens a tab.
- **`_awbPrepare(id)`** fetches + renders into blob images and is cached as a promise,
  so hover (`onpointerenter="_awbPrepareSoon(id)"` on every print button), the prep
  dialog's «sent» step and the click share one piece of work. Measured: prepared →
  **24ms** click-to-dialog; cold with a 150ms server → ~240ms.
  `_awbForget(id)` drops the cache whenever an order is (re)sent — a new shipment has
  a new label. `_awbPrinting` makes a double click open one dialog.
- The printer mark is in **عمود Bosta** (`.mov-bosta-line` beside `_bostaStatusBadge`),
  no longer in Shipping.
- Dialog motion: the card springs in; between steps its height morphs (`.is-morph`)
  and the new step's parts rise in staggered (`.bsf-in`); the success check draws
  (`pathLength=1` + dash); a send→sending / sent→printing toggle does NOT replay the
  entrance (`.no-enter`). The «printed» step runs a 1.6s bar, then closes. All of it
  is off under `prefers-reduced-motion`.
- 26 browser assertions (adds: no tab opened, image decoded before `print()`, timing,
  toast, confirmed reprint, double click, mark in Bosta not Shipping).

### Round 4 — «سجل الشحنة»: every shipment action in the timeline, live
- ⚠ **The bosta* fields cannot tell the story.** A deletion at the carrier wipes
  `bostaOrderId` (four paths: status-sync 404, a delivery update with `isDeleted`,
  admin «mark deleted», the city-fix tool) and a resend OVERWRITES the tracking
  number — so a deleted-and-resent order looked like it was only ever sent once.
- **`tx.shipmentEvents`** — append-only `{type, at, by?, source?, trackingNumber?,
  bostaOrderId?, prevTrackingNumber?}`, `type` ∈ sent | resent | deleted | cancelled
  | printed. Written by `shipEvent()` in every path: `createOrder` (sent/resent —
  decided BEFORE it clears the fields; a resend records the label it replaces),
  all four deletion paths via **`deletedEventPush()`** (only on the transition INTO
  DELETED, so a repeated sync never duplicates it), `cancelOrder`, `recordAwbPrint`.
  `markAsDeleted` / `cancelOrder` now take the operator's name from the controller.
- Timeline: the print-only step became **«سجل الشحنة»** (`_shipmentLogOf` +
  `_SHIP_EV_META`, an icon per event; red + badge «محذوفة» when the last event is a
  deletion). Rows written before the log existed are reconstructed from what survives
  (current shipment, a DELETED status, `bostaAwbPrints`).
- Prints now carry `trackingNumber`, and **`_awbPrintsOf` counts only prints of the
  current label** — after a resend the new label is not «printed before».
- ⚠ **Live sync was broken for every Bosta event**: BostaService emits `tx:updated`
  with `{ _id }` only, and the socket handler returned when `payload.tx` was missing.
  **`_rtFetchTx(id)`** now refetches (coalesced per id, 250ms), merges into both
  in-memory copies, and repaints the table, an open invoice and the prep workspace.
- Tests: `bosta-shipment-events.spec.ts` (7 — incl. sent vs resent through the real
  `createOrder`, no duplicate deletion), 11 browser assertions (order of events,
  legacy reconstruction, per-label prints, a burst of id-only updates → one repaint).

### A deleted shipment keeps the order where it was (Dec 12, 2026)
- The status-sync 404 path and the `isDeleted` delivery update used to write
  `pickupStatus: 'Ready'` unconditionally, so an order sent from the prep workspace (which
  stays «Preparing» on purpose) jumped out of its prep group into «جاهز للشحن» when its
  shipment was deleted at Bosta. Deleting a waybill does not move the parcel.
- One rule, `shared/bosta-deleted-stage.util.ts` `stageAfterBostaDelete(tx)`: the stage and
  `pickupRef` are left alone; only a «Shipped» order goes back to «Ready» (+ `shippedAt: null`),
  since Bosta deletes only shipments the courier has not collected. `markAsDeleted` and the
  city-fix tool never touched the stage and still don't.
- The board already marks it: «حُذفت الشحنة» chip and «إعادة الإرسال لبوسطة» in the prep workspace.
  ⚠ A deletion because the customer cancelled is NOT a cancellation — cancel the order in the system.
- Tests: 6 cases in `bosta-shipment-events.spec.ts` (both paths × preparing / ready / shipped;
  revert-checked: the old hard-coded «Ready» fails 4).

### Round 5 — the search result states the order's REAL state
- The order chip in the header search was `bostaStatusLabel` alone. A shipment
  deleted at Bosta keeps «محذوف من Bosta» forever, so an order back to Ready (or
  already resent and moving) read «Deleted».
- **`_gsOrderStatus(item)`**: cancelled → «ملغي»; a live shipment → its Bosta status;
  otherwise the order's own stage via **`_puDisplayStatus`** (the Movements-table
  rule — Pending / Preparing / Ready / Shipped / Delivered, or «re-ship attempt N»).
  A deleted / rejected label is a quiet note beside the chip, never the status.
  It reads the **live in-memory row first** (follows socket updates), else the
  fields the server now returns: `orderItem` adds `bostaStatus`, `hasShipment`,
  `pickupStatus`, `deliverySource` (all four search `select`s carry them).
- `_SEARCH_BOSTA_LABEL_EN` and the label→colour map were deleted (no caller).
- 11 browser assertions incl. the reported #1973 pair and a deleted-then-resent row.

## Comments — Clickable Links, @ and Product Mentions (Oct 5, 2026)
- **`renderMentionText(text, {mentions})`** is the one comment renderer (invoice page
  and modal, new-transaction form, Shopify order panel, and now the prep workspace
  thread + customer note, which used bare `esc()`). One tokenizer
  (`_CMT_TOKEN_RE`) → product token | URL | @mention; every other run is escaped.
  ⚠ Links are http(s) only (`www.` → https), trailing punctuation stays outside,
  `target=_blank rel=noopener noreferrer nofollow`, `stopPropagation` so a row's
  own click never fires. `{mentions:false}` for a customer note (`@` means nothing).
- **Product mention = `[📦 Name](product:KEY)`** in the stored text — plain and
  readable wherever a comment is shown raw (notifications, exports), drawn here as
  `.cmt-prod`. KEY is the product code, or `id:<_id>` when the code holds a space
  / `)` / `]` (`_pmpKey`). Click → `cmtOpenProduct` → `openInventoryDetail` (المخزن),
  else the product modal; an item no longer found is struck through.
- **Composer tools** (`_cmtToolsHtml(inputId, ctxId)`): «@» inserts `@` and opens the
  existing people list; the box icon opens **`openProductMentionPicker`** — search
  over `inventoryCache` (live balance «متاح N / نفد»), catalogue fallback; ↑/↓/Enter/
  Esc; inserts the token at the saved caret. On all four composers; the static
  new-transaction form fills its slot (`data-cmt-tools`) on DOMContentLoaded.
- ⚠ `selectMention` now writes into **`_mentionAnchorInput`** (the input that opened
  the list) — the prep composer (`pw-cmt-text-…`) had no @mentions before.
  `pwCommentKeydown` hands ↑/↓/Enter/Esc to the list while it is open (Enter picks
  the first person instead of sending).
- The server stores comment text verbatim (no sanitising), so nothing strips tokens.
- 21 browser assertions: links, `javascript:`/markup/quote injection, chips, «@»
  button + Enter, picker stock/filter/insert, code-with-space → id, chip → المخزن.
- **Round 2:** the composer tools are a labelled bar ABOVE the field
  (`.cmt-bar`: «مستخدم / User», «منتج / Product») — inside the input row they pushed
  the send button onto its own line. The product chip draws its own `<img>` over a
  box icon (a broken URL removes the img), photo resolved with **`_pwItemImgUrl`**
  like the prep workspace — `productThumbHtml`'s own sizing fought the 24px slot and
  rendered a cropped oval. Product = warm/orange tint, person = brand-green pill
  with «@»; the old `.mention-chip` rule (line ~2845) was removed so one definition
  owns it. 9 browser assertions (bar above, send on the row, 24×24 photo loads,
  distinct tints, both buttons, Arabic labels, dark mode).
- **Round 3 — the product preview returns to the comments.** A chip used to call
  `openInventoryDetail`, i.e. `openModal()`, which REPLACES `#modal-overlay` — the
  Shopify comments window lives there, so clicking a product threw the comments away.
  `cmtOpenProduct` now opens **`#cmt-pv`**, its own layer (z 100002) over every modal:
  photo, name, code, stock, price, material / size / colours, and «رجوع للتعليقات».
  Back button, Esc (capture phase + `stopImmediatePropagation`, so the window under
  it does not close on the same key) and the backdrop all close only the preview;
  focus returns to the chip. ⚠ Never route a comment's product click through
  `openModal` again. 10 browser assertions, run inside the real shared modal.

---

## Order Toasts & Sounds — `.stz-*`, Cha-ching, Wood Tap (Oct 5, 2026)

The two live-event toasts were rebuilt from the design canvas, and two sounds replaced —
each chosen by the owner from a listening page before anything in the app changed.

### The assignment toast (`mentionNotifier._toast`) and the status row (`_rtToastEvent`)
The «New task — Order Distribution» toast was a purple gradient box in the **centre of the
screen** printing the server's Arabic sentence verbatim — so the Arabic customer name sat
inside an English sentence and reordered, and `#2695` appeared twice. The «🚚 Delivered: 1
order(s)» pill named no order at all.

Both now live in one region, `#soulia-toast-region`, bottom-end corner (left in RTL), newest
nearest the corner, above the mobile nav below 768px.
- **Assignment card**: order ref + total as the headline, customer · assignee beneath,
  **Dismiss / Open order**, an 8s drain bar. The server body is **parsed** (`_bodyField`
  reads `العميل:` / `الإجمالي:`), never printed as a sentence.
- **Status row**: tone disc (ok / info / warn / bad) + title + «#ref · customer» + optional
  action. `_rtToastEvent` now takes `{tone, icon, title, sub, action:{label, fn}}`; a plain
  string still works for any old caller. `_stzRefsSub(ids)` builds the sub-line.

⚠ **«Open order» goes through `onMentionNotifClick`**, the same routing as the bell list.
The old toast called `showInvoiceDetail(payload.txId)` — but an assignment's `txId` is a
**ShopifyOrder** id, so clicking it opened nothing. Pre-existing bug, fixed here.

⚠ **Auto-close pauses on hover and focus** (`_stzArm`), and hidden cards get `hidden` after
the fade so they stop taking space — `.stz[hidden]{display:none!important}` must stay.

⚠ **`sub` is inserted as HTML** — every value in it must already be `esc()`-ed and wrapped in
`<bdi>`. `_stzRefsSub` does both; a new caller must too.

### Sounds — metal means «new order», wood means «cash moved»
- **New order** (`_chaChing`, called via `_chime('order')` only when the sender is
  «نظام التوزيع» and the first line says «مُسند»): drawer rattle + a register bell struck
  twice. Synthesized in the spirit of Shopify's order sound — **not** Shopify's audio file.
  Other mentions keep their old chimes so the two can be told apart.
- **Vault** (`_cashPlaySound`): two marimba notes, rising for money in, falling for money out.
  The old money-in sound was a cash-register «ka-ching» that **collided by ear with the new
  order sound** — which is why it was replaced. Keep the families apart.
- Both master levels (0.63 / 0.55) are the levels approved in the preview pages. Mutes are
  unchanged: `mentionnotif_muted` and `cash_pulse_sound`.

### Verification
Shipped functions rendered in headless Chrome: both toasts in light/LTR and dark/RTL, no
overflow, hover pause holding past the timeout; both sounds rendered offline with no error
and no clipping (peaks 0.42 / 0.24 / 0.20). **Not yet observed in the logged-in app.**

---

## «سجل عمليات التحقق» Followed the User Onto Every Page (Sep 8, 2026)

Reported as: open الموافقات → «سجل عمليات التحقق» → leave the page, and the OTP
panel stays painted on every page visited afterwards (the screenshot shows it
sitting under الموردون).

### The panel was never inside the approvals page
`#appr-tab-otp-content` was a **top-level sibling** of `#page-approvals`, not a
child of it. Three `</div>` were written where two belong — closing the hub table
wrapper, closing `#appr-tab-hub-content`, and then one extra that closed
`#page-approvals` 76 lines early. The block that followed it was left orphaned
between `page-approvals` and `page-reports`.

⚠ **The markup was perfectly div-balanced, which is why this survived.** Every
page counted `open == close`; the *extra* close was matched by the orphan's own
closing tag. A balance check finds nothing — the only thing that detects it is
asking whether the panel is a **descendant** of the page that owns it.

### Being an orphan is what made it leak
Page visibility is `.page{display:none}` / `.page.active{display:block}` (~line
4919). The orphan carries no `.page` class, so **that rule never applied to it**
and its only hiding mechanism was its inline `style="display:none"`.

`switchApprTab` then does:

```js
qs('#appr-tab-otp-content').style.display = tab === 'otp' ? '' : 'none';
```

⚠ **`''` deletes the inline declaration** rather than setting a value. On a
correctly-nested panel that is harmless — the parent page's `display:none` still
hides everything inside it. On an orphan there is no parent rule to fall back
to, so clearing the inline style left the block permanently visible, on every
page, until a reload. Measured: **327px tall on الموردون, المصاريف and دليل خدمة
العملاء alike.**

Both halves are fixed: the stray `</div>` moved to after the OTP block (which now
closes `#page-approvals`, tagged `<!-- /#page-approvals -->`), and both
`switchApprTab` and `switchCspTab` now write **`'block'`, never `''`** — the
convention `switchMovTab`/`switchInvTab` already follow.

⚠ **`.csp-tab-content` has no CSS rule of its own** either, so `switchCspTab`
carried the identical `''` defect. Its panels *are* correctly nested, so it never
leaked — the change there is defence against the same trap, not a bug fix.

### Verification
- **Before/after in a real browser** (Chrome, the actual `index.html` and the
  actual `switchApprTab`, never a copy) over the reported path: the committed
  build paints the panel at **327px on all three other pages**; the fix gives
  **0px** on all three while keeping it visible on الموافقات.
- **6 tab clicks** (including repeats and revisits): exactly one panel visible
  each time, with the matching `.s-tab.active`.
- The shipped file **loads with no new console error** and `page-approvals` now
  `.contains()` the OTP block — the one measured difference against HEAD.
- Swept the remaining 5 between-page orphans: all are `position:fixed` modal
  overlays or print-template strings, which belong outside a page.

---

## Phone: Drawer Behind the Page, Shopify Head Rebuilt (Oct 13, 2026)

### The menu opened BEHIND the page
Every sticky page head (`.prod/.inv/.cs/.sp-sticky-head`) is `z-index:60`; the mobile
drawer was 50 and its dim layer 45 — so on every page the title, tabs and KPI strip
painted over the open menu. ⚠ **The owner is `navigation-shell.css`** (loaded after
index.html's styles, and it sets `#sidebar` z and `#sidebar-overlay{z-index:…!important}`),
not index.html. Now drawer **90**, overlay **85** (below the header's 100). Its `<link>`
carries `?v=` — bump it when that file changes.

### On phones no sticky head has ever pinned (in Chrome)
`#main` (~line 8690) and `.page` (~line 9030) are `overflow-x:hidden` on phones. That
computes `overflow-y:auto`, so each becomes the sticky element's scroll container — and
neither scrolls (the window does). ⚠ **`overflow-x:clip`** hides the same overflow without
creating a scroll container. Applied only to the Shopify page
(`#main:has(#page-shopify-orders.active)` + `#page-shopify-orders`); the other pages
keep their phone behaviour — switching them would suddenly pin Inventory's 7-tile head.

### Shopify page on a phone
- **The whole head pins** (title, «آخر تحديث», refresh/export, tabs, search) and only the
  order list scrolls — the owner's call. `#page-shopify-orders .sp-sticky-head` is sticky
  under the header, compacted to ~151px (was ~360px): subtitle hidden, 32px actions beside
  the title, tabs as one line of 32px pills, a 44px search field. «آخر تحديث» is hidden
  under 360px. Page padding 20→12px — ⚠ the head bleeds by exactly −12px, so change both
  together.
- Tabs scroll sideways; `switchShopifySubnav` scrolls the chosen pill into view (rect
  deltas — same code in RTL and LTR).
- **Date window** (`.sp-date-popover`): ranges are 32px chips, three per row; both dates on
  one row; 320×143 (was ~330×150 of 40px+ buttons and full-width date fields). ⚠ The
  global phone rule gives every `.btn`/input a 40px+ min-height — that is what made it
  tower; the overrides are `min-height:…!important`. Date inputs keep 16px text so iOS
  does not zoom on focus.
- **Profile menu** (≤640px): a 236px dropdown under the avatar on its side. ⚠ It was
  styled as a full-width bottom sheet with a drag handle while `toggleProfileMenu()` sets
  an inline `top` under the trigger — so a full-width "sheet" hung from the top.
- **«سجل العربون» on a phone** is a card list (`_depLogCardsHtml` in `deposit-history.js`),
  not the table's CSS-stacked rows (9 labelled cells, ~420px per receipt → **81px**).
  Grouped under day headers; amount + status pill; `#order · client`; one meta line
  (time · registered by · ✓ reviewer); a status stripe on the start edge. The card opens
  the details window, the order number opens the order (`stopPropagation`). The vault
  is the icon (name in `title`). ⚠ Times are 24h through `-u-nu-latn`. The desktop
  table is untouched; both are emitted and CSS picks one at 640px. `?v=` bumped on
  both deposit-history links. 29 browser assertions (ar/en/dark/desktop).
- Desktop is unchanged (everything is inside phone media queries).
- Verified: 66 assertions in headless Chrome at 390/320px, ar+en: head pinned with the
  list scrolling under it, the date window / filter list / filters panel / profile menu
  all inside the screen, one-line tabs, drawer on top of the Shopify and Inventory heads,
  no page overflow, no page errors.

---

## Header Presence Dot, First Name + Job Title, Job Title in Comments (Oct 14, 2026)

- **Header avatar carries a presence dot** (`#header-presence` inside `.pt-av-wrap`, on the
  photo's outer bottom corner via `inset-inline-end`; 10px desktop, 9px phone).
  `syncHeaderPresence()` = network up AND `__isOffline` false AND the socket connected —
  green «متصل / Online», grey otherwise. Called from `updateHeader`, socket
  `connect`/`disconnect`, and `showOfflineBanner`/`showOnlineBanner`.
- **The header shows the FIRST name over the job title at every width**, phone included
  (the two phone `#header-name{display:none}` rules were removed, and
  `navigation-shell.css` no longer hides the wrap at 769–950px — `?v=` bumped). Full name
  in `title` and in the profile menu. Both lines ellipsise (150px desktop, 92px phone).
- **`userTitleLabel(u)`** is the one rule for what a person is called under their name:
  `jobTitleLabel(jobTitle)`, else the role, localised (مدير/موظف/مشاهد). The header used
  an English-only role map before.
- **`cmtJobTitleHtml(who)`** adds a small `.cmt-jt` line under the author in all six
  threads: new-transaction form, invoice page, Shopify comments window, prep workspace,
  Shopify quick view (order comments + follow-up trail) and the follow-up timeline. Takes
  a user object or the stored author name (matched with `_pwFindUser`); a free-text author
  matching no account gets no line. ⚠ **Job title only — never the role** (owner's call):
  an account with no `jobTitle` gets no line, not «Admin»/«Staff». (The header still
  falls back to the role, via `userTitleLabel`.) ⚠ `unicode-bidi:isolate`, not `dir="auto"` — `auto`
  threw a Latin title («Customer Service») to the far side of an Arabic panel.
- ⚠ `/users/mentionable` (the user list non-admins load) now returns `jobTitle`; without
  it every staff member saw no titles.
- Verified: 60 browser assertions over the shipped page (1440/860/390/320, ar/en, dark):
  first name + title visible, dot overlaps the photo on the outer edge, online/offline/
  socket states, no page overflow, titles under authors in two real renderers.

## Admin Dashboard — Shipping Table, Duty Card, Team Card Fitted (Nov 9, 2026)

Measured in headless Chrome over the shipped page (1440/1280/1180/1024/390, ar/en, dark).
- **Shipping table (`shipping-command-center.css`)**: it was a 780px table in a 560–660px box
  beside the fixed 264px side column, AND a `max-height:560px` box — two scrollbars, with
  «حالة الشحن» / «إجراءات» off-screen at every desktop width but 1440. Now: no inner vertical
  scroll (pagination already caps 20 rows), `min-width:640`, headers wrap, 8px cell padding.
  ⚠ **Layout is by the zone's width, not the viewport**: children query `.scc-zone` (a
  container cannot query itself) — below 920px the side cards move under the table as a row.
  Below 620px each order is a card (ref + actions / customer + status / carrier / date + age);
  the age moves into the date cell via `.scc-age-inline` (JS), sorting stays in the filter.
  ⚠ Card mode uses `td:nth-child(1…7)` — reorder the columns in `rowHTML` and update it.
- **Duty card («مَن يستلم الأوردرات الآن»)**: a long name ran under the role tag. The name
  wraps on its own line with the shift time at the end, the tag drops to the line below.
  ⚠ **For employees it was crushed to ~126px**: `employee-home.css` makes `.ds-ship-side` a
  2-column grid (for its full-width layout) and that survived inside the 264px column, so
  names printed one letter per line. `.dashboard-v2 .scc-zone > .ds-ship-side` forces one
  column beside the table; the ≤919px container rule (later) restores two when stacked.
  The employee view also inherits `white-space:nowrap` on cells, so `.scc-customer` sets
  `white-space:normal` itself — names wrap instead of pushing the table sideways.
- **Team card («متابعة الفريق», `admin-team-home.*`)**: 741 → ~620px at 1280. The description
  and both counting rules are one `<details class="ath-help">` line (touch-reachable; the
  input keeps `aria-describedby`), totals are single-line tiles, and the person's 5 numbers
  share one `.ath-stats` row. ⚠ `.ath-person-metrics>span` stays 3 — `employee-home.cjs` checks it.
- `employee-home.cjs` already failed before this change: it calls `_syncShipAdminBits()`,
  which no longer exists in `index.html`.

## Deposit Without a Transfer Image — «إضافة عربون بدون صورة تحويل» (Nov 9, 2026)

A small text link under the upload box of «إضافة عربون» opens a form with amount + vault
(+ optional reason). It records the SAME thing as an image receipt after submit: a «معلق»
receipt that a manager approves, and the approval is what moves the vault. Only the photo is missing.

- **Who**: admin, or perm `shopify-deposit-no-image` → directly. Perm
  `shopify-deposit-no-image-otp` → needs a manager OTP (kind `deposit-no-image`), unless
  `settings.depositNoImageSkipOtp` is on (Settings ← الأمان, under purchase OTP). Both perms imply
  `shopify-deposit-upload` + `shopify-orders` (`normalizeRolePermissions`). The rule lives in
  `DepositReceiptsService.createWithoutImage`; the route `POST /shopify/orders/:id/deposit-receipts/no-image`
  only needs a JWT.
- ⚠ **The OTP is bound** to order (`editTxId`), amount (`itemsTotal`) and vault (`txType`), and is
  spent once by `consumeDepositNoImageOtp` (atomic `txId: '' → receiptId`). A failed write gives it
  back. Staff cannot edit an OTP-approved one (`editPending` refuses) — they withdraw and re-add.
- ⚠ **`imageSha256` is `no-image:<receiptId>`, never empty.** The duplicate check and the unique
  identity lock key on it; an empty value made every no-image receipt «the same image». `imageKey`
  is `''` (deleteImage treats it as done). `needsReview` is always true, so auto-approve never books it.
- Display: `noImage` → a dashed «بدون صورة تحويل» tile instead of the thumbnail (`_spReceiptPreviewHtml`),
  a review notice with the reason, the vault note says «بدون صورة تحويل», and the transaction snapshot
  and deposit log carry `noImage`.
- ⚠ `frontend/scripts/build-runtime.cjs` lists route-script tags by their exact `?v=` — bump a
  version there together with index.html, or the shell returns a 500 («Expected one route script»).
  The running `server.js` caches that script, so it needs a restart after editing it.
- Tests: `test/integration/deposit-no-image.service.spec.ts` (10, real Mongo scratch DB).
  Revert-checked: an empty `imageSha256` and a non-atomic OTP spend each fail a case.

## Cascade Reveal — Data Arrival Motion (Nov 9, 2026)

One motion for data arriving on the three data pages: `souliaCascade(container, {count, limit})`
and `souliaCountUp(root, selector)`, beside `revealData` in `index.html`; CSS `.ss-cascade-item`
beside `.ss-reveal`. **Every row visible on screen** rises 4px and fades in (220ms each);
the gap is 20ms but shrinks with the row count so the spread never exceeds 300ms
(`SS_CASCADE_SPREAD`), and numbers inside `count` count from 0 (450ms). Done in ~half a second.
- "Visible" = above the viewport bottom, or above the bottom of the nearest scrolling
  ancestor when a table scrolls inside its own box (`_ssVisibleBottom`). Rows below appear
  at once; the scan stops at the first one. Safety cap 40 rows (`SS_CASCADE_MAX`).
  ⚠ A fixed count (the first version used 8) left the lower half of the screen popping in —
  a day-separator row took a slot too, so only ~5 order rows moved.

- ⚠ **Arrival only** — skeleton → data, or page entry. Search, filters, paging, sorting and
  live updates repaint with no motion. Each call site detects the arrival itself:
  employee KPIs and `sales-overview` check that a skeleton was there; the team card checks
  `.ath-loading`; the shipping table checks for an empty `tbody`; Movements checks
  `mov-nav-pending` (`_movCascadeReveal`); Shopify uses `_spOrdersReveal`, now also set by
  `_setSpNavigationPending(true)`; the Shopify KPI strip checks `aria-busy` going true → false.
- ⚠ `opacity`/`transform` on rows and cards only — **never on `.page`** (a transform there
  becomes the containing block for `position:fixed` popovers).
- ⚠ `souliaCountUp` rewrites **text nodes only**, so `fmtJ`'s `.amt-cur` and `<bdi>` survive,
  and it restores the original text exactly at the end. The old `countUp` (textContent) would
  wipe that markup — don't use it on formatted values.
- ⚠ `#shopify-orders-table-body` is a **wrapper div**; the rows are in its `tbody`.
- One document-level `animationend` listener removes the class, so a later
  `display:none → block` cannot replay the entrance. Reduced motion → nothing moves or counts.
- Verified in headless Chrome: every on-screen row animates (hidden ones skipped), spread ≤300ms, cost 0.5ms,
  markup identical after counting, Shopify rows + 5 KPI tiles on entry and nothing on a
  redraw, Movements entry, employee cards on arrival only, reduced motion inert.
  `shopify-kpis.cjs` fails «today: 3 confirmed» — identical with the committed
  `shopify-kpis.js`, so pre-existing and unrelated.

### Movements revalidation reads as loading, not as half-empty rows
On entry, `mov-nav-pending` still masks the cached figures (`visibility:hidden` on every
cell but ref/date/client — `phase11-navigation-safety.cjs` checks it), but each masked cell
now draws a placeholder bar (`td[data-col]::after`, `visibility:visible`), the KPI strip shows
bars instead of a blank gap, phone/grid cards show three bars, and `#mov-nav-loading` is
screen-reader only. ⚠ `transition:none` on the masked content is required: the items
button, discount badge and TAG button carry `transition:all`, so they faded out late and
floated over empty rows as ghosts — same cause as the Shopify ghosts.

### Shopify KPI strip stuck on its skeleton
Page entry draws KPI skeleton tiles (`_spkRender('loading')`). When the server reply equals
what is already painted (`samePaint`), `_spLoadServerPage` skips `renderShopifyOrders` —
and the KPI redraw with it — so the tiles never filled (seen on the 3rd visit with unchanged
data). ⚠ `_setSpNavigationPending(false)` now redraws the strip whenever `#sp-kpi` is still
`aria-busy="true"`. Verified over 3 consecutive visits.

### Shopify orders jumped back to the first row on every live update
On desktop the orders scroll inside `.sp-table-scroll`, not the window. Any repaint that is
not a single-arrival reconcile rebuilt the wrapper with `innerHTML`, and the new box started
at `scrollTop 0` — so a status change, an assignment or a deposit threw the reader to the
top while scrolling. ⚠ **Every full rebuild goes through `_spRebuildOrderTable`**, which
restores `scrollTop`/`scrollLeft` when `_spTableViewKey()` (page, tab, search, filters,
period) is unchanged; a different view still starts at the top. Verified: live update keeps
1200px, same-view rebuild keeps 900px, next page → 0.

### …and the page moved once the table reached its last row
The box was `max-height: calc(100vh - 340px)`, but the pinned head (title, KPI strip, search)
is ~540px. So the page still had ~200px to scroll: at the last row the wheel passed to the
page and the pinned head slid over the column titles, which looked like the table jumping up.
`_spFitOrderTable()` measures the room actually left (head, pagination, padding) and sets
`--sp-table-max` on `#page-shopify-orders` (the loading skeleton uses it too). It runs after
every table paint, on resize, and when the head changes size (ResizeObserver: KPI strip
hidden, filter chips). When the table fits, `--sp-table-overscroll:contain` keeps the wheel
in the table. ⚠ The app shell leaves every page ~64px of blank window scroll (body is
`100vh` tall plus the 64px header), which is why `contain` is needed even after fitting.
Below ~720px tall the box stays at its 280px minimum and the page scrolls as before.
**Nov 10, 2026 — the page itself no longer scrolls at all** (owner's call: only the table).
`_spFitOrderTable` adds `html.sp-page-locked` (window `overflow:hidden`) and gives the box
exactly the room left, down to 160px. Only when less than 160px is left (a very short window)
does the page scroll again. ⚠ `_doNavigateTo` removes the class as soon as another page is
chosen, and calls `_spFitOrderTable()` at its end — leaving the class set would freeze every
other page. Phones (cards, no table box) are never locked.

## Live Felt Slower Than Local — 240 Revalidations per Page Open (Nov 10, 2026)

Measured on admin.soulia.store: every page open sent **240 requests**, all `304` (unchanged),
each 95–375ms. The live server already speaks HTTP/2 (~72ms connect), so the cost was the
round trips themselves: every `.js/.css` was `no-cache`, i.e. "ask the server first". Locally
a round trip is ~0ms, which is why it never showed there.

- `scripts/build-runtime.cjs` → `stampContentVersions()` rewrites every local `.js/.css`
  `?v=<label>` in the served `index.html` to **`?v=h-<sha256 of the served file, 12 hex>`**
  (runtime/ wins over public/, as in the Dockerfile).
- `nginx.conf` `map $arg_v` gives only those `h-` URLs `max-age=31536000, immutable`;
  everything else stays `no-cache`.
- ⚠ **Hand-written `?v=` labels no longer decide anything on live** — the hash changes
  whenever the file does. They were unsafe for long caching anyway: `app-core.js` kept one
  label across many edits. A URL built inside JS (e.g. `inventory-units.css` in
  `inventory-units.js`) is not stamped and keeps `no-cache`.
- ⚠ Never give a long cache to a URL that is not content-hashed.
- Not verified with `nginx -t` (no Docker on the dev machine) — check the first deploy.
- **Still open:** some actions re-run the whole `loadAllData()` (~15 requests) after a
  write; that is the next cost on live.

### Live events started a request storm (same day)
A second Network capture showed `startup-overview` (146kB, 1.3–4s each) requested again
and again, overlapping, and `shopify/orders/summary-page` cancelled and resent in a loop.
Locally there are no webhooks and one user, so no events, so it never showed.
- `refreshTransactionOverviewSoon`: every `tx:*` event started a new overview 250ms later
  even while one was in flight, and a result that overlapped an event was discarded and
  fetched again. Now **one in flight, at most one per `TX_OVERVIEW_MIN_GAP` (5s)**; events
  during a request mark it dirty → exactly one follow-up. A stale result is still not applied.
- `_spScheduleLiveOrderRefresh`: a live event **no longer aborts** a loading page (an abort
  does not stop the server's work). It waits for it, then runs one follow-up, ≥2s apart.
- Simulated with the shipped functions: 30 events / 30s at 3s latency → 6 overview requests
  and 11 Shopify page requests, max 1 concurrent each, 0 aborts.

### Phase 1 server load (same day)
- **Indexes** — reads that were full collection scans:
  - `Transaction`:
    - `bostaOrderId` and `bostaTrackingNumber`: **every Bosta webhook** looks the transaction up by one of them.
    - `ref`.
    - `carrierSettlement.status`: the minute cron.
    - `pickupStatus`.
    - `createdAt`.
    - `updatedAt+_id`: the 15-second Shopify sync scan filters **and** sorts on it.
  - `FollowUp`:
    - `shopifyOrderId`, `transactionId` and `orderRef`.
    - `reason+status`.
    - Why: `reconcileCustomerCancellations` runs one `updateMany` per customer cancellation **ever recorded**, every minute.
  - Confirmed created by booting `dist/main.js` on a scratch database.
- **`GET /transactions/inventory` is cached for display only** (`shared/read-cache.util.ts`):
  - Single flight, 5-second TTL.
  - A middleware in `main.ts` clears it at the start **and** at the finish of every non-GET request (webhooks included).
  - ⚠ **Internal callers still call `getInventory()` directly** (the oversell guard, a movement's qtyBefore, Shopify approval). Never route a value a write decides on through `cachedRead`.
  - 5 cases in `test/unit/read-cache.spec.ts`. Revert-checked: dropping the clear fails 4.
- **Not changed:**
  - The push dispatch cron runs every second, but it is one indexed query, so it is cheap.
  - `loadAllData()` after an action has only 2 callers: the refresh button and the bulk carrier-statement settle. Both are deliberate.
- ⚠ **Pre-existing, unrelated:**
  - Seed data holds a duplicate product name («Ribbon Storage»), so `dist/main.js` on an **empty** database stops at the seed step.
  - `transactions.service.spec.ts`: 67 tests fail on a mock with no `.db` (`requireWarehouse`).
  - `followup-order-outcome.spec.ts`: 2 tests fail; `_fuRenderCommentThread` is missing from `index.html`.

## QR Label Generator — Pack Batches (Nov 11, 2026)

«مولّد ملصقات QR» (`supplier-labels.js`) can issue a batch as packs: 12 pieces with 6 per pack →
**2 pack labels**, not 12 piece labels. Toggle «طباعة كباكات» + «عدد القطع في الباك» in the new-batch form.

- **Every piece still gets its U identity** (`inventoryunitprelabels`, now with `packId`). Each pack is
  reserved in **`inventoryunitprelabelpacks`** `{_id, batchId, ordinal, barcode 'PK-<ID>', manualCode, quantity, unitIds, state}`;
  the batch carries `piecesPerPack`.
- ⚠ **The pack's manual code (`PK-000123-4`) is reserved at issue time** via `nextPackCode`, so the printed
  code is valid once linked. `initPackCodes` now takes the counter's floor from BOTH `inventorypacks` and
  `inventoryunitprelabelpacks` — otherwise a lost counter would hand a printed code out twice.
- Quantity must divide exactly by the pack size (2–100); the form states the nearest valid totals.
- **Ranges stay in pieces on the server**; a pack batch requires pack-aligned ranges (`assertPrelabelRange`):
  print up to 100 pack labels per request, link whole packs only. The UI asks for pack numbers and converts.
- `packPrelabelOutputs` turns piece outputs into one `isPack` label per pack in all four print/preview paths
  (single range, bulk preview, bulk labels, bulk print). Printing a pack increments every member's `printCount`,
  which is what receiving requires.
- **Linking seals real packs** (`sealLinkedPrelabelPacks`): `inventorypacks` gets the same `_id`, barcode and
  manual code, and each new unit gets `packId` — so the printed label works in the sales/pick scanners at once.
- Receiving: scanning a `PK` label (`prelabelLookup` → `prelabelPackLookup`) links the whole pack; scanning a
  single piece of a pack batch is refused with «امسح ملصق الباك».
- Backup/restore and maintenance lists include `inventoryunitprelabelpacks`.
- ⚠ **«توجد عملية متزامنة أو هوية مكررة» on every new batch** was not the packs: the full restore skipped the
  `_id → ObjectId` conversion for `inventoryunitcodecounters`, so the counters came back TEXT-keyed (686 / 35) and
  the real ObjectId counter read 0 — every new U code collided with an issued one (unique index → 11000). Fixed
  in restore, and `UnitManualCodesService.onModuleInit` / `initPackCodes` now floor the counter at the highest
  issued code + any text-keyed copy, then delete that copy. Test: «repairs a restored code counter».
- Tests: a pack-batch case in `inventory-unit-backend.spec.ts` (issue, refused remainder, pack-aligned preview,
  2 labels, print, lookup by code, refused partial link, sealed pack + `packId`), and
  `test/browser/supplier-labels-packs.cjs` (17 checks, ar/en). ⚠ `supplier-labels-page.cjs` already times out at
  its `.iu-tabs` narrow-width check — unrelated to this change.

---

## Every Piece Scan Names Its Supplier (Nov 13, 2026)

Scanning a piece or pack anywhere states who it was bought from («المورد: X»).
- Server: `InventoryUnitsService.unitSuppliers(units)` / `suppliersOf(units)` read the piece's own
  purchase invoice (`origin.purchaseTransactionId`); the supplier's CURRENT name (by `supplierId`) wins
  over the name typed on the invoice. Returned as `supplier` (+ `suppliers` for a pack of several
  invoices) by `GET /inventory-units/:identifier`, pack lookup, `POST scans/validate`, the picking
  scans (pieces and packs, via `withScanSupplier` in the controllers), customer piece receipt, and on
  each row of `GET stocktake`. A piece with no purchase says «بدون مورد — رصيد افتتاحي / جرد».
- Frontend: one wording, `window.SouliaUnitSupplier.text(result, lang)` in `inventory-scanner.js`, used
  by the scan station message, global-search scanner card, piece actions dialog, new-sale scan
  (feedback + chip tooltip), prep workspace, customer piece return and stocktake.
- Local data: 627/627 purchased pieces resolve to a name; 65 counted pieces state no supplier.
- ⚠ **Exception — the prep workspace (owner, Dec 5, 2026)**: an accepted scan there names the PRODUCT
  (large, bold, `.pw-result-product`), never the supplier, with a short pop (`.is-fresh`, under 650 ms;
  `--pw-fresh-delay` lets a re-render continue it instead of replaying). Also fixed there: the Arabic
  duplicate message «مسجلة بالفعل» played the wrong-product alarm. Test: `pickup-prep-scan-sound.cjs` (66).

## Settings Save Bar — «في تعديلات مش محفوظة · تجاهل · تحديث» (Nov 12, 2026)

The product page's dark save bar (`.prd-savebar`) now also serves the Settings page (`#stg-savebar`,
at the end of `.stg-content`, sticky at the bottom). It covers the four forms that are TYPED into,
each marked `data-stg-form`: `company` (بيانات الشركة على الفاتورة), `print` (سياسة الطباعة),
`perf` (معايير نقاط الأداء), `autosettle` (تسوية بوسطة التلقائية).
- Those forms lost their own «حفظ» buttons and their per-field `onchange` auto-saves; editing shows the
  bar, «تحديث» runs each edited form's OWN save function in turn (payloads unchanged), «تجاهل» asks and
  restores the saved values. Switches elsewhere in Settings still save instantly — they are not forms.
- `STG_BAR_FORMS` (beside `saveSettings`) is the registry: `save` must return true/false (the four
  functions now do), optional `reset`/`extra` (the Bosta card's vault pick is not an input).
- ⚠ Each form's render (`renderSettings`, `_initPerfCriteriaUI`, `renderCsSettingsCard`) calls
  `stgBarBaseline(key)` after filling and **skips the fill while the form is dirty** — a live refresh
  must not wipe typing. `_stgBarQuiet` turns off the forms' own toasts and `renderSettings()` during a
  bar save (one would overwrite another form's pending edits).
- Leaving with edits asks: `navigateTo`, `_navConfirmTarget`, `_routeCurrentHash`, plus the
  `settings` unsaved guard for reload/close. To add a form: mark it `data-stg-form`, add an entry,
  baseline it in its render.
- Verified: `test/browser/settings-savebar.cjs` (20 checks over the shipped functions). Other settings
  browser suites pass; `settings-workspace.cjs` fails on the shipping add-form width (561 > 220),
  unrelated to this change.

---

## New Sale — Every Piece Scanned or «بيع بدون مسح» (Nov 12, 2026)

In the new-sale form (`sales-scanner.js`) a product picked from the list deducted stock with no
physical piece linked. Now each sale line shows «امسح القطعة، أو اختر «بيع بدون مسح»» with
`linked / qty`, the scanned codes, and the buttons «بيع بدون مسح» / «تراجع عن التخطي» — the same
idea as «تجهيز بدون مسح» in the prep workspace.
- `item._saleSkip` = pieces explicitly sold without a scan (clamped to the unlinked quantity by
  `skipped()`); asks «كم قطعة؟» when more than one is open. Merged by `mergeDuplicateTxItems`.
- **Save gate**: `saveTx` calls `SalesScanner.ready()` right after the empty-items check; it
  toasts, scrolls to and flashes the first open line. `attach()` refuses the same state.
- ⚠ **A scanned piece fills the line's unlinked quantity first** (pick product → scan → qty stays 1);
  only extra pieces raise the qty. Once a line is full, a scan replaces a skipped piece.
- ⚠ Removing a scan chip now **unlinks only** — the line keeps its quantity and asks again.
- ⚠ **Frontend rule only**: the skip is not stored on the transaction or checked by the server.
  A user without `inventory-units-view/-allocate` cannot scan, so they mark lines «بدون مسح».
- Test: `backend/test/browser/sales-scan-gate.cjs` (14 checks).

---

## Recent Changes Summary

| Date | Change | Impact |
|------|--------|--------|
| Dec 13, 2026 | «السماح بفتح الشحنة» when sending to Bosta: unticked option in the send dialog / invoice-page / bulk send, 10 EGP «رسوم فتح الشحنة» on the invoice and in the COD (absorbed when fully paid), product photos sent automatically, admins + manager + role key | See "«السماح بفتح الشحنة»" above |
| Dec 10, 2026 | Prep workspace: «طاولة التغليف» at the top of the notes column — the bag fills with each piece's photo, seals on approval and leaves for the next order; packaging suggestion by piece count; progress line per order in the list; whole product photo; «لا تنسَ البوليصة» reminder after a label is printed. Display only | See "Prep Workspace — «طاولة التغليف»" above |
| Dec 10, 2026 | Packaging sizes: Settings ← الشحن ← «مقاسات التغليف» (flyers / boxes + rules), «بيانات التغليف» on the product page (packed L × W × H, weight, rigid), and the bench now suggests the smallest real size that fits the order's pieces | See "Prep Workspace — «طاولة التغليف»" → Packaging |
| Dec 6, 2026 | «خدمة ما بعد البيع»: returns and exchanges moved from a Movements pop-up to their own page under Customer Service — pending requests with approve/reject first, case files with stage filters, report and policy tabs, and «طلب استرجاع / استبدال جديد» as a two-step page (find the invoice, then the form) | See "«خدمة ما بعد البيع» — Returns and Exchanges Have Their Own Page" above |
| Dec 6, 2026 | Failed delivery: customer fault → carrier fee + packaging deducted from the refund and a redelivery fee on its own invoice line; courier fault → full refund, Soulia bears it, carrier-compensation claims; failed waybill fees counted in the Bosta transfer and in profit; a refused cancellation refund no longer leaves the order cancelled | See "Failed Delivery — Who Pays, Redelivery Fee, Carrier Compensation" above |
| Dec 5, 2026 | Returns/exchanges: the request form opens with a 1 KB reply instead of 134 KB + a full stock recount; the replacement list loads apart; steps no longer re-download all transactions; managers approve/reject in one small window from the approvals page or the case | See "Returns / Exchanges — Faster Request Form, Decisions in One Small Window" above |
| Dec 5, 2026 | «هذا الإيصال مستخدم بالفعل» is no longer a dead end: withdrawing the mistaken pending receipt frees it, or it can be sent to the manager for review with a reason; approval refuses while the same money would be counted twice | See "A Receipt Already Used — Two Safe Ways Forward" above |
| Dec 4, 2026 | «السلات المتروكة»: Shopify abandoned checkouts read every 30 s, assigned and announced like orders, followed up by staff (call / WhatsApp with the recovery link / outcome), closed automatically when paid, or turned into a real Shopify order (completed draft, COD) | See "«السلات المتروكة» — Shopify Abandoned Checkouts" above |
| Dec 3, 2026 | Paymob online payments: verified with Paymob and booked as ordinary deposits into a new Paymob vault segment; confirm guard, refunds followed both ways, one fee expense per day, payouts to the bank, Vault ← Paymob tab | See "Paymob — Online Payments Recorded as Ordinary Deposits" above |
| Dec 1, 2026 | Deposit-receipt OCR reads the Arabic InstaPay screen: the precise reader no longer needs English branding, «ce» accepted as the orange EGP, a standalone «انستاباي» after the sender = Instapay | See "Deposit Receipt OCR — the Arabic InstaPay Screen" above |
| Nov 29, 2026 | Sign-in page redesigned: bright white, logo as a faint background mark, mouse-following background, the quote «Little details change everything», official social icons; login logic unchanged | See "Login Page — Bright Redesign" above |
| Nov 29, 2026 | Sign-in page shows the accounts saved on this device (photo + name, «متابعة» → password only), with a «إزالة الحسابات من هذا المتصفح» window; no saved account → the ordinary form | See "Login Page — Saved Accounts «متابعة»" above |
| Nov 27, 2026 | Shopify edit window: «شحن مجاني» switch (customer pays no shipping; confirmed as shipping 0 with the original kept on the invoice record), and an extra discount larger than what Shopify left of the items is refused with a clear message instead of showing «−120» that changed nothing | See "Shopify Edit Window — «شحن مجاني»" above |
| Nov 27, 2026 | Sign-in verification rebuilt: a Google code alone can no longer sign in (password → challenge), admins always verify a new device by Google, email code, approval from a trusted device (number match) or backup code; trusted devices for 30 days actually work now; admin security email; two-step password reset; open user list and open 2FA setup routes closed | See "Sign-in Verification — New Device, Trusted Devices, Email Codes, Reset" above |
| Nov 26, 2026 | «مساعد SOULIA» gets an external assistant (Instinct): a system/external toggle, external questions emailed as `[ERP-CHAT] <chatId>` JSON with retries, replies via `POST /api/v1/assistant/replies` (scope `assistant-write`) drawn with their own badge; body-parser errors now 413/400 instead of 500 | See "«مساعد SOULIA» ⇄ External Assistant" above |
| Nov 23, 2026 | Printed supplier return («مرتجع مشتريات», `buildInvoiceHtml` `isSupRet`): the transaction's `total` is only the cash refund (0 for a debt offset), so the sheet reads the return order (`supplierReturns`, by `linkedTransactionId`): value = return total, «رقم المرتجع SR-…», «اسم المورد», «سبب المرتجع» instead of the machine note, and «تسوية المرتجع» (`_invSupplierReturnSettlementHtml`: value + source invoice, debt offset per invoice from `invoiceOffsets` in red, cash refund + vault, credit, fully/partly settled, green «مديونية المورد بعد هذا المرتجع» = `debtBalanceAfter`) in place of the total/paid/remaining strip. Also every printed code no longer reads «Code Code 32». Tests in `purchase-print-statement.cjs` (54) | index.html |
| Nov 23, 2026 | Supplier «سجل المدفوعات» table rebuilt (`renderSpPaymentsPanel`, `.spx-*`): summary strip (total paid · last payment · most used method), one row per payment — columns date (day month year; weekday + «بواسطة» beneath; «اليوم/أمس» keep the full date beneath) · invoice chips that open the invoice (a split payment shows each invoice's share in its chip, no sub-rows) · amount · method logo + name (right after the amount) · note (never the employee); undo moved to the row's ⋮ menu (whole payment + each part; disabled without the perm). Grouping rules unchanged. `test/browser/supplier-payments-table.cjs` (19) | index.html |
| Nov 23, 2026 | Printed purchase invoice: the payment strip + two detailed tables became one short «كشف حساب مختصر» (`_invPurchaseStatementHtml`): this invoice = total − earlier payments (date · method · amount) − supplier returns − credit/write-off = remaining; supplier account = this remaining + other unpaid invoices − returns held only in the debt ledger = total due; under both, «آخر دفعات السداد للمورد» (last 5: date · method · invoices · amount; from the debt ledger's live payment / advance rows + invoice opening deposits, method read from the payment on its invoice, one split payment = one row; in «هذه الفاتورة» a split payment is stated at its full value + «منها X على هذه الفاتورة»; a split payment from before `batchId` existed — parts on different invoices, same method and day, ledger rows ≤10 s apart — is joined too, e.g. 11/11 فودافون كاش 600 #900020 + 14,400 #900022 = 15,000). Two separate sections: «بيان الفاتورة #ref» (payments, returns, deductions → remaining) and, under a dashed rule, «كشف حساب المورد حتى …» (opens with this invoice's remaining carried over, then other unpaid invoices, ledger-only amounts → total due, then the latest payments). Originally one box read top to bottom (the invoice total is NOT repeated — it is the sheet's «إجمالي المشتريات» above, in ink, and «إجمالي الأصناف» is dropped when equal): payments / returns / deductions → «المتبقي على الفاتورة #ref» subtotal row → «حساب المورد» (other unpaid invoices, ledger-only amounts) → green «إجمالي المستحق للمورد» — the only highlighted figure; returns and supplier deductions in red (`.r.is-neg`). ⚠ The supplier's other open invoices are read from the server via the ledger's `purchase-debt` rows (sourceId), not only from the in-memory list — a paged/stale list missed #900024 (remaining 21) and printed it as «مبالغ أخرى في سجل المديونية +21». Every row splits description | amount with a rule. The invoice page and window now show «خصم مرتجع للمورد · SR-…» in the order summary (`_purchaseOffsetRows`). `test/browser/purchase-print-statement.cjs` (42) | index.html |
| Nov 23, 2026 | Orders Bosta already collected/delivered no longer stay in prep/ready groups: the status sync moves them from any board stage, «نقل للجاهز» leaves them out, the ready window lists exactly the card's orders, and admins get a preview + confirm repair for the stuck ones | See "Orders the Courier Already Has Stayed in Prep/Ready Groups" above |
| Nov 23, 2026 | Purchasing engine (separate service): demand ledger with stockout censoring, 8 backtested forecasts, safety stock / reorder levels, priority by protected margin, simulation vs the 44-day rule; in the assistant as «خطة الشراء الذكية» / «تقرير محرك الشراء» / «ليه مقترح شراء X» | See "Purchasing Engine" above |
| Nov 22, 2026 | Assistant analysis: why sales changed, alerts against the previous 4 weeks, sales speed + run-out dates, reorder suggestions, and a morning report with a header counter for admins | See "«مساعد SOULIA»" → Analysis |
| Nov 22, 2026 | «مساعد SOULIA»: a question panel (header / Ctrl+/) answering sales, today's Shopify orders, profit, best month, stock, orders, suppliers, cancellations and the vault from the same report functions, with sources, permissions and a review log of missed questions | See "«مساعد SOULIA» — Ask About Any Figure" above |
| Nov 19, 2026 | A supplier label that was printed but never received (no piece yet) is now found by its QR, id or reserved «U-» code — in «البحث عن قطعة» (a dashed «غير مسجلة» card with product, label number, print count) and in the header scanner (card + «قطعة غير مسجلة» warning). `InventoryUnitsService.unregisteredLabel()` (read-only); `search()` returns `unregisteredLabels`, a refused `scans/validate` carries `prelabel`. Before, a typed U-code of such a label read «unknown» | inventory-units.service.ts, inventory-scanning.service.ts, inventory-units.js, global-search-scanner.js, inventory-scanner.js |
| Nov 16, 2026 | Expense receipt photos can be uploaded the same way (≤180 KB, Cloudflare R2, `expenses/`) | See "Supplier Invoice Photos Uploaded to Cloudflare R2" above |
| Nov 16, 2026 | Supplier invoice photos can be uploaded (purchase form, edit window, PO conversion): compressed to ≤180 KB like deposit receipts and kept on Cloudflare R2 | See "Supplier Invoice Photos Uploaded to Cloudflare R2" above |
| Nov 15, 2026 | Purchase receiving by scan: scanning pre-printed QR labels builds the purchase lines (pieces/packs), «بدون ملصق» lines get new barcodes, and invoice + vault + stock + barcodes are saved in one transaction; saved session resumes only if the server still agrees | See "Purchase Receiving by Scan" above |
| Nov 15, 2026 | Inventory page rebuilt around «صالح للبيع»: reserved for orders, needs attention, incoming from purchase orders, one state per product, new tabs and ready-first sort | See "Inventory Page — Ready to Sell / Reserved" above |
| Nov 15, 2026 | A piece recorded «مفقودة» can be returned with «تم العثور عليها — إعادتها للمخزون» in its actions window (lost → available, physical possession confirmed, event `found`, loss kept in history). Refused when its loss was already written off the stock (`inventorywriteoffs`, names the adjustment). Same for «تالفة»: «القطعة سليمة — إعادتها للمخزون» (damaged → available, event `repaired`), also refused when its last `returned` event is newer than its last inspection/repair — a damaged customer return never re-entered derived stock. Tests in `inventory-unit-backend.spec.ts` | inventory-units.service.ts, inventory-units.js |
| Nov 15, 2026 | Exchange replacement invoices show the returned piece's value as «رصيد المنتج المرتجع» (already paid on the original invoice) instead of hiding it; the printed invoice no longer prints the remaining as paid | See "Exchange Replacement Invoice" above |
| Nov 15, 2026 | Movements: «استبدال» is its own tab (out of «مرتجعات»); return/exchange rows show paid, remaining and status from their case (refund owed, credit applied, refunded) | See "Movements: «استبدال» Tab" above |
| Nov 15, 2026 | A deposit can be paid on an exchange difference from the case window (same receipt/OCR/approval flow); the waybill COD drops by it and cancelling the exchange refunds it | See "Deposit on the exchange difference" above |
| Nov 15, 2026 | A new order of the same customer can ship inside an exchange waybill: it keeps its own deposit and discount, Bosta collects its remaining with the exchange difference, one settlement closes both | See "A New Order Shipped Inside an Exchange Waybill" above |
| Nov 15, 2026 | «جاهز للشحن»: drag a ready card onto another (or right-click «دمجها في») to merge the groups; refused for another carrier/warehouse, a collected order, or two different Bosta pickup requests | See "Merging «جاهز للشحن» groups" above |
| Nov 15, 2026 | «إجراء على المحدد» in البحث عن قطعة: tick pieces (or «تحديد الصفحة», max 100 — the label-batch selection) → one dialog applies inspect / damage / lost / release / ship / deliver / return / receive-supplier-return to each eligible piece via the same `POST /inventory-units/:id/actions` (own version + operation key per piece). Eligibility comes from each piece's `action-options`; ineligible pieces are skipped and stated, failures listed by U-code. Reserve and supplier-return stay single-piece (need a per-piece choice). Lost needs the count confirmation. Frontend only (`openBulkActions`/`submitBulkAction` in inventory-units.js). `test/browser/barcode-bulk-actions.cjs` (35) | inventory-units.js/.css |
| Nov 15, 2026 | Supplier money fixed: cancel refunds only real cash to its own vault and returns used credit; edits keep a write-off; undo reverses the right payment; approval code is a one-time budget; reverse-collect admin-only; no double payments; supplier change moves the debt | See "Supplier Money — Payments, Undo, Cancel, Edit" above |
| Nov 15, 2026 | A failed delivery attempt (courier retries) no longer asks «did the return reach the warehouse?» — new 'attempt' state with its own endings; the same carrier event is no longer saved twice | See "A Failed Delivery Attempt Is Not a Return" above |
| Nov 14, 2026 | Editing a sale whose Bosta shipment is not picked up yet now updates Bosta too (COD, name, phone, address, notes), confirmed by reading it back; shippingBostaCity no longer dropped on edit | See "Editing an Order Before the Courier Collects It Updates Bosta" above |
| Nov 14, 2026 | «أداء الباقات»: Shopify bundle analytics (sales, saving, profit, margin vs separate sales, broken) in Reports and a «باقات Shopify» Promotions tab; smart bundles are now recorded on each new sale by the server and counted from this change | See "«أداء الباقات» — Bundle Analytics" above |
| Nov 14, 2026 | Invoice edit window «بيانات الطلب»: per-field pencils removed — plain editable inputs (label above, white 42px field, 8px radius, green focus); «كلّمه واتساب» → «مراسلة عبر واتساب» | index.html, edit-window-deposit.cjs |
| Nov 14, 2026 | Settings ← البيانات backup section redesigned: one card with a row per job (restore / import / sync product references), one filled button («إنشاء نسخة الآن»), a translatable file picker (`_bkFileLabel`), and a «منطقة الخطر» card holding delete-backups + wipe. `.bk-*` CSS; ids unchanged (backup-create-btn, backup-select, backup-download-btn, backup-upload). ⚠ `settings-responsive.css` borders every card title — `.bk-head` removes it | index.html |
| Nov 14, 2026 | «مزامنة من النسخة الحية»: a button on the local copy pulls a fresh full copy of live (secret-key export endpoint on live, safety backup first, vault password) | See "Sync the Local Copy From Live" above |
| Nov 14, 2026 | «تحضير هذا الطلب» stays locked (grey, piece counter) until every piece is scanned or «تجهيز بدون مسح», then unlocks with a tick animation; approve → Bosta dialog as before | See "«تحضير هذا الطلب» locked until every piece is handled" above |
| Nov 14, 2026 | Prep workspace: header is two quiet lines + a solid «تحضير هذا الطلب» button, scan station one row; products start ~200px higher | See "Compact order header + one-row scan station" above |
| Nov 14, 2026 | Prep workspace bottom bar compacted: one «بوسطة | tracking» chip + icon buttons (print, invoice, ⋯); preview / copy / TAG / new group / back to pending moved into «⋯» | See "Send to Bosta later + exchange labels" above |
| Nov 14, 2026 | Prep workspace: «إرسال Bosta» for a prepared order sent «later», «أُرسل لبوسطة» + tracking once sent; exchange replacements can print their Bosta label (gates required bostaOrderId, which exchanges never get); sort chips became one «ترتيب» menu | See "Send to Bosta later + exchange labels" above |
| Nov 14, 2026 | Prep-group workspace: quick sort chips — waiting longest / newest / highest / lowest value / quickest to pick; auto-advance follows the sort | See "Quick sort inside a prep group" above |
| Nov 14, 2026 | «قيد التجهيز» right-click menus: an order → new prep group / TAG / back to pending; a group → open / TAG all / merge into / back to pending; TAGs (same as Movements) shown as pills on the cards | See "Right-click menus + TAGs on prep cards" above |
| Nov 14, 2026 | «قيد التجهيز»: drag one prep card onto another to merge the two groups (confirm first; target keeps its note/carrier, prepared ticks kept; refused if the dragged group changed meanwhile) | See "Merging Prep Groups" above |
| Nov 14, 2026 | Invoice edit window: fields locked until their own pencil and sized to content; a deposit card (vault logos, receipts, waiting requests); another deposit can be added to a confirmed sale through the same receipt / no-image dialogs, approved by a manager | See "Invoice Edit Window — Locked Fields, Deposit Card" above |
| Nov 14, 2026 | Editing a confirmed sale follows the Shopify edit window's rules (bundle lock/break, discount outside the bundle, acknowledged difference from Shopify, asked before the request is stored); bundle lines show their own price struck, summaries show the bundle savings, new «layers» icon, bundle shown in prep and pickup cards | See Phase 2 «Invoice edit» above |
| Nov 14, 2026 | Shopify bundles made easy to spot: one violet accent for the heading and its parts (one block), a «باقة» chip in the Shopify and Movements order lists, headings in the Movements items popover, a plain lock line in the edit window, violet rail on the printed invoice | See Phase 2 «Look» above |
| Nov 13, 2026 | Shopify quick view: «تحضير وشحن» is back at the bottom of the window (`.sp-pk-foot`, calls `approveShopifyOrder`) — the footer had been dropped, so an order could only be confirmed from its table row. Shown only for a pending, uncancelled order without a cancel request and with `shopify-prepare-ship`. `test/browser/shopify-peek-prepare-ship.cjs` (15) | index.html, shopify-order-peek.css |
| Nov 13, 2026 | «تحضير وشحن» on an order edited away from Shopify's total only showed «إجمالي الطلب في النظام … يختلف عن Shopify» and could never be confirmed: `HttpExceptionFilter` kept `code` and details only for `PURCHASE_RECEIPT_RECONCILIATION_REQUIRED`, so `SHOPIFY_DIVERGENCE_ACK_REQUIRED` (and BUNDLE_*/UNIDENTIFIED_* codes) reached the page as plain text and the acknowledge dialog never opened. The filter now passes every coded error's fields (standard fields still win). `test/unit/http-exception-filter.spec.ts` (3, revert-checked) | backend core |
| Nov 13, 2026 | Arrows in Arabic: «→» inside Arabic text renders reversed, so every from/to and before/after arrow now follows the UI language (`_dirArrow()` in index.html, `_spEditArrow`/`_spEditPair` in shopify-edit-approvals.js — ← Arabic, → English); range/sort chips, filter-drawer separators, period label, warehouse moves and guide examples fixed. Values beside the arrow are isolated (FSI…PDI / `<bdi>`) because a Latin product name before them flipped the arrow back. Edit-details window: drawn SVG arrow on the value line | index.html, shopify-edit-approvals.* |
| Nov 13, 2026 | Printed supplier invoice: re-reads the invoice before printing (`_invRefreshForPrint`, both `printInvoice` and `bulkPrintPDF`), lists every payment on it (`_invPurchasePaymentsHtml` — deposits, payments, split-payment parts, credit, write-off; rows always sum to total − remaining), and adds a supplier statement (`_invSupplierStatementHtml`: the supplier's unpaid invoices, refetched, + total due from the debt ledger, with the gap explained). ⚠ never put class `num` on a `<td>` — it is `inline-block` and breaks the table | `buildInvoiceHtml` |
| Nov 13, 2026 | Edit window, purchase: new lines take THIS supplier's price reliably — `_editLoadSupplierPrices` loads the supplier list when it is missing (a name-only invoice found no supplier), redraws an already-open picker when the prices land, reloads on a supplier change in the window; each picker row is tagged «سعر المورد» / «سعر الكارت» | index.html |
| Nov 13, 2026 | Edit window: the product picker of a PURCHASE sometimes showed sell prices + «Stock in». On Movements `transactions` is only the server page, so a live reload could drop the invoice being edited; every `transactions.find(_id === editTxId)` (16) now goes through `_editTx()`, which falls back to `_editTxRef` (set in `openEditMovement`). ⚠ Never look up the edited invoice with a bare `transactions.find` | index.html |
| Nov 13, 2026 | Editing a purchase sometimes refused «يجب اختيار مورد من القائمة قبل الحفظ»: `_buildEditSupplierField` matched the supplier by exact name only, so the hidden select stayed empty when the supplier list was still loading, the name differed by spaces/case, or the supplier was renamed. Now matched by `supplierId`, then trimmed name, else the stored name is kept as its own option; the error opens «بيانات الطلب» | index.html |
| Nov 13, 2026 | Barcode receipt cards count PACK labels when the line's pieces are sealed into packs (30 pieces × 6 → «اطبع 5 ملصقات باك» `0 / 5 باكات`, then «تمت طباعة ملصقات الباكات»), with a note «30 قطعة في 5 باكات × 6 قطع» + loose pieces. Server adds `lines[].packs {count, pieces, printed, piecesPerPack, loose, loosePrinted}` to purchase receipts | inventory-units.service.ts |
| Nov 13, 2026 | Barcode receipt cards: print state is now a pill — «تمت طباعة الملصقات» solid green + check, «لم تُطبع بعد» / «طُبع جزء منها» amber + printer, count shown as `18 / 18` (`.iu-print-tag` in inventory-units.css). Both used to be near-identical pale green | inventory-units.js |
| Nov 13, 2026 | Supplier «سجل المدفوعات»: one row per payment; a split payment («سداد دفعة») is one row with its parts underneath (each with its own undo, plus «تراجع عن الدفعة كلها»). New split payments carry `payments[].batchId` (`CollectTransactionDto.batchId`); older ones are tied by same day + method only when every part is on a different invoice. The orange «دفعات موزعة» panel is no longer drawn | `renderSpPaymentsPanel` |
| Nov 13, 2026 | Full restore of any backup taken before Nov 12 was refused («Inventory units/events exist…»): those backups lack the newer label/pack/transfer collections. `fillLaterInventoryDatasets` (inventory-unit-maintenance.ts) now treats them as empty in a FULL restore (live copies are wiped with the rest); core datasets stay mandatory, partial restore/reset stays blocked | 23 of 25 local backups were unrestorable → all 25 pass |
| Nov 13, 2026 | Access is granted by roles only: the user window picks a role and shows a summary (no per-user checkboxes), any admin manages roles, nobody changes their own role, old accounts move onto roles after a preview; fixed the managed-role check refusing startup data to role-assigned accounts | See "Access Is Granted by Roles Only" above |
| Nov 13, 2026 | «بيانات المرتجعات» in the supplier profile: documentation-only return statements (SR-00001) with several items, reasons, photos, statuses, history and a printable A4/PDF sheet; touches no stock, ledger, vault or cost | See "«بيانات المرتجعات» — Supplier Return Statements" above |
| Nov 13, 2026 | FIFO phases 1–2: pure FIFO cost-layer rules (19 tests) and a read-only historical preview report on a scratch copy (opening stock candidates, shortfall cases, monthly profit and stock value before/after); nothing live changed | See "FIFO Cost Layers — Phase 1 + 2 Only" above |
| Nov 12, 2026 | Promotions moved out of Settings into its own page under الأصناف: control of every price offer (stop, start now, bulk stop, new offer with product picker), restyled codes/bundles/tags tables, a persisted audit log, and six `promotions-*` permissions on both layers | See "«العروض والخصومات» — Its Own Page" above |
| Nov 12, 2026 | New sale: each line must be scanned or marked «بيع بدون مسح» before saving; a scan links to the picked line instead of raising the quantity | See "New Sale — Every Piece Scanned" above |
| Nov 12, 2026 | Settings got the product page's «unsaved changes» bar: company details, print policy, performance points and Bosta auto-settlement save together via «تحديث», «تجاهل» restores, leaving asks | See "Settings Save Bar" above |
| Nov 12, 2026 | Approved deposits are mirrored to Shopify order metafields custom.deposit_amount / remaining_amount / deposit_method / deposit_date through a retrying queue (off until enabled in Settings) | See "Deposit → Shopify Order Metafields" above |
| Nov 12, 2026 | The card's supplier field became the primary supplier, stored once in the supplier-price table (rename/delete/first purchase keep it in step); editing a purchase after part of it sold now recalculates the average in date order; negative stock adjustments without identified pieces need a written reason + confirmation | See "Primary supplier" and "Final requirements" above |
| Nov 12, 2026 | Moving-average cost from purchase invoices (step 3): new sales are costed at the average after supplier discounts, stock is valued at it, and the product card shows it with a change log | See "Frozen Sale-Line Cost, Average Cost & Supplier Prices" above |
| Nov 12, 2026 | Sale-line cost frozen on the invoice (steps 1 & 2 of the profit fix): old lines frozen by a backfill endpoint, every new sale / Shopify confirmation / edit / return saves its cost, so editing a product's purchase price no longer rewrites profit; supplier prices per product (card table + purchase-form prefill) | See "Frozen Sale-Line Cost & Supplier Prices" above |
| Nov 11, 2026 | QR label generator: a batch can be issued as packs (e.g. 12 pieces, 6 per pack → 2 pack labels); linking at receipt seals real packs under the printed PK codes | See "QR Label Generator — Pack Batches" above |
| Nov 10, 2026 | Shopify orders page: the window no longer scrolls — only the orders table scrolls | See "Cascade Reveal" → "…and the page moved once the table reached its last row" |
| Nov 9, 2026 | Shopify orders table sized to the room left under the pinned head, so reaching the last row no longer scrolls the page and hides the column titles | See "Cascade Reveal" → "…and the page moved once the table reached its last row" |
| Nov 9, 2026 | Shopify orders no longer jump to the first row on live updates (the inner table scroller kept its position only on single-arrival repaints); Movements reload shows placeholder bars instead of half-empty rows and ghost buttons | See "Cascade Reveal" → the two subsections |
| Nov 9, 2026 | Cascade Reveal: the dashboard, Movements and Shopify orders animate data arrival (every on-screen row rises, KPI numbers count up) once, never on filters or live updates; Shopify page entry shows the table skeleton instead of hiding the old table under «جارٍ التحميل…» | See "Cascade Reveal — Data Arrival Motion" above |
| Nov 9, 2026 | «إضافة عربون بدون صورة تحويل»: amount + vault without a photo, still approved by a manager; staff need a manager OTP unless Settings turns it off | See "Deposit Without a Transfer Image" above |
| Nov 9, 2026 | Admin dashboard: shipping table fits without sideways or inner scroll (phone = cards), duty card names no longer spill, team card ~120px shorter | See "Admin Dashboard — Shipping Table, Duty Card, Team Card Fitted" above |
| Oct 14, 2026 | Shopify KPI strip: the five period tabs + custom-dates bar became one calendar icon beside «Report» with a small menu | See "Shopify Orders — Period KPIs + Report Image" above |
| Oct 14, 2026 | Header: green/grey presence dot on the avatar, first name + job title shown on phone and desktop; comment threads show each author's job title in small type under the name | See "Header Presence Dot, First Name + Job Title" above |
| Oct 13, 2026 | Shopify orders page: period KPI strip (Today / Yesterday / Last 7 days — received, confirmed (incl. shipping without deposit), follow-up, cancelled, confirmation rate) and a «تقرير» button that makes a shareable report image + copyable text | See "Shopify Orders — Period KPIs + Report Image" above |
| Oct 13, 2026 | Shopify quick view compacted, follow-up first: customer moved into the head, then follow-up → comments → delivery → items → payment; follow-up facts as chips, readable threads, striped «in review» deposit on the meter, one footer action; fixed the blank Vrobo button | See "Shopify Quick View — Compact, Follow-up First" above |
| Oct 13, 2026 | Phone: the side menu opened behind every sticky page head (z 50 vs 60) — fixed in navigation-shell.css; Shopify page on phones: compact head (title, refresh, tabs, search) stays pinned while only the list scrolls, tabs became one line of pills, date window and profile menu sized for the phone | See "Phone: Drawer Behind the Page, Shopify Head Rebuilt" above |
| Oct 13, 2026 | Staff announcements: admins send a typed message to all or chosen employees from Settings ← الإعلانات; recipients get a popup until acknowledged, an instant Web Push, and a «الإعلانات» tab in the notification centre; read status per recipient; can be scheduled for later and cancelled before it goes out; announcement push cannot be switched off per type | See "Staff Announcements" above |
| Oct 7, 2026 | Shopify quick view redesigned: one column of section cards (customer → ship together → payment → items → follow-up), the 760px sibling rail replaced by an «اشحنهم معاً» card with «تأكيد الطلبين»; the table's «طلبان» pill + box icon merged into one chip | See "Shopify Quick View Redesigned" above |
| Oct 7, 2026 | Automatic Bosta settlement: each delivery books the net of Bosta's real fee a minute after DELIVERED; older orders settle by selection; review queue over a 20 EGP overcharge; «كشف حساب بوسطة» with transfers and fees; order timeline reordered by real time (291 → 0 out-of-order) | See "Automatic Bosta Settlement" above |
| Oct 5, 2026 | Stock Demand Analysis rebuilt answer-first: «N of M orders ready» with per-order blocks + what to buy and the PO button, a coverage bar per product, the calculation as one chip chain; presentation only | See "Stock Demand Analysis — Rebuilt Answer-First" above |
| Oct 5, 2026 | Printed invoice redesigned customer-first: product photos, a total/paid/remaining strip with a payment chip derived from the money; removed the terms strip, signatures and duplicate brand name; fixed every sale printing «لم يُحصّل أي مبلغ» (paid was fmtJ HTML compared as a number) | See "The Printed Invoice — Rebuilt Again" above |
| Oct 5, 2026 | Order toasts rebuilt (assignment card + status row, bottom-end, no emoji, real order/customer named) and «Open order» fixed — it opened a ShopifyOrder id as an invoice; new-order sound → cha-ching, vault sound → wood tap so the two never collide | See "Order Toasts & Sounds" above |
| Oct 5, 2026 | Shopify orders: product photos finally render (they read an image field inventory never has), stock badges + have/need popover, optional phone line, wider search, and the order # opens a quick view with the follow-up trail instead of leaving the page | See "Shopify Orders — Photos, Stock, Phone Toggle, Order Quick View" above |
| Sep 8, 2026 | «سجل عمليات التحقق» stayed painted on every page after being opened once — the panel was an orphan outside `#page-approvals` (one stray `</div>`), so `.page{display:none}` never covered it and `style.display=''` left nothing to hide it | See "«سجل عمليات التحقق» Followed the User Onto Every Page" above |
| Sep 8, 2026 | Prep workspace: the customer note lost its permanent amber tint, comment timestamps became short and language-aware (`now · 25m · Sat 20:23`) and moved under the text, and author photos were fixed — a comment stored under a username never matched its author, and the mention card showed a generic @ icon instead of the sender | See "Round 7 — ملاحظة محايدة، وقت مختصر" above |
| Sep 8, 2026 | Prep workspace: notes/comments moved into their own scrolling side column (`.pw-body2`) — they used to span the full header width while the area beside the items sat empty — and the @mention path from the new composer was verified end to end | See "Round 6 — عمود جانبي للتعليمات" above |
| Sep 8, 2026 | Prep workspace: un-collapsed the notes — a packing instruction behind a click is an instruction that did not arrive — plus a compacted header (name+phone on one line, status/carrier/employee as plain text, chips kept only for money) and an inline comment composer on the same path as the invoice | See "Round 5 — التعليقات مرئية دائماً" above |
| Sep 8, 2026 | Prep workspace: product photos never rendered (every line read the empty `imageUrl` snapshot instead of falling back to the live catalogue), and the notes/comments panels were moved out of the header body into a small amber-tinted `<details>` chip so the picking grid leads | See "Round 4 — product photos, comment photos, notes into the header" above |
| Sep 8, 2026 | Shopify table: the الإجراء cell was 176.5px of controls in a 148px column and overflowed at every viewport but one; the header applied Latin uppercase + letter-spacing to Arabic (breaking its cursive joins); tags all rendered as one grey pill; the الخصم column reserved 124px for a badge that usually renders 43px (the code is now a fixed-width mark, column 124→84, applied to سجل المعاملات too); and the الأصناف popover closed when you scrolled it | See "Shopify Table — Action Column, Discount Badge, Header Type, Tag Tone, Items Popover" above |
| Sep 8, 2026 | Shopify page: added a standalone «مميّزة» (starred) filter that intersects the four operational filters instead of replacing them, and fixed the date-filter popover, which was clipped by the table card's `overflow:hidden` AND trapped by `.page`'s animated transform | See "Shopify Orders — Operational Filters + Shared Columns" above |
| Sep 8, 2026 | Shopify page: replaced the KPI strip + status chips + priority row with four operational filter cards that each carry their own KPIs (مدفوع ديبوزت / بدون عربون / ملغية / متعطل على المخزون), and folded الأصناف / الشحن / الخصم into the components سجل المعاملات already uses | See "Shopify Orders — Operational Filters + Shared Columns" above |
| Sep 8, 2026 | Prep Group Orders rebuilt as a two-panel picking workspace: large product images and an unmissable read-only QTY replace a 6-column table whose qty was a pill between two prices; ↑/↓ order navigation; the modal now uses the viewport | See "Prep Group Orders — Rebuilt as a Picking Workspace" above |
| Sep 8, 2026 | Dashboard opened on a white page: the splash faded on a 1.6s timer unrelated to the data, `bostaRawResponse` was 77% of the boot payload (9.45→1.68 MB), and two awaits blocked the first paint; plus staged reveal animations and an «آخر تحديث» button | See "The Dashboard Opened on a White Page" above |
| Aug 28, 2026 | Four of six registered Shopify webhooks were being thrown away with 200 OK; plus the address of an already-shipped order was silently overwritten on the invoice while Bosta still held the old one | See "Shopify Webhooks — Four of Six Were Thrown Away" above |
| Aug 28, 2026 | Rebuilt the printed sales/purchase invoice as a formal A4 commercial document: real issuer block (7 new company settings), التفقيط, signature block, declared `@page` geometry, repeating table header, and the terms already stored but never printed | See "The Printed Invoice" above |
| Aug 28, 2026 | Fixed the date-window bug the drill-down exposed: `date` is stored as a full ISO timestamp on 63% of transactions, and bytewise `<=` dropped the last day of every report period (June purchases read 22,860 instead of 61,300). Six read sites + two day-bucketing defects; measured purely additive (+1 row, −0) | See "The Date-Window Bug" above |
| Aug 28, 2026 | KPI cards المصاريف / المشتريات / المرتجعات now open the rows behind their number, each list ending in a proof line that it sums to the card; its proof line immediately exposed a real backend date bug (fixed, row below) | See "KPI Drill-Down" above |
| Aug 28, 2026 | Backup restored no employee accounts — `users` was captured then skipped by both restore paths, so a restore produced full history with no logins and a Performance Hub of unresolvable ids; plus a nightly 3 AM auto-backup (there was none) keeping the last 10 | See "Backup Lost Every Employee Account" above |
| Aug 28, 2026 | Carrier registry: shipping company became a stable `code` bound to every sale, the tariff is frozen on the transaction, and Shopify's confirm dialog now asks which carrier ships the order — it never recorded one, so the whole Shopify volume sat in the «غير محدد» bucket of a shipping report that was already written | See "Carrier Registry — `CARRIERS`" above |
| Aug 28, 2026 | Structured cancellations: both cancel paths (شوبيفاي / سجل المعاملات) now take a coded reason from one shared list instead of free text, the dialogs state the vault/stock impact before the click, and a new «الإلغاءات» reports tab counts reasons and separates cancelled-before-entry from cancelled-after | See "Structured Cancellations" above |
| Aug 27, 2026 | Vault entries on edit now follow cash actually settled (`deposit`) instead of `payStatus` — a zero-total invoice saved as «مكتمل» and deducted its full new total on the next edit for a payment that never happened (#900001) | See "The Vault Followed `payStatus`, Not Cash" above |
| Aug 9, 2026 | Shopify orders now write to سجل حركة المخزون — `approveOrder` bypassed `TransactionsService.create()`, so the stock balance moved but no movement row was ever logged; plus an admin backfill for affected refs | See "Shopify Sales Were Missing From سجل حركة المخزون" above |
| Aug 8, 2026 | Fixed the deploy-breaking crash: a nullable `@Prop` with no `type` killed NestJS at module load, so every request — including login — failed while the build reported success | See "A Nullable `@Prop` Without `type` Kills the Whole API" above |
| Aug 8, 2026 | Trust hardening: "failed to load" split from "no data" (`LOAD_FAIL`), silent @mention failures surfaced, `beforeunload` added app-wide, product modal given real unsaved-changes protection, boot cut from 8 sequential round-trips to 1 | See "Trust & Data-Loss Hardening" above |
| Aug 8, 2026 | `NAV_TRAIL`: back buttons now name and return to where you actually came from, replacing hardcoded destinations; the three one-way links (Shopify→متابعة, vault→invoice, ledger→vault) got a return path | See "Navigation Trail — `NAV_TRAIL`" above |
| Aug 8, 2026 | Reports charts rebuilt on `REP_VIZ`: validated light/dark palette, two 3-bar charts → one waterfall, and «المنتجات الراكدة» fixed — it could never contain a zero-sale product | See "Reports Charts — Rebuilt as a Design System" above |
| Aug 8, 2026 | Customer returns Phase 0: wired the dead validation service, bounded the refund, made reversal visible to reports, allowed partial returns, and stopped damaged goods re-entering stock | See "Customer Returns — Phase 0 Hardening" above |
| Aug 8, 2026 | Nine job permission presets (`JOB_TEMPLATES`) replace the strip that duplicated the role cards; job titles get Arabic labels + optgroups with English values preserved | See "Job templates" / "Job titles" above |
| Aug 8, 2026 | Vault log table 11 → 9 columns: duplicate `SEGMENT` merged away, running balance added (admin-only), backdated entries revealed, amount made the hero column, header/body fully localized | See "Vault Log Table — Rebuilt Around the Amount" above |
| Aug 8, 2026 | User modal rebuilt: fixed head/foot + two tabs, role cards replace a `<select>` whose option icons never rendered, permission modules tinted by grant state | See "User Modal — Rebuilt as a Three-Band Frame" above |
| Aug 7, 2026 | Supplier account permissions: 12 fine-grained `suppliers-*` perms; closed the unguarded supplier-payment endpoint; tabs hide, actions disable | See "Supplier Account Permissions" above |
| Aug 7, 2026 | Purchase settled from supplier credit is now stated on the invoice (both renderers) instead of showing a fabricated «كاش» payment | See "Supplier Credit on the Invoice" above |
| Aug 7, 2026 | Product modal no longer closes on backdrop click (X/Cancel only) + "نسخ الصنف" duplicate action | See "Product Modal — Dismiss Lock & Duplicate" above |
| Aug 7, 2026 | Product palette 9 → 31 colors (Orange/Burgundy/Dark Green/Off White/Baby Blue + 17 more) and a new `features` multi-select (Waterproof, Anti Slip, …) | See "Product Palette & Features" above |
| Aug 7, 2026 | Global search relevance ranking — scored engine replaces boolean match + hardcoded section order; fixed 50-result DB-order truncation | See "Global Search — Relevance Ranking" above |
| Aug 6, 2026 | Offline archive export ("نسخة كاملة") on all 20 resources — multi-sheet Excel; fixed dead `exportToExcel` + clients-CSV OTP bypass | See "Offline Archive Export" above |
| Aug 6, 2026 | Forced update dialog on every deploy — CI-driven `/version.json` + `no-store` on the shell | See "Forced Update on Deploy" above |
| Aug 6, 2026 | Categories permissions: 6 fine-grained `categories-*` perms, 17 backend routes guarded, deep-link + popstate perm holes closed | See "Categories Permissions" above |
| Aug 6, 2026 | Full English localization of the Settings page — all 7 tabs (218 `stg*` keys) | See "i18n — Settings Page Localized" above |
| Aug 6, 2026 | Full English localization of الأصناف / التصنيفات / المخزن (~1030 translation keys) | See "i18n — Products / Categories / Inventory" above |
| Jul 31, 2026 | Order-detail full page: two-column layout, dark mode, type-prefixed URL, hard-refresh routing fix | See "Movements → Order Detail Navigation" above |
| Apr 24, 2026 | Fixed purchase deposit logic (0 = debt) | Critical business logic fix |
| Apr 24, 2026 | Redesigned items display (invoice-style) | Better UX |
| Apr 24, 2026 | Added save button protection | Prevents double submissions |
| Apr 24, 2026 | Enhanced toast animations | Better visual feedback |
| Prior | Approved expense filtering | Accurate dashboard totals |

---

## Development Notes

### When Making Changes to Transactions
1. **Deposits**: Remember the critical logic - 0 = full debt
2. **Vault Impact**: Check transaction type for green (purchase) vs red (sales) messaging
3. **Arabic Messaging**: Use `fmtJ()` for numbers, proper Arabic phrasing for operations
4. **Toast Messages**: Use `toast(msg)` for success, `toast(msg, true)` for errors
5. **Button Handling**: Always disable buttons during async operations to prevent duplicates

### Testing Checklist for Transaction Features
- [ ] Deposit = 0 shows full amount as remaining
- [ ] Deposit = X shows X paid and (total-X) remaining
- [ ] Deposit = total shows checkmark with "مدفوع بالكامل"
- [ ] Save button disables during save
- [ ] Toast notifications slide in/out smoothly
- [ ] Purchase cancellation shows green vault message
- [ ] Sales cancellation shows red vault message
- [ ] Dashboard excludes unapproved expenses

import { Module, forwardRef } from '@nestjs/common';
import { FollowUpsModule } from '../followups/followups.module';
import { Expense, ExpenseSchema } from '../expenses/schemas/expense.schema';
import { OrderAuditMarketingService } from './order-audit-marketing.service';
import { MongooseModule } from '@nestjs/mongoose';
import { ShopifyController } from './shopify.controller';
import { ShopifyService } from './shopify.service';
import { ShopifyAdminService } from './shopify-admin.service';
import { ShopifySyncService } from './sync/sync.service';
import { ShopifySyncApiService } from './sync/sync-api.service';
import { ShopifySyncController } from './sync/sync.controller';
import { ShopifyDepositMetafieldsService } from './sync/deposit-metafields.service';
import { ShopifyDepositMetafieldsController } from './sync/deposit-metafields.controller';
import { OrderAuditController } from './order-audit.controller';
import { OrderAuditService } from './order-audit.service';
import { OrderAuditExportService } from './order-audit-export.service';
import { OrderAudit, OrderAuditSchema } from './schemas/order-audit.schema';
import {
  Transaction,
  TransactionSchema,
} from '../transactions/schemas/transaction.schema';
import {
  Product,
  ProductSchema,
} from '../products/schemas/product.schema';
import {
  ShopifyOrder,
  ShopifyOrderSchema,
} from './schemas/shopify-order.schema';
import { VaultModule } from '../vault/vault.module';
import { AuthModule } from '../auth/auth.module';
import { EmployeePerformanceModule } from '../employee-performance/employee-performance.module';
import { MentionsModule } from '../mentions/mentions.module';
import { UsersModule } from '../users/users.module';
import { InventoryMovementsModule } from '../inventory-movements/inventory-movements.module';
import { TransactionsModule } from '../transactions/transactions.module';
import { SettingsModule } from '../settings/settings.module';
import { DiscountOtpModule } from '../discount-otp/discount-otp.module';
import { DepositReceiptsService } from './deposit-receipts.service';
import { DepositReceiptOcrService } from './deposit-receipt-ocr.service';
import { DepositAutoApproveService } from './deposit-auto-approve.service';
import { ManualDepositReceipt, ManualDepositReceiptSchema } from './schemas/manual-deposit-receipt.schema';
import { ExpensesModule } from '../expenses/expenses.module';
import { PaymobApiService } from '../paymob/paymob-api.service';
import { PaymobPaymentsService } from '../paymob/paymob-payments.service';
import { PaymobController } from '../paymob/paymob.controller';
import { AbandonedCheckoutsService } from './abandoned/abandoned-checkouts.service';
import { AbandonedCheckoutsController } from './abandoned/abandoned-checkouts.controller';
import {
  PaymobFeeDay, PaymobFeeDaySchema, PaymobPayment, PaymobPaymentSchema, PaymobPayout, PaymobPayoutSchema,
} from '../paymob/schemas/paymob-payment.schema';

@Module({
  imports: [
    FollowUpsModule,
    MongooseModule.forFeature([
      { name: Expense.name, schema: ExpenseSchema },
      { name: Transaction.name, schema: TransactionSchema },
      { name: Product.name, schema: ProductSchema },
      { name: ShopifyOrder.name, schema: ShopifyOrderSchema },
      { name: OrderAudit.name, schema: OrderAuditSchema },
      { name: ManualDepositReceipt.name, schema: ManualDepositReceiptSchema },
      // Paymob online payments (paymob/) — they live here because they book through DepositReceiptsService.
      { name: PaymobPayment.name, schema: PaymobPaymentSchema },
      { name: PaymobPayout.name, schema: PaymobPayoutSchema },
      { name: PaymobFeeDay.name, schema: PaymobFeeDaySchema },
    ]),
    // Paymob fees are booked as approved expenses. No cycle: ExpensesModule imports only VaultModule.
    ExpensesModule,
    VaultModule,
    AuthModule,
    EmployeePerformanceModule,
    MentionsModule,
    UsersModule,
    // approveOrder reads settings.defaultCarrierCode to pre-resolve the shipping carrier.
    // Not forwardRef'd: SettingsModule does not depend on ShopifyModule, so this adds no cycle.
    SettingsModule,
    // بوابة OTP للخصم العالي على الأوردر — نفس الحد ونفس المسار المستخدمين في
    // سجل المعاملات. لا يضيف دورة: DiscountOtpModule لا يعتمد على ShopifyModule.
    DiscountOtpModule,
    // approveOrder writes the transaction directly via txModel, bypassing
    // TransactionsService.create() — so it must replicate that method's inventory
    // movement logging itself. TransactionsService supplies the pre-create stock
    // snapshot (getInventory), InventoryMovementsService writes the rows.
    // Both are forwardRef'd: InventoryMovementsModule <-> TransactionsModule is
    // already a cycle, and ShopifyModule now joins it.
    forwardRef(() => InventoryMovementsModule),
    forwardRef(() => TransactionsModule),
  ],
  controllers: [ShopifySyncController, ShopifyDepositMetafieldsController, ShopifyController, OrderAuditController, PaymobController, AbandonedCheckoutsController],
  providers: [
    OrderAuditMarketingService,
    ShopifyService,
    ShopifyAdminService,
    ShopifySyncApiService,
    ShopifySyncService,
    // Mirrors the ERP deposit onto custom.deposit_* order metafields — own queue, off by default.
    ShopifyDepositMetafieldsService,
    OrderAuditService,
    OrderAuditExportService,
    // Deposit receipts: upload → OCR → manager approval → vault. Hosts the 04:30 cleanup cron.
    DepositReceiptsService,
    DepositReceiptOcrService,
    // Auto-approves only the receipts the review queue exists to filter OUT of — see its header.
    // Hosts the once-a-minute cron; calls DepositReceiptsService.approve(), never writes directly.
    DepositAutoApproveService,
    // Paymob: verifies each online payment with Paymob, books it as a deposit, follows refunds,
    // books the day's fees as one expense, records payouts. Hosts the 10-minute and 01:15 crons.
    PaymobApiService,
    PaymobPaymentsService,
    // «السلات المتروكة»: Shopify checkouts the customer did not pay — read every 30 s, assigned like
    // orders, followed up by staff; «تحويل لطلب» completes a Shopify draft order (COD).
    AbandonedCheckoutsService,
  ],
  exports: [ShopifyAdminService, OrderAuditService, DepositReceiptsService, ShopifyDepositMetafieldsService, PaymobPaymentsService],
})
export class ShopifyModule {}

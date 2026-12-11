import { NotificationsModule } from './notifications/notifications.module';
import { Module, OnModuleInit } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { ThrottlerModule } from '@nestjs/throttler';
import { ScheduleModule } from '@nestjs/schedule';
import { CoreModule } from './core/core.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { ProductsModule } from './products/products.module';
import { TransactionsModule } from './transactions/transactions.module';
import { ClientsModule } from './clients/clients.module';
import { BrowseAccessModule } from './browse-access/browse-access.module';
import { AbuseGuardModule } from './abuse-guard/abuse-guard.module';
import { SuppliersModule } from './suppliers/suppliers.module';
import { CollectionsModule } from './collections/collections.module';
import { ExpensesModule } from './expenses/expenses.module';
import { SettingsModule } from './settings/settings.module';
import { VaultModule } from './vault/vault.module';
import { SearchModule } from './search/search.module';
import { ReturnsModule } from './returns/returns.module';
import { AfterSalesModule } from './after-sales/after-sales.module';
import { ComplaintsModule } from './complaints/complaints.module';
import { MentionsModule } from './mentions/mentions.module';
import { FollowUpsModule } from './followups/followups.module';
import { TagsModule } from './tags/tags.module';
import { DiscountOtpModule } from './discount-otp/discount-otp.module';
import { SecurityAuditModule } from './security-audit/security-audit.module';
import { ShopifyModule } from './shopify/shopify.module';
import { BostaModule } from './bosta/bosta.module';
import { PurchaseOrdersModule } from './purchase-orders/purchase-orders.module';
import { DemandPlanningModule } from './demand-planning/demand-planning.module';
import { SupplierReturnsModule } from './supplier-returns/supplier-returns.module';
import { InventoryMovementsModule } from './inventory-movements/inventory-movements.module';
import { InventoryUnitsModule } from './inventory-units/inventory-units.module';
import { SupplierLedgerModule } from './supplier-ledger/supplier-ledger.module';
import { SupplierLedgerBackfillModule } from './supplier-ledger/backfill/supplier-ledger-backfill.module';
import { DraftsModule } from './drafts/drafts.module';
import { CustomerServicePlaybookModule } from './customer-service-playbook/customer-service-playbook.module';
import { EmployeePerformanceModule } from './employee-performance/employee-performance.module';
import { AnnouncementsModule } from './announcements/announcements.module';
import { SupplierReturnStatementsModule } from './supplier-return-statements/supplier-return-statements.module';
import { InvoiceImagesModule } from './invoice-images/invoice-images.module';
import { InvitationsModule } from './invitations/invitations.module';
import { PromotionsModule } from './promotions/promotions.module';
import { AssistantModule } from './assistant/assistant.module';
import { ExternalAssistantModule } from './assistant/external-assistant.module';
import { PurchasingEngineModule } from './purchasing-engine/purchasing-engine.module';
import { PublicApiModule } from './public-api/public-api.module';
import { SeedService } from './seed/seed.service';
import { WarehousesModule } from './warehouses/warehouses.module';
import { WarehouseLayoutModule } from './warehouses/warehouse-layout.module';
import { PaymentCenterModule } from './payment-center/payment-center.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    MongooseModule.forRoot(
      process.env.MONGODB_URI || 'mongodb://localhost:27017/soulia',
    ),
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 100 }]),
    ScheduleModule.forRoot(),
    CoreModule,
    NotificationsModule,
    AuthModule,
    UsersModule,
    ProductsModule,
    TransactionsModule,
    ClientsModule,
    BrowseAccessModule,
    AbuseGuardModule,
    SuppliersModule,
    CollectionsModule,
    ExpensesModule,
    SettingsModule,
    VaultModule,
    SearchModule,
    ReturnsModule,
    AfterSalesModule,
    ComplaintsModule,
    MentionsModule,
    FollowUpsModule,
    TagsModule,
    DiscountOtpModule,
    SecurityAuditModule,
    ShopifyModule,
    BostaModule,
    PurchaseOrdersModule,
    DemandPlanningModule,
    SupplierReturnsModule,
    InventoryMovementsModule,
    InventoryUnitsModule,
    WarehousesModule,
    WarehouseLayoutModule,
    SupplierLedgerModule,
    SupplierLedgerBackfillModule,
    DraftsModule,
    CustomerServicePlaybookModule,
    EmployeePerformanceModule,
    AnnouncementsModule,
    SupplierReturnStatementsModule,
    InvoiceImagesModule,
    InvitationsModule,
    PromotionsModule,
    AssistantModule,
    ExternalAssistantModule,
    PurchasingEngineModule,
    PublicApiModule,
    PaymentCenterModule,
  ],
  providers: [SeedService],
})
export class AppModule implements OnModuleInit {
  constructor(private readonly seedService: SeedService) {}

  async onModuleInit(): Promise<void> {
    await this.seedService.seed();
  }
}

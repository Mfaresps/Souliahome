import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SettingsModule } from '../settings/settings.module';
import { ShopifyAdminService } from '../shopify/shopify-admin.service';
import { ShopifyOrder, ShopifyOrderSchema } from '../shopify/schemas/shopify-order.schema';
import { PaymentCenterController } from './payment-center.controller';
import { PaymentCenterService } from './payment-center.service';
import { PAYMENT_CENTER_EVIDENCE, PaymentCenterEvidenceSchema } from './payment-center.schemas';

@Module({
  imports: [SettingsModule, MongooseModule.forFeature([
    { name: PAYMENT_CENTER_EVIDENCE, schema: PaymentCenterEvidenceSchema },
    { name: ShopifyOrder.name, schema: ShopifyOrderSchema },
  ])],
  controllers: [PaymentCenterController],
  // A separate read-only consumer of the existing client. No ShopifyModule/financial services.
  providers: [PaymentCenterService, ShopifyAdminService],
})
export class PaymentCenterModule {}

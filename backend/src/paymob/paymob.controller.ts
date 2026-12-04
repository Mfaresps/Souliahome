import { Body, Controller, Get, Param, Post, Query, Request, UseGuards } from '@nestjs/common';
import { IsArray, IsBoolean, IsNumber, IsOptional, IsString, MaxLength } from 'class-validator';
import { JwtAuthGuard } from '../core/guards/jwt-auth.guard';
import { RolesGuard } from '../core/guards/roles.guard';
import { Roles } from '../core/decorators/roles.decorator';
import { PermsGuard } from '../core/guards/perms.guard';
import { RequirePerms } from '../core/decorators/perms.decorator';
import { PaymobPaymentsService } from './paymob-payments.service';

class PaymobEnableDto {
  @IsBoolean() enabled: boolean;
}

class PaymobCredentialsDto {
  @IsOptional() @IsString() @MaxLength(2000) apiKey?: string;
  @IsOptional() @IsString() @MaxLength(500) hmacSecret?: string;
}

class PaymobTestDto {
  @IsOptional() @IsString() @MaxLength(2000) apiKey?: string;
}

class PaymobReasonDto {
  @IsString() @MaxLength(300) reason: string;
}

class PaymobPayoutDto {
  @IsString() date: string;
  @IsNumber() amount: number;
  @IsOptional() @IsString() @MaxLength(80) reference?: string;
  @IsOptional() @IsString() toMethod?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) paymentIds?: string[];
  @IsOptional() @IsBoolean() bookDifference?: boolean;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

const who = (req: any) => String(req?.user?.name || req?.user?.username || 'مدير');

/**
 * Paymob routes. Money views and every action are admin-only (the vault is admin-only). Staff who
 * handle Shopify orders may READ an order's Paymob state and ask for a sync (it only reads Shopify
 * and Paymob, and books nothing that Paymob itself did not confirm).
 */
@Controller('paymob')
@UseGuards(JwtAuthGuard, RolesGuard)
export class PaymobController {
  constructor(private readonly paymob: PaymobPaymentsService) {}

  @Get('config')
  @Roles('admin')
  config() { return this.paymob.config(); }

  @Post('config')
  @Roles('admin')
  setEnabled(@Body() body: PaymobEnableDto, @Request() req: any) { return this.paymob.setEnabled(body.enabled, who(req)); }

  @Post('test')
  @Roles('admin')
  test(@Body() body: PaymobTestDto) { return this.paymob.testConnection(body?.apiKey); }

  @Get('settings')
  @Roles('admin')
  settingsStatus() { return this.paymob.settingsStatus(); }

  /** Keys typed in Settings ← Integrations ← Paymob (tested before saving; never returned). */
  @Post('credentials')
  @Roles('admin')
  saveCredentials(@Body() body: PaymobCredentialsDto, @Request() req: any) { return this.paymob.saveCredentials(body, who(req)); }

  @Get('overview')
  @Roles('admin')
  overview(@Query('from') from?: string, @Query('to') to?: string) { return this.paymob.overview({ from, to }); }

  /** «سجل دفعة Paymob» — every step of the order's Paymob payment (by Shopify order id, or `?txId=` for a sale). */
  @Get('log')
  @UseGuards(PermsGuard)
  @RequirePerms('shopify-orders')
  paymentLog(@Query('orderId') orderId?: string, @Query('txId') txId?: string) { return this.paymob.paymentLog({ orderId, txId }); }

  @Get('orders/:id')
  @UseGuards(PermsGuard)
  @RequirePerms('shopify-orders')
  orderStatus(@Param('id') id: string) { return this.paymob.orderStatus(id); }

  @Post('orders/:id/sync')
  @UseGuards(PermsGuard)
  @RequirePerms('shopify-orders')
  async sync(@Param('id') id: string, @Request() req: any) {
    await this.paymob.syncOrder(id, { by: who(req), force: true });
    return this.paymob.orderStatus(id);
  }

  @Post('orders/:id/dismiss')
  @Roles('admin')
  dismiss(@Param('id') id: string, @Body() body: PaymobReasonDto, @Request() req: any) { return this.paymob.dismissOrder(id, body.reason, who(req)); }

  @Post('payments/:id/refresh')
  @Roles('admin')
  refresh(@Param('id') id: string) { return this.paymob.refreshPayment(id); }

  @Post('payments/:id/book-on-invoice')
  @Roles('admin')
  bookOnInvoice(@Param('id') id: string, @Request() req: any) { return this.paymob.bookOnInvoice(id, who(req)); }

  @Post('fees/book')
  @Roles('admin')
  bookFees() { return this.paymob.bookFees(); }

  @Get('payouts/preview')
  @Roles('admin')
  payoutPreview(@Query('date') date: string) { return this.paymob.payoutPreview(date); }

  @Post('payouts')
  @Roles('admin')
  postPayout(@Body() body: PaymobPayoutDto, @Request() req: any) { return this.paymob.postPayout(body, who(req)); }

  @Post('payouts/:id/reverse')
  @Roles('admin')
  reversePayout(@Param('id') id: string, @Request() req: any) { return this.paymob.reversePayout(id, who(req)); }
}

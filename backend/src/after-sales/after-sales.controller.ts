import { Body, Controller, Get, Logger, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../core/guards/jwt-auth.guard';
import { RolesGuard } from '../core/guards/roles.guard';
import { Roles } from '../core/decorators/roles.decorator';
import { AfterSalesService } from './after-sales.service';
import { AfterSalesAccessGuard } from './after-sales-access.guard';
import { maskRowPhones } from '../browse-access/browse-access.service';
import { cleanOrigin } from '../invitations/invitation.util';
@Controller('after-sales') @UseGuards(JwtAuthGuard, RolesGuard, AfterSalesAccessGuard)
export class AfterSalesController {
  constructor(private readonly service: AfterSalesService) {}
  private readonly logger = new Logger(AfterSalesController.name);
  private async completed(operation: Promise<any>) {
    const row = await operation;
    try { return await this.service.describe(row); }
    catch {
      // Optional display metadata must never turn a committed payment/receipt into
      // a failed write. The saved workflow still lets the client advance safely.
      this.logger.warn('After-sales action saved; display metadata could not be refreshed');
      return row;
    }
  }
  @Get() list(@Query('invoiceId') invoiceId?: string, @Query('q') q?: string) { return this.service.list(invoiceId, q); }
  @Get('policy') policy() { return this.service.policy(); }
  @Get('shipping/cities') cities() { return this.service.shippingCities(); }
  @Get('shipping/cities/:cityId/districts') districts(@Param('cityId') cityId: string) { return this.service.shippingDistricts(cityId); }
  @Post('policy') @Roles('admin') savePolicy(@Body() body: any, @Req() req: any) { return this.service.savePolicy(body, req.user); }
  @Get('report') report(@Query('from') from?: string, @Query('to') to?: string) { return this.service.report(from, to); }
  /** «طلب جديد» on the after-sales page: find the sale to open a request on (read only). */
  @Get('invoices') async invoices(@Query('q') q: string | undefined, @Req() req: any) { return maskRowPhones(await this.service.searchInvoices(q), req.user); }
  @Get('invoice/:id') invoice(@Param('id') id: string) { return this.service.invoice(id); }
  @Get('invoice/:id/catalog') catalog(@Param('id') id: string) { return this.service.replacementCatalog(id); }
  @Post('quote') async quote(@Body() body: any) {
    // While a request is edited its own pieces are not «already requested» (read only — nothing is written here).
    const { quote, requiresReview, days, allowedDays } = await this.service.quote(body, undefined, body?.editCaseId ? String(body.editCaseId) : undefined);
    return { quote, requiresReview, days, allowedDays };
  }
  @Post() create(@Body() body: any, @Req() req: any) { return this.completed(this.service.create(body, req.user)); }
  @Get(':id/bundle-candidates') bundleCandidates(@Param('id') id: string) { return this.service.bundleCandidates(id); }
  @Post(':id/bundle') bundle(@Param('id') id: string, @Body() body: any, @Req() req: any) { return this.completed(this.service.bundle(id, body, req.user)); }
  @Post(':id/unbundle') unbundle(@Param('id') id: string, @Body() body: any, @Req() req: any) { return this.completed(this.service.unbundle(id, body, req.user)); }
  @Get(':id/bosta') bostaFacts(@Param('id') id: string) { return this.service.bostaFacts(id); }
  @Get(':id') get(@Param('id') id: string) { return this.service.get(id); }
  @Post(':id/edit') edit(@Param('id') id: string, @Body() body: any, @Req() req: any) { return this.completed(this.service.edit(id, body, req.user)); }
  @Post(':id/approve') @Roles('admin') approve(@Param('id') id: string, @Body() body: any, @Req() req: any) { return this.completed(this.service.approve(id, body, req.user)); }
  @Post(':id/rollback') @Roles('admin') rollback(@Param('id') id: string, @Body() body: any, @Req() req: any) { return this.completed(this.service.rollback(id, body, req.user)); }
  @Post(':id/cancel') @Roles('admin') cancel(@Param('id') id: string, @Body() body: any, @Req() req: any) { return this.completed(this.service.cancel(id, body, req.user)); }
  // The site origin (the browser's Origin header, or APP_PUBLIC_URL) turns the customer's photos into links Bosta can open.
  @Post(':id/ship') ship(@Param('id') id: string, @Body() body: any, @Req() req: any) { return this.completed(this.service.ship(id, body, req.user, cleanOrigin(req.headers?.origin, process.env.APP_PUBLIC_URL))); }
  @Post(':id/sync') sync(@Param('id') id: string) { return this.completed(this.service.sync(id)); }
  @Post(':id/link-shipment') @Roles('admin') link(@Param('id') id: string, @Body() body: any, @Req() req: any) { return this.completed(this.service.linkShipment(id, body, req.user)); }
  @Post(':id/receive') receive(@Param('id') id: string, @Body() body: any, @Req() req: any) { return this.completed(this.service.receive(id, body, req.user)); }
  @Post(':id/delivery') @Roles('admin') delivery(@Param('id') id: string, @Body() body: any, @Req() req: any) { return this.completed(this.service.delivery(id, body, req.user)); }
  @Post(':id/settle') @Roles('admin') settle(@Param('id') id: string, @Body() body: any, @Req() req: any) { return this.completed(this.service.settle(id, body, req.user)); }
  @Post(':id/correct-fee') @Roles('admin') correctFee(@Param('id') id: string, @Body() body: any, @Req() req: any) { return this.completed(this.service.correctFee(id, body, req.user)); }
  @Post(':id/exception') exception(@Param('id') id: string, @Body() body: any, @Req() req: any) { return this.completed(this.service.exception(id, body, req.user)); }
}

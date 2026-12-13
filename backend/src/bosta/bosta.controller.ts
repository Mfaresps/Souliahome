import {
  Controller,
  Post,
  Get,
  Param,
  Query,
  Req,
  Body,
  Headers,
  UseGuards,
  HttpCode,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { BostaService } from './bosta.service';
import { SettingsService } from '../settings/settings.service';
import { JwtAuthGuard } from '../core/guards/jwt-auth.guard';
import { RolesGuard } from '../core/guards/roles.guard';
import { Roles } from '../core/decorators/roles.decorator';
import { PermsGuard } from '../core/guards/perms.guard';
import { RequirePerms } from '../core/decorators/perms.decorator';
import { MarkDeliveredManualDto } from './dto/mark-delivered-manual.dto';
import { CreatePickupDto } from './dto/create-pickup.dto';
import { ExtendPickupDto } from './dto/extend-pickup.dto';

@Controller('shipping')
export class BostaController {
  private readonly logger = new Logger(BostaController.name);

  constructor(
    private readonly bostaService: BostaService,
    private readonly settingsService: SettingsService,
  ) {}

  /**
   * Inbound webhook from Bosta — pushes delivery status changes in real time.
   * No JWT guard (Bosta can't authenticate as our users); instead verified via
   * a secret token configured in Settings > Shipping.
   *
   * Bosta's dashboard "Edit Webhook Link" form sends the secret as a custom
   * HTTP header (its "webhookCustomHeaders" mechanism), not a query param —
   * configure it there as header name `X-Webhook-Secret` with this secret as
   * the value. The query-param form (?token=) is kept as a fallback for
   * manual testing (e.g. curl/Postman).
   * URL to register in Bosta: POST https://admin.soulia.store/api/shipping/webhook
   */
  @Post('webhook')
  @HttpCode(200)
  async handleWebhook(
    @Headers('x-webhook-secret') headerToken: string,
    @Query('token') queryToken: string,
    @Body() body: any,
  ) {
    const expected = await this.settingsService.getBostaWebhookSecret();
    if (!expected) {
      this.logger.warn('Bosta webhook received but no bostaWebhookSecret configured — rejecting');
      throw new HttpException({ message: 'Webhook not configured' }, HttpStatus.SERVICE_UNAVAILABLE);
    }
    const provided = headerToken || queryToken;
    if (provided !== expected) {
      this.logger.warn('Bosta webhook received with invalid/missing secret');
      throw new HttpException({ message: 'Invalid token' }, HttpStatus.UNAUTHORIZED);
    }
    const result = await this.bostaService.processWebhook(body);
    // Always 200 to Bosta once authenticated, even on a soft "not found" match,
    // so Bosta doesn't retry-storm us for orders we don't recognize.
    return { received: true, ...result };
  }

  /** Warehouse collection is a separate request from creating deliveries. */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Get('pickup-preview')
  async pickupPreview() {
    return this.bostaService.pickupPreview();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Get('pickup-locations')
  async pickupLocations() {
    return this.bostaService.pickupLocations();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Get('pickup-schedule')
  async pickupSchedule(@Query('businessLocationId') businessLocationId?: string) {
    return this.bostaService.getPickupSchedule(businessLocationId || '');
  }

  @UseGuards(JwtAuthGuard, RolesGuard, PermsGuard)
  @RequirePerms('pickup-orders', 'pickup-orders-bosta')
  @Post('pickups')
  async createPickup(@Body() body: CreatePickupDto, @Req() req: any) {
    return this.bostaService.createPickup(body, req.user?.username || req.user?.name || 'system');
  }

  @UseGuards(JwtAuthGuard, RolesGuard, PermsGuard)
  @RequirePerms('pickup-orders', 'pickup-orders-bosta')
  @Post('pickups/:id/add-orders')
  async extendPickup(@Param('id') id: string, @Body() body: ExtendPickupDto, @Req() req: any) {
    return this.bostaService.extendPickup(id, body, req.user?.username || req.user?.name || 'system');
  }

  @UseGuards(JwtAuthGuard, RolesGuard, PermsGuard)
  @RequirePerms('pickup-orders', 'pickup-orders-bosta')
  @Post('pickups/:id/attach-orders')
  async attachToPickup(@Param('id') id: string, @Body() body: ExtendPickupDto, @Req() req: any) {
    return this.bostaService.attachToPickup(id, body, req.user?.username || req.user?.name || 'system');
  }

  @UseGuards(JwtAuthGuard, RolesGuard, PermsGuard)
  @RequirePerms('pickup-orders', 'pickup-orders-bosta')
  @Post('pickups/:id/verify-update')
  async verifyPickupUpdate(@Param('id') id: string) {
    return this.bostaService.verifyPickupUpdate(id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard, PermsGuard)
  @RequirePerms('pickup-orders', 'pickup-orders-bosta')
  @Post('create-order/:txId')
  async createOrder(@Param('txId') txId: string, @Req() req: any, @Body() body?: { allowOpenPackage?: boolean }) {
    const operator: string = req.user?.username || req.user?.name || 'system';
    // «السماح بفتح الشحنة» — the permission is checked in the service (admin or pickup-orders-bosta-open).
    const result = await this.bostaService.createOrder(txId, operator,
      { allowOpenPackage: body?.allowOpenPackage === true, user: { role: req.user?.role, perms: req.user?.perms || [] } });
    if (!result.success) {
      const status = result.code === 'VALIDATION_ERROR' ? HttpStatus.UNPROCESSABLE_ENTITY
        : result.code === 'OPEN_PACKAGE_FORBIDDEN' ? HttpStatus.FORBIDDEN : HttpStatus.BAD_REQUEST;
      throw new HttpException(
        { message: result.error || 'فشل إنشاء الشحنة في Bosta', code: result.code },
        status,
      );
    }
    return result;
  }

  /** Fetch a printable AWB for an existing Bosta shipment. */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Post('awb/:txId')
  async getAwb(@Param('txId') txId: string) {
    return this.bostaService.getAwb(txId);
  }

  /** Record that the AWB was opened for printing (called by the client once the
   * print page is ready — fetching alone is not printing: the server prefetches). */
  @UseGuards(JwtAuthGuard, RolesGuard, PermsGuard)
  @RequirePerms('pickup-orders', 'pickup-orders-bosta')
  @Post('awb/:txId/printed')
  async awbPrinted(@Param('txId') txId: string, @Req() req: any) {
    const by: string = req.user?.name || req.user?.username || 'مستخدم';
    const byId: string = String(req.user?.userId || req.user?._id || req.user?.sub || '');
    return this.bostaService.recordAwbPrint(txId, by, byId);
  }

  /** Sync Bosta status for a single transaction */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Get('sync/:txId')
  async syncStatus(@Param('txId') txId: string) {
    const result = await this.bostaService.syncStatus(txId);
    if (!result.success) {
      const status = result.code === 'NOT_FOUND' ? HttpStatus.NOT_FOUND : HttpStatus.BAD_REQUEST;
      throw new HttpException(
        { message: result.error || 'فشل تحديث حالة الشحنة', code: result.code },
        status,
      );
    }
    return result;
  }

  /**
   * Bulk sync Bosta orders — admin only.
   *
   * `?includeTerminal=true` also re-reads orders already marked
   * DELIVERED/RETURNED/CANCELLED, so a status that was recorded wrongly can be
   * corrected from Bosta. Manually-confirmed deliveries remain locked.
   */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Post('sync-all')
  @Roles('admin')
  async syncAll(@Query('includeTerminal') includeTerminal?: string) {
    return this.bostaService.syncAll(includeTerminal === 'true');
  }

  /** Fix corrupted numeric status values — admin only */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Post('fix-statuses')
  @Roles('admin')
  async fixStatuses() {
    return this.bostaService.fixCorruptedStatuses();
  }

  /** Force-mark a Bosta order as DELETED so it can be re-sent */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Post('mark-deleted/:txId')
  @Roles('admin')
  async markDeleted(@Param('txId') txId: string, @Req() req: any) {
    return this.bostaService.markAsDeleted(txId, req.user?.name || req.user?.username || '');
  }

  /** Fix shippingBostaCity for a transaction by ref — admin only */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Post('fix-city-by-ref/:ref')
  @Roles('admin')
  async fixCityByRef(@Param('ref') ref: string) {
    return this.bostaService.fixCityByRef(ref);
  }

  /** Cancel a Bosta order — admin only */
  @UseGuards(JwtAuthGuard, RolesGuard, PermsGuard)
  @RequirePerms('pickup-orders', 'pickup-orders-bosta-cancel')
  @Post('cancel/:txId')
  @Roles('admin')
  async cancelOrder(@Param('txId') txId: string, @Req() req: any) {
    const result = await this.bostaService.cancelOrder(txId, req.user?.name || req.user?.username || '');
    if (!result.success) {
      throw new HttpException(
        { message: result.error || 'فشل إلغاء الشحنة في Bosta' },
        HttpStatus.BAD_REQUEST,
      );
    }
    return result;
  }

  /**
   * Confirm that an employee physically received COD cash from the Bosta courier.
   * This is the ONLY action that creates a vault income entry for COD orders.
   * Bosta DELIVERED status alone never touches the vault.
   *
   * Body: { method: string, note?: string }
   */
  @UseGuards(JwtAuthGuard, RolesGuard, PermsGuard)
  @RequirePerms('pickup-orders', 'pickup-orders-bosta')
  @Post('confirm-collection/:txId')
  async confirmCollection(
    @Param('txId') txId: string,
    @Req() req: any,
    @Body() body: { method: string; note?: string; largeAmountConfirmed?: boolean },
  ) {
    const operator: string = req.user?.username || req.user?.name || 'system';
    if (!body?.method) {
      throw new HttpException(
        { message: 'يجب تحديد طريقة التحصيل (method)' },
        HttpStatus.BAD_REQUEST,
      );
    }
    const result = await this.bostaService.confirmCodCollection(
      txId,
      operator,
      body.method,
      body.note || '',
      body.largeAmountConfirmed === true,
    );
    if (!result.success) {
      // Use 422 so the frontend can distinguish "needs re-confirmation" from a hard error
      const status = result.requiresConfirmation
        ? HttpStatus.UNPROCESSABLE_ENTITY
        : HttpStatus.BAD_REQUEST;
      throw new HttpException(
        { message: result.error || 'فشل تسجيل التحصيل', requiresConfirmation: result.requiresConfirmation, threshold: result.threshold },
        status,
      );
    }
    return result;
  }

  /**
   * Manually confirm delivery for a legacy sales order that never received a
   * Bosta DELIVERED status (delivered before the integration existed, or
   * outside Bosta entirely). Locks the order so no later Bosta webhook/sync
   * can overwrite the status — see BostaService.markDeliveredManually.
   *
   * Body: { reason: string, note?: string }
   */
  @UseGuards(JwtAuthGuard, RolesGuard, PermsGuard)
  @RequirePerms('delivery-manual-confirm')
  @Post(':txId/mark-delivered-manual')
  async markDeliveredManual(
    @Param('txId') txId: string,
    @Req() req: any,
    @Body() body: MarkDeliveredManualDto,
  ) {
    const operator: string = req.user?.username || req.user?.name || 'system';
    const result = await this.bostaService.markDeliveredManually(
      txId,
      operator,
      body.reason,
      body.note || '',
    );
    if (!result.success) {
      throw new HttpException(
        { message: result.error || 'فشل تأكيد التسليم يدوياً' },
        HttpStatus.BAD_REQUEST,
      );
    }
    return result;
  }

  /**
   * Undo a manual delivery confirmation, restoring the order's previous
   * Bosta status and COD collection status — see BostaService.undoManualDelivery.
   */
  @UseGuards(JwtAuthGuard, RolesGuard, PermsGuard)
  @RequirePerms('delivery-manual-confirm')
  @Post(':txId/undo-delivered-manual')
  async undoDeliveredManual(
    @Param('txId') txId: string,
    @Req() req: any,
  ) {
    const operator: string = req.user?.username || req.user?.name || 'system';
    const result = await this.bostaService.undoManualDelivery(txId, operator);
    if (!result.success) {
      throw new HttpException(
        { message: result.error || 'فشل التراجع عن تأكيد التسليم' },
        HttpStatus.BAD_REQUEST,
      );
    }
    return result;
  }
}

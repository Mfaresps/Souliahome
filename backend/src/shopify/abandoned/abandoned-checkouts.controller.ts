import { Body, Controller, Get, Param, Post, Query, Request, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { PermsGuard } from '../../core/guards/perms.guard';
import { RequirePerms } from '../../core/decorators/perms.decorator';
import { AbandonedActor, AbandonedCheckoutsService } from './abandoned-checkouts.service';

function actorOf(req: any): AbandonedActor {
  return {
    id: String(req.user?.userId || req.user?.sub || req.user?._id || ''),
    name: req.user?.name || req.user?.username || '',
    isAdmin: req.user?.role === 'admin',
    perms: Array.isArray(req.user?.perms) ? req.user.perms : [],
  };
}

/**
 * «السلات المتروكة» on the Shopify page. Viewing and recording what the customer said need
 * `shopify-abandoned`; creating the Shopify order needs `shopify-abandoned-convert`; moving a
 * checkout to another employee needs `shopify-reassign` (same as moving an order).
 */
@Controller('shopify/abandoned-checkouts')
@UseGuards(JwtAuthGuard, PermsGuard)
export class AbandonedCheckoutsController {
  constructor(private readonly service: AbandonedCheckoutsService) {}

  @Get()
  @RequirePerms('shopify-abandoned')
  async list(@Query() query: Record<string, string>, @Request() req: any, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'private, no-store');
    return this.service.list(actorOf(req), query);
  }

  /** Rows for the Excel file (selected ids, else the current view + search). Declared before `:id`. */
  @Get('export')
  @RequirePerms('shopify-abandoned')
  async exportRows(@Query() query: Record<string, string>, @Request() req: any, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'private, no-store');
    return this.service.exportRows(actorOf(req), query);
  }

  @Get('counts')
  @RequirePerms('shopify-abandoned')
  counts(@Request() req: any) {
    return this.service.counts(actorOf(req));
  }

  @Get('status')
  @RequirePerms('shopify-abandoned')
  status() {
    return this.service.status();
  }

  /** The full status list (code, Arabic, English, settled, system) — for the page and outside callers. */
  @Get('statuses')
  @RequirePerms('shopify-abandoned')
  statuses() {
    return this.service.statuses();
  }

  @Get(':id')
  @RequirePerms('shopify-abandoned')
  detail(@Param('id') id: string) {
    return this.service.detail(id);
  }

  /**
   * Every follow-up status of an abandoned checkout through one route: `{status, note?}`, where status is
   * a code (`no-answer`, `call-later`, `link-sent`, `hesitant`, `will-complete`, `not-interested`,
   * `wrong-number`, `duplicate`, `expired`, `new`) or its stored Arabic text. A settled status closes the checkout,
   * any open one reopens it. `converted` / `recovered` are set by the system only (400). `call-later` needs
   * `deferUntil` (ISO, within 14 days; `deferReason` optional): the owner is reminded at that time.
   */
  @Post(':id/status')
  @RequirePerms('shopify-abandoned')
  setStatus(@Param('id') id: string, @Body() body: { status?: string; note?: string; deferUntil?: string; deferReason?: string }, @Request() req: any) {
    return this.service.setStatus(id, body || {}, actorOf(req));
  }

  @Post(':id/reassign')
  @RequirePerms('shopify-reassign')
  reassign(@Param('id') id: string, @Body() body: { userId?: string }, @Request() req: any) {
    return this.service.reassign(id, String(body?.userId || ''), actorOf(req));
  }

  @Post(':id/convert')
  @RequirePerms('shopify-abandoned-convert')
  convert(@Param('id') id: string, @Body() body: { acceptTotal?: number }, @Request() req: any) {
    return this.service.convert(id, body || {}, actorOf(req));
  }
}

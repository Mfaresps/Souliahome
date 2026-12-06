import { Body, Controller, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../core/guards/jwt-auth.guard';
import { RolesGuard } from '../core/guards/roles.guard';
import { PermsGuard } from '../core/guards/perms.guard';
import { RequirePerms } from '../core/decorators/perms.decorator';
import { CarrierCompensationService } from './carrier-compensation.service';

/**
 * «تعويض بوسطة» on an order. Two levels of authority:
 *   delivery-issues-close   read and open a claim (the people who close delivery problems)
 *   carrier-settle-approve  record Bosta's answer, the money's arrival, or a rejection
 */
@UseGuards(JwtAuthGuard, RolesGuard, PermsGuard)
@Controller('transactions/:id/carrier-compensation')
export class CarrierCompensationController {
  constructor(private readonly svc: CarrierCompensationService) {}

  private by(req: any): string {
    return req?.user?.name || req?.user?.username || 'مستخدم';
  }

  @RequirePerms('delivery-issues-close')
  @Get()
  list(@Param('id') id: string) {
    return this.svc.list(id);
  }

  @RequirePerms('delivery-issues-close')
  @Post()
  claim(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    return this.svc.claim(id, body || {}, this.by(req));
  }

  @RequirePerms('carrier-settle-approve')
  @Post(':claimId/approve')
  approve(@Param('id') id: string, @Param('claimId') claimId: string, @Body() body: any, @Req() req: any) {
    return this.svc.approve(id, claimId, body || {}, this.by(req));
  }

  @RequirePerms('carrier-settle-approve')
  @Post(':claimId/receive')
  receive(@Param('id') id: string, @Param('claimId') claimId: string, @Body() body: any, @Req() req: any) {
    return this.svc.receive(id, claimId, body || {}, this.by(req));
  }

  @RequirePerms('carrier-settle-approve')
  @Post(':claimId/reject')
  reject(@Param('id') id: string, @Param('claimId') claimId: string, @Body() body: any, @Req() req: any) {
    return this.svc.reject(id, claimId, body || {}, this.by(req));
  }
}

import { Body, Controller, Get, Header, Headers, HttpCode, Post, Query, UseGuards, ValidationPipe } from '@nestjs/common';
import { IsIn, IsString, Matches, MaxLength } from 'class-validator';
import { Throttle } from '@nestjs/throttler';
import { PaymentCenterService, VroboConfirmation } from './payment-center.service';
import { PaymentCenterRateGuard } from './payment-center-rate.guard';

class ConfirmationEvent implements VroboConfirmation {
  @IsString() @Matches(/^[1-9][0-9]{0,29}$/) shopifyOrderId: string;
  @IsString() @MaxLength(100) @Matches(/^[a-zA-Z0-9_-]+$/) vroboOrderId: string;
  @IsIn(['shopify']) source: 'shopify';
  @IsIn(['whatsapp']) replyMethod: 'whatsapp';
  @IsIn(['confirmed', 'cancelled']) state: 'confirmed' | 'cancelled';
}

@Controller('payment-center')
@UseGuards(PaymentCenterRateGuard)
export class PaymentCenterController {
  constructor(private readonly service: PaymentCenterService) {}

  @Get('confirmation')
  @Header('Cache-Control', 'no-store')
  @Header('Vary', 'Authorization')
  @Throttle({ default: { ttl: 60000, limit: 60 } })
  status(@Headers('authorization') header: string | undefined, @Query('orderId') orderId: unknown) {
    return this.service.status(header, orderId);
  }

  @Post('vrobo-confirmations')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  receive(@Headers('authorization') header: string | undefined,
    @Body(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) input: ConfirmationEvent) {
    return this.service.receive(header, input);
  }
}

import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { createHash } from 'crypto';

@Injectable()
export class PaymentCenterRateGuard extends ThrottlerGuard {
  protected async getTracker(request: Record<string, any>): Promise<string> {
    // nginx is the immediate peer for every buyer. Keep individual browser tokens separate
    // without trusting caller-supplied X-Forwarded-For or storing raw credentials in keys.
    const authorization = typeof request.headers?.authorization === 'string' ? request.headers.authorization : '';
    return `${request.ip}:${createHash('sha256').update(authorization.slice(0, 8200)).digest('hex')}`;
  }
}

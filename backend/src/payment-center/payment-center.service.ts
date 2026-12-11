import {
  BadRequestException, ForbiddenException, Injectable, NotFoundException,
  ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { createHash, timingSafeEqual } from 'crypto';
import { Model } from 'mongoose';
import { SettingsService } from '../settings/settings.service';
import { ShopifyAdminService } from '../shopify/shopify-admin.service';
import { ShopifyOrder } from '../shopify/schemas/shopify-order.schema';
import { PAYMENT_CENTER_EVIDENCE } from './payment-center.schemas';

export type ConfirmationStatus = { state: 'pending' | 'confirmed' | 'cancelled' | 'unavailable'; canOpenInstapay: boolean };
export interface VroboConfirmation {
  shopifyOrderId: string;
  vroboOrderId: string;
  source: 'shopify';
  replyMethod: 'whatsapp';
  state: 'confirmed' | 'cancelled';
}
interface Evidence { shop: string; orderId: string; vroboOrderId: string; rank: number }
interface SyncedOrder { shopifyCustomerId?: string; cancelled?: boolean; shopifyCancelled?: boolean; rawData?: { cancelled_at?: string } }

@Injectable()
export class PaymentCenterService {
  private readonly jwt = new JwtService();
  constructor(
    @InjectModel(PAYMENT_CENTER_EVIDENCE) private readonly evidence: Model<Evidence>,
    @InjectModel(ShopifyOrder.name) private readonly orders: Model<SyncedOrder>,
    private readonly settings: SettingsService,
    private readonly shopify: ShopifyAdminService,
  ) {}

  private config() {
    const shop = process.env.PAYMENT_CENTER_SHOP || '';
    const clientId = process.env.PAYMENT_CENTER_CLIENT_ID || '';
    const secret = process.env.PAYMENT_CENTER_CLIENT_SECRET || '';
    if (process.env.PAYMENT_CENTER_ENABLED !== 'true'
      || !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop)
      || !clientId || secret.length < 32) throw new ServiceUnavailableException('Verification unavailable');
    return { shop, clientId, secret };
  }

  private token(header: string | undefined): string {
    const match = /^Bearer ([A-Za-z0-9_.-]+)$/.exec(header || '');
    if (!match || match[1].length > 8192) throw new UnauthorizedException('Invalid authorization');
    return match[1];
  }

  private customer(header: string | undefined, cfg: ReturnType<PaymentCenterService['config']>): string {
    let claims: Record<string, any>;
    try {
      claims = this.jwt.verify(this.token(header), {
        secret: cfg.secret, algorithms: ['HS256'], audience: cfg.clientId, clockTolerance: 5,
      });
      const now = Math.floor(Date.now() / 1000);
      if (claims.dest !== cfg.shop || typeof claims.jti !== 'string' || !claims.jti
        || !['iat', 'nbf', 'exp'].every(k => Number.isInteger(claims[k]))
        || claims.iat > now + 5 || claims.iat < now - 330
        || claims.exp <= claims.iat || claims.exp - claims.iat > 330) throw new Error('claims');
    } catch {
      throw new UnauthorizedException('Invalid authorization');
    }
    // An anonymous extension JWT authenticates the app, not ownership of its order input.
    if (!claims.sub) throw new ForbiddenException({ code: 'GUEST_PROOF_REQUIRED', message: 'Order authorization required' });
    const customer = /^gid:\/\/shopify\/Customer\/([1-9][0-9]{0,29})$/.exec(claims.sub);
    if (!customer) throw new UnauthorizedException('Invalid authorization');
    return customer[1];
  }

  private orderId(input: unknown): string {
    if (typeof input !== 'string') throw new BadRequestException('Invalid order');
    const id = input.replace(/^gid:\/\/shopify\/Order\//, '');
    if (!/^[1-9][0-9]{0,29}$/.test(id)) throw new BadRequestException('Invalid order');
    return id;
  }

  private async assertShop(shop: string) {
    const configured = await this.settings.getShopifyConfig();
    if (`${configured.storeName}.myshopify.com` !== shop) throw new ServiceUnavailableException('Verification unavailable');
  }

  async status(header: string | undefined, input: unknown): Promise<ConfirmationStatus> {
    const cfg = this.config();
    const customerId = this.customer(header, cfg);
    const orderId = this.orderId(input);
    await this.assertShop(cfg.shop);
    // Reuse webhook-synchronized identity and cancellation data, but never import an order here.
    const local = await this.orders.findOne({ shopifyId: orderId })
      .select('shopifyCustomerId cancelled shopifyCancelled rawData.cancelled_at').lean();
    if (local && String(local.shopifyCustomerId || '') !== customerId) {
      throw new ForbiddenException('Order authorization required');
    }
    // Re-check authoritative ownership/cancellation. No stale positive result on Shopify outage.
    const result = await this.shopify.getPaymentCenterOrder(orderId);
    if (!result.success || !result.order || String(result.order.id) !== orderId) {
      return { state: 'unavailable', canOpenInstapay: false };
    }
    if (String(result.order.customer?.id || '') !== customerId) throw new ForbiddenException('Order authorization required');
    // A new checkout can appear before its create webhook. Authorized buyers retry; never import.
    if (!local) return { state: 'unavailable', canOpenInstapay: false };
    if (local.cancelled || local.shopifyCancelled || local.rawData?.cancelled_at || result.order.cancelled_at) {
      return { state: 'cancelled', canOpenInstapay: false };
    }
    if (process.env.PAYMENT_CENTER_VROBO_ENABLED !== 'true') return { state: 'unavailable', canOpenInstapay: false };
    const record = await this.evidence.findOne({ shop: cfg.shop, orderId }).select('rank').lean();
    const state = record?.rank === 2 ? 'cancelled' : record?.rank === 1 ? 'confirmed' : 'pending';
    return { state, canOpenInstapay: state === 'confirmed' };
  }

  async receive(header: string | undefined, input: VroboConfirmation): Promise<{ received: true }> {
    // Enable only after Vrobo's original-message/order binding has been demonstrated.
    if (process.env.PAYMENT_CENTER_VROBO_ENABLED !== 'true') throw new NotFoundException();
    const cfg = this.config();
    const secret = process.env.PAYMENT_CENTER_VROBO_SECRET || '';
    if (secret.length < 32) throw new ServiceUnavailableException('Verification unavailable');
    const supplied = createHash('sha256').update(this.token(header)).digest();
    const expected = createHash('sha256').update(secret).digest();
    if (!timingSafeEqual(supplied, expected)) throw new UnauthorizedException('Invalid authorization');
    const orderId = this.orderId(input.shopifyOrderId);
    if (input.source !== 'shopify' || input.replyMethod !== 'whatsapp'
      || !['confirmed', 'cancelled'].includes(input.state)
      || typeof input.vroboOrderId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(input.vroboOrderId)) {
      throw new BadRequestException('Invalid confirmation');
    }
    await this.assertShop(cfg.shop);
    // The trusted adapter asserts the original order. Never lookup by phone or latest order.
    await this.evidence.init(); // Wait for unique indexes before accepting concurrent first deliveries.
    const filter = { shop: cfg.shop, orderId, vroboOrderId: input.vroboOrderId };
    try {
      await this.evidence.updateOne(filter, {
        $setOnInsert: { shop: cfg.shop, orderId, vroboOrderId: input.vroboOrderId },
        $max: { rank: input.state === 'cancelled' ? 2 : 1 },
      }, { upsert: true });
    } catch (error: any) {
      if (error?.code !== 11000) throw error;
      // A simultaneous identical upsert is safe; a conflicting order mapping is rejected.
      const retried = await this.evidence.updateOne(filter, { $max: { rank: input.state === 'cancelled' ? 2 : 1 } });
      if (!retried.matchedCount) throw new BadRequestException('Invalid confirmation');
    }
    return { received: true };
  }
}

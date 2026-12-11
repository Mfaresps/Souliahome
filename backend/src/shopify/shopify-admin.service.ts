import { Injectable, Logger, Optional } from '@nestjs/common';
import * as https from 'https';
import { SettingsService } from '../settings/settings.service';
import { ShopifySyncService } from './sync/sync.service';
const { createShopifyTokenProvider } = require('../../scripts/shopify-token.cjs');

export interface ShopifyAdminConfig {
  storeName: string;   // e.g. "soulia-2"
  accessToken: string; // shpat_...
  clientId?: string;
  clientSecret?: string;
}

@Injectable()
export class ShopifyAdminService {
  private readonly logger = new Logger(ShopifyAdminService.name);
  private readonly tokenProvider = createShopifyTokenProvider();

  constructor(@Optional() private readonly settingsService?: SettingsService,
    @Optional() private readonly sync?: ShopifySyncService) {}

  private async getConfig(): Promise<ShopifyAdminConfig | null> {
    const stored = await this.settingsService?.getShopifyConfig();
    const storeName   = stored?.storeName || process.env.SHOPIFY_STORE_NAME || '';
    let accessToken = stored?.accessToken || process.env.SHOPIFY_ACCESS_TOKEN || '';
    const clientId = stored?.clientId || process.env.SHOPIFY_CLIENT_ID || '';
    const clientSecret = stored?.clientSecret || process.env.SHOPIFY_CLIENT_SECRET || '';
    if (clientId || clientSecret) {
      if (!storeName || !clientId || !clientSecret) return null;
      try { accessToken = await this.tokenProvider.getToken({ storeName, clientId, clientSecret }); }
      catch (error) { this.logger.warn(error.message); return null; }
      return { storeName, accessToken, clientId, clientSecret };
    }
    if (!storeName || !accessToken) return null;
    return { storeName, accessToken };
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    config?: ShopifyAdminConfig,
    retried = false,
    readOptions?: { apiVersion: string; timeoutMs: number },
  ): Promise<T> {
    const cfg = config || await this.getConfig();
    if (!cfg) return Promise.reject(new Error('Shopify Admin API غير مضبوط — أضف SHOPIFY_STORE_NAME و SHOPIFY_ACCESS_TOKEN في .env'));

    return new Promise((resolve, reject) => {
      const payload = body ? JSON.stringify(body) : '';
      const options: https.RequestOptions = {
        hostname: `${cfg.storeName}.myshopify.com`,
        path: `/admin/api/${readOptions?.apiVersion || '2024-01'}${path}`,
        method,
        headers: {
          'Content-Type':         'application/json',
          'X-Shopify-Access-Token': cfg.accessToken,
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
      };

      const req = https.request(options, (res) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          // 401 = expired token. 403 = a token issued BEFORE a scope was added to the app (it is cached
          // until it expires, ~24 h) — one fresh token carries the new scopes (Dec 4, 2026: write_draft_orders).
          if ((res.statusCode === 401 || res.statusCode === 403) && !retried && cfg.clientId && cfg.clientSecret) {
            this.tokenProvider.invalidate(cfg, cfg.accessToken);
            this.tokenProvider.getToken(cfg)
              .then((accessToken: string) => this.request<T>(method, path, body, { ...cfg, accessToken }, true, readOptions))
              .then(resolve, reject);
            return;
          }
          try {
            const parsed = data ? JSON.parse(data) : {};
            if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
              resolve(parsed as T);
            } else {
              const msg = (parsed as any)?.errors
                ? JSON.stringify((parsed as any).errors)
                : `Shopify HTTP ${res.statusCode}`;
              const err: any = new Error(msg);
              err.statusCode = res.statusCode;
              err.shopifyErrors = (parsed as any)?.errors;
              reject(err);
            }
          } catch {
            reject(new Error(`Failed to parse Shopify response: ${data}`));
          }
        });
      });

      req.on('error', reject);
      if (readOptions) req.setTimeout(readOptions.timeoutMs, () => req.destroy(new Error('Shopify verification timeout')));
      if (payload) req.write(payload);
      req.end();
    });
  }

  // ── Fulfill order with tracking number ─────────────────────────────────────
  // Uses the modern Fulfillment API (2022-07+): requires a fulfillment_order_id.
  // Step 1: GET fulfillment orders → Step 2: POST fulfillments
  async fulfillOrder(
    shopifyOrderId: string,
    trackingNumber: string,
    trackingCompany = 'Bosta',
    trackingUrl = '',
  ): Promise<{ success: boolean; fulfillmentId?: string; error?: string }> {
    // All automatic writes are governed by the persisted sync setting and queue.
    return this.sync ? this.sync.legacyRequest() : { success: false, error: 'Shopify sync is not configured' };
  }

  // ── Cancel order ────────────────────────────────────────────────────────────
  async cancelOrder(
    shopifyOrderId: string,
    reason: 'customer' | 'fraud' | 'inventory' | 'declined' | 'other' = 'other',
    email = false,
  ): Promise<{ success: boolean; error?: string }> {
    // All automatic writes are governed by the persisted sync setting and queue.
    return this.sync ? this.sync.legacyRequest() : { success: false, error: 'Shopify sync is not configured' };
  }

  // ── Update order note and tags ──────────────────────────────────────────────
  async updateOrderMeta(
    shopifyOrderId: string,
    fields: { note?: string; tags?: string },
  ): Promise<{ success: boolean; error?: string }> {
    const cfg = await this.getConfig();
    if (!cfg) {
      this.logger.warn('Shopify Admin API غير مضبوط — تم تخطي تحديث الملاحظات');
      return { success: false, error: 'Shopify Admin API غير مضبوط' };
    }

    if (!fields.note && fields.tags === undefined) return { success: true };

    try {
      const update: any = {};
      if (fields.note !== undefined) update.note = fields.note;
      if (fields.tags !== undefined) update.tags = fields.tags;

      await this.request<any>('PUT', `/orders/${shopifyOrderId}.json`, { order: update }, cfg);
      this.logger.log(`Shopify updated order meta ${shopifyOrderId}: ${JSON.stringify(fields)}`);
      return { success: true };
    } catch (err: any) {
      this.logger.error(`Shopify updateOrderMeta failed for ${shopifyOrderId}: ${err.message}`);
      return { success: false, error: err.message };
    }
  }

  // ── Mark order as paid (used after COD collection confirmed) ───────────────
  async markOrderPaid(
    shopifyOrderId: string,
    amount: number,
    currency = 'EGP',
  ): Promise<{ success: boolean; error?: string }> {
    // All automatic writes are governed by the persisted sync setting and queue.
    return this.sync ? this.sync.legacyRequest() : { success: false, error: 'Shopify sync is not configured' };
  }

  // ── List orders from Shopify (for importing old/historical orders) ─────────
  async listOrders(params: {
    limit?: number;
    sinceId?: string;
    status?: 'open' | 'closed' | 'cancelled' | 'any';
    createdAtMin?: string;
    createdAtMax?: string;
    name?: string; // order number/name search e.g. "1023" or "#1023"
  } = {}): Promise<{ success: boolean; orders?: any[]; error?: string }> {
    const cfg = await this.getConfig();
    if (!cfg) {
      return { success: false, error: 'Shopify Admin API غير مضبوط' };
    }

    try {
      const query = new URLSearchParams();
      query.set('limit', String(params.limit || 50));
      query.set('status', params.status || 'any');
      if (params.sinceId) query.set('since_id', params.sinceId);
      if (params.createdAtMin) query.set('created_at_min', params.createdAtMin);
      if (params.createdAtMax) query.set('created_at_max', params.createdAtMax);

      // Shopify order search by name isn't supported on the standard orders.json
      // list endpoint, so when a name/number is given we fetch a larger page and
      // filter client-side.
      if (params.name) query.set('limit', '250');

      const res = await this.request<any>('GET', `/orders.json?${query.toString()}`, undefined, cfg);
      let orders: any[] = res.orders || [];

      if (params.name) {
        const needle = params.name.replace(/^#/, '').trim().toLowerCase();
        orders = orders.filter((o: any) => {
          const name = String(o.name || '').replace(/^#/, '').toLowerCase();
          const num = String(o.order_number || '');
          return name.includes(needle) || num.includes(needle);
        });
      }

      return { success: true, orders };
    } catch (err: any) {
      this.logger.error(`Shopify listOrders failed: ${err.message}`);
      return { success: false, error: err.message };
    }
  }

  // ── Get a single order by its Shopify ID ────────────────────────────────────
  async getOrder(shopifyOrderId: string): Promise<{ success: boolean; order?: any; error?: string }> {
    const cfg = await this.getConfig();
    if (!cfg) {
      return { success: false, error: 'Shopify Admin API غير مضبوط' };
    }

    try {
      const res = await this.request<any>('GET', `/orders/${shopifyOrderId}.json`, undefined, cfg);
      return { success: true, order: res.order };
    } catch (err: any) {
      this.logger.error(`Shopify getOrder failed for ${shopifyOrderId}: ${err.message}`);
      return { success: false, error: err.message };
    }
  }

  /** Isolated verification read: no imports, sync jobs, receipts, or ERP writes. */
  async getPaymentCenterOrder(shopifyOrderId: string): Promise<{ success: boolean; order?: any }> {
    if (!/^[1-9][0-9]{0,29}$/.test(shopifyOrderId)) return { success: false };
    try {
      const cfg = await this.getConfig();
      if (!cfg) return { success: false };
      const res = await this.request<any>('GET', `/orders/${shopifyOrderId}.json?fields=id,customer,cancelled_at`,
        undefined, cfg, false, { apiVersion: '2026-10', timeoutMs: 4000 });
      return { success: true, order: res.order };
    } catch { return { success: false }; }
  }

  /**
   * The order's payment transactions (sale / refund attempts, each with its gateway, status and the
   * Shopify payment id). Read-only. A Paymob payment is linked by `receipt.payment_id`, which Paymob
   * stores as its own order's `merchant_order_id` (paymob/paymob.util.ts).
   */
  async getOrderTransactions(shopifyOrderId: string): Promise<{ success: boolean; transactions?: any[]; error?: string }> {
    const cfg = await this.getConfig();
    if (!cfg) return { success: false, error: 'Shopify Admin API غير مضبوط' };
    try {
      const res = await this.request<any>('GET', `/orders/${encodeURIComponent(shopifyOrderId)}/transactions.json`, undefined, cfg);
      return { success: true, transactions: Array.isArray(res?.transactions) ? res.transactions : [] };
    } catch (err: any) {
      this.logger.warn(`Shopify transactions read failed for ${shopifyOrderId}: ${err.message}`);
      return { success: false, error: err.message };
    }
  }

  /**
   * Every host the store answers to: the configured handle, its permanent «xxxx.myshopify.com» (Paymob records
   * THIS one — «soulia-2» and «tscxpn-ze» are the same store) and the public domain. Read-only, cached 6 h.
   */
  private shopHostsCache: { at: number; hosts: string[] } | null = null;
  async getShopHosts(): Promise<string[]> {
    if (this.shopHostsCache && Date.now() - this.shopHostsCache.at < 6 * 3_600_000) return this.shopHostsCache.hosts;
    const cfg = await this.getConfig();
    if (!cfg) return [];
    const hosts = new Set<string>([`${cfg.storeName}.myshopify.com`.toLowerCase()]);
    try {
      const res = await this.request<any>('GET', '/shop.json?fields=myshopify_domain,domain', undefined, cfg);
      for (const h of [res?.shop?.myshopify_domain, res?.shop?.domain]) if (h) hosts.add(String(h).toLowerCase());
      this.shopHostsCache = { at: Date.now(), hosts: [...hosts] };
    } catch (err: any) {
      this.logger.warn(`Shopify shop domains read failed: ${err.message}`);
      return []; // unknown → the caller skips the store check rather than refusing a real payment
    }
    return [...hosts];
  }

  // ── Abandoned checkouts («السلات المتروكة») ─────────────────────────────────
  // Read-only list (needs read_orders). Throws with `statusCode` so the caller can tell a missing
  // permission (403) from a network blip.
  async listAbandonedCheckouts(params: { updatedAtMin?: string; sinceId?: string; limit?: number } = {}): Promise<any[]> {
    const query = new URLSearchParams();
    query.set('limit', String(Math.min(250, Math.max(1, params.limit || 250))));
    if (params.updatedAtMin) query.set('updated_at_min', params.updatedAtMin);
    // since_id pages through the list by checkout id, ascending (one page holds at most 250).
    if (params.sinceId) query.set('since_id', params.sinceId);
    const res = await this.request<any>('GET', `/checkouts.json?${query.toString()}`);
    return Array.isArray(res?.checkouts) ? res.checkouts : [];
  }

  // Draft orders (needs write_draft_orders) — used ONLY by «تحويل لطلب» on an abandoned checkout,
  // a deliberate click by an employee. Each throws with `statusCode` / `shopifyErrors`.
  async createDraftOrder(body: unknown): Promise<any> {
    const res = await this.request<any>('POST', '/draft_orders.json', body);
    return res?.draft_order || null;
  }

  async getDraftOrder(id: string): Promise<any> {
    const res = await this.request<any>('GET', `/draft_orders/${encodeURIComponent(id)}.json`);
    return res?.draft_order || null;
  }

  /** Completes the draft into a real order, unpaid (cash on delivery). */
  async completeDraftOrder(id: string): Promise<any> {
    const res = await this.request<any>('PUT', `/draft_orders/${encodeURIComponent(id)}/complete.json?payment_pending=true`);
    return res?.draft_order || null;
  }

  async deleteDraftOrder(id: string): Promise<void> {
    await this.request<any>('DELETE', `/draft_orders/${encodeURIComponent(id)}.json`);
  }

  async isConfigured(): Promise<boolean> {
    return !!(await this.getConfig());
  }
}

import { Injectable, Logger, Optional } from '@nestjs/common';
import { SettingsService } from '../settings/settings.service';

/**
 * Paymob (Accept, Egypt) — read-only client. Only two calls are used:
 *   POST /api/auth/tokens {api_key}                         → bearer token (valid ~60 min; cached 45)
 *   POST /api/ecommerce/orders/transaction_inquiry {merchant_order_id}  → the transaction for a Shopify payment id
 *   GET  /api/acceptance/transactions/:id                   → refresh a known transaction (refunds, settlement)
 * Nothing here moves money. The key comes from Settings ← Integrations ← Paymob, else the environment
 * (PAYMOB_API_KEY) — never a response, never a log line.
 */
export class PaymobApiError extends Error {
  constructor(message: string, readonly status = 0, readonly retry = true) { super(message); }
}

@Injectable()
export class PaymobApiService {
  private readonly logger = new Logger(PaymobApiService.name);
  private token = '';
  private tokenAt = 0;
  /** The key the cached token was made with — a changed key never reuses the old token. */
  private tokenKey = '';
  private tokenPromise: Promise<string> | null = null;

  constructor(@Optional() private readonly settings?: SettingsService) {}

  private get base(): string {
    return String(process.env.PAYMOB_BASE_URL || 'https://accept.paymob.com').replace(/\/+$/, '');
  }

  private async apiKey(): Promise<string> {
    try { if (this.settings) return (await this.settings.getPaymobCredentials()).apiKey; } catch { /* fall back to the environment */ }
    return String(process.env.PAYMOB_API_KEY || '').trim();
  }

  async isConfigured(): Promise<boolean> {
    return !!(await this.apiKey());
  }

  private async call(path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<{ status: number; body: any }> {
    let res: Response;
    try {
      res = await fetch(this.base + path, { ...init, redirect: 'error', signal: AbortSignal.timeout(init.timeoutMs || 15000) });
    } catch (e: any) {
      throw new PaymobApiError(`تعذّر الاتصال بـ Paymob (${e?.name === 'TimeoutError' ? 'انتهت المهلة' : 'شبكة'})`, 0, true);
    }
    let body: any = null;
    try { body = await res.json(); } catch { body = null; }
    return { status: res.status, body };
  }

  /** A token for `key` (a candidate key in a test), cached 45 min for the configured key only. */
  private async requestToken(key: string): Promise<string> {
    const { status, body } = await this.call('/api/auth/tokens', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ api_key: key }),
    });
    if (status < 200 || status >= 300 || !body?.token) {
      throw new PaymobApiError(status === 403 || status === 401 ? 'Paymob رفضت مفتاح API — تأكد أنك نسخت «مفتاح API» كاملًا' : `Paymob auth HTTP ${status}`, status, status >= 500);
    }
    return String(body.token);
  }

  private async authToken(force = false): Promise<string> {
    const key = await this.apiKey();
    if (!key) throw new PaymobApiError('مفتاح Paymob غير مضبوط — أضفه من الإعدادات ← التكاملات ← Paymob', 0, false);
    if (!force && this.token && this.tokenKey === key && Date.now() - this.tokenAt < 45 * 60_000) return this.token;
    if (this.tokenPromise) return this.tokenPromise;
    this.tokenPromise = (async () => {
      const token = await this.requestToken(key);
      this.token = token; this.tokenAt = Date.now(); this.tokenKey = key;
      return token;
    })();
    try { return await this.tokenPromise; } finally { this.tokenPromise = null; }
  }

  /** Drops the cached token (after the key changes). */
  forget(): void { this.token = ''; this.tokenAt = 0; this.tokenKey = ''; }

  /** Authenticated call; a 401 once refreshes the token and retries. */
  private async authed(path: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
    let token = await this.authToken();
    let r = await this.call(path, { ...init, headers: { 'Content-Type': 'application/json', ...(init.headers || {}), Authorization: `Bearer ${token}` } });
    if (r.status === 401) {
      token = await this.authToken(true);
      r = await this.call(path, { ...init, headers: { 'Content-Type': 'application/json', ...(init.headers || {}), Authorization: `Bearer ${token}` } });
    }
    return r;
  }

  /** Checks the configured key works — or `candidate`, a key typed in Settings before it is saved. */
  async ping(candidate?: string): Promise<{ ok: boolean; message: string }> {
    try {
      if (candidate) await this.requestToken(candidate.trim()); else await this.authToken(true);
      return { ok: true, message: 'الاتصال بـ Paymob يعمل' };
    } catch (e: any) { return { ok: false, message: e?.message || 'تعذّر الاتصال بـ Paymob' }; }
  }

  /** The transaction Paymob holds for a Shopify payment id. null = Paymob does not know it (404). */
  async byMerchantOrderId(merchantOrderId: string): Promise<any | null> {
    const id = String(merchantOrderId || '').trim();
    if (!id) return null;
    const token = await this.authToken();
    const { status, body } = await this.authed('/api/ecommerce/orders/transaction_inquiry', {
      method: 'POST', body: JSON.stringify({ auth_token: token, merchant_order_id: id }),
    });
    if (status === 404) return null;
    if (status < 200 || status >= 300 || !body || typeof body !== 'object') {
      throw new PaymobApiError(`Paymob inquiry HTTP ${status}`, status, status === 0 || status >= 500 || status === 429);
    }
    if (body.id === undefined || body.id === null) return null;
    return body;
  }

  async byTransactionId(transactionId: string): Promise<any | null> {
    const id = String(transactionId || '').replace(/\D/g, '');
    if (!id) return null;
    const { status, body } = await this.authed(`/api/acceptance/transactions/${id}`, { method: 'GET' });
    if (status === 404) return null;
    if (status < 200 || status >= 300 || !body || typeof body !== 'object') {
      throw new PaymobApiError(`Paymob transaction HTTP ${status}`, status, status === 0 || status >= 500 || status === 429);
    }
    return body;
  }
}

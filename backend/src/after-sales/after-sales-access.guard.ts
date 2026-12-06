import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';

@Injectable()
export class AfterSalesAccessGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const user = context.switchToHttp().getRequest().user;
    if (!user?.userId) return false;
    if (user.role === 'admin') return true;
    const handler = context.getHandler().name;
    const perms: string[] = user.perms || [];
    if (handler === 'get' && perms.includes('complaints')) return true;
    if (handler === 'get' && perms.includes('pickup-orders')) return true;
    // «خطة الحل» from a complaint: the same request form; the service accepts it only for a complaint's request.
    if (['quote', 'create'].includes(handler) && perms.includes('complaints-plan')) return true;
    if (handler === 'report') return perms.includes('reports');
    if (['quote', 'create', 'invoices'].includes(handler)) return perms.includes('transaction');
    if (handler === 'sync') return perms.includes('shopify-prepare-ship');
    return ['transaction', 'complaints-plan', 'movements', 'reports', 'inventory-units-condition', 'shopify-prepare-ship'].some(p => perms.includes(p));
  }
}

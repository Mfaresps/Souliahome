jest.mock('../../src/employee-performance/employee-scoring.service', () => ({ EmployeeScoringService: class {} }));
import { FollowUpsService } from '../../src/followups/followups.service';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { runInNewContext } from 'vm';

function fixture() {
  const service: any = Object.create(FollowUpsService.prototype);
  const exec = jest.fn().mockResolvedValue({ modifiedCount: 2 });
  service.model = { updateMany: jest.fn(() => ({ exec })) };
  service.presence = { emitEvent: jest.fn() };
  service.logger = { error: jest.fn() };
  return { service, exec };
}

describe('Order outcomes close follow-up trails', () => {
  it('closes older confirmation tickets when the customer cancels in another ticket', async () => {
    const { service } = fixture();
    const source = { _id: 'latest', ticketNo: 'FU-2909-2', shopifyOrderId: 'local-2909', orderRef: '2909',
      reason: 'عملية تأكيد الطلب', status: 'العميل ألغى الطلب' };
    service.model.findById = () => ({ lean: async () => ({ ...source, status: 'في انتظار العميل' }) });
    service.model.findOneAndUpdate = jest.fn(() => ({ lean: async () => source }));
    await service.update('latest', { status: source.status });
    const [query, update] = service.model.updateMany.mock.calls[0];
    expect(query).toMatchObject({ _id: { $ne: 'latest' }, reason: source.reason,
      autoSource: { $ne: 'shipping-issue' }, status: { $nin: expect.arrayContaining(['العميل ألغى الطلب']) } });
    expect(query.$or).toContainEqual({ orderRef: { $in: ['2909', '#2909'] } });
    expect(update.$set).toMatchObject({ status: source.status, orderOutcome: 'cancelled', deferredUntil: null, escalationLevel: 0 });
    expect(update.$push.comments.text).toContain(source.ticketNo);
  });
  it.each(['معلق', 'معتمد'])('closes only confirmation tasks when a deposit is %s', async status => {
    const { service, exec } = fixture();
    const order = { _id: 'local1', shopifyId: 'remote1', ref: '2952', status: 'pending',
      depositReceipts: [{ status, amount: 810 }] };
    await service.closeConfirmationForDeposit(order, 'Agent');
    const [query, update] = service.model.updateMany.mock.calls[0];
    expect(query).toMatchObject({ reason: 'عملية تأكيد الطلب', autoSource: { $ne: 'shipping-issue' },
      status: { $nin: expect.arrayContaining(['تمت عملية التأكيد']) }, orderOutcome: { $in: ['', null] } });
    expect(query.$or).toContainEqual({ shopifyOrderId: { $in: ['local1', 'remote1'] } });
    expect(update.$set).toMatchObject({ status: 'تمت عملية التأكيد', orderOutcome: 'confirmed', deferredUntil: null });
    expect(update.$set.resolution).toBe(status === 'معلق' ? 'تم تسجيل عربون بانتظار المراجعة' : 'تم تسجيل عربون معتمد');
    exec.mockResolvedValue({ modifiedCount: 0 });
    service.presence.emitEvent.mockClear();
    await service.closeConfirmationForDeposit(order);
    expect(service.presence.emitEvent).not.toHaveBeenCalled();
  });

  describe('deposit wording follows the deposit (#3307)', () => {
    const base = { _id: 'local1', shopifyId: 'remote1', ref: '3307', status: 'pending' };

    it('withdrawn receipt + ship without deposit: update line, never «awaiting review»', async () => {
      const { service } = fixture();
      await service.refreshDepositOutcome({ ...base, shipWithoutDeposit: true,
        depositReceipts: [{ status: 'مسحوب', amount: 500, withdrawnAt: '2026-11-28T18:10:00Z' }] }, 'Malak Abbas');
      const [query, update] = service.model.updateMany.mock.calls[0];
      expect(query).toMatchObject({ orderOutcome: 'confirmed', cancelled: { $ne: true } });
      expect(query.resolution.$in).toEqual(expect.arrayContaining(['تم تسجيل عربون بانتظار المراجعة', 'تم تسجيل عربون معتمد']));
      expect(query.resolution.$in).not.toContain('الشحن بدون عربون');
      expect(query.$or).toContainEqual({ shopifyOrderId: { $in: ['local1', 'remote1'] } });
      expect(update.$set).toEqual({ resolution: 'الشحن بدون عربون' });
      expect(update.$push.comments).toMatchObject({ authorId: 'system', kind: 'decision',
        text: 'تحديث العربون: سُحب إيصال العربون، ويُشحن الطلب بدون عربون — بواسطة Malak Abbas' });
      // A trail still open is closed as confirmed (shipping without a deposit IS a confirmation).
      const [closeQuery, closeUpdate] = service.model.updateMany.mock.calls[1];
      expect(closeQuery).toMatchObject({ orderOutcome: { $in: ['', null] }, reason: 'عملية تأكيد الطلب' });
      expect(closeUpdate.$set).toMatchObject({ status: 'تمت عملية التأكيد', resolution: 'الشحن بدون عربون' });
    });

    it('rejected receipt with no other choice: «no deposit», trail not closed', async () => {
      const { service } = fixture();
      await service.refreshDepositOutcome({ ...base, depositReceipts: [{ status: 'مرفوض', amount: 500, reviewedAt: '2026-11-28T18:00:00Z' }] }, 'Admin');
      expect(service.model.updateMany).toHaveBeenCalledTimes(1);
      const [, update] = service.model.updateMany.mock.calls[0];
      expect(update.$set.resolution).toBe('لا يوجد عربون مسجّل');
      expect(update.$push.comments.text).toBe('تحديث العربون: رُفض إيصال العربون، ولا يوجد عربون مسجّل على الطلب حاليًا — بواسطة Admin');
    });

    it('a pending deposit later approved: the trail says approved', async () => {
      const { service } = fixture();
      await service.refreshDepositOutcome({ ...base, depositReceipts: [{ status: 'معتمد', amount: 500 }] });
      const [query, update] = service.model.updateMany.mock.calls[0];
      expect(query.resolution.$in).toContain('تم تسجيل عربون بانتظار المراجعة');
      expect(query.resolution.$in).not.toContain('تم تسجيل عربون معتمد');
      expect(update.$set.resolution).toBe('تم تسجيل عربون معتمد');
      expect(update.$push.comments.text).toBe('تحديث العربون: اعتُمد العربون');
    });

    it('renames the old «ديبوزت» resolutions to «عربون» once, leaving history lines alone', async () => {
      const { service } = fixture();
      await service.renameLegacyDepositOutcomes();
      const calls = service.model.updateMany.mock.calls.map(([q, u]: any[]) => [q.resolution, u.$set.resolution, !!u.$push]);
      expect(calls).toEqual(expect.arrayContaining([
        ['تم تسجيل ديبوزت بانتظار المراجعة', 'تم تسجيل عربون بانتظار المراجعة', false],
        ['تم تسجيل ديبوزت معتمد', 'تم تسجيل عربون معتمد', false],
      ]));
    });

    it('a cancelled order is left alone', async () => {
      const { service } = fixture();
      await service.refreshDepositOutcome({ ...base, cancelled: true, depositReceipts: [] });
      expect(service.model.updateMany).not.toHaveBeenCalled();
    });

    it('repairs a stale trail once at startup, and only where it disagrees', async () => {
      const { service } = fixture();
      service.model.find = jest.fn(() => ({ select: () => ({ lean: () => ({ exec: async () => [
        { shopifyOrderId: 'local1', orderRef: '3307', resolution: 'تم تسجيل عربون بانتظار المراجعة' },
        { shopifyOrderId: 'local2', orderRef: '3308', resolution: 'تم تسجيل عربون معتمد' },
      ] }) }) }));
      const find = jest.fn(() => ({ toArray: async () => [
        { _id: 'local1', ref: '3307', status: 'pending', shipWithoutDeposit: true, depositReceipts: [{ status: 'مسحوب', amount: 500 }] },
        { _id: 'local2', ref: '3308', status: 'pending', depositReceipts: [{ status: 'معتمد', amount: 300 }] },
      ] }));
      service.model.db = { collection: jest.fn(() => ({ find })) };
      await service.reconcileDepositOutcomes();
      const updates = service.model.updateMany.mock.calls.filter(([q]: any[]) => q.orderOutcome === 'confirmed');
      expect(updates).toHaveLength(1);
      expect(updates[0][0].$or).toContainEqual({ shopifyOrderId: { $in: ['local1'] } });
      expect(updates[0][1].$set.resolution).toBe('الشحن بدون عربون');
    });
  });

  it.each([
    { depositReceipts: [] },
    { depositReceipts: [{ status: 'مسودة', amount: 810 }] },
    { depositReceipts: [{ status: 'مرفوض', amount: 810 }] },
    { depositReceipts: [{ status: 'مُسترد', amount: 810 }] },
    { depositReceipts: [{ status: 'معلق', amount: 0 }] },
    { cancelled: true, depositReceipts: [{ status: 'معتمد', amount: 810 }] },
    { status: 'rejected', depositReceipts: [{ status: 'معتمد', amount: 810 }] },
  ])('does not close confirmation without a valid deposit: %j', async order => {
    const { service } = fixture();
    await service.closeConfirmationForDeposit({ _id: 'local1', ...order });
    expect(service.model.updateMany).not.toHaveBeenCalled();
  });

  it('repairs historical confirmation trails using linked order ids as well as references', async () => {
    const { service } = fixture();
    service.model.find = jest.fn(() => ({ select: () => ({ lean: () => ({ exec: async () =>
      [{ shopifyOrderId: 'remote1', orderRef: '#2952' }] }) }) }));
    const find = jest.fn((_query: any, _options: any) => ({ toArray: async () => [{ _id: 'local1', shopifyId: 'remote1', ref: '2952',
      status: 'pending', depositReceipts: [{ status: 'معتمد', amount: 810 }] }] }));
    service.model.db = { collection: jest.fn(() => ({ find })) };
    await service.reconcileDepositConfirmations();
    expect(find.mock.calls[0][0]).toMatchObject({ depositReceipts: { $elemMatch: {
      status: { $in: ['معلق', 'معتمد'] }, amount: { $gt: 0 } } } });
    expect(find.mock.calls[0][0].$or).toContainEqual({ shopifyId: { $in: ['remote1'] } });
    expect(service.model.updateMany.mock.calls[0][1].$set.status).toBe('تمت عملية التأكيد');
  });

  it.each(['تم دفع العربون', 'سيتم الشحن بدون عربون'])('records confirmation and payment outcome: %s', async detail => {
    const { service } = fixture();
    await service.closeForOrder({ transactionId: 'tx1', shopifyOrderIds: ['local1', 'remote1'], orderRef: '#2871' }, 'confirmed', detail, 'Agent');
    const [query, update] = service.model.updateMany.mock.calls[0];
    expect(query.$or).toEqual(expect.arrayContaining([{ transactionId: 'tx1' }, { shopifyOrderId: { $in: ['local1', 'remote1'] } }]));
    expect(query.orderOutcome).toEqual({ $in: ['', null] });
    expect(query.autoSource).toEqual({ $ne: 'shipping-issue' });
    expect(update.$set).toMatchObject({ status: 'تمت عملية التأكيد', orderOutcome: 'confirmed', transactionId: 'tx1', escalationLevel: 0 });
    expect(update.$push.comments).toMatchObject({ authorId: 'system', kind: 'decision', text: `العميل أكد الطلب — ${detail} — بواسطة Agent` });
    expect(service.presence.emitEvent).toHaveBeenCalledWith('followup:changed', { action: 'update' });
  });

  it('closes cancellation with the saved reason and can supersede confirmation once', async () => {
    const { service, exec } = fixture();
    await service.closeForOrder({ transactionId: 'tx1' }, 'cancelled', 'العميل طلب الإلغاء', 'Manager');
    const [query, update] = service.model.updateMany.mock.calls[0];
    expect(query.orderOutcome).toEqual({ $ne: 'cancelled' });
    expect(update.$set).toMatchObject({ status: 'العميل ألغى الطلب', orderOutcome: 'cancelled', resolution: 'العميل طلب الإلغاء' });
    expect(update.$push.comments.text).toContain('العميل طلب الإلغاء');
    service.presence.emitEvent.mockClear();
    exec.mockResolvedValueOnce({ modifiedCount: 0 });
    await service.closeForOrder({ transactionId: 'tx1' }, 'cancelled', 'العميل طلب الإلغاء');
    expect(service.presence.emitEvent).not.toHaveBeenCalled();
  });

  it('does not match unrelated trails when the order has no identifiers', async () => {
    const { service } = fixture();
    await service.closeForOrder({}, 'confirmed', 'paid');
    expect(service.model.updateMany).not.toHaveBeenCalled();
  });

  it('reconciles historical cancellations at startup even when all tickets already have numbers', async () => {
    const { service } = fixture();
    const select = jest.fn().mockReturnThis();
    const query = { select, sort: jest.fn().mockReturnThis(), lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]).mockResolvedValueOnce([]).mockResolvedValueOnce([{ orderRef: '#2856' }]) };
    select.mockReturnValue(query);
    service.model.find = jest.fn(() => query);
    const cancelledAt = '2026-10-22T14:23:48.849Z';
    const find = jest.fn(() => ({ toArray: jest.fn().mockResolvedValueOnce([
      { _id: 'local1', shopifyId: 'remote1', ref: '2856', cancelReason: 'الرقم غلط', cancelledBy: 'Manager', cancelledAt },
    ]) }));
    const transactionFind = jest.fn(() => ({ toArray: async () => [] }));
    service.model.db = { collection: (name: string) => ({ find: name === 'shopifyorders' ? find : transactionFind }) };
    service.logger.log = jest.fn();
    await service.onModuleInit();
    expect(service.model.find).toHaveBeenCalledWith({ cancelled: { $ne: true }, status: { $nin: expect.any(Array) }, orderOutcome: { $in: ['', null] } });
    expect(find).toHaveBeenCalledWith({ cancelled: true, ref: { $in: ['2856', '#2856'] } }, expect.any(Object));
    const [filter, update] = service.model.updateMany.mock.calls[0];
    expect(filter.$or).toContainEqual({ shopifyOrderId: { $in: ['local1', 'remote1'] } });
    expect(update.$set).toMatchObject({ status: 'العميل ألغى الطلب', orderOutcome: 'cancelled', closedAt: new Date(cancelledAt), deferredUntil: null });
    expect(update.$push.comments.text).toContain('الرقم غلط — بواسطة Manager');
  });

  it('does not scan orders or update anything when there are no open trails', async () => {
    const { service } = fixture();
    service.model.find = () => ({ select: () => ({ lean: () => ({ exec: async () => [] }) }) });
    service.model.db = { collection: jest.fn() };
    await service.reconcileCancelledOrders();
    expect(service.model.db.collection).not.toHaveBeenCalled();
    expect(service.model.updateMany).not.toHaveBeenCalled();
  });

  it('logs a persistence failure without failing an already committed order', async () => {
    const { service, exec } = fixture();
    exec.mockRejectedValueOnce(new Error('database offline'));
    await service.closeForOrder({ transactionId: 'tx1' }, 'confirmed', 'paid');
    expect(service.logger.error).toHaveBeenCalledWith(expect.stringContaining('database offline'));
    expect(service.presence.emitEvent).not.toHaveBeenCalled();
  });

  it('rejects comments, calls and status edits on a system-closed trail', async () => {
    const { service } = fixture();
    service.model.findById = () => ({ lean: async () => ({ orderOutcome: 'confirmed' }) });
    await expect(service.addComment('f1', 'u1', 'Agent', 'extra')).rejects.toThrow('المتابعة مغلقة');
    await expect(service.addCallAttempt('f1', 'u1', 'Agent', 'answered')).rejects.toThrow('المتابعة مغلقة');
    await expect(service.update('f1', { status: 'open' })).rejects.toThrow('المتابعة مغلقة');
    await expect(service.cancel('f1', 'other', 'u1', 'Agent')).rejects.toThrow('المتابعة مغلقة');
  });

  it.each(['editComment', 'deleteComment'])('protects the final system entry from %s, even for admins', async method => {
    const { service } = fixture();
    service.model.findById = async () => ({ comments: [{ _id: 'c1', authorId: 'system', kind: 'decision' }] });
    const args = method === 'editComment' ? ['f1', 'c1', 'admin', 'changed', true] : ['f1', 'c1', 'admin', true];
    await expect(service[method](...args)).rejects.toThrow('نتيجة النظام');
  });

  it.each(['confirmed', 'cancelled'])('renders a distinct final %s entry without edit controls', outcome => {
    const html = readFileSync(resolve(__dirname, '../../../frontend/public/index.html'), 'utf8');
    const start = html.indexOf('function _fuRenderCommentThread(');
    const end = html.indexOf('const FU_CALL_PHONE_ICON', start);
    // Nov 29, 2026: the formatter first rewords old «ديبوزت» system phrases (_FU_DEPOSIT_PHRASES + _fuDepositWording).
    const formatterStart = html.indexOf('const _FU_DEPOSIT_PHRASES');
    const formatterEnd = html.indexOf('function renderMyFollowUpComment(', formatterStart);
    // Since the trail started updating its rows in place (_fuSyncCommentThread), a first render goes through a
    // <template> and replaceChildren. This is the smallest DOM that path needs; the markup is what gets checked.
    const element: any = {
      innerHTML: '', scrollTop: 0, scrollHeight: 100, clientHeight: 0, dataset: {},
      closest: () => null, querySelector: () => null,
      replaceChildren(node: any) { this.innerHTML = node?.outerHTML || ''; },
    };
    const document = { createElement: () => {
      let markup = '';
      return { set innerHTML(value: string) { markup = value; }, get innerHTML() { return markup; },
        content: { get firstElementChild() { return { outerHTML: markup, classList: { contains: () => true }, querySelectorAll: () => [] }; } } };
    } };
    const context = {
      document, matchMedia: () => ({ matches: false }),
      qs: (selector: string) => selector === '#fu-comment-thread' ? element : null, followUps: [{ _id: 'f1', orderOutcome: outcome,
        comments: [{ _id: 'c1', authorId: 'system', authorName: 'النظام', kind: 'decision', text: 'Final outcome', createdAt: new Date().toISOString() }] }],
      fuCommentTargetId: 'f1', currentUser: { _id: 'admin' }, isAdmin: () => true,
      users: [], userAvatarHtml: () => '', cmtJobTitleHtml: () => '',
      commentReactionsHtml: () => '',
      esc: (value: any) => String(value || ''), escHtml: (value: any) => String(value || ''),
      fmtDateTime: () => '', _fuRelTime: () => '', t: (value: string) => value,
    };
    runInNewContext(html.slice(formatterStart, formatterEnd) + html.slice(start, end) + '\n_fuRenderCommentThread();', context);
    expect(element.innerHTML).toContain('Final outcome');
    // ⚠ Checked outside icons: the «verified» badge SVG carries its own green, which made the confirmed case pass
    // while the entry itself had no outcome colour (Dec 2, 2026 — both outcomes render identically; real finding).
    expect(element.innerHTML.replace(/<svg[\s\S]*?<\/svg>/g, '')).toContain(outcome === 'confirmed' ? '#16a34a' : '#dc2626');
    expect(element.innerHTML).not.toContain('fu-timeline-menu-btn');
  });
});

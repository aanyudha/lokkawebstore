import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { readEnv } from '../src/config/env.js';
import {
  financialTransactions,
  inventoryMovements,
  preOrderInvoices,
  preOrderPayments,
  productVariants,
  sales,
} from '../src/db/schema/index.js';
import { createAuth } from '../src/modules/auth/service.js';
import { createAccounting } from '../src/modules/finance/accounting.js';
import { createLedger, resolvePeriod } from '../src/modules/finance/ledger.js';
import { createPreOrders } from '../src/modules/pre-orders/service.js';
import { storefrontNavigationFixture } from './helpers/storefront-navigation-fixture.js';

let f: Awaited<ReturnType<typeof storefrontNavigationFixture>>;
let po: ReturnType<typeof createPreOrders>;
let at: Date;
const clock = (day: string) => {
  at = new Date(day + 'T08:00:00Z');
};
const range = (from: string, to = from) =>
  resolvePeriod({ period: 'custom', from, to });
const cash = (from: string, to?: string) =>
  createLedger(f.db).cashFlow(range(from, to));
const profits = (from: string, to?: string) =>
  createAccounting(f.db).report(range(from, to));
const base = () => ({
  customerId: f.customer.customer.id,
  customerPhone: '081240001234',
  description: 'Custom Batik Blazer',
  quantity: '2',
  unitPrice: '2000000',
  unitCost: '800000',
  depositRequired: '1500000',
  itemNotes: 'Made to measurement',
});
const instrument = (amount: string, day: string) => ({
  requestId: randomUUID(),
  amount,
  method: 'BANK_TRANSFER',
  reference: 'Bank fixture',
  paidAt: day + 'T07:00',
});

beforeAll(async () => {
  f = await storefrontNavigationFixture();
  po = createPreOrders(f.db, () => at);
}, 30_000);
afterAll(async () => f?.cleanup());

it('posts Dec 3 DP and Dec 22 final cash, then recognizes Dec 23 revenue and HPP exactly once', async () => {
  clock('2026-12-03');
  const stock = await f.db.select().from(productVariants);
  const staff = f.admin.id;
  const order = await po.create(base(), staff);
  const number = order.poNumber;
  expect(order).toMatchObject({
    poNumber: 'PO-20261203-000001',
    agreedTotal: 4000000n,
    status: 'DRAFT',
    customerName: f.customer.customer.name,
  });
  await expect(po.transition(number, 'complete', staff)).rejects.toThrow(
    /current pre-order stage/,
  );
  await po.transition(number, 'open', staff);
  const dp = instrument('1500000', '2026-12-03');
  const [first, repeated] = await Promise.all([
    po.payment(number, 'DEPOSIT', dp, staff),
    po.payment(number, 'DEPOSIT', dp, staff),
  ]);
  expect(repeated.id).toBe(first.id);
  await expect(
    po.payment(number, 'DEPOSIT', { ...dp, amount: '1500001' }, staff),
  ).rejects.toThrow(/different details/);
  expect(await f.db.$count(preOrderPayments)).toBe(1);
  expect(await f.db.$count(financialTransactions)).toBe(1);
  expect((await cash('2026-12-03')).transactions).toMatchObject([
    {
      category: 'PO_DEPOSIT',
      amountRupiah: 1500000n,
      transactionNumber: number,
    },
  ]);
  expect(await profits('2026-12-03')).toMatchObject({
    revenue: 0n,
    cogs: 0n,
    grossProfit: 0n,
  });
  await expect(po.transition(number, 'cancel', staff)).rejects.toThrow(
    /Refund\/reversal workflow/,
  );
  await expect(
    createLedger(f.db).voidTransaction(
      { reason: 'fixture' },
      (await cash('2026-12-03')).transactions[0]!.id,
      staff,
    ),
  ).rejects.toThrow(/refund or reversal/);
  await po.transition(number, 'produce', staff);
  clock('2026-12-20');
  const invoice = await po.issueInvoice(
    number,
    { dueDate: '2026-12-22', instructions: 'Bank transfer' },
    staff,
  );
  expect(invoice).toMatchObject({
    invoiceNumber: 'INV-' + number,
    total: 4000000n,
    credit: 1500000n,
    amountDue: 2500000n,
    issuedBy: staff,
  });
  expect(await cash('2026-12-20')).toMatchObject({
    income: 0n,
    transactionCount: 0,
  });
  expect(await profits('2026-12-20')).toMatchObject({
    revenue: 0n,
    cogs: 0n,
    grossProfit: 0n,
  });
  await expect(po.transition(number, 'complete', staff)).rejects.toThrow(
    /current pre-order stage/,
  );

  clock('2026-12-22');
  await expect(
    po.payment(number, 'FINAL', instrument('2500001', '2026-12-22'), staff),
  ).rejects.toThrow(/exceeds/);
  await po.payment(number, 'FINAL', instrument('2500000', '2026-12-22'), staff);
  expect(await po.detail(number)).toMatchObject({
    order: { status: 'FULLY_PAID', completedAt: null },
    balance: 0n,
    payments: [
      { payment: { paidTotalAfter: 1500000n } },
      { payment: { paidTotalAfter: 4000000n } },
    ],
    invoice: { amountDue: 2500000n },
  });
  expect(
    await po.issueInvoice(number, { instructions: 'Changed' }, staff),
  ).toEqual(invoice);
  expect(await f.db.$count(preOrderInvoices)).toBe(1);
  expect(await profits('2026-12-03', '2026-12-22')).toMatchObject({
    revenue: 0n,
    cogs: 0n,
    grossProfit: 0n,
  });
  expect((await cash('2026-12-22')).transactions).toMatchObject([
    {
      category: 'PO_FINAL_PAYMENT',
      amountRupiah: 2500000n,
      transactionNumber: number,
    },
  ]);

  clock('2026-12-23');
  await Promise.all([
    po.transition(number, 'complete', staff),
    po.transition(number, 'complete', staff),
  ]);
  expect(await po.detail(number)).toMatchObject({
    order: { status: 'COMPLETED', completedBy: staff, completedAt: at },
    hpp: 1600000n,
  });
  expect(await profits('2026-12-23')).toMatchObject({
    revenue: 4000000n,
    cogs: 1600000n,
    grossProfit: 2400000n,
    saleCount: 1n,
    bySource: [{ key: 'PRE_ORDER', revenue: 4000000n, count: 1n }],
  });
  expect(await cash('2026-12-23')).toMatchObject({
    income: 0n,
    transactionCount: 0,
  });
  expect(await cash('2026-12-03', '2026-12-23')).toMatchObject({
    income: 4000000n,
    transactionCount: 2,
  });
  expect(await f.db.$count(sales)).toBe(0);
  expect(await f.db.$count(inventoryMovements)).toBe(0);
  expect(await f.db.select().from(productVariants)).toEqual(stock);
});

it('keeps partial DP awaiting deposit and applies existing incomplete HPP semantics on completion', async () => {
  clock('2027-01-03');
  const staff = f.admin.id;
  const order = await po.create(
    {
      ...base(),
      description: ['Custom jacket', 'Lining'],
      quantity: ['1', '1'],
      unitPrice: ['3900000', '100000'],
      unitCost: ['', '50000'],
      itemNotes: ['', ''],
    },
    staff,
  );
  await po.transition(order.poNumber, 'open', staff);
  await po.payment(
    order.poNumber,
    'DEPOSIT',
    instrument('1000000', '2027-01-03'),
    staff,
  );
  expect(await po.detail(order.poNumber)).toMatchObject({
    order: { status: 'AWAITING_DEPOSIT' },
    depositRemaining: 500000n,
    balance: 3000000n,
  });
  expect(await cash('2027-01-03')).toMatchObject({ income: 1000000n });
  expect(await profits('2027-01-03')).toMatchObject({ revenue: 0n });
  await po.payment(
    order.poNumber,
    'DEPOSIT',
    instrument('500000', '2027-01-03'),
    staff,
  );
  await po.transition(order.poNumber, 'produce', staff);
  await po.issueInvoice(order.poNumber, {}, staff);
  await po.payment(
    order.poNumber,
    'FINAL',
    instrument('2500000', '2027-01-03'),
    staff,
  );
  await po.transition(order.poNumber, 'complete', staff);
  expect(await profits('2027-01-03')).toMatchObject({
    revenue: 4000000n,
    cogs: null,
    knownCogs: 50000n,
    missingItemCount: 1n,
    grossProfit: null,
  });
  const detail = (await po.detail(order.poNumber))!;
  await expect(
    po.saveCost(
      order.poNumber,
      detail.items[0]!.id,
      { unitCost: '100' },
      staff,
    ),
  ).rejects.toThrow(/closed/);
});

it('validates draft terms, paginates filtered searches and protects admin routes and CSRF', async () => {
  clock('2027-02-03');
  const staff = f.admin.id;
  await expect(
    po.create({ ...base(), depositRequired: '4000001' }, staff),
  ).rejects.toThrow(/at most the agreed total/);
  const drafts = await Promise.all(
    Array.from({ length: 26 }, () =>
      po.create({ ...base(), customerPhone: '081299999999' }, staff),
    ),
  );
  expect(new Set(drafts.map((draft) => draft.poNumber)).size).toBe(26);
  expect(await po.list({ q: '081299999999', status: 'DRAFT' })).toMatchObject({
    listing: { total: 26, pages: 2 },
    rows: expect.any(Array),
  });
  expect(
    (await po.list({ q: '081299999999', status: 'DRAFT', page: '2' })).rows,
  ).toHaveLength(1);
  await po.transition(drafts[0]!.poNumber, 'cancel', staff);
  expect(
    (await po.list({ q: drafts[0]!.poNumber, status: 'CANCELLED' })).rows,
  ).toHaveLength(1);

  const origin = 'http://127.0.0.1:3070';
  const app = await buildApp(
    readEnv({
      ...process.env,
      DATABASE_URL: f.url,
      APP_URL: origin,
      NODE_ENV: 'test',
    }),
    {
      logger: false,
      database: { ...f.database, close: async () => {} },
    },
  );
  try {
    const login = (await createAuth(f.db).login(
      f.admin.email,
      'temporary-accounting-password',
      '127.0.0.1',
      'test',
    ))!;
    const cookies = {
      lokka_admin: login.sessionToken,
      lokka_admin_csrf: login.csrf,
    };
    const list = await app.inject({ url: '/admin/pre-orders', cookies });
    expect(list.statusCode).toBe(200);
    expect(list.headers['cache-control']).toContain('private, no-store');
    const detail = '/admin/pre-orders/' + drafts[1]!.poNumber;
    expect(
      (
        await app.inject({
          url: detail,
          cookies: {
            lokka_customer: f.customer.sessionToken,
            lokka_customer_csrf: f.customer.csrfToken,
          },
        })
      ).statusCode,
    ).toBe(303);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: detail + '/open',
          cookies,
          headers: { origin },
          payload: {},
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: detail + '/open',
          cookies,
          headers: { origin: 'https://untrusted.example.test' },
          payload: { csrf: login.csrf },
        })
      ).statusCode,
    ).toBe(403);
    expect((await app.inject({ url: detail, cookies })).body).toContain(
      'Draft',
    );
  } finally {
    await app.close();
  }
});

it('handles a deposit for the full total and finalizes an explicitly recorded zero cost', async () => {
  clock('2027-03-03');
  const staff = f.admin.id;
  const order = await po.create(
    { ...base(), depositRequired: '4000000', unitCost: '' },
    staff,
  );
  const number = order.poNumber;
  await po.transition(number, 'open', staff);
  await po.payment(
    number,
    'DEPOSIT',
    instrument('4000000', '2027-03-03'),
    staff,
  );
  await po.transition(number, 'produce', staff);
  const item = (await po.detail(number))!.items[0]!;
  await po.saveCost(number, item.id, { unitCost: '0' }, staff);
  expect(await po.issueInvoice(number, {}, staff)).toMatchObject({
    credit: 4000000n,
    amountDue: 0n,
  });
  expect(await po.detail(number)).toMatchObject({
    order: { status: 'FULLY_PAID' },
    items: [{ unitCost: 0n, costRecordedBy: staff }],
  });
  await po.transition(number, 'complete', staff);
  expect(await cash('2027-03-03')).toMatchObject({
    income: 4000000n,
    transactionCount: 1,
  });
  expect(await profits('2027-03-03')).toMatchObject({
    revenue: 4000000n,
    cogs: 0n,
    grossProfit: 4000000n,
  });
});

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { customers, orders, sales } from '../src/db/schema/index.js';
import { createBackOfficeCustomers } from '../src/modules/customer/back-office.js';
import { backOfficeOrdersFixture } from './helpers/back-office-orders-fixture.js';

let f: Awaited<ReturnType<typeof backOfficeOrdersFixture>>;
let read: ReturnType<typeof createBackOfficeCustomers>;
const url = '/admin/customers';

beforeAll(async () => {
  f = await backOfficeOrdersFixture();
  read = createBackOfficeCustomers(f.db);
}, 30_000);
afterAll(async () => f?.close());

it('protects customer pages with admin sessions and private headers', async () => {
  const detailUrl = `${url}/${f.customer.customer.id}`;
  for (const path of [url, detailUrl]) {
    for (const cookies of [{}, f.customerCookies]) {
      const result = await f.app.inject({ url: path, cookies });
      expect(result.statusCode).toBe(303);
      expect(result.headers.location).toBe('/admin/login');
    }
    const result = await f.app.inject({ url: path, cookies: f.adminCookies });
    expect(result.statusCode).toBe(200);
    expect(result.headers['cache-control']).toContain('private, no-store');
    expect(result.headers['referrer-policy']).toBe('strict-origin');
    for (const secret of [
      'secret-event-',
      'provider-reference-',
      'SECRET_RAW_PROVIDER_STATUS',
      'internal-request-id-',
      'secret-checkout.example.test',
      f.customer.sessionToken,
      f.customer.customer.passwordHash,
    ])
      expect(result.body).not.toContain(secret);
  }
  for (const value of ['not-a-uuid', randomUUID()]) {
    expect(
      (await f.app.inject({ url: `${url}/${value}`, cookies: f.adminCookies }))
        .statusCode,
    ).toBe(404);
  }
  expect(
    (
      await f.app.inject({
        url: url + '?q=missing-customer',
        cookies: f.adminCookies,
      })
    ).body,
  ).toContain('No customers match this search.');
  expect(
    (
      await f.app.inject({
        url: url + '?status=invalid',
        cookies: f.adminCookies,
      })
    ).statusCode,
  ).toBe(422);
});

it('paginates a customer filter and uses a stable ID tie-breaker for registration timestamps', async () => {
  const createdAt = new Date('2026-12-01T03:15:00Z');
  const fixtures = await f.db
    .insert(customers)
    .values(
      Array.from({ length: 26 }, (_, index) => ({
        name: 'Literal_ Customer',
        email: `filter-${index}@example.test`,
        emailNormalized: `filter-${index}@example.test`,
        passwordHash: 'unused-fixture-hash',
        createdAt,
      })),
    )
    .returning({ id: customers.id });
  const query = { status: 'unverified', q: 'literal_' };
  const first = await read.list(query);
  const second = await read.list({ ...query, page: '2' });
  expect(first.listing).toMatchObject({
    total: 26,
    pages: 2,
    next: '/admin/customers?status=unverified&q=literal_&page=2',
  });
  expect(first.rows).toHaveLength(25);
  expect([...first.rows, ...second.rows].map(({ id }) => id)).toEqual(
    fixtures
      .map(({ id }) => id)
      .sort()
      .reverse(),
  );
  expect(
    (await read.list({ q: 'FILTER-10@EXAMPLE.TEST', status: 'no-orders' }))
      .rows,
  ).toMatchObject([
    { orderCount: 0, paidOrderCount: 0, lifetimeSpend: 0n, lastOrderAt: null },
  ]);
  expect(
    (await read.list({ q: 'filter-10', status: 'verified' })).rows,
  ).toEqual([]);
  expect(
    (await read.list({ q: 'filter-10', status: 'has-orders' })).rows,
  ).toEqual([]);
  expect((await read.list({ q: '%' })).rows).toEqual([]);
});

it('uses linked completed sales and reuses effective order history with pagination', async () => {
  const customerId = f.customer.customer.id;
  const first = (await read.detail(customerId, {}))!;
  expect(first.customer).toMatchObject({
    paidOrderCount: 1,
    lifetimeSpend: f.preparing.grandTotal,
  });
  expect(first.averagePaidOrderValue).toBe(f.preparing.grandTotal);
  expect(first.customer.firstOrderAt).toBeInstanceOf(Date);
  expect(first.listing.total).toBeGreaterThan(25);
  const second = (await read.detail(customerId, { page: '2' }))!;
  const rows = [...first.rows, ...second.rows];
  expect(first.rows).toHaveLength(25);
  expect(new Set(rows.map((row) => row.orderNumber)).size).toBe(
    first.listing.total,
  );
  expect(rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        orderNumber: f.preparing.orderNumber,
        status: 'PREPARING_ORDER',
        paymentStatus: 'PAID',
      }),
      expect.objectContaining({
        orderNumber: f.delivered.orderNumber,
        status: 'DELIVERED',
        shipmentStatus: 'DELIVERED',
        tracking: 'JNE456',
      }),
      expect.objectContaining({
        orderNumber: f.review.orderNumber,
        status: 'PAYMENT_REVIEW',
        paymentStatus: 'REVIEW',
      }),
    ]),
  );
  expect(rows.some((row) => row.orderNumber === f.foreign.orderNumber)).toBe(
    false,
  );
});

it('keeps spend exact above safe integer range and excludes cancelled sales and POS activity', async () => {
  const customerId = f.other.customer.id;
  const paid = [9007199254740993n, 9007199254740994n];
  const statuses = ['PAID', 'COMPLETED', 'CANCELLED'] as const;
  const entries = await f.db
    .insert(orders)
    .values(
      statuses.map((status, index) => ({
        status,
        customerId,
        orderNumber: `WEB-20000101-00000${index + 1}`,
        idempotencyKey: randomUUID(),
        subtotal: paid[index] ?? 800n,
        grandTotal: paid[index] ?? 800n,
      })),
    )
    .returning();
  await f.db.insert(sales).values([
    ...entries.map((order) => ({
      source: 'WEBSTORE' as const,
      status: 'completed' as const,
      customerId,
      orderId: order.id,
      transactionNumber: order.orderNumber,
      subtotal: order.subtotal,
      total: order.grandTotal,
    })),
    {
      source: 'POS',
      status: 'completed',
      customerId,
      transactionNumber: 'POS-CUSTOMER-FIXTURE',
      subtotal: 200n,
      total: 200n,
    },
  ]);
  const detail = (await read.detail(customerId, {}))!;
  expect(detail.customer).toMatchObject({
    orderCount: 4,
    paidOrderCount: 2,
    lifetimeSpend: paid[0]! + paid[1]!,
  });
  expect(detail.averagePaidOrderValue).toBe(paid[1]);
});

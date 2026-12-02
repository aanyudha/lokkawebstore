import {
  and,
  count,
  desc,
  eq,
  exists,
  ilike,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import {
  customers,
  orderFulfillments,
  orders,
  sales,
} from '../../db/schema/index.js';
import { listInput, pagination, searchPattern } from '../catalog/listing.js';
import { FormError } from '../catalog/validation.js';
import {
  orderItemCount,
  orderPresentationFacts,
} from '../orders/presentation-facts.js';

export const adminCustomersPath = '/admin/customers';
export const customerFilters = [
  ['all', 'All'],
  ['verified', 'Verified'],
  ['unverified', 'Unverified'],
  ['has-orders', 'Has orders'],
  ['no-orders', 'No orders'],
] as const;

type Reader = Pick<Database['db'], 'select'>;

const webstore = eq(orders.source, 'WEBSTORE');
const profile = {
  id: customers.id,
  name: customers.name,
  email: customers.email,
  status: customers.status,
  createdAt: customers.createdAt,
  emailVerifiedAt: customers.emailVerifiedAt,
  lastLoginAt: customers.lastLoginAt,
};

function summarizedCustomers(
  db: Reader,
  where: SQL | undefined,
  limit: number,
  offset = 0,
) {
  const page = db
    .select(profile)
    .from(customers)
    .where(where)
    .orderBy(desc(customers.createdAt), desc(customers.id))
    .limit(limit)
    .offset(offset)
    .as('customer_page');
  // Aggregate only the selected page. The unique sale/order link prevents
  // duplicate commercial totals across multiple payment attempts.
  const summary = db
    .select({
      orderCount: count().as('order_count'),
      paidOrderCount: count(sales.id).as('paid_order_count'),
      lifetimeSpend: sql`coalesce(sum(${sales.total}), 0)`
        .mapWith(BigInt)
        .as('lifetime_spend'),
      firstOrderAt: sql`min(${orders.createdAt})`
        .mapWith(orders.createdAt)
        .as('first_order_at'),
      lastOrderAt: sql`max(${orders.createdAt})`
        .mapWith(orders.createdAt)
        .as('last_order_at'),
    })
    .from(orders)
    .leftJoin(
      sales,
      and(
        eq(sales.orderId, orders.id),
        eq(sales.customerId, orders.customerId),
        eq(sales.source, 'WEBSTORE'),
        eq(sales.status, 'completed'),
        inArray(orders.status, ['PAID', 'COMPLETED']),
      ),
    )
    .where(and(eq(orders.customerId, page.id), webstore))
    .as('customer_summary');
  return db
    .select({
      id: page.id,
      name: page.name,
      email: page.email,
      status: page.status,
      createdAt: page.createdAt,
      emailVerifiedAt: page.emailVerifiedAt,
      lastLoginAt: page.lastLoginAt,
      orderCount: summary.orderCount,
      paidOrderCount: summary.paidOrderCount,
      lifetimeSpend: summary.lifetimeSpend,
      firstOrderAt: summary.firstOrderAt,
      lastOrderAt: summary.lastOrderAt,
    })
    .from(page)
    .innerJoinLateral(summary, sql`true`)
    .orderBy(desc(page.createdAt), desc(page.id));
}

export function createBackOfficeCustomers(db: Database['db']) {
  return {
    async list(query: Record<string, unknown>) {
      const input = listInput(query);
      if (input.q.includes('\0'))
        throw new FormError('q', 'Enter valid search text.');
      const filter = customerFilters.find(
        ([key]) => key === (query.status ?? 'all'),
      )?.[0];
      if (!filter)
        throw new FormError('status', 'Choose a valid customer filter.');
      const match = input.q ? searchPattern(input.q) : '';
      const hasOrders = exists(
        db
          .select({ one: sql`1` })
          .from(orders)
          .where(and(eq(orders.customerId, customers.id), webstore)),
      );
      const where = and(
        match
          ? or(
              ilike(customers.name, match),
              ilike(customers.emailNormalized, match),
            )
          : undefined,
        {
          all: undefined,
          verified: isNotNull(customers.emailVerifiedAt),
          unverified: isNull(customers.emailVerifiedAt),
          'has-orders': hasOrders,
          'no-orders': sql`not ${hasOrders}`,
        }[filter],
      );
      return db.transaction(
        async (tx) => {
          const rows = await summarizedCustomers(
            tx,
            where,
            input.limit,
            input.offset,
          );
          const [total] = await tx
            .select({ count: count() })
            .from(customers)
            .where(where);
          return {
            rows,
            filter,
            listing: pagination(
              total!.count,
              input,
              adminCustomersPath,
              filter === 'all' ? {} : { status: filter },
            ),
          };
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    },

    detail(customerId: string, query: Record<string, unknown>) {
      const input = listInput({ page: query.page });
      return db.transaction(
        async (tx) => {
          const [customer] = await summarizedCustomers(
            tx,
            eq(customers.id, customerId),
            1,
          );
          if (!customer) return null;
          const { payment, status } = orderPresentationFacts(tx, new Date());
          const rows = await tx
            .select({
              orderNumber: orders.orderNumber,
              createdAt: orders.createdAt,
              grandTotal: orders.grandTotal,
              status,
              paymentStatus: payment.status,
              shipmentStatus: orderFulfillments.status,
              courier: orderFulfillments.courierName,
              tracking: orderFulfillments.trackingNumber,
              itemCount: orderItemCount,
            })
            .from(orders)
            .leftJoinLateral(payment, sql`true`)
            .leftJoin(
              orderFulfillments,
              eq(orderFulfillments.orderId, orders.id),
            )
            .where(and(webstore, eq(orders.customerId, customerId)))
            .orderBy(desc(orders.createdAt), desc(orders.id))
            .limit(input.limit)
            .offset(input.offset);
          const paid = BigInt(customer.paidOrderCount);
          return {
            customer,
            rows,
            averagePaidOrderValue: paid
              ? (customer.lifetimeSpend + paid / 2n) / paid
              : null,
            listing: pagination(
              customer.orderCount,
              input,
              `${adminCustomersPath}/${customerId}`,
            ),
          };
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    },
  };
}

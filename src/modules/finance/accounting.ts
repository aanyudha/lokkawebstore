import { and, desc, eq, gte, inArray, lte, or, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import {
  financialTransactions as expenses,
  preOrders,
  preOrderItems,
  saleItems,
  sales,
} from '../../db/schema/index.js';
import { EXPENSE_CATEGORIES, type CashFlowPeriod } from './ledger.js';

// Manual cash income (including PRODUCT_SALES) is cash-only. Only completed
// canonical sales or completed custom pre-orders recognize revenue.
export const MANUAL_INCOME_ACCOUNTING = 'CASH_ONLY' as const;

type ReportConnection =
  Database['db'] | Parameters<Parameters<Database['db']['transaction']>[0]>[0];
export async function readAccounting(
  tx: ReportConnection,
  period: CashFlowPeriod,
) {
  const validSales = and(
    eq(sales.status, 'completed'),
    inArray(sales.source, ['POS', 'WEBSTORE']),
    gte(sales.createdAt, period.from),
    lte(sales.createdAt, period.to),
  );
  const validExpenses = and(
    eq(expenses.status, 'POSTED'),
    eq(expenses.direction, 'EXPENSE'),
    or(
      and(eq(expenses.type, 'MANUAL'), eq(expenses.source, 'MANUAL')),
      eq(expenses.type, 'SHIPPING_EXPENSE'),
    ),
    inArray(expenses.category, [...EXPENSE_CATEGORIES]),
    gte(expenses.occurredAt, period.from),
    lte(expenses.occurredAt, period.to),
  );
  const recognized = tx.$with('recognized_sales').as(
    tx
      .select({
        id: sales.id,
        reference: sales.transactionNumber,
        source: sales.source,
        occurredAt: sales.createdAt,
        revenue: sales.total,
        shippingCharged: sales.shippingAmount,
        custom: sql<boolean>`false`.as('custom_sale'),
      })
      .from(sales)
      .where(validSales)
      .unionAll(
        tx
          .select({
            id: preOrders.id,
            reference: preOrders.poNumber,
            source: sql<'PRE_ORDER'>`'PRE_ORDER'::sale_source`,
            occurredAt: sql<Date>`${preOrders.completedAt}`,
            revenue: preOrders.agreedTotal,
            shippingCharged: sql<bigint>`0::bigint`,
            custom: sql<boolean>`true`,
          })
          .from(preOrders)
          .where(
            and(
              eq(preOrders.status, 'COMPLETED'),
              gte(preOrders.completedAt, period.from),
              lte(preOrders.completedAt, period.to),
            ),
          ),
      ),
  );
  const items = tx.$with('recognized_items').as(
    tx
      .select({
        id: saleItems.id,
        saleId: saleItems.saleId,
        product: saleItems.productNameSnapshot,
        variant: saleItems.variantNameSnapshot,
        sku: saleItems.skuSnapshot,
        quantity: saleItems.quantity,
        cost: saleItems.costSnapshot,
        custom: sql<boolean>`false`.as('custom_item'),
      })
      .from(saleItems)
      .unionAll(
        tx
          .select({
            id: preOrderItems.id,
            saleId: preOrderItems.preOrderId,
            product: preOrderItems.description,
            variant: sql<string>`'—'`,
            sku: sql<string>`'—'`,
            quantity: preOrderItems.quantity,
            cost: preOrderItems.unitCost,
            custom: sql<boolean>`true`,
          })
          .from(preOrderItems),
      ),
  );
  const itemJoin = and(
    eq(recognized.id, items.saleId),
    eq(recognized.custom, items.custom),
  );
  const bySourceRows = await tx
    .with(recognized)
    .select({
      key: recognized.source,
      revenue: sql<string>`sum(${recognized.revenue}::numeric)::text`,
      shippingCharged: sql<string>`sum(${recognized.shippingCharged}::numeric)::text`,
      count: sql<string>`count(*)::text`,
    })
    .from(recognized)
    .groupBy(recognized.source)
    .orderBy(recognized.source);
  // Cast before multiplication: a period aggregate may exceed pg bigint.
  const [costs] = await tx
    .with(recognized, items)
    .select({
      knownCogs: sql<string>`coalesce(sum(${items.quantity}::numeric * ${items.cost}), 0)::text`,
      itemCount: sql<string>`count(*)::text`,
      units: sql<string>`coalesce(sum(${items.quantity}::numeric), 0)::text`,
      missingItems: sql<string>`count(*) filter (where ${items.cost} is null)::text`,
    })
    .from(items)
    .innerJoin(recognized, itemJoin);
  const [missingSales] = await tx
    .with(recognized, items)
    .select({
      count: sql<string>`count(*)::text`,
    })
    .from(recognized)
    .where(sql`not exists (select 1 from ${items} where ${itemJoin})`);
  const byCategoryRows = await tx
    .select({
      key: expenses.category,
      total: sql<string>`sum(${expenses.amountRupiah}::numeric)::text`,
    })
    .from(expenses)
    .where(validExpenses)
    .groupBy(expenses.category)
    .orderBy(expenses.category);
  const recentSales = await tx
    .with(recognized)
    .select({
      id: recognized.id,
      reference: recognized.reference,
      source: recognized.source,
      occurredAt: recognized.occurredAt,
      revenue: recognized.revenue,
      shippingCharged: recognized.shippingCharged,
    })
    .from(recognized)
    .orderBy(
      desc(recognized.occurredAt),
      desc(recognized.id),
      recognized.custom,
    )
    .limit(100);
  const recentItems = await tx
    .with(recognized, items)
    .select({
      id: items.id,
      saleId: recognized.id,
      reference: recognized.reference,
      product: items.product,
      variant: items.variant,
      sku: items.sku,
      quantity: items.quantity,
      unitCost: items.cost,
      cogs: sql<
        string | null
      >`(${items.quantity}::numeric * ${items.cost})::text`,
    })
    .from(items)
    .innerJoin(recognized, itemJoin)
    .orderBy(
      desc(recognized.occurredAt),
      desc(recognized.id),
      recognized.custom,
      items.id,
    )
    .limit(200);
  const recentExpenses = await tx
    .select({
      id: expenses.id,
      occurredAt: expenses.occurredAt,
      category: expenses.category,
      notes: expenses.notes,
      total: expenses.amountRupiah,
    })
    .from(expenses)
    .where(validExpenses)
    .orderBy(desc(expenses.occurredAt), desc(expenses.id))
    .limit(100);
  const bySource = bySourceRows.map((r) => ({
    key: r.key,
    revenue: BigInt(r.revenue),
    count: BigInt(r.count),
  }));
  const byCategory = byCategoryRows.map((r) => ({
    ...r,
    total: BigInt(r.total),
  }));
  const revenue = bySource.reduce((sum, r) => sum + r.revenue, 0n);
  const shippingCharged = bySourceRows.reduce(
    (sum, r) => sum + BigInt(r.shippingCharged),
    0n,
  );
  const operatingExpenses = byCategory.reduce((sum, r) => sum + r.total, 0n);
  const missingItemCount = BigInt(costs!.missingItems);
  const missingSaleCount = BigInt(missingSales!.count);
  const knownCogs = BigInt(costs!.knownCogs);
  const cogs = missingItemCount || missingSaleCount ? null : knownCogs;
  const grossProfit = cogs === null ? null : revenue - cogs;
  return {
    revenue,
    merchandiseRevenue: revenue - shippingCharged,
    shippingCharged,
    cogs,
    knownCogs,
    grossProfit,
    operatingExpenses,
    netProfit: grossProfit === null ? null : grossProfit - operatingExpenses,
    missingItemCount,
    missingSaleCount,
    itemCount: BigInt(costs!.itemCount),
    units: BigInt(costs!.units),
    saleCount: bySource.reduce((sum, r) => sum + r.count, 0n),
    bySource,
    byCategory,
    recentSales,
    recentItems,
    recentExpenses,
  };
}
export function createAccounting(db: Database['db']) {
  return {
    async report(period: CashFlowPeriod) {
      return db.transaction(async (tx) => {
        await tx.execute(
          sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`,
        );
        return readAccounting(tx, period);
      });
    },
  };
}
export type Accounting = ReturnType<typeof createAccounting>;

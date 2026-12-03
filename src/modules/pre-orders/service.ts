import { and, count, desc, eq, ilike, or, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import {
  adminUsers,
  customers,
  financialTransactions,
  paymentMethod,
  preOrderCounters,
  preOrderInvoices,
  preOrderItems,
  preOrderPayments,
  preOrders,
  preOrderStatus,
} from '../../db/schema/index.js';
import { listInput, pagination, searchPattern } from '../catalog/listing.js';
import {
  choice,
  FormError,
  id,
  textField,
  type Form,
} from '../catalog/validation.js';
import { MAX_RUPIAH, rupiah } from '../finance/calculations.js';
import { periodMonthOf } from '../finance/ledger.js';

export const preOrdersPath = '/admin/pre-orders';
export const preOrderNumber = /^PO-\d{8}-\d{6,10}$/;
export const balanceDue = (total: bigint, paid: bigint) =>
  total > paid ? total - paid : 0n;
export const statuses = preOrderStatus.enumValues;
export const methods = paymentMethod.enumValues;
export const statusLabels: Record<(typeof statuses)[number], string> = {
  DRAFT: 'Draft',
  AWAITING_DEPOSIT: 'Awaiting DP',
  DEPOSIT_PAID: 'DP paid',
  IN_PRODUCTION: 'In production',
  FINAL_INVOICE_ISSUED: 'Final invoice issued',
  FULLY_PAID: 'Fully paid',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
};
type Tx = Parameters<Parameters<Database['db']['transaction']>[0]>[0];
type Reader = Pick<Tx, 'select'>;
type Header = typeof preOrders.$inferSelect;

function jakDate(at: Date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}
function optionalDate(form: Form, field: string) {
  const value = textField(form, field, 10);
  if (!value) return null;
  const parsed = new Date(value + 'T00:00:00Z');
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(+parsed) ||
    parsed.toISOString().slice(0, 10) !== value
  )
    throw new FormError(field, 'Choose a valid date.');
  return value;
}
function paymentDate(form: Form, now: Date) {
  const value = textField(form, 'paidAt', 16, true);
  const parsed = new Date(value + ':00Z');
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ||
    !Number.isFinite(+parsed) ||
    parsed.toISOString().slice(0, 16) !== value ||
    parsed > now ||
    parsed.getUTCFullYear() < 2000
  )
    throw new FormError(
      'paidAt',
      'Enter a valid payment date and time in UTC, up to the current time.',
    );
  return parsed;
}
function optionalCost(form: Form) {
  return textField(form, 'unitCost', 19) ? rupiah(form, 'unitCost') : null;
}
const itemFields = [
  'description',
  'quantity',
  'unitPrice',
  'unitCost',
  'itemNotes',
] as const;
export function itemRows(form: Form) {
  const columns = itemFields.map((key) => {
    const value = form[key];
    return Array.isArray(value) ? value : [value ?? ''];
  });
  if (
    columns[0]!.length > 25 ||
    columns.some((column) => column.length !== columns[0]!.length)
  )
    throw new FormError('items', 'Enter up to 25 complete item rows.');
  return columns[0]!.map((_, i) =>
    Object.fromEntries(itemFields.map((field, j) => [field, columns[j]![i]])),
  );
}
function itemsFrom(form: Form) {
  const rows = itemRows(form).map((row, position) => {
    const description = textField(row, 'description', 350, true);
    const rawQuantity = textField(row, 'quantity', 5, true);
    if (!/^[1-9]\d{0,4}$/.test(rawQuantity))
      throw new FormError(
        'quantity',
        'Item quantity must be a whole number from 1 to 99,999.',
      );
    const unitPrice = rupiah(row, 'unitPrice');
    if (!unitPrice)
      throw new FormError('unitPrice', 'Item price must be greater than zero.');
    return {
      description,
      quantity: Number(rawQuantity),
      unitPrice,
      lineTotal: BigInt(rawQuantity) * unitPrice,
      unitCost: optionalCost(row),
      notes: textField(row, 'itemNotes', 500) || null,
      position,
    };
  });
  const total = rows.reduce((sum, row) => sum + row.lineTotal, 0n);
  if (!total || total > MAX_RUPIAH)
    throw new FormError('items', 'Enter items with a supported total.');
  return { rows, total };
}

const paidSum = sql`coalesce(sum(${preOrderPayments.amount}), 0)`.mapWith(
  BigInt,
);
const paidForHeader =
  sql`(select ${paidSum} from ${preOrderPayments} where ${preOrderPayments.preOrderId} = ${preOrders.id})`.mapWith(
    BigInt,
  );

async function totals(db: Reader, preOrderId: string) {
  const [result] = await db
    .select({ paid: paidSum, count: count() })
    .from(preOrderPayments)
    .where(eq(preOrderPayments.preOrderId, preOrderId));
  return result!;
}
function requireStatus(order: Header, expected: Header['status']) {
  if (order.status !== expected)
    throw new FormError(
      'status',
      'This action is unavailable at the current pre-order stage.',
    );
}
async function lockOrder(tx: Tx, number: string) {
  const [order] = await tx
    .select()
    .from(preOrders)
    .where(eq(preOrders.poNumber, number))
    .for('update');
  if (!order) throw new FormError('preOrder', 'Pre-order not found.');
  return order;
}

export function createPreOrders(db: Database['db'], now = () => new Date()) {
  const customerFields = {
    id: customers.id,
    name: customers.name,
    email: customers.email,
  };
  async function customerOptions(query: Record<string, unknown>) {
    const input = listInput(query);
    if (input.q.includes('\0'))
      throw new FormError('q', 'Enter valid search text.');
    const pattern = searchPattern(input.q);
    const selected =
      typeof query.customerId === 'string'
        ? id(query.customerId, 'customerId')
        : null;
    return db
      .select(customerFields)
      .from(customers)
      .where(
        selected
          ? eq(customers.id, selected)
          : input.q
            ? or(
                ilike(customers.name, pattern),
                ilike(customers.emailNormalized, pattern),
              )
            : undefined,
      )
      .orderBy(desc(customers.createdAt), desc(customers.id))
      .limit(25);
  }

  async function list(query: Record<string, unknown>) {
    const input = listInput(query);
    if (input.q.includes('\0'))
      throw new FormError('q', 'Enter valid search text.');
    const status = choice({ status: query.status ?? 'all' }, 'status', [
      'all',
      ...statuses,
    ]);
    const pattern = searchPattern(input.q);
    const where = and(
      status === 'all' ? undefined : eq(preOrders.status, status),
      input.q
        ? or(
            ilike(preOrders.poNumber, pattern),
            ilike(preOrders.customerName, pattern),
            ilike(preOrders.customerEmail, pattern),
            ilike(preOrders.customerPhone, pattern),
          )
        : undefined,
    );
    return db.transaction(
      async (tx) => {
        const rows = await tx
          .select({ order: preOrders, paid: paidForHeader })
          .from(preOrders)
          .where(where)
          .orderBy(desc(preOrders.createdAt), desc(preOrders.id))
          .limit(input.limit)
          .offset(input.offset);
        const [total] = await tx
          .select({ count: count() })
          .from(preOrders)
          .where(where);
        return {
          rows,
          status,
          listing: pagination(
            total!.count,
            input,
            preOrdersPath,
            status === 'all' ? {} : { status },
          ),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async function detail(number: string) {
    return db.transaction(
      async (tx) => {
        const [order] = await tx
          .select()
          .from(preOrders)
          .where(eq(preOrders.poNumber, number));
        if (!order) return null;
        const items = await tx
          .select()
          .from(preOrderItems)
          .where(eq(preOrderItems.preOrderId, order.id))
          .orderBy(preOrderItems.position);
        const payments = await tx
          .select({ payment: preOrderPayments, staff: adminUsers.name })
          .from(preOrderPayments)
          .innerJoin(adminUsers, eq(adminUsers.id, preOrderPayments.recordedBy))
          .where(eq(preOrderPayments.preOrderId, order.id))
          .orderBy(preOrderPayments.createdAt, preOrderPayments.receiptNumber);
        const [invoice] = await tx
          .select()
          .from(preOrderInvoices)
          .where(eq(preOrderInvoices.preOrderId, order.id));
        const paid = payments.reduce(
          (sum, { payment }) => sum + payment.amount,
          0n,
        );
        const depositPaid = payments.reduce(
          (sum, { payment }) =>
            payment.kind === 'DEPOSIT' ? sum + payment.amount : sum,
          0n,
        );
        return {
          order,
          items,
          payments,
          invoice,
          paid,
          depositPaid,
          balance: balanceDue(order.agreedTotal, paid),
          depositRemaining: balanceDue(order.depositRequired, depositPaid),
          hpp: items.some((item) => item.unitCost === null)
            ? null
            : items.reduce(
                (sum, item) => sum + BigInt(item.quantity) * item.unitCost!,
                0n,
              ),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async function create(form: Form, staff: string) {
    const customerId = id(form.customerId, 'customerId');
    const depositRequired = rupiah(form, 'depositRequired');
    const { rows, total } = itemsFrom(form);
    if (!depositRequired || depositRequired > total)
      throw new FormError(
        'depositRequired',
        'Required deposit must be greater than zero and at most the agreed total.',
      );
    const customerPhone = textField(form, 'customerPhone', 32) || null;
    const targetDate = optionalDate(form, 'targetDate');
    const notes = textField(form, 'notes', 2000) || null;
    const internalNotes = textField(form, 'internalNotes', 2000) || null;
    return db.transaction(async (tx) => {
      const [customer] = await tx
        .select(customerFields)
        .from(customers)
        .where(eq(customers.id, customerId));
      if (!customer)
        throw new FormError(
          'customerId',
          'Select an existing registered customer.',
        );
      const at = now();
      const date = jakDate(at);
      const [counter] = await tx
        .insert(preOrderCounters)
        .values({ date, nextSequence: 2 })
        .onConflictDoUpdate({
          target: preOrderCounters.date,
          set: { nextSequence: sql`${preOrderCounters.nextSequence} + 1` },
        })
        .returning();
      const poNumber = `PO-${date.replaceAll('-', '')}-${String(counter!.nextSequence - 1).padStart(6, '0')}`;
      const [order] = await tx
        .insert(preOrders)
        .values({
          poNumber,
          customerId,
          customerName: customer.name,
          customerEmail: customer.email,
          customerPhone,
          agreedTotal: total,
          depositRequired,
          notes,
          internalNotes,
          targetDate,
          createdBy: staff,
          createdAt: at,
          updatedAt: at,
        })
        .returning();
      await tx.insert(preOrderItems).values(
        rows.map((row) => ({
          ...row,
          preOrderId: order!.id,
          costRecordedBy: row.unitCost === null ? null : staff,
          createdAt: at,
          updatedAt: at,
        })),
      );
      return order!;
    });
  }

  async function transition(
    number: string,
    action: 'open' | 'produce' | 'complete' | 'cancel',
    staff: string,
  ) {
    return db.transaction(async (tx) => {
      const order = await lockOrder(tx, number);
      const at = now();
      if (action === 'complete' && order.status === 'COMPLETED') return;
      if (action === 'cancel' && order.status === 'CANCELLED') return;
      let update: Partial<typeof preOrders.$inferInsert>;
      switch (action) {
        case 'open':
          requireStatus(order, 'DRAFT');
          update = {
            status: 'AWAITING_DEPOSIT',
            openedAt: at,
            openedBy: staff,
          };
          break;
        case 'produce':
          requireStatus(order, 'DEPOSIT_PAID');
          update = {
            status: 'IN_PRODUCTION',
            productionAt: at,
            productionBy: staff,
          };
          break;
        case 'cancel':
          if ((await totals(tx, order.id)).paid > 0n)
            throw new FormError(
              'status',
              'Payment has been received. Refund/reversal workflow is required.',
            );
          if (!['DRAFT', 'AWAITING_DEPOSIT'].includes(order.status))
            throw new FormError(
              'status',
              'Only unpaid drafts and orders awaiting a deposit can be cancelled.',
            );
          update = { status: 'CANCELLED', cancelledAt: at, cancelledBy: staff };
          break;
        case 'complete': {
          requireStatus(order, 'FULLY_PAID');
          const [facts] = await tx
            .select({
              total: sql`coalesce(sum(${preOrderItems.lineTotal}), 0)`.mapWith(
                BigInt,
              ),
            })
            .from(preOrderItems)
            .where(eq(preOrderItems.preOrderId, order.id));
          if (
            (await totals(tx, order.id)).paid !== order.agreedTotal ||
            facts!.total !== order.agreedTotal
          )
            throw new FormError(
              'status',
              'Completion requires a zero balance and valid item totals.',
            );
          // The completed PO is the canonical sale fact for Accounting Lite.
          update = { status: 'COMPLETED', completedAt: at, completedBy: staff };
        }
      }
      await tx
        .update(preOrders)
        .set({ ...update, updatedAt: at })
        .where(eq(preOrders.id, order.id));
    });
  }

  async function payment(
    number: string,
    kind: 'DEPOSIT' | 'FINAL',
    form: Form,
    staff: string,
  ) {
    const requestId = id(form.requestId, 'requestId');
    const amount = rupiah(form, 'amount');
    if (!amount)
      throw new FormError('amount', 'Payment must be greater than zero.');
    const method = choice(form, 'method', methods);
    const reference = textField(form, 'reference', 150) || null;
    return db.transaction(async (tx) => {
      const order = await lockOrder(tx, number);
      const at = now();
      const paidAt = paymentDate(form, at);
      const [prior] = await tx
        .select()
        .from(preOrderPayments)
        .where(
          and(
            eq(preOrderPayments.preOrderId, order.id),
            eq(preOrderPayments.requestId, requestId),
          ),
        );
      if (prior) {
        if (
          prior.kind !== kind ||
          prior.amount !== amount ||
          prior.method !== method ||
          +prior.paidAt !== +paidAt ||
          prior.reference !== reference
        )
          throw new FormError(
            'requestId',
            'This payment request was already used with different details.',
          );
        return prior;
      }
      requireStatus(
        order,
        kind === 'DEPOSIT' ? 'AWAITING_DEPOSIT' : 'FINAL_INVOICE_ISSUED',
      );
      const existing = await totals(tx, order.id);
      const paidTotalAfter = existing.paid + amount;
      if (paidTotalAfter > order.agreedTotal)
        throw new FormError(
          'amount',
          'Payment exceeds the outstanding balance.',
        );
      const [payment] = await tx
        .insert(preOrderPayments)
        .values({
          preOrderId: order.id,
          requestId,
          kind,
          amount,
          paidTotalAfter,
          method,
          reference,
          paidAt,
          recordedBy: staff,
          receiptNumber: `RCP-${order.poNumber}-${existing.count + 1}`,
          createdAt: at,
        })
        .returning();
      await tx.insert(financialTransactions).values({
        preOrderPaymentId: payment!.id,
        source: 'PRE_ORDER',
        direction: 'INCOME',
        type: 'PO_PAYMENT',
        category: kind === 'DEPOSIT' ? 'PO_DEPOSIT' : 'PO_FINAL_PAYMENT',
        amountRupiah: amount,
        occurredAt: paidAt,
        periodMonth: periodMonthOf(paidAt),
        status: 'POSTED',
        createdBy: staff,
        notes: reference,
        createdAt: at,
      });
      const status =
        kind === 'DEPOSIT' && paidTotalAfter >= order.depositRequired
          ? 'DEPOSIT_PAID'
          : kind === 'FINAL' && paidTotalAfter === order.agreedTotal
            ? 'FULLY_PAID'
            : order.status;
      await tx
        .update(preOrders)
        .set({ status, updatedAt: at })
        .where(eq(preOrders.id, order.id));
      return payment!;
    });
  }

  async function issueInvoice(number: string, form: Form, staff: string) {
    const dueDate = optionalDate(form, 'dueDate');
    const instructions = textField(form, 'instructions', 1500) || null;
    return db.transaction(async (tx) => {
      const order = await lockOrder(tx, number);
      const [prior] = await tx
        .select()
        .from(preOrderInvoices)
        .where(eq(preOrderInvoices.preOrderId, order.id));
      if (prior) return prior;
      requireStatus(order, 'IN_PRODUCTION');
      const at = now();
      if (dueDate && dueDate < jakDate(at))
        throw new FormError(
          'dueDate',
          'The due date cannot precede the issue date.',
        );
      const { paid } = await totals(tx, order.id);
      const amountDue = order.agreedTotal - paid;
      const [invoice] = await tx
        .insert(preOrderInvoices)
        .values({
          preOrderId: order.id,
          invoiceNumber: `INV-${order.poNumber}`,
          total: order.agreedTotal,
          credit: paid,
          amountDue,
          dueDate,
          instructions,
          issuedAt: at,
          issuedBy: staff,
        })
        .returning();
      await tx
        .update(preOrders)
        .set({
          status: amountDue === 0n ? 'FULLY_PAID' : 'FINAL_INVOICE_ISSUED',
          updatedAt: at,
        })
        .where(eq(preOrders.id, order.id));
      return invoice!;
    });
  }

  async function saveCost(
    number: string,
    itemId: string,
    form: Form,
    staff: string,
  ) {
    id(itemId, 'itemId');
    const unitCost = optionalCost(form);
    await db.transaction(async (tx) => {
      const order = await lockOrder(tx, number);
      if (['COMPLETED', 'CANCELLED'].includes(order.status))
        throw new FormError(
          'status',
          'Historical costs are closed for this pre-order.',
        );
      const at = now();
      const [item] = await tx
        .update(preOrderItems)
        .set({ unitCost, costRecordedBy: staff, updatedAt: at })
        .where(
          and(
            eq(preOrderItems.id, itemId),
            eq(preOrderItems.preOrderId, order.id),
          ),
        )
        .returning({ id: preOrderItems.id });
      if (!item)
        throw new FormError('item', 'Item not found for this pre-order.');
      await tx
        .update(preOrders)
        .set({ updatedAt: at })
        .where(eq(preOrders.id, order.id));
    });
  }

  async function recentForCustomer(customerId: string) {
    return db
      .select({
        poNumber: preOrders.poNumber,
        status: preOrders.status,
        total: preOrders.agreedTotal,
        createdAt: preOrders.createdAt,
        paid: paidForHeader,
      })
      .from(preOrders)
      .where(eq(preOrders.customerId, customerId))
      .orderBy(desc(preOrders.createdAt), desc(preOrders.id))
      .limit(10);
  }

  return {
    list,
    detail,
    customerOptions,
    create,
    transition,
    payment,
    issueInvoice,
    saveCost,
    recentForCustomer,
  };
}

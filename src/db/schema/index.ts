import { sql } from 'drizzle-orm';
import {
  pgTable,
  pgEnum,
  uuid,
  text,
  timestamp,
  integer,
  bigint,
  index,
  check,
  boolean,
  date,
  uniqueIndex,
  jsonb,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
const timestamps = () => ({
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// Webstore intent is independent of completed sales, payments and fulfillment.
export const carts = pgTable('carts', {
  id: uuid('id').defaultRandom().primaryKey(),
  customerId: uuid('customer_id')
    .notNull()
    .unique()
    .references(() => customers.id, { onDelete: 'restrict' }),
  revision: uuid('revision').defaultRandom().notNull(),
  ...timestamps(),
});
export const cartItems = pgTable(
  'cart_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    cartId: uuid('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'restrict' }),
    quantity: integer('quantity').notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('cart_variant_unique').on(t.cartId, t.variantId),
    check('cart_quantity_positive', sql`${t.quantity} > 0`),
  ],
);
export const webOrderStatus = pgEnum('web_order_status', [
  'PENDING_PAYMENT',
  'CANCELLED',
  'COMPLETED',
  'PAID',
]);
export const webPaymentStatus = pgEnum('web_payment_status', [
  'CREATED',
  'PENDING',
  'PAID',
  'FAILED',
  'EXPIRED',
  'CANCELLED',
  'REVIEW',
]);
export const paymentAttempts = pgTable(
  'payment_attempts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    provider: text('provider').notNull(),
    providerAccount: text('provider_account'),
    invoice: text('merchant_invoice_number').notNull(),
    sequence: integer('sequence').notNull(),
    requestId: text('request_id').notNull(),
    providerReference: text('provider_reference'),
    amount: bigint('amount', { mode: 'bigint' }).notNull(),
    currency: text('currency').notNull(),
    status: webPaymentStatus('status').default('CREATED').notNull(),
    checkoutUrl: text('checkout_url'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    failedAt: timestamp('failed_at', { withTimezone: true }),
    expiredAt: timestamp('expired_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('payment_attempts_provider_invoice_uidx').on(
      t.provider,
      t.invoice,
    ),
    uniqueIndex('payment_attempts_provider_request_uidx').on(
      t.provider,
      t.requestId,
    ),
    uniqueIndex('payment_attempts_order_sequence_uidx').on(
      t.orderId,
      t.sequence,
    ),
    uniqueIndex('payment_attempts_order_active_uidx')
      .on(t.orderId)
      .where(sql`${t.status} IN ('CREATED', 'PENDING')`),
    uniqueIndex('payment_attempts_order_paid_uidx')
      .on(t.orderId)
      .where(sql`${t.status} = 'PAID'`),
    check(
      'payment_attempt_money_valid',
      sql`${t.amount} > 0 AND ${t.currency} = 'IDR'`,
    ),
  ],
);
export const paymentNotifications = pgTable(
  'payment_notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    provider: text('provider').notNull(),
    eventId: text('event_id').notNull(),
    attemptId: uuid('attempt_id').references(() => paymentAttempts.id),
    invoice: text('merchant_invoice_number').notNull(),
    originalRequestId: text('original_request_id').notNull(),
    requestTimestamp: timestamp('request_timestamp', {
      withTimezone: true,
    }).notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    amount: bigint('amount', { mode: 'bigint' }).notNull(),
    currency: text('currency'),
    outcome: text('outcome').notNull(),
    providerStatus: text('provider_status').notNull(),
    result: text('result').notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('payment_notifications_event_uidx').on(t.provider, t.eventId),
    index('payment_notifications_attempt_idx').on(t.attemptId),
  ],
);
export const orderCounters = pgTable('order_counters', {
  date: date('date').primaryKey(),
  nextSequence: integer('next_sequence').notNull(),
});
export type ShippingAddressSnapshot = {
  label: string | null;
  recipientName: string;
  phone: string;
  addressLine1: string;
  addressLine2: string | null;
  subdistrict: string | null;
  district: string | null;
  city: string;
  province: string;
  postalCode: string;
  countryCode: 'ID';
};
export type ShippingMethodSnapshot = {
  code: string;
  name: string;
  description: string | null;
  courierCode?: string | null;
  courierName?: string | null;
  serviceCode?: string;
  serviceName?: string;
  etaText?: string | null;
  quoteSource?: string;
};
export const orders = pgTable(
  'orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderNumber: text('order_number').notNull().unique(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'restrict' }),
    source: text('source').default('WEBSTORE').notNull(),
    status: webOrderStatus('status').default('PENDING_PAYMENT').notNull(),
    idempotencyKey: uuid('idempotency_key').notNull().unique(),
    currency: text('currency').default('IDR').notNull(),
    subtotal: bigint('subtotal', { mode: 'bigint' }).notNull(),
    shippingAmount: bigint('shipping_amount', { mode: 'bigint' })
      .default(sql`0`)
      .notNull(),
    discountAmount: bigint('discount_amount', { mode: 'bigint' })
      .default(sql`0`)
      .notNull(),
    grandTotal: bigint('grand_total', { mode: 'bigint' }).notNull(),
    shippingAddressSnapshot: jsonb(
      'shipping_address_snapshot',
    ).$type<ShippingAddressSnapshot>(),
    shippingMethodSnapshot: jsonb(
      'shipping_method_snapshot',
    ).$type<ShippingMethodSnapshot>(),
    shipmentWeightGrams: bigint('shipment_weight_grams', { mode: 'bigint' }),
    ...timestamps(),
  },
  (t) => [
    index('orders_customer_created_idx').on(t.customerId, t.createdAt),
    check(
      'orders_delivery_snapshot_valid',
      sql`(${t.shippingAddressSnapshot} IS NULL AND ${t.shippingMethodSnapshot} IS NULL AND ${t.shipmentWeightGrams} IS NULL) OR (jsonb_typeof(${t.shippingAddressSnapshot}) = 'object' AND ${t.shippingAddressSnapshot} IS NOT NULL AND jsonb_typeof(${t.shippingMethodSnapshot}) = 'object' AND ${t.shippingMethodSnapshot} IS NOT NULL AND ${t.shipmentWeightGrams} IS NOT NULL AND ${t.shipmentWeightGrams} > 0)`,
    ),
    check(
      'orders_money_valid',
      sql`${t.subtotal} >= 0 AND ${t.shippingAmount} >= 0 AND ${t.discountAmount} >= 0 AND ${t.grandTotal} >= 0 AND ${t.grandTotal}::numeric = ${t.subtotal}::numeric + ${t.shippingAmount} - ${t.discountAmount}`,
    ),
    check(
      'orders_webstore_idr',
      sql`${t.source} = 'WEBSTORE' AND ${t.currency} = 'IDR'`,
    ),
  ],
);
export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    productId: uuid('product_id').references(() => products.id, {
      onDelete: 'set null',
    }),
    variantId: uuid('variant_id').references(() => productVariants.id, {
      onDelete: 'set null',
    }),
    productNameSnapshot: text('product_name_snapshot').notNull(),
    variantNameSnapshot: text('variant_name_snapshot').notNull(),
    skuSnapshot: text('sku_snapshot').notNull(),
    unitPriceSnapshot: bigint('unit_price_snapshot', {
      mode: 'bigint',
    }).notNull(),
    quantity: integer('quantity').notNull(),
    lineTotalSnapshot: bigint('line_total_snapshot', {
      mode: 'bigint',
    }).notNull(),
    costSnapshot: bigint('cost_snapshot', { mode: 'bigint' }),
    unitWeightGrams: integer('unit_weight_grams'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index('order_items_order_idx').on(t.orderId),
    uniqueIndex('order_variant_unique').on(t.orderId, t.variantId),
    check('order_items_weight_positive', sql`${t.unitWeightGrams} > 0`),
    check(
      'order_items_facts_valid',
      sql`${t.quantity} > 0 AND ${t.unitPriceSnapshot} >= 0 AND ${t.lineTotalSnapshot}::numeric = ${t.unitPriceSnapshot}::numeric * ${t.quantity} AND (${t.costSnapshot} IS NULL OR ${t.costSnapshot} >= 0)`,
    ),
  ],
);
export const customerAddresses = pgTable(
  'customer_addresses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    label: text('label'),
    recipientName: text('recipient_name').notNull(),
    phone: text('phone').notNull(),
    addressLine1: text('address_line1').notNull(),
    addressLine2: text('address_line2'),
    subdistrict: text('subdistrict'),
    district: text('district'),
    city: text('city').notNull(),
    province: text('province').notNull(),
    postalCode: text('postal_code').notNull(),
    countryCode: text('country_code').$type<'ID'>().default('ID').notNull(),
    isDefault: boolean('is_default').default(false).notNull(),
    ...timestamps(),
  },
  (t) => [
    index('customer_addresses_customer_idx').on(t.customerId),
    uniqueIndex('customer_addresses_default_uidx')
      .on(t.customerId)
      .where(sql`${t.isDefault}`),
    check(
      'customer_addresses_delivery_valid',
      sql`${t.countryCode} = 'ID' AND ${t.postalCode} ~ '^[0-9]{5}$'`,
    ),
  ],
);
export const shippingMethods = pgTable(
  'shipping_methods',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    description: text('description'),
    amountRupiah: bigint('amount_rupiah', { mode: 'bigint' }).notNull(),
    active: boolean('active').default(true).notNull(),
    ...timestamps(),
  },
  (t) => [
    check('shipping_methods_amount_nonnegative', sql`${t.amountRupiah} >= 0`),
    check(
      'shipping_methods_code_valid',
      sql`${t.code} ~ '^[A-Z0-9][A-Z0-9_-]{0,39}$'`,
    ),
  ],
);
// One independent storefront hero; never a reference to product media.
export const homepageHero = pgTable(
  'homepage_hero',
  {
    id: text('id').primaryKey(),
    storageKey: text('storage_key').notNull(),
    sourceStorageKey: text('source_storage_key').notNull(),
    sourceFormat: text('source_format').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    altText: text('alt_text').default('').notNull(),
    ...timestamps(),
  },
  (t) => [
    check('homepage_hero_singleton', sql`${t.id} = 'homepage'`),
    check('homepage_hero_dimensions', sql`${t.width} > 0 AND ${t.height} > 0`),
  ],
);
export const recordStatus = pgEnum('record_status', [
  'draft',
  'active',
  'archived',
]);
export const categoryStatus = pgEnum('category_status', ['active', 'hidden']);
export const variantStatus = pgEnum('variant_status', ['active', 'inactive']);
export const adminStatus = pgEnum('admin_status', ['active', 'disabled']);
export const customerStatus = pgEnum('customer_status', ['ACTIVE', 'DISABLED']);
export const financeDirection = pgEnum('finance_direction', [
  'INCOME',
  'EXPENSE',
]);
export const financeStatus = pgEnum('finance_status', ['POSTED', 'VOIDED']);
export const financeCategory = pgEnum('finance_category', [
  'PO_DEPOSIT',
  'PO_FINAL_PAYMENT',
  'WEBSTORE_ORDER',
  'PRODUCT_SALES',
  'OTHER_INCOME',
  'PACKAGING',
  'SUPPLIES',
  'UTILITIES',
  'RENT',
  'SALARIES',
  'MARKETING',
  'TRANSPORT',
  'MAINTENANCE',
  'OTHER_EXPENSE',
  'OPENING_BALANCE',
]);
export const vendors = pgTable('vendors', {
  id: uuid('id').defaultRandom().primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  status: recordStatus('status').default('draft').notNull(),
  ...timestamps(),
});
export const categories = pgTable(
  'categories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    parentId: uuid('parent_id').references((): AnyPgColumn => categories.id, {
      onDelete: 'restrict',
    }),
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(),
    status: categoryStatus('status').default('hidden').notNull(),
    shortDescription: text('short_description'),
    seoTitle: text('seo_title'),
    seoDescription: text('seo_description'),
    sortOrder: integer('sort_order').default(0).notNull(),
    ...timestamps(),
  },
  (t) => [
    index('categories_parent_idx').on(t.parentId),
    check('categories_not_self_parent', sql`${t.parentId} <> ${t.id}`),
  ],
);
export const products = pgTable(
  'products',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id, { onDelete: 'restrict' }),
    categoryId: uuid('category_id').references(() => categories.id, {
      onDelete: 'set null',
    }),
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(),
    description: text('description'),
    shortDescription: text('short_description'),
    featured: boolean('featured').default(false).notNull(),
    seoTitle: text('seo_title'),
    seoDescription: text('seo_description'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    status: recordStatus('status').default('draft').notNull(),
    ...timestamps(),
  },
  (t) => [
    index('products_vendor_idx').on(t.vendorId),
    index('products_category_idx').on(t.categoryId),
    index('products_status_idx').on(t.status),
    index('products_category_status_idx').on(t.categoryId, t.status),
  ],
);
export const productVariants = pgTable(
  'product_variants',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    sku: text('sku').notNull().unique(),
    name: text('name').notNull(),
    price: bigint('price', { mode: 'bigint' }).notNull(),
    compareAtPrice: bigint('compare_at_price', { mode: 'bigint' }),
    weightGrams: integer('weight_grams').notNull(),
    stockQuantity: integer('stock_quantity').default(0).notNull(),
    stockKnown: boolean('stock_known').default(true).notNull(),
    unit: text('unit'),
    status: variantStatus('status').default('inactive').notNull(),
    sortOrder: integer('sort_order').default(0).notNull(),
    ...timestamps(),
  },
  (t) => [
    index('variants_product_idx').on(t.productId),
    check('variants_price_nonnegative', sql`${t.price} >= 0`),
    check(
      'variants_compare_price_valid',
      sql`${t.compareAtPrice} > ${t.price}`,
    ),
    check('variants_weight_nonnegative', sql`${t.weightGrams} >= 0`),
    check('variants_stock_nonnegative', sql`${t.stockQuantity} >= 0`),
    check(
      'variants_unknown_stock_placeholder',
      sql`${t.stockKnown} OR ${t.stockQuantity} = 0`,
    ),
  ],
);
// Operational assets, independent of cash movements and historical sale costs.
export const fixedAssets = pgTable(
  'fixed_assets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id),
    assetName: text('asset_name').notNull(),
    quantity: integer('quantity').notNull(),
    unit: text('unit').notNull(),
    acquisitionCostPerUnit: bigint('acquisition_cost_per_unit', {
      mode: 'bigint',
    }).notNull(),
    acquisitionDate: date('acquisition_date'),
    notes: text('notes'),
    status: text('status', { enum: ['ACTIVE', 'DISPOSED'] })
      .default('ACTIVE')
      .notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => adminUsers.id),
    ...timestamps(),
  },
  (t) => [
    index('fixed_assets_vendor_idx').on(t.vendorId),
    check(
      'fixed_assets_valid',
      sql`${t.quantity} > 0 AND ${t.acquisitionCostPerUnit} >= 0 AND ${t.status} IN ('ACTIVE','DISPOSED')`,
    ),
  ],
);
export const ownerImports = pgTable(
  'owner_imports',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sourceIdentity: text('source_identity').notNull(),
    workbookHash: text('workbook_hash').notNull(),
    sheet: text('sheet').notNull(),
    sourceRow: integer('source_row').notNull(),
    entityId: uuid('entity_id').notNull(),
    payloadHash: text('payload_hash').notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex('owner_import_source_row_unique').on(
      t.sourceIdentity,
      t.sheet,
      t.sourceRow,
    ),
  ],
);
// Explicit documentary coverage; no elapsed-time inference or forecasting input UI.
export const reportingCoverage = pgTable(
  'reporting_coverage',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id),
    month: date('month').notNull(),
    salesComplete: boolean('sales_complete').default(false).notNull(),
    expensesComplete: boolean('expenses_complete').default(false).notNull(),
    evidence: text('evidence').notNull(),
    confirmedBy: uuid('confirmed_by')
      .notNull()
      .references(() => adminUsers.id),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('reporting_coverage_month_unique').on(t.vendorId, t.month),
    check(
      'reporting_coverage_month_start',
      sql`extract(day from ${t.month}) = 1 AND length(trim(${t.evidence})) > 0`,
    ),
  ],
);
export const directCosts = pgTable(
  'product_direct_cost_components',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    category: text('category', {
      enum: ['DIRECT_MATERIAL', 'DIRECT_LABOR', 'PACKAGING', 'OTHER'],
    }).notNull(),
    amountRupiah: bigint('amount_rupiah', { mode: 'bigint' }).notNull(),
    notes: text('notes'),
    sortOrder: integer('sort_order').default(0).notNull(),
    ...timestamps(),
  },
  (t) => [
    index('direct_cost_product_idx').on(t.productId),
    check(
      'direct_cost_valid',
      sql`${t.amountRupiah} >= 0 AND ${t.sortOrder} >= 0 AND ${t.category} IN ('DIRECT_MATERIAL','DIRECT_LABOR','PACKAGING','OTHER')`,
    ),
  ],
);
export const pricingProfiles = pgTable(
  'product_pricing_profiles',
  {
    productId: uuid('product_id')
      .primaryKey()
      .references(() => products.id, { onDelete: 'cascade' }),
    method: text('method', { enum: ['TARGET_MARGIN', 'MARKUP'] })
      .default('TARGET_MARGIN')
      .notNull(),
    profitBps: integer('profit_bps').default(0).notNull(),
    taxBps: integer('tax_bps').default(0).notNull(),
    roundingRupiah: bigint('rounding_rupiah', { mode: 'bigint' })
      .default(sql`1000`)
      .notNull(),
    ...timestamps(),
  },
  (t) => [
    check(
      'pricing_profile_valid',
      sql`${t.profitBps} >= 0 AND ${t.taxBps} >= 0 AND ${t.taxBps} < 10000 AND ${t.roundingRupiah} IN (1,1000,5000,10000) AND (${t.method} = 'MARKUP' OR (${t.method} = 'TARGET_MARGIN' AND ${t.profitBps} + ${t.taxBps} < 10000))`,
    ),
  ],
);
export const overheadCosts = pgTable(
  'global_overhead_costs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id),
    name: text('name').notNull(),
    category: text('category').notNull(),
    amountRupiah: bigint('amount_rupiah', { mode: 'bigint' }).notNull(),
    billingFrequency: text('billing_frequency', {
      enum: ['MONTHLY', 'ANNUAL', 'ONE_TIME'],
    }).notNull(),
    recognitionMethod: text('recognition_method', {
      enum: ['SPREAD_MONTHLY', 'CHARGE_IN_BILLING_PERIOD'],
    }).notNull(),
    startDate: date('start_date').notNull(),
    endDate: date('end_date'),
    active: boolean('active').default(true).notNull(),
    notes: text('notes'),
    ...timestamps(),
  },
  (t) => [
    index('overhead_vendor_idx').on(t.vendorId),
    check(
      'overhead_cost_valid',
      sql`${t.amountRupiah} >= 0 AND (${t.endDate} IS NULL OR ${t.endDate} >= ${t.startDate}) AND ${t.category} IN ('INFRASTRUCTURE','SOFTWARE','FACILITY','ADMINISTRATION','MARKETING','OTHER') AND ${t.billingFrequency} IN ('MONTHLY','ANNUAL','ONE_TIME') AND ${t.recognitionMethod} IN ('SPREAD_MONTHLY','CHARGE_IN_BILLING_PERIOD')`,
    ),
  ],
);
export const overheadPeriods = pgTable(
  'global_overhead_periods',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id),
    periodMonth: date('period_month').notNull(),
    status: text('status', { enum: ['OPEN', 'CLOSED'] })
      .default('OPEN')
      .notNull(),
    openingCarryForwardRupiah: bigint('opening_carry_forward_rupiah', {
      mode: 'bigint',
    })
      .default(sql`0`)
      .notNull(),
    previousPeriodId: uuid('previous_period_id').references(
      (): AnyPgColumn => overheadPeriods.id,
    ),
    closingUnrecoveredRupiah: bigint('closing_unrecovered_rupiah', {
      mode: 'bigint',
    }),
    forecastUnitsRemaining: integer('forecast_units_remaining').notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex('overhead_vendor_month_unique').on(t.vendorId, t.periodMonth),
    uniqueIndex('overhead_one_open')
      .on(t.vendorId)
      .where(sql`${t.status} = 'OPEN'`),
    uniqueIndex('overhead_carry_once').on(t.previousPeriodId),
    check(
      'overhead_period_valid',
      sql`extract(day from ${t.periodMonth}) = 1 AND ${t.forecastUnitsRemaining} > 0 AND ${t.openingCarryForwardRupiah} >= 0 AND ((${t.status} = 'OPEN' AND ${t.closedAt} IS NULL AND ${t.closingUnrecoveredRupiah} IS NULL) OR (${t.status} = 'CLOSED' AND ${t.closedAt} IS NOT NULL AND ${t.closingUnrecoveredRupiah} IS NOT NULL AND ${t.closingUnrecoveredRupiah} >= 0))`,
    ),
  ],
);
export const overheadItems = pgTable(
  'global_overhead_period_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    periodId: uuid('period_id')
      .notNull()
      .references(() => overheadPeriods.id),
    overheadCostId: uuid('overhead_cost_id').references(() => overheadCosts.id),
    nameSnapshot: text('name_snapshot').notNull(),
    categorySnapshot: text('category_snapshot').notNull(),
    recognizedAmountRupiah: bigint('recognized_amount_rupiah', {
      mode: 'bigint',
    }).notNull(),
    sourceType: text('source_type', {
      enum: ['RECURRING_COST', 'MANUAL_ADJUSTMENT'],
    }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index('overhead_items_period_idx').on(t.periodId),
    uniqueIndex('overhead_snapshot_once').on(t.periodId, t.overheadCostId),
    check(
      'overhead_item_valid',
      sql`(${t.sourceType} = 'RECURRING_COST' AND ${t.recognizedAmountRupiah} >= 0) OR (${t.sourceType} = 'MANUAL_ADJUSTMENT' AND length(trim(${t.nameSnapshot})) > 0)`,
    ),
  ],
);
export const recoveryEntries = pgTable(
  'global_overhead_recovery_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    periodId: uuid('period_id')
      .notNull()
      .references(() => overheadPeriods.id),
    sourceType: text('source_type', { enum: ['MANUAL'] })
      .default('MANUAL')
      .notNull(),
    amountRupiah: bigint('amount_rupiah', { mode: 'bigint' }).notNull(),
    reference: text('reference'),
    notes: text('notes').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index('recovery_period_idx').on(t.periodId),
    check(
      'recovery_entry_valid',
      sql`${t.amountRupiah} <> 0 AND length(trim(${t.notes})) > 0 AND ${t.sourceType} = 'MANUAL'`,
    ),
  ],
);
export const fulfillmentOrigins = pgTable(
  'fulfillment_origins',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => vendors.id),
    name: text('name').notNull(),
    contactName: text('contact_name').notNull(),
    phone: text('phone').notNull(),
    addressLine1: text('address_line_1').notNull(),
    addressLine2: text('address_line_2'),
    district: text('district').notNull(),
    city: text('city').notNull(),
    province: text('province').notNull(),
    postalCode: text('postal_code').notNull(),
    countryCode: text('country_code').default('ID').notNull(),
    latitude: text('latitude'),
    longitude: text('longitude'),
    isDefault: boolean('is_default').default(false).notNull(),
    status: text('status', { enum: ['active', 'inactive'] })
      .default('active')
      .notNull(),
    ...timestamps(),
  },
  (t) => [
    index('origin_vendor_idx').on(t.vendorId),
    uniqueIndex('origin_default_unique')
      .on(t.vendorId)
      .where(sql`${t.isDefault} = true AND ${t.status} = 'active'`),
    check(
      'origin_valid',
      sql`${t.status} IN ('active','inactive') AND (NOT ${t.isDefault} OR ${t.status} = 'active') AND ${t.countryCode} = 'ID' AND (${t.latitude} IS NULL OR ${t.latitude}::numeric BETWEEN -90 AND 90) AND (${t.longitude} IS NULL OR ${t.longitude}::numeric BETWEEN -180 AND 180)`,
    ),
  ],
);
export const adminUsers = pgTable('admin_users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  status: adminStatus('status').default('active').notNull(),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  ...timestamps(),
});
export const adminSessions = pgTable(
  'admin_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    adminUserId: uuid('admin_user_id')
      .notNull()
      .references(() => adminUsers.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    csrfTokenHash: text('csrf_token_hash').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index('sessions_expiration_idx').on(t.expiresAt),
    index('sessions_user_idx').on(t.adminUserId),
  ],
);
// Customer identity is deliberately isolated from admin authentication:
// separate tables, service, cookies, middleware and CSRF context.
export const customers = pgTable(
  'customers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').notNull(),
    emailNormalized: text('email_normalized').notNull(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    status: customerStatus('status').default('ACTIVE').notNull(),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('customers_email_normalized_unique').on(t.emailNormalized),
    check('customer_name_present', sql`length(btrim(${t.name})) > 0`),
    check(
      'customer_email_normalized_lower',
      sql`${t.emailNormalized} = lower(btrim(${t.emailNormalized}))`,
    ),
  ],
);
export const customerSessions = pgTable(
  'customer_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    csrfTokenHash: text('csrf_token_hash').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index('customer_sessions_expiration_idx').on(t.expiresAt),
    index('customer_sessions_customer_idx').on(t.customerId),
  ],
);
export const customerEmailChallenges = pgTable(
  'customer_email_challenges',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    purpose: text('purpose', {
      enum: ['REGISTER_VERIFY', 'LOGIN_VERIFY'],
    }).notNull(),
    flowTokenHash: text('flow_token_hash').notNull().unique(),
    codeHash: text('code_hash').notNull(),
    returnTo: text('return_to').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    attemptsRemaining: integer('attempts_remaining').notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastSentAt: timestamp('last_sent_at', { withTimezone: true }).notNull(),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  },
  (t) => [
    index('customer_email_challenges_customer_sent_idx').on(
      t.customerId,
      t.lastSentAt,
    ),
    uniqueIndex('customer_email_challenges_active_unique')
      .on(t.customerId, t.purpose)
      .where(sql`${t.consumedAt} is null`),
    check(
      'customer_email_challenge_purpose',
      sql`${t.purpose} in ('REGISTER_VERIFY', 'LOGIN_VERIFY')`,
    ),
    check(
      'customer_email_challenge_attempts',
      sql`${t.attemptsRemaining} between 0 and 5`,
    ),
  ],
);
export const productTranslations = pgTable(
  'product_translations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    shortDescription: text('short_description'),
    description: text('description'),
    seoTitle: text('seo_title'),
    seoDescription: text('seo_description'),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('product_translations_product_locale_idx').on(
      t.productId,
      t.locale,
    ),
    uniqueIndex('product_translations_locale_slug_idx').on(t.locale, t.slug),
  ],
);
export const categoryTranslations = pgTable(
  'category_translations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => categories.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    shortDescription: text('short_description'),
    seoTitle: text('seo_title'),
    seoDescription: text('seo_description'),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('category_translations_category_locale_idx').on(
      t.categoryId,
      t.locale,
    ),
    uniqueIndex('category_translations_locale_slug_idx').on(t.locale, t.slug),
  ],
);
export const productImages = pgTable(
  'product_images',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    storageKey: text('storage_key').notNull().unique(),
    altText: text('alt_text'),
    sortOrder: integer('sort_order').default(0).notNull(),
    isPrimary: boolean('is_primary').default(false).notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    sourceStorageKey: text('source_storage_key'),
    sourceFormat: text('source_format'),
    sourceMimeType: text('source_mime_type'),
    sourceWidth: integer('source_width'),
    sourceHeight: integer('source_height'),
    sourceSizeBytes: bigint('source_size_bytes', { mode: 'number' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index('images_product_order_idx').on(t.productId, t.sortOrder),
    uniqueIndex('images_one_primary_idx')
      .on(t.productId)
      .where(sql`${t.isPrimary} = true`),
  ],
);
// ─── Transaction Foundation ──────────────────────────────────
export const saleSource = pgEnum('sale_source', [
  'PRE_ORDER',
  'POS',
  'WEBSTORE',
  'MARKETPLACE',
  'MANUAL',
]);
export const saleStatus = pgEnum('sale_status', [
  'pending',
  'completed',
  'cancelled',
  'refunded',
]);
export const paymentMethod = pgEnum('payment_method', [
  'CASH',
  'QRIS',
  'CARD',
  'BANK_TRANSFER',
  'E_WALLET',
]);
export const paymentStatus = pgEnum('payment_status', [
  'PENDING',
  'COMPLETED',
  'FAILED',
  'REFUNDED',
]);
export const inventoryMovementType = pgEnum('inventory_movement_type', [
  'SALE',
  'RETURN',
  'MANUAL_ADJUSTMENT',
  'CORRECTION',
]);
export const inventoryMovementRefType = pgEnum(
  'inventory_movement_reference_type',
  ['SALE', 'RETURN', 'MANUAL'],
);
// ─── POS Sessions (isolated from admin sessions) ────────────
export const posSessions = pgTable(
  'pos_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    adminUserId: uuid('admin_user_id')
      .notNull()
      .references(() => adminUsers.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    csrfTokenHash: text('csrf_token_hash').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index('pos_sessions_expiration_idx').on(t.expiresAt),
    index('pos_sessions_user_idx').on(t.adminUserId),
  ],
);
// ─── Transaction Counter (collision-safe numbering) ─────────
export const transactionCounters = pgTable('transaction_counters', {
  date: date('date').primaryKey(),
  nextSequence: integer('next_sequence').default(1).notNull(),
});
// ─── Sales ──────────────────────────────────────────────────
export const sales = pgTable(
  'sales',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    transactionNumber: text('transaction_number').notNull().unique(),
    source: saleSource('source').notNull(),
    status: saleStatus('status').default('pending').notNull(),
    orderId: uuid('order_id')
      .unique('sales_order_id_key')
      .references(() => orders.id),
    customerId: uuid('customer_id').references(() => customers.id),
    cashierId: uuid('cashier_id').references(() => adminUsers.id),
    subtotal: bigint('subtotal', { mode: 'bigint' }).notNull(),
    shippingAmount: bigint('shipping_amount', { mode: 'bigint' })
      .default(sql`0`)
      .notNull(),
    discountAmount: bigint('discount_amount', { mode: 'bigint' })
      .default(sql`0`)
      .notNull(),
    total: bigint('total', { mode: 'bigint' }).notNull(),
    ...timestamps(),
  },
  (t) => [
    index('sales_source_idx').on(t.source),
    index('sales_status_idx').on(t.status),
    index('sales_cashier_idx').on(t.cashierId),
    index('sales_customer_idx').on(t.customerId),
    index('sales_created_at_idx').on(t.createdAt),
  ],
);
// ─── Sale Items (historical snapshot) ───────────────────────
export const saleItems = pgTable(
  'sale_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    saleId: uuid('sale_id')
      .notNull()
      .references(() => sales.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => productVariants.id),
    skuSnapshot: text('sku_snapshot').notNull(),
    productNameSnapshot: text('product_name_snapshot').notNull(),
    variantNameSnapshot: text('variant_name_snapshot').notNull(),
    quantity: integer('quantity').notNull(),
    unitPrice: bigint('unit_price', { mode: 'bigint' }).notNull(),
    lineTotal: bigint('line_total', { mode: 'bigint' }).notNull(),
    costSnapshot: bigint('cost_snapshot', { mode: 'bigint' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index('sale_items_sale_idx').on(t.saleId),
    index('sale_items_product_idx').on(t.productId),
    index('sale_items_variant_idx').on(t.variantId),
    check('sale_items_quantity_positive', sql`${t.quantity} > 0`),
  ],
);
// ─── Sale Payments ──────────────────────────────────────────
export const salePayments = pgTable(
  'sale_payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    saleId: uuid('sale_id')
      .notNull()
      .references(() => sales.id, { onDelete: 'cascade' }),
    method: paymentMethod('method').notNull(),
    status: paymentStatus('status').default('PENDING').notNull(),
    amountDue: bigint('amount_due', { mode: 'bigint' }).notNull(),
    amountTendered: bigint('amount_tendered', { mode: 'bigint' }).notNull(),
    changeAmount: bigint('change_amount', { mode: 'bigint' })
      .default(sql`0`)
      .notNull(),
    ...timestamps(),
  },
  (t) => [
    index('sale_payments_sale_idx').on(t.saleId),
    index('sale_payments_method_idx').on(t.method),
    index('sale_payments_status_idx').on(t.status),
  ],
);
// ─── Inventory Movements ────────────────────────────────────
export const inventoryMovements = pgTable(
  'inventory_movements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => productVariants.id),
    type: inventoryMovementType('type').notNull(),
    quantityChange: integer('quantity_change').notNull(),
    referenceType: inventoryMovementRefType('reference_type').notNull(),
    referenceId: uuid('reference_id'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index('inventory_movements_variant_idx').on(t.variantId),
    index('inventory_movements_type_idx').on(t.type),
    index('inventory_movements_reference_idx').on(
      t.referenceType,
      t.referenceId,
    ),
    index('inventory_movements_created_at_idx').on(t.createdAt),
  ],
);
// ─── Financial Transactions (canonical cash ledger) ─────────
export const orderFulfillments = pgTable(
  'order_fulfillments',
  {
    orderId: uuid('order_id')
      .primaryKey()
      .references(() => orders.id),
    courierName: text('courier_name').notNull(),
    serviceName: text('service_name').notNull(),
    trackingNumber: text('tracking_number').notNull(),
    status: text('fulfillment_status', {
      enum: ['SHIPPED', 'DELIVERED'],
    }).notNull(),
    actualShippingCost: bigint('actual_shipping_cost', { mode: 'bigint' }),
    shippedAt: timestamp('shipped_at', { withTimezone: true }).notNull(),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    shippedById: uuid('shipped_by_id')
      .notNull()
      .references(() => adminUsers.id),
    deliveredById: uuid('delivered_by_id').references(() => adminUsers.id),
    ...timestamps(),
  },
  (t) => [
    check(
      'order_fulfillments_cost_nonnegative',
      sql`${t.actualShippingCost} >= 0`,
    ),
    check(
      'order_fulfillments_delivery',
      sql`(${t.status} = 'SHIPPED' AND ${t.deliveredAt} IS NULL AND ${t.deliveredById} IS NULL) OR (${t.status} = 'DELIVERED' AND ${t.deliveredAt} >= ${t.shippedAt} AND ${t.deliveredAt} IS NOT NULL AND ${t.deliveredById} IS NOT NULL)`,
    ),
  ],
);
export const orderTrackingChanges = pgTable(
  'order_tracking_changes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orderFulfillments.orderId),
    previousTrackingNumber: text('previous_tracking_number').notNull(),
    trackingNumber: text('tracking_number').notNull(),
    changedById: uuid('changed_by_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [index('order_tracking_changes_order_idx').on(t.orderId, t.createdAt)],
);
// One table feeds Cash Flow and future consumers (Accounting Lite, Tax).
// Cash Flow is always derived from these rows; it is never a second ledger.
export const preOrderStatus = pgEnum('pre_order_status', [
  'DRAFT',
  'AWAITING_DEPOSIT',
  'DEPOSIT_PAID',
  'IN_PRODUCTION',
  'FINAL_INVOICE_ISSUED',
  'FULLY_PAID',
  'COMPLETED',
  'CANCELLED',
]);
export const preOrderPaymentKind = pgEnum('pre_order_payment_kind', [
  'DEPOSIT',
  'FINAL',
]);
export const preOrderCounters = pgTable('pre_order_counters', {
  date: date('date').primaryKey(),
  nextSequence: integer('next_sequence').notNull(),
});
export const preOrders = pgTable(
  'pre_orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    poNumber: text('po_number').notNull().unique(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id),
    customerName: text('customer_name_snapshot').notNull(),
    customerEmail: text('customer_email_snapshot').notNull(),
    customerPhone: text('customer_phone_snapshot'),
    status: preOrderStatus('status').notNull().default('DRAFT'),
    agreedTotal: bigint('agreed_total', { mode: 'bigint' }).notNull(),
    depositRequired: bigint('deposit_required', { mode: 'bigint' }).notNull(),
    targetDate: date('target_date'),
    notes: text('notes'),
    internalNotes: text('internal_notes'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => adminUsers.id),
    openedAt: timestamp('opened_at', { withTimezone: true }),
    openedBy: uuid('opened_by').references(() => adminUsers.id),
    productionAt: timestamp('production_at', { withTimezone: true }),
    productionBy: uuid('production_by').references(() => adminUsers.id),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    completedBy: uuid('completed_by').references(() => adminUsers.id),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledBy: uuid('cancelled_by').references(() => adminUsers.id),
    ...timestamps(),
  },
  (t) => [
    index('pre_orders_customer_idx').on(t.customerId, t.createdAt),
    index('pre_orders_status_idx').on(t.status, t.createdAt),
    index('pre_orders_completion_idx')
      .on(t.completedAt)
      .where(sql`${t.status} = 'COMPLETED'`),
    check(
      'pre_orders_deposit_check',
      sql`${t.depositRequired} > 0 AND ${t.depositRequired} <= ${t.agreedTotal}`,
    ),
    check(
      'pre_orders_completion_check',
      sql`(${t.status} = 'COMPLETED' AND ${t.completedAt} IS NOT NULL AND ${t.completedBy} IS NOT NULL) OR (${t.status} <> 'COMPLETED' AND ${t.completedAt} IS NULL AND ${t.completedBy} IS NULL)`,
    ),
  ],
);
export const preOrderItems = pgTable(
  'pre_order_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    preOrderId: uuid('pre_order_id')
      .notNull()
      .references(() => preOrders.id),
    position: integer('position').notNull(),
    description: text('description').notNull(),
    quantity: integer('quantity').notNull(),
    unitPrice: bigint('unit_price', { mode: 'bigint' }).notNull(),
    lineTotal: bigint('line_total', { mode: 'bigint' }).notNull(),
    unitCost: bigint('unit_cost_snapshot', { mode: 'bigint' }),
    costRecordedBy: uuid('cost_recorded_by').references(() => adminUsers.id),
    notes: text('notes'),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('pre_order_items_position_uidx').on(t.preOrderId, t.position),
    check(
      'pre_order_items_amount_check',
      sql`${t.quantity} > 0 AND ${t.unitPrice} > 0 AND ${t.lineTotal} = ${t.quantity}::numeric * ${t.unitPrice} AND ${t.unitCost} >= 0`,
    ),
  ],
);
export const preOrderPayments = pgTable(
  'pre_order_payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    preOrderId: uuid('pre_order_id')
      .notNull()
      .references(() => preOrders.id),
    requestId: uuid('request_id').notNull(),
    receiptNumber: text('receipt_number').notNull().unique(),
    kind: preOrderPaymentKind('kind').notNull(),
    amount: bigint('amount_rupiah', { mode: 'bigint' }).notNull(),
    paidTotalAfter: bigint('paid_total_after', { mode: 'bigint' }).notNull(),
    method: paymentMethod('payment_method').notNull(),
    reference: text('reference'),
    paidAt: timestamp('paid_at', { withTimezone: true }).notNull(),
    recordedBy: uuid('recorded_by')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('pre_order_payments_request_uidx').on(
      t.preOrderId,
      t.requestId,
    ),
    check(
      'pre_order_payments_amount_check',
      sql`${t.amount} > 0 AND ${t.paidTotalAfter} >= ${t.amount}`,
    ),
  ],
);
export const preOrderInvoices = pgTable(
  'pre_order_invoices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    preOrderId: uuid('pre_order_id')
      .notNull()
      .unique()
      .references(() => preOrders.id),
    invoiceNumber: text('invoice_number').notNull().unique(),
    total: bigint('total', { mode: 'bigint' }).notNull(),
    credit: bigint('payment_credit', { mode: 'bigint' }).notNull(),
    amountDue: bigint('amount_due', { mode: 'bigint' }).notNull(),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
    dueDate: date('due_date'),
    issuedBy: uuid('issued_by')
      .notNull()
      .references(() => adminUsers.id),
    instructions: text('instructions'),
  },
  (t) => [
    check(
      'pre_order_invoices_amount_check',
      sql`${t.credit} >= 0 AND ${t.amountDue} >= 0 AND ${t.total}::numeric = ${t.credit}::numeric + ${t.amountDue}`,
    ),
  ],
);
export const financialTransactions = pgTable(
  'financial_transactions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // Automated entries reference their originating sale; manual entries do not.
    saleId: uuid('sale_id').references(() => sales.id),
    shipmentOrderId: uuid('shipment_order_id')
      .unique()
      .references(() => orderFulfillments.orderId),
    preOrderPaymentId: uuid('pre_order_payment_id')
      .unique()
      .references(() => preOrderPayments.id),
    source: saleSource('source').notNull(),
    direction: financeDirection('direction').default('INCOME').notNull(),
    type: text('type', {
      enum: [
        'REVENUE',
        'CASH_INFLOW',
        'MANUAL',
        'OPENING_BALANCE',
        'SHIPPING_EXPENSE',
        'PO_PAYMENT',
      ],
    }).notNull(),
    category: financeCategory('category').notNull(),
    amountRupiah: bigint('amount_rupiah', { mode: 'bigint' }).notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    periodMonth: date('period_month').notNull(),
    status: financeStatus('status').default('POSTED').notNull(),
    voidReason: text('void_reason'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedById: uuid('voided_by_id').references(() => adminUsers.id),
    createdBy: uuid('created_by').references(() => adminUsers.id),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index('financial_transactions_sale_idx').on(t.saleId),
    index('financial_transactions_source_idx').on(t.source),
    index('financial_transactions_type_idx').on(t.type),
    index('financial_transactions_period_idx').on(t.periodMonth),
    index('financial_transactions_created_at_idx').on(t.createdAt),
    index('financial_transactions_occurred_at_idx').on(t.occurredAt),
    index('financial_transactions_status_direction_idx').on(
      t.status,
      t.direction,
    ),
    // One sale contributes income exactly once: DB-level no-double-counting.
    uniqueIndex('financial_transactions_posted_sale_income_uidx')
      .on(t.saleId)
      .where(
        sql`${t.status} = 'POSTED' AND ${t.direction} = 'INCOME' AND ${t.saleId} IS NOT NULL`,
      ),
    check(
      'financial_transactions_posted_amount_positive',
      sql`${t.status} = 'VOIDED' OR ${t.amountRupiah} > 0`,
    ),
    check(
      'financial_transactions_sale_reference',
      sql`${t.saleId} IS NULL OR ${t.source} <> 'MANUAL'`,
    ),
    check(
      'financial_transactions_revenue_is_sale_income',
      sql`${t.type} <> 'REVENUE' OR (${t.saleId} IS NOT NULL AND ${t.direction} = 'INCOME' AND ${t.source} <> 'MANUAL')`,
    ),
    check(
      'financial_transactions_void_fields',
      sql`(${t.status} = 'POSTED' AND ${t.voidReason} IS NULL AND ${t.voidedAt} IS NULL AND ${t.voidedById} IS NULL) OR (${t.status} = 'VOIDED' AND ${t.voidReason} IS NOT NULL AND ${t.voidedAt} IS NOT NULL)`,
    ),
    check(
      'financial_transactions_type_enum',
      sql`${t.type} IN ('REVENUE', 'CASH_INFLOW', 'MANUAL', 'OPENING_BALANCE', 'SHIPPING_EXPENSE', 'PO_PAYMENT')`,
    ),
    check(
      'financial_transactions_po_payment',
      sql`(${t.type} = 'PO_PAYMENT' AND ${t.preOrderPaymentId} IS NOT NULL AND ${t.source}::text = 'PRE_ORDER' AND ${t.category}::text IN ('PO_DEPOSIT', 'PO_FINAL_PAYMENT') AND ${t.direction} = 'INCOME' AND ${t.saleId} IS NULL AND ${t.status} = 'POSTED') OR (${t.type} <> 'PO_PAYMENT' AND ${t.preOrderPaymentId} IS NULL AND ${t.source}::text <> 'PRE_ORDER' AND ${t.category}::text NOT IN ('PO_DEPOSIT', 'PO_FINAL_PAYMENT'))`,
    ),
    check(
      'financial_transactions_shipment_expense',
      sql`(${t.type} <> 'SHIPPING_EXPENSE' AND ${t.shipmentOrderId} IS NULL) OR (${t.type} = 'SHIPPING_EXPENSE' AND ${t.shipmentOrderId} IS NOT NULL AND ${t.source} = 'WEBSTORE' AND ${t.direction} = 'EXPENSE' AND ${t.category} = 'TRANSPORT' AND ${t.saleId} IS NULL AND ${t.status} = 'POSTED')`,
    ),
  ],
);

export type StorefrontEventImage = {
  storageKey: string;
  sourceStorageKey: string;
  sourceFormat: string;
  width: number;
  height: number;
};
export const storefrontEvents = pgTable(
  'storefront_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull().unique(),
    status: text('status', { enum: ['draft', 'published', 'archived'] })
      .notNull()
      .default('draft'),
    titleEn: text('title_en').notNull(),
    titleId: text('title_id').notNull(),
    announcementEn: text('announcement_en').notNull(),
    announcementId: text('announcement_id').notNull(),
    descriptionEn: text('description_en').notNull(),
    descriptionId: text('description_id').notNull(),
    venueName: text('venue_name').notNull(),
    venueDetail: text('venue_detail'),
    openingHours: text('opening_hours'),
    booth: text('booth'),
    mapsUrl: text('maps_url'),
    ctaLabelEn: text('cta_label_en'),
    ctaLabelId: text('cta_label_id'),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    displayFrom: timestamp('display_from', { withTimezone: true }),
    displayUntil: timestamp('display_until', { withTimezone: true }),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    displayPriority: integer('display_priority').notNull().default(0),
    image: jsonb('image').$type<StorefrontEventImage>(),
    imageAltEn: text('image_alt_en'),
    imageAltId: text('image_alt_id'),
    popupEnabled: boolean('popup_enabled').notNull().default(false),
    popupMediaType: text('popup_media_type', {
      enum: ['none', 'image', 'video'],
    })
      .notNull()
      .default('none'),
    popupImage: jsonb('popup_image').$type<StorefrontEventImage>(),
    popupVideoKey: uuid('popup_video_key'),
    popupHeadlineEn: text('popup_headline_en'),
    popupHeadlineId: text('popup_headline_id'),
    popupBodyEn: text('popup_body_en'),
    popupBodyId: text('popup_body_id'),
    popupCtaLabelEn: text('popup_cta_label_en'),
    popupCtaLabelId: text('popup_cta_label_id'),
    popupFrequency: text('popup_frequency', {
      enum: ['session', 'day', 'always'],
    })
      .notNull()
      .default('day'),
    popupDelaySeconds: integer('popup_delay_seconds').notNull().default(3),
    presentationVersion: uuid('presentation_version').notNull().defaultRandom(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => adminUsers.id),
    updatedBy: uuid('updated_by')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (e) => [
    index('storefront_events_primary_idx')
      .on(e.displayPriority.desc(), e.publishedAt.desc(), e.id)
      .where(sql`${e.status} = 'published'`),
    check(
      'storefront_events_status_ck',
      sql`${e.status} in ('draft', 'published', 'archived') and (${e.status} <> 'published' or ${e.publishedAt} is not null)`,
    ),
    check(
      'storefront_events_dates_ck',
      sql`${e.endsAt} >= ${e.startsAt} and (${e.displayUntil} is null or ${e.displayFrom} is null or ${e.displayUntil} >= ${e.displayFrom})`,
    ),
    check(
      'storefront_events_popup_ck',
      sql`${e.popupMediaType} in ('none', 'image', 'video') and ${e.popupFrequency} in ('session', 'day', 'always') and ${e.popupDelaySeconds} between 3 and 30`,
    ),
  ],
);

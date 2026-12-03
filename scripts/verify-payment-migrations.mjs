import assert from 'node:assert/strict';
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  unlink,
  rmdir,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import {
  assertDatabaseIdentity,
  disposableDatabaseUrl,
  testDatabaseUrl,
} from './verification-db.ts';

const source = testDatabaseUrl();
await assertDatabaseIdentity(source.href, source.pathname.slice(1));
const parent = new pg.Pool({ connectionString: source.href });
const journal = JSON.parse(
  await readFile('drizzle/meta/_journal.json', 'utf8'),
);
const history = readMigrationFiles({ migrationsFolder: 'drizzle' }).map(
  (entry) => ({
    created_at: String(entry.folderMillis),
    hash: entry.hash,
  }),
);
assert.deepEqual(
  journal.entries.slice(-7).map((entry) => entry.tag),
  [
    '0012_webstore_payments',
    '0013_webstore_checkout',
    '0014_webstore_payment_provider_account',
    '0015_manual_fulfillment',
    '0016_customer_email_verification',
    '0017_pre_orders',
    '0018_storefront_events',
  ],
);
const historical = mkdtemp(join(tmpdir(), 'lokka-audit-'));
const files = [];

async function disposable(work) {
  const { name, url } = disposableDatabaseUrl(source, 'audit');
  await parent.query(`CREATE DATABASE "${name}"`);
  const pool = new pg.Pool({ connectionString: url });
  try {
    await assertDatabaseIdentity(url, name);
    console.log(`Migration proof database: ${name}`);
    const rows = async (sql) => (await pool.query(sql)).rows;
    await work(drizzle(pool), rows);
  } finally {
    await pool.end();
    await parent.query(`DROP DATABASE "${name}"`);
  }
}

const historySql =
  'SELECT created_at, hash FROM drizzle.__drizzle_migrations ORDER BY id';
const folder = await historical;
const meta = join(folder, 'meta');
await mkdir(meta);
async function save(file, contents) {
  await writeFile(file, contents);
  files.push(file);
}
try {
  await disposable(async (db, rows) => {
    await migrate(db, { migrationsFolder: 'drizzle' });
    assert.deepEqual(await rows(historySql), history);
    const [column] = await rows(
      "SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'payment_attempts' AND column_name = 'provider_account'",
    );
    assert.equal(column?.is_nullable, 'YES');
    const [shipment] = await rows(
      "SELECT to_regclass('public.order_fulfillments') AS fulfillment, to_regclass('public.order_tracking_changes') AS audit",
    );
    assert.deepEqual(shipment, {
      fulfillment: 'order_fulfillments',
      audit: 'order_tracking_changes',
    });
    assert.deepEqual(
      await rows(
        "SELECT to_regclass('public.customer_email_challenges') AS challenges",
      ),
      [{ challenges: 'customer_email_challenges' }],
    );
    for (const table of [
      'pre_order_counters',
      'pre_orders',
      'pre_order_items',
      'pre_order_payments',
      'pre_order_invoices',
      'storefront_events',
    ])
      assert.equal(
        (await rows(`SELECT to_regclass('public.${table}') AS name`))[0]?.name,
        table,
      );
    console.log('Fresh lineage through 0018: PASS');
  });
  const historicalEntries = journal.entries.slice(0, -1);
  for (const { tag } of historicalEntries) {
    assert.match(tag, /^\d{4}_[a-z0-9_]+$/);
    await save(
      join(folder, tag + '.sql'),
      await readFile(join('drizzle', tag + '.sql')),
    );
  }
  const journalPath = join(meta, '_journal.json');
  files.push(journalPath);
  for (const last of [13, 14, 15, 16, 17]) {
    const entries = historicalEntries.slice(0, last + 1);
    await writeFile(journalPath, JSON.stringify({ ...journal, entries }));
    await disposable(async (db, rows) => {
      await migrate(db, { migrationsFolder: folder });
      assert.deepEqual(await rows(historySql), history.slice(0, last + 1));
      await rows(`WITH customer AS (
      INSERT INTO customers (name,email,email_normalized,password_hash)
      VALUES ('Migration fixture','migration@example.test','migration@example.test','fixture') RETURNING id
    ), order_row AS (
      INSERT INTO orders (order_number,customer_id,idempotency_key,subtotal,grand_total,shipping_address_snapshot,shipping_method_snapshot,shipment_weight_grams)
      SELECT 'WEB-20000101-000001',id,gen_random_uuid(),25000,25000,'{}','{}',300 FROM customer RETURNING id
    ), attempt AS (
      INSERT INTO payment_attempts (order_id,provider,merchant_invoice_number,sequence,request_id,amount,currency)
      SELECT id,'DOKU','MIGRATION1',1,'migration-request',25000,'IDR' FROM order_row RETURNING id
    )
    INSERT INTO payment_notifications (provider,event_id,attempt_id,merchant_invoice_number,original_request_id,request_timestamp,occurred_at,amount,currency,outcome,provider_status,result)
    SELECT 'DOKU','migration-event',id,'MIGRATION1','migration-request',now(),now(),25000,'IDR','IGNORED','FAILED','IGNORED' FROM attempt`);
      await rows(`INSERT INTO financial_transactions (source, direction, type, category, amount_rupiah, occurred_at, period_month)
      VALUES ('MANUAL','EXPENSE','MANUAL','TRANSPORT',1000,now(),'2026-11-01')`);
      if (last >= 14)
        await rows(
          "UPDATE payment_attempts SET provider_account = 'fixture-merchant'",
        );
      await rows(`INSERT INTO customer_sessions (customer_id, token_hash, csrf_token_hash, expires_at)
        SELECT id, 'fixture-session', 'fixture-csrf', now() + interval '1 day' FROM customers`);
      if (last >= 15) {
        await rows(`WITH staff AS (
          INSERT INTO admin_users (name, email, password_hash)
          VALUES ('Fixture staff', 'staff@example.test', 'fixture') RETURNING id
        ) INSERT INTO order_fulfillments
          (order_id, courier_name, service_name, tracking_number, fulfillment_status, actual_shipping_cost, shipped_at, shipped_by_id)
          SELECT orders.id, 'JNE', 'REG', 'FIXTURE', 'SHIPPED', 22000, now(), staff.id FROM orders CROSS JOIN staff`);
        await rows(`INSERT INTO order_tracking_changes (order_id, previous_tracking_number, tracking_number, changed_by_id)
          SELECT order_id, 'FIXTURE-OLD', tracking_number, shipped_by_id FROM order_fulfillments`);
      }
      if (last >= 16)
        await rows(`INSERT INTO customer_email_challenges
          (customer_id, purpose, flow_token_hash, code_hash, return_to, expires_at, attempts_remaining, last_sent_at)
          SELECT id, 'REGISTER_VERIFY', repeat('a', 64), repeat('b', 64), '/account', now() + interval '10 min', 5, now() FROM customers`);
      if (last === 17) {
        assert.deepEqual(
          await rows(
            "SELECT to_regclass('public.storefront_events') AS events",
          ),
          [{ events: null }],
        );
        await rows(`INSERT INTO homepage_hero (id, storage_key, source_storage_key, source_format, width, height)
          VALUES ('homepage', 'migration-hero', 'migration-source', 'png', 1200, 900)`);
        await rows(`INSERT INTO pre_orders (po_number, customer_id, customer_name_snapshot, customer_email_snapshot, agreed_total, deposit_required, created_by)
          SELECT 'PO-20000101-000001', customers.id, customers.name, customers.email, 4000000, 1500000, admin_users.id FROM customers CROSS JOIN admin_users`);
      }
      const read = async () => ({
        customers: await rows('SELECT * FROM customers'),
        sessions: await rows('SELECT * FROM customer_sessions'),
        orders: await rows('SELECT * FROM orders'),
        attempts: await rows('SELECT * FROM payment_attempts'),
        notifications: await rows('SELECT * FROM payment_notifications'),
        ledger: await rows('SELECT * FROM financial_transactions'),
        ...(last === 17
          ? {
              homepage: await rows('SELECT * FROM homepage_hero'),
              preOrders: await rows('SELECT * FROM pre_orders'),
            }
          : {}),
        ...(last >= 15
          ? {
              fulfillments: await rows('SELECT * FROM order_fulfillments'),
              tracking: await rows('SELECT * FROM order_tracking_changes'),
            }
          : {}),
        ...(last >= 16
          ? {
              challenges: await rows('SELECT * FROM customer_email_challenges'),
            }
          : {}),
      });
      const before = await read();
      await migrate(db, { migrationsFolder: 'drizzle' });
      assert.deepEqual(await read(), {
        ...before,
        attempts: before.attempts.map((row) => ({
          ...row,
          provider_account: last >= 14 ? row.provider_account : null,
        })),
        ledger: before.ledger.map((row) => ({
          ...row,
          shipment_order_id: null,
          pre_order_payment_id: null,
        })),
      });
      assert.deepEqual(await rows(historySql), history);
      if (last < 16)
        assert.deepEqual(
          await rows('SELECT * FROM customer_email_challenges'),
          [],
        );
      if (last < 17)
        assert.deepEqual(await rows('SELECT * FROM pre_orders'), []);
      assert.deepEqual(await rows('SELECT * FROM storefront_events'), []);
      console.log(
        `Upgrade from 00${last} preserved existing customer, session, order, payment, ledger and applicable fulfillment data: PASS`,
      );
      const after = await read();
      if (last === 17)
        await rows(`INSERT INTO storefront_events (slug, title_en, title_id, announcement_en, announcement_id, description_en, description_id, venue_name, starts_at, ends_at, created_by, updated_by)
        SELECT 'migration-event','Event','Acara','Event','Acara','Details','Rincian','Studio',now(),now(),id,id FROM admin_users`);
      const eventRows = await rows('SELECT * FROM storefront_events');
      await migrate(db, { migrationsFolder: 'drizzle' });
      assert.deepEqual(await rows(historySql), history);
      assert.deepEqual(await read(), after);
      assert.deepEqual(
        await rows('SELECT * FROM storefront_events'),
        eventRows,
      );
      console.log('Migration replay was a no-op: PASS');
    });
  }
} finally {
  await parent.end();
  for (const file of files) await unlink(file);
  await rmdir(meta);
  await rmdir(folder);
}

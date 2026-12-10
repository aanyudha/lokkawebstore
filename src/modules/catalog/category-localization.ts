import { sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { supportedLocaleCodes } from '../../i18n/index.js';

// Shared with category saves, which also serialize hierarchy changes.
export const categoryWriteLock = sql`SELECT pg_advisory_xact_lock(724011)`;

const locales = sql.join(
  supportedLocaleCodes.map((locale) => sql`${locale}`),
  sql`, `,
);
const missingTranslations = sql`
  SELECT c.id AS category_id, supported.locale, c.name, c.slug,
         c.short_description, c.seo_title, c.seo_description
  FROM categories c
  CROSS JOIN unnest(ARRAY[${locales}]::text[]) AS supported(locale)
  WHERE NOT EXISTS (
    SELECT 1 FROM category_translations t
    WHERE t.category_id = c.id AND t.locale = supported.locale
  )
`;
const countMissing = sql`
  SELECT count(*)::int AS missing FROM (${missingTranslations}) AS missing_rows
`;

export async function repairCategoryTranslations(
  db: Database['db'],
  apply: boolean,
) {
  if (!apply) {
    const {
      rows: [report],
    } = await db.execute<{ missing: number }>(countMissing);
    return {
      missing: report!.missing,
      inserted: 0,
      remaining: report!.missing,
    };
  }

  return db.transaction(async (tx) => {
    await tx.execute(categoryWriteLock);
    const {
      rows: [report],
    } = await tx.execute<{ missing: number; inserted: number }>(sql`
      WITH missing AS (${missingTranslations}),
      inserted AS (
        INSERT INTO category_translations (
          category_id, locale, name, slug, short_description, seo_title,
          seo_description, updated_at
        )
        SELECT category_id, locale, name, slug, short_description, seo_title,
               seo_description, CURRENT_TIMESTAMP
        FROM missing
        ON CONFLICT DO NOTHING
        RETURNING 1
      )
      SELECT (SELECT count(*)::int FROM missing) AS missing,
             (SELECT count(*)::int FROM inserted) AS inserted
    `);
    const {
      rows: [after],
    } = await tx.execute<{ missing: number }>(countMissing);
    return { ...report!, remaining: after!.missing };
  });
}

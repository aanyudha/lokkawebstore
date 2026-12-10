import 'dotenv/config';
import { createDatabase } from './client.js';
import { repairCategoryTranslations } from '../modules/catalog/category-localization.js';

const args = process.argv.slice(2);
const apply = args.length === 1 && args[0] === '--apply';
const url = process.env.DATABASE_URL;

if (!url || (args.length && !apply)) {
  console.error(
    'Set DATABASE_URL and use npm run catalog:repair-category-translations [-- --apply].',
  );
  process.exitCode = 1;
} else {
  const database = createDatabase(url);
  try {
    const report = await repairCategoryTranslations(database.db, apply);
    console.info(JSON.stringify(report));
    if (apply && report.remaining > 0) process.exitCode = 1;
  } catch {
    console.error('Category translation repair failed.');
    process.exitCode = 1;
  } finally {
    await database.close();
  }
}

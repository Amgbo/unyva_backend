import { pool } from './src/db.js';
import fs from 'fs';
import path from 'path';

async function runMigration(migrationFile: string) {
  try {
    console.log(`🚀 Running migration: ${migrationFile}`);

    const migrationPath = path.join(process.cwd(), 'migrations', migrationFile);
    const sql = fs.readFileSync(migrationPath, 'utf8');

    await pool.query(sql);
    console.log(`✅ Migration ${migrationFile} completed successfully`);
  } catch (error) {
    console.error(`❌ Migration ${migrationFile} failed:`, error);
    throw error;
  }
}

// Usage: npx tsx run-migration.ts <file in migrations/>
//   e.g. npx tsx run-migration.ts 051_create_website_messages_table.sql
// Runs against the database in .env (or DATABASE_URL if set in the environment).
const migrationFile = process.argv[2];
if (!migrationFile) {
  console.error('Usage: npx tsx run-migration.ts <migration file name>');
  process.exit(1);
}

runMigration(migrationFile)
  .then(() => {
    console.log('🎉 All migrations completed');
    process.exit(0);
  })
  .catch((error) => {
    console.error('💥 Migration failed:', error);
    process.exit(1);
  });

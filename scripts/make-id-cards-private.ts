/**
 * One-off: moves student ID-card photos uploaded before 2026-12 (public
 * ImageKit files) to private ImageKit files.
 *
 * ImageKit cannot switch an existing file to private, so each card is
 * downloaded, uploaded again with isPrivateFile, students.id_card is pointed
 * at the new file, and the public copy is deleted.
 *
 *   npm run id-cards:private              dry run: lists what would change
 *   npm run id-cards:private -- --apply   does it
 *
 * Needs DATABASE_URL (or DB_*) and the IMAGEKIT_* variables of production.
 */

import 'dotenv/config';
import { pool } from '../src/db.js';
import imagekit from '../src/config/imagekit.js';
import { deleteStoredImage, imageKitPathFromUrl } from '../src/services/imageStorage.js';

const apply = process.argv.includes('--apply');

async function main(): Promise<void> {
  if (!imagekit) throw new Error('ImageKit is not configured (IMAGEKIT_* variables)');

  const { rows } = await pool.query(
    `SELECT student_id, id_card FROM students WHERE id_card IS NOT NULL AND id_card <> '' ORDER BY student_id`
  );
  let moved = 0;
  let skipped = 0;

  for (const row of rows) {
    const url = String(row.id_card);
    const filePath = imageKitPathFromUrl(url);
    if (!filePath) {
      skipped++;
      continue; // local file or another host
    }

    // A public URL that still downloads without a signature is a public file.
    const res = await fetch(url);
    if (!res.ok) {
      skipped++;
      continue; // already private (401/403) or gone
    }

    if (!apply) {
      console.log(`would move ${row.student_id}: ${filePath}`);
      moved++;
      continue;
    }

    const bytes = Buffer.from(await res.arrayBuffer());
    const uploaded = await imagekit.upload({
      file: bytes,
      fileName: `${row.student_id}-idcard-${Date.now()}.jpg`,
      folder: '/unyva_idcards',
      isPrivateFile: true,
    });
    await pool.query('UPDATE students SET id_card = $1 WHERE student_id = $2', [uploaded.url, row.student_id]);
    await deleteStoredImage(url, 'idcards');
    console.log(`moved ${row.student_id}`);
    moved++;
  }

  console.log(`\n${apply ? 'Moved' : 'Would move'} ${moved} ID card(s); ${skipped} skipped (already private, local or missing).`);
  if (!apply && moved > 0) console.log('Run again with --apply to make the change.');
}

main()
  .catch((err) => {
    console.error('id-cards:private failed:', err?.message ?? err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());

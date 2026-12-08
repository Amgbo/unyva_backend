/**
 * Permanently deletes a student account and their personal data.
 *
 * Used by the in-app "Delete account" button (the signed-in student only) and
 * by an admin approving a request from the website form.
 *
 * Removed: the student row, their products and services (with images),
 * profile picture and ID card. Everything else that points at the student is
 * removed or detached by the database's foreign keys (cart, messages, follows,
 * notifications... cascade; orders, deliveries and Companion history keep the
 * other person's record with the deleted student cleared, see migration 053).
 */

import type { PoolClient } from 'pg';
import { pool } from '../db.js';
import { deleteStoredImage } from './imageStorage.js';

export type AccountDeletionResult =
  | {
      ok: true;
      student: { student_id: string; email: string | null; first_name: string | null; last_name: string | null };
      imagesDeleted: number;
    }
  | { ok: false; reason: 'not_found' }
  /** A foreign key still blocks the delete: migration 053 has not been run. */
  | { ok: false; reason: 'linked_records'; detail: string };

/** Runs a query that may hit a table or column this database does not have. */
async function optionalRows(client: PoolClient, sql: string, params: unknown[]): Promise<any[]> {
  await client.query('SAVEPOINT optional_rows');
  try {
    const result = await client.query(sql, params);
    await client.query('RELEASE SAVEPOINT optional_rows');
    return result.rows;
  } catch (err: any) {
    await client.query('ROLLBACK TO SAVEPOINT optional_rows');
    if (err?.code === '42P01' || err?.code === '42703') return []; // undefined table / column
    throw err;
  }
}

/** Student ID for a website deletion request, which may hold an ID or an email. */
export async function findStudentIdForDeletion(identifier: string): Promise<string | null> {
  const value = String(identifier || '').trim();
  if (!value) return null;
  const result = await pool.query(
    `SELECT student_id FROM students WHERE student_id = $1 OR LOWER(email) = LOWER($1) LIMIT 2`,
    [value]
  );
  // Two matches would mean an ID that equals someone else's email: refuse to guess.
  return result.rows.length === 1 ? String(result.rows[0].student_id) : null;
}

export async function deleteStudentAccount(studentId: string): Promise<AccountDeletionResult> {
  const images: Array<{ url: string; folder: string }> = [];
  let student: { student_id: string; email: string | null; first_name: string | null; last_name: string | null };

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const found = await client.query(
      `SELECT student_id, email, first_name, last_name, profile_picture, id_card
         FROM students WHERE student_id = $1 FOR UPDATE`,
      [studentId]
    );
    if (found.rows.length === 0) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'not_found' };
    }
    const row = found.rows[0];
    student = { student_id: row.student_id, email: row.email, first_name: row.first_name, last_name: row.last_name };
    if (row.profile_picture) images.push({ url: row.profile_picture, folder: 'profiles' });
    if (row.id_card) images.push({ url: row.id_card, folder: 'idcards' });

    const productImages = await optionalRows(
      client,
      `SELECT pi.image_url FROM product_images pi JOIN products p ON p.id = pi.product_id WHERE p.student_id = $1`,
      [studentId]
    );
    for (const r of productImages) if (r.image_url) images.push({ url: r.image_url, folder: 'products' });

    const serviceImages = await optionalRows(
      client,
      `SELECT unnest(image_urls) AS image_url FROM services WHERE student_id = $1 AND image_urls IS NOT NULL`,
      [studentId]
    );
    for (const r of serviceImages) if (r.image_url) images.push({ url: r.image_url, folder: 'services' });

    // Listings are deleted explicitly: depending on the database they would
    // otherwise be left behind with no owner.
    await client.query('DELETE FROM products WHERE student_id = $1', [studentId]);
    await client.query('DELETE FROM services WHERE student_id = $1', [studentId]);
    await client.query('DELETE FROM students WHERE student_id = $1', [studentId]);

    await client.query('COMMIT');
  } catch (err: any) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (err?.code === '23503') {
      // Foreign-key violation: some table still refuses to let go of this student.
      const detail = [err.table, err.constraint].filter(Boolean).join(' / ') || 'linked records';
      console.error(`[account-deletion] Blocked by a foreign key (${detail}). Run migration 053.`);
      return { ok: false, reason: 'linked_records', detail };
    }
    throw err;
  } finally {
    client.release();
  }

  // Files are removed after the commit so a failed delete never leaves a
  // live account without its pictures.
  let imagesDeleted = 0;
  for (const image of images) {
    if (await deleteStoredImage(image.url, image.folder)) imagesDeleted++;
  }

  console.log(`[account-deletion] Deleted account ${student.student_id} (${imagesDeleted}/${images.length} images removed)`);
  return { ok: true, student, imagesDeleted };
}

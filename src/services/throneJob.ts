/**
 * Weekly thrones are awarded automatically for the last completed week
 * (Monday–Sunday). The job checks every hour and calculates once per week;
 * a database advisory lock stops two server instances doing it twice.
 */

import { pool } from '../db.js';
import { ThroneModel } from '../models/throneModel.js';

const CHECK_INTERVAL_MS = 60 * 60_000;
const INITIAL_DELAY_MS = 60_000;
const LOCK_KEY = 72_310_210; // arbitrary, unique to this job

let timer: ReturnType<typeof setInterval> | null = null;
let initial: ReturnType<typeof setTimeout> | null = null;

/** Monday 00:00 (server time) of the week before the one containing `now`. */
export function lastCompletedWeekStart(now: Date = new Date()): Date {
  const monday = new Date(now);
  const day = monday.getDay(); // 0 = Sunday
  monday.setDate(monday.getDate() - (day === 0 ? 6 : day - 1));
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - 7);
  return monday;
}

/** Calculates the given week if nobody has yet. Returns how many thrones were awarded, or null if skipped. */
export async function awardThronesForWeek(weekStart: Date): Promise<number | null> {
  const client = await pool.connect();
  try {
    const lock = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY]);
    if (!lock.rows[0]?.ok) return null;
    try {
      if (await ThroneModel.areThronesCalculatedForWeek(weekStart)) return null;
      const thrones = await ThroneModel.calculateWeeklyThrones(weekStart);
      console.log(`👑 Awarded ${thrones.length} thrones for the week of ${weekStart.toISOString().slice(0, 10)}`);
      return thrones.length;
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => undefined);
    }
  } finally {
    client.release();
  }
}

async function tick(): Promise<void> {
  try {
    await awardThronesForWeek(lastCompletedWeekStart());
  } catch (err) {
    console.error('[thrones] Weekly calculation failed:', (err as Error)?.message ?? err);
  }
}

export function startThroneJob(): void {
  if (timer || initial) return;
  initial = setTimeout(() => {
    initial = null;
    void tick();
    timer = setInterval(() => void tick(), CHECK_INTERVAL_MS);
    timer.unref?.();
  }, INITIAL_DELAY_MS);
  initial.unref?.();
}

export function stopThroneJob(): void {
  if (initial) clearTimeout(initial);
  if (timer) clearInterval(timer);
  initial = null;
  timer = null;
}

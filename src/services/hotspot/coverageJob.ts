/**
 * Background job: rebuilds hotspot_coverage_cells and names new cells.
 *
 * Runs every few minutes. A Postgres advisory lock makes sure only one backend
 * instance does the work at a time, so it is safe with several instances.
 */

import { pool } from '../../db.js';
import { hotspotConfig } from '../../config/hotspotConfig.js';
import { rebuildCoverageCells } from './coverageService.js';
import { resolveMissingLabels } from './placeLabels.js';

const ADVISORY_LOCK_KEY = 72_310_049;

let intervalTimer: NodeJS.Timeout | null = null;
let initialTimer: NodeJS.Timeout | null = null;
let running = false;

export async function runCoverageJobOnce(): Promise<void> {
  if (running) return;
  running = true;

  const client = await pool.connect();
  let locked = false;
  try {
    const lock = await client.query('SELECT pg_try_advisory_lock($1) AS locked', [ADVISORY_LOCK_KEY]);
    locked = lock.rows[0]?.locked === true;
    if (!locked) return;

    const started = Date.now();
    const cells = await rebuildCoverageCells();
    const labelled = await resolveMissingLabels();
    console.log(
      `[Hotspot][CoverageJob] Rebuilt ${cells} cells, named ${labelled} new cells in ${Date.now() - started}ms`
    );
  } catch (err) {
    console.error('[Hotspot][CoverageJob] Run failed:', err);
  } finally {
    if (locked) {
      await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]).catch(() => undefined);
    }
    client.release();
    running = false;
  }
}

export function startCoverageJob(): void {
  if (intervalTimer || initialTimer) return;
  const { initialDelayMs, intervalMs } = hotspotConfig.job;

  initialTimer = setTimeout(() => {
    initialTimer = null;
    void runCoverageJobOnce();
  }, initialDelayMs);
  intervalTimer = setInterval(() => void runCoverageJobOnce(), intervalMs);

  initialTimer.unref();
  intervalTimer.unref();
  console.log(`[Hotspot][CoverageJob] Scheduled every ${Math.round(intervalMs / 60_000)} min`);
}

export function stopCoverageJob(): void {
  if (initialTimer) clearTimeout(initialTimer);
  if (intervalTimer) clearInterval(intervalTimer);
  initialTimer = null;
  intervalTimer = null;
}

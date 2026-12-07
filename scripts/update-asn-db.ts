/**
 * Downloads the current month's DB-IP "IP to ASN Lite" database.
 *
 *   npm run asn:update            download if the local copy is missing or out of date
 *   npm run asn:update -- --force download even if it is current
 *
 * The server already does this by itself at start-up (unless
 * HOTSPOT_ASN_AUTO_UPDATE=false); this script is for checking it by hand or
 * for running it from a scheduled job.
 */

import { getAsnDbPath, updateAsnDatabase } from '../src/services/hotspot/asnDatabase.js';

const force = process.argv.includes('--force');

try {
  const result = await updateAsnDatabase({ force });
  console.log(
    result.updated
      ? `Downloaded DB-IP ASN Lite ${result.month} to ${result.path}`
      : `Already up to date (${result.month}) at ${result.path}`
  );
} catch (err) {
  console.error((err as Error).message);
  console.error(`Database path: ${getAsnDbPath()}`);
  process.exit(1);
}

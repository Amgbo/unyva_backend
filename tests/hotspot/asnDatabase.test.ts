import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dbipMonths, dbipUrl, isAsnAutoUpdateEnabled } from '../../src/services/hotspot/asnDatabase.js';
import { isPrivateIp, normalizeIp } from '../../src/services/hotspot/asnLookup.js';

test('DB-IP months: this month first, then last month', () => {
  assert.deepEqual(dbipMonths(new Date('2026-12-02T10:00:00Z')), ['2026-12', '2026-11']);
  assert.deepEqual(dbipMonths(new Date('2027-01-01T00:30:00Z')), ['2027-01', '2026-12']);
});

test('DB-IP download URL', () => {
  assert.equal(dbipUrl('2026-12'), 'https://download.db-ip.com/free/dbip-asn-lite-2026-12.mmdb.gz');
});

test('automatic updates are on unless switched off', () => {
  const original = process.env.HOTSPOT_ASN_AUTO_UPDATE;
  try {
    delete process.env.HOTSPOT_ASN_AUTO_UPDATE;
    assert.equal(isAsnAutoUpdateEnabled(), true);
    process.env.HOTSPOT_ASN_AUTO_UPDATE = 'false';
    assert.equal(isAsnAutoUpdateEnabled(), false);
    process.env.HOTSPOT_ASN_AUTO_UPDATE = 'true';
    assert.equal(isAsnAutoUpdateEnabled(), true);
  } finally {
    if (original === undefined) delete process.env.HOTSPOT_ASN_AUTO_UPDATE;
    else process.env.HOTSPOT_ASN_AUTO_UPDATE = original;
  }
});

test('IP normalisation and private ranges', () => {
  assert.equal(normalizeIp('::ffff:154.160.10.20'), '154.160.10.20');
  assert.equal(normalizeIp('not-an-ip'), null);
  assert.equal(isPrivateIp('192.168.1.4'), true);
  assert.equal(isPrivateIp('100.64.0.1'), true);
  assert.equal(isPrivateIp('154.160.10.20'), false);
});

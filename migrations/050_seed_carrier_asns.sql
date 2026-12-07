-- Migration 050: Known networks (ASNs) of Ghana's mobile carriers
--
-- Lets the backend detect the carrier of iPhones from their mobile-data IP
-- address from day one, instead of waiting to learn it from Android uploads.
-- Source: DB-IP "IP to ASN Lite", December 2026 (https://db-ip.com, CC BY 4.0):
--   AS30986  Scancom Ltd.                              -> MTN
--   AS29614  VODAFONE GHANA AS INTERNATIONAL TRANSIT   -> Telecel (formerly Vodafone Ghana)
--   AS37030  Airtel Ghana Limited                      -> AT
--   AS37140  Airtel Ghana Limited                      -> AT
--
-- Glo is deliberately not listed: DB-IP only shows "Globacom Limited" (AS37148),
1-- which is most likely Glo's Nigerian network. The backend learns Glo Ghana's
-- network from Android uploads made over mobile data.
--
-- 'manual' rows always win over 'learned' ones. Requires migration 049.
-- Safe to run more than once.

BEGIN;

INSERT INTO hotspot_carrier_asns (asn, carrier_id, source, observations, last_seen_at)
SELECT v.asn, c.id, 'manual', 0, NOW()
  FROM (VALUES
          (30986, 'MTN'),
          (29614, 'Telecel'),
          (37030, 'AT'),
          (37140, 'AT')
       ) AS v(asn, carrier_name)
  JOIN hotspot_carriers c ON c.name = v.carrier_name
ON CONFLICT (asn, carrier_id) DO UPDATE SET source = 'manual';

COMMIT;

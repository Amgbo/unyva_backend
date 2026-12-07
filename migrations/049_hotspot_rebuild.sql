-- Migration 049: Hotspot rebuild
--
-- Replaces the coverage-summary pipeline (which kept one row per carrier and
-- never produced heatmap tiles) with:
--   * raw measurements that carry the real radio technology, dBm, signal level,
--     connection type and where the carrier came from (SIM / IP / user choice)
--   * a PostGIS geography column for fast radius queries
--   * hotspot_coverage_cells: a fixed ~50 m grid per carrier, rebuilt by a
--     background job, used by the coverage map and campus analytics
--   * hotspot_location_labels: a persistent reverse-geocode cache per grid cell
--   * MCC/MNC codes per carrier, and an ASN table used to detect the carrier of
--     iPhones from their mobile-data IP address
--
-- Rows recorded before this migration never had a real signal reading (they
-- are signal_quality 0 / -120 dBm placeholders). They are kept but marked
-- data_version = 0, and every query ignores them.
--
-- hotspot_coverage_summary and hotspot_heatmap_tiles are no longer read or
-- written by the app. They are left in place; drop them in a later migration.
--
-- Requires PostgreSQL 12+ and PostGIS. Safe to run more than once.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Carriers
-- ---------------------------------------------------------------------------

ALTER TABLE hotspot_carriers
    ADD COLUMN IF NOT EXISTS mcc_mnc TEXT[] NOT NULL DEFAULT '{}';

-- Rename the legacy brands in place so existing foreign keys keep pointing at
-- the same rows.
UPDATE hotspot_carriers SET name = 'Telecel'
 WHERE name = 'Vodafone'
   AND NOT EXISTS (SELECT 1 FROM hotspot_carriers WHERE name = 'Telecel');

UPDATE hotspot_carriers SET name = 'AT'
 WHERE name = 'AirtelTigo'
   AND NOT EXISTS (SELECT 1 FROM hotspot_carriers WHERE name = 'AT');

-- If both the old and the new name existed, retire the old row.
UPDATE hotspot_carriers
   SET is_active = false, network_code = NULL, mcc_mnc = '{}'
 WHERE name IN ('Vodafone', 'AirtelTigo');

INSERT INTO hotspot_carriers (name, country_code, network_code, display_color, is_active)
VALUES
    ('MTN',     'GH', NULL, '#FFCC00', true),
    ('Telecel', 'GH', NULL, '#E60000', true),
    ('AT',      'GH', NULL, '#0066CC', true),
    ('Glo',     'GH', NULL, '#00AA00', true)
ON CONFLICT (name) DO NOTHING;

-- network_code is UNIQUE, so free the codes before assigning them.
UPDATE hotspot_carriers SET network_code = NULL
 WHERE network_code IN ('62001', '62002', '62003', '62006', '62007');

-- Ghana MCC 620. AT answers on the old Tigo (03) and Airtel (06) codes.
-- Glo is 07 (the original seed wrongly gave it 06); confirm on a Glo SIM.
UPDATE hotspot_carriers SET network_code = '62001', mcc_mnc = ARRAY['62001'],          is_active = true WHERE name = 'MTN';
UPDATE hotspot_carriers SET network_code = '62002', mcc_mnc = ARRAY['62002'],          is_active = true WHERE name = 'Telecel';
UPDATE hotspot_carriers SET network_code = '62003', mcc_mnc = ARRAY['62003', '62006'], is_active = true WHERE name = 'AT';
UPDATE hotspot_carriers SET network_code = '62007', mcc_mnc = ARRAY['62007'],          is_active = true WHERE name = 'Glo';

-- Autonomous System Number -> carrier, used to detect the carrier of iPhones
-- (iOS no longer exposes the SIM carrier). 'manual' rows are set by an admin;
-- 'learned' rows are counted from Android uploads made over mobile data.
CREATE TABLE IF NOT EXISTS hotspot_carrier_asns (
    asn INTEGER NOT NULL,
    carrier_id INTEGER NOT NULL REFERENCES hotspot_carriers(id) ON DELETE CASCADE,
    source VARCHAR(10) NOT NULL DEFAULT 'learned' CHECK (source IN ('manual', 'learned')),
    observations INTEGER NOT NULL DEFAULT 0,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (asn, carrier_id)
);

-- ---------------------------------------------------------------------------
-- 2. Measurements
-- ---------------------------------------------------------------------------

-- Existing rows get data_version 0 (legacy); new rows default to 1.
ALTER TABLE hotspot_measurements
    ADD COLUMN IF NOT EXISTS data_version SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE hotspot_measurements ALTER COLUMN data_version SET DEFAULT 1;

ALTER TABLE hotspot_measurements
    ADD COLUMN IF NOT EXISTS radio_technology VARCHAR(10),
    ADD COLUMN IF NOT EXISTS signal_level SMALLINT,
    ADD COLUMN IF NOT EXISTS connection_type VARCHAR(10),
    ADD COLUMN IF NOT EXISTS carrier_source VARCHAR(20),
    ADD COLUMN IF NOT EXISTS mcc_mnc VARCHAR(6),
    ADD COLUMN IF NOT EXISTS platform VARCHAR(10);

-- iPhones cannot read signal strength, and a reading may carry only a speed
-- test, so the signal columns and network type become optional.
ALTER TABLE hotspot_measurements ALTER COLUMN signal_strength DROP NOT NULL;
ALTER TABLE hotspot_measurements ALTER COLUMN signal_quality DROP NOT NULL;
ALTER TABLE hotspot_measurements ALTER COLUMN network_type DROP NOT NULL;

-- Real readings go beyond the old -120..-50 window (LTE RSRP is -140..-44).
ALTER TABLE hotspot_measurements DROP CONSTRAINT IF EXISTS hotspot_measurements_signal_strength_check;
ALTER TABLE hotspot_measurements ADD CONSTRAINT hotspot_measurements_signal_strength_check
    CHECK (signal_strength IS NULL OR signal_strength BETWEEN -150 AND -20);

ALTER TABLE hotspot_measurements DROP CONSTRAINT IF EXISTS hotspot_measurements_signal_quality_check;
ALTER TABLE hotspot_measurements ADD CONSTRAINT hotspot_measurements_signal_quality_check
    CHECK (signal_quality IS NULL OR signal_quality BETWEEN 0 AND 100);

ALTER TABLE hotspot_measurements DROP CONSTRAINT IF EXISTS hotspot_measurements_radio_technology_check;
ALTER TABLE hotspot_measurements ADD CONSTRAINT hotspot_measurements_radio_technology_check
    CHECK (radio_technology IS NULL OR radio_technology IN ('GSM', 'CDMA', 'WCDMA', 'TDSCDMA', 'LTE', 'NR'));

ALTER TABLE hotspot_measurements DROP CONSTRAINT IF EXISTS hotspot_measurements_signal_level_check;
ALTER TABLE hotspot_measurements ADD CONSTRAINT hotspot_measurements_signal_level_check
    CHECK (signal_level IS NULL OR signal_level BETWEEN 0 AND 4);

ALTER TABLE hotspot_measurements DROP CONSTRAINT IF EXISTS hotspot_measurements_connection_type_check;
ALTER TABLE hotspot_measurements ADD CONSTRAINT hotspot_measurements_connection_type_check
    CHECK (connection_type IS NULL OR connection_type IN ('cellular', 'wifi', 'other'));

ALTER TABLE hotspot_measurements DROP CONSTRAINT IF EXISTS hotspot_measurements_carrier_source_check;
ALTER TABLE hotspot_measurements ADD CONSTRAINT hotspot_measurements_carrier_source_check
    CHECK (carrier_source IS NULL OR carrier_source IN ('sim', 'ip_asn', 'user_selected'));

-- Store timestamps with a time zone. Values written so far came from a server
-- running in UTC (Ghana is UTC+0 all year).
DO $$
BEGIN
  IF (SELECT data_type FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'hotspot_measurements'
         AND column_name = 'measurement_timestamp') = 'timestamp without time zone' THEN
    ALTER TABLE hotspot_measurements
      ALTER COLUMN measurement_timestamp TYPE TIMESTAMPTZ USING measurement_timestamp AT TIME ZONE 'UTC';
  END IF;

  IF (SELECT data_type FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'hotspot_speed_tests'
         AND column_name = 'tested_at') = 'timestamp without time zone' THEN
    ALTER TABLE hotspot_speed_tests
      ALTER COLUMN tested_at TYPE TIMESTAMPTZ USING tested_at AT TIME ZONE 'UTC';
  END IF;
END $$;

-- Geography point kept in sync with latitude/longitude automatically.
ALTER TABLE hotspot_measurements
    ADD COLUMN IF NOT EXISTS geog geography(Point, 4326)
    GENERATED ALWAYS AS (
        ST_SetSRID(ST_MakePoint(longitude::double precision, latitude::double precision), 4326)::geography
    ) STORED;

CREATE INDEX IF NOT EXISTS idx_hotspot_measurements_geog
    ON hotspot_measurements USING GIST (geog);

CREATE INDEX IF NOT EXISTS idx_hotspot_measurements_current
    ON hotspot_measurements (carrier_id, measurement_timestamp DESC)
    WHERE data_version >= 1;

-- Idempotency keys are unique per user, not globally. The old global key let
-- one user overwrite another user's row.
ALTER TABLE hotspot_measurements DROP CONSTRAINT IF EXISTS hotspot_measurements_idempotency_key_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_hotspot_measurements_user_idempotency
    ON hotspot_measurements (user_id, idempotency_key);

-- ---------------------------------------------------------------------------
-- 3. Speed tests: at most one per measurement, with the data actually used
-- ---------------------------------------------------------------------------

ALTER TABLE hotspot_speed_tests
    ADD COLUMN IF NOT EXISTS bytes_downloaded BIGINT,
    ADD COLUMN IF NOT EXISTS bytes_uploaded BIGINT;

DELETE FROM hotspot_speed_tests a
 USING hotspot_speed_tests b
 WHERE a.measurement_id = b.measurement_id
   AND a.id > b.id;

CREATE UNIQUE INDEX IF NOT EXISTS idx_hotspot_speed_tests_measurement_unique
    ON hotspot_speed_tests (measurement_id);

-- ---------------------------------------------------------------------------
-- 4. Coverage grid (rebuilt every few minutes by the backend job)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS hotspot_coverage_cells (
    carrier_id INTEGER NOT NULL REFERENCES hotspot_carriers(id) ON DELETE CASCADE,
    cell_x INTEGER NOT NULL,
    cell_y INTEGER NOT NULL,
    center_latitude DOUBLE PRECISION NOT NULL,
    center_longitude DOUBLE PRECISION NOT NULL,
    report_count INTEGER NOT NULL,
    signal_report_count INTEGER NOT NULL,
    speed_test_count INTEGER NOT NULL,
    contributor_count INTEGER NOT NULL,
    signal_quality NUMERIC(5, 2),
    median_signal_dbm INTEGER,
    avg_download_mbps NUMERIC(10, 2),
    avg_upload_mbps NUMERIC(10, 2),
    avg_latency_ms INTEGER,
    performance_score NUMERIC(5, 2),
    overall_score NUMERIC(5, 2),
    confidence_score NUMERIC(5, 2) NOT NULL,
    confidence_label VARCHAR(20) NOT NULL,
    dominant_network_type VARCHAR(5),
    network_mix JSONB NOT NULL DEFAULT '{}'::jsonb,
    avg_accuracy_m NUMERIC(6, 2),
    last_measurement_at TIMESTAMPTZ NOT NULL,
    refreshed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (carrier_id, cell_x, cell_y)
);

CREATE INDEX IF NOT EXISTS idx_hotspot_coverage_cells_location
    ON hotspot_coverage_cells (center_latitude, center_longitude);

-- Reverse-geocoded names per grid cell. Campus places are matched live and are
-- not stored here.
CREATE TABLE IF NOT EXISTS hotspot_location_labels (
    cell_x INTEGER NOT NULL,
    cell_y INTEGER NOT NULL,
    label TEXT,
    label_source VARCHAR(20) NOT NULL CHECK (label_source IN ('reverse_geocode', 'none')),
    resolved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (cell_x, cell_y)
);

-- ---------------------------------------------------------------------------
-- 5. Campus places: one row per name (the 042 seed duplicated on re-run)
-- ---------------------------------------------------------------------------

ALTER TABLE hotspot_places
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE;

DELETE FROM hotspot_places a
 USING hotspot_places b
 WHERE a.name = b.name
   AND a.id > b.id;

CREATE UNIQUE INDEX IF NOT EXISTS idx_hotspot_places_name_unique
    ON hotspot_places (name);

COMMIT;

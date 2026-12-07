import { pool } from '../db.js';

// ==================== INTERFACES ====================

export interface Campus {
  id?: number;
  name: string;
  code: string;
  country: string;
  latitude: number;
  longitude: number;
  boundary_geometry?: any; // PostGIS geometry
  is_active: boolean;
  created_at?: Date;
  updated_at?: Date;
}

export interface Building {
  id?: number;
  campus_id: number;
  name: string;
  code: string;
  polygon_geometry?: any; // PostGIS geometry
  address?: string;
  is_active: boolean;
  created_at?: Date;
  updated_at?: Date;
}

export interface Floor {
  id?: number;
  building_id: number;
  floor_number: number;
  name?: string;
  is_active: boolean;
  created_at?: Date;
  updated_at?: Date;
}

export interface Room {
  id?: number;
  floor_id: number;
  room_code: string;
  room_name?: string;
  geometry?: any; // PostGIS geometry
  capacity?: number;
  room_type: string;
  is_active: boolean;
  created_at?: Date;
  updated_at?: Date;
}

export interface DeviceProfile {
  id?: number;
  platform: string;
  manufacturer?: string | null;
  model?: string | null;
  os_version?: string | null;
  app_version?: string | null;
  capabilities?: any; // JSONB
  created_at?: Date;
}

/** A validated reading ready to be stored (see measurementValidation.ts). */
export interface NewMeasurement {
  userId: string;
  carrierId: number;
  deviceProfileId: number;
  latitude: number;
  longitude: number;
  accuracyM: number;
  measuredAt: Date;
  signalDbm: number | null;
  signalQuality: number | null;
  signalLevel: number | null;
  radioTechnology: string | null;
  networkType: string | null;
  connectionType: string;
  carrierSource: string;
  mccMnc: string | null;
  platform: string | null;
  idempotencyKey: string;
}

export interface NewSpeedTest {
  downloadMbps: number;
  uploadMbps: number;
  latencyMs: number;
  jitterMs: number | null;
  packetLossPct: number;
  bytesDownloaded: number;
  bytesUploaded: number | null;
  server: string | null;
  testedAt: Date;
}

export interface Configuration {
  id?: number;
  config_key: string;
  config_value: any; // JSONB
  description?: string;
  is_public: boolean;
  updated_at?: Date;
  updated_by?: string;
}

// ==================== MODELS ====================

export class CampusModel {
  static async create(campus: Omit<Campus, 'id' | 'created_at' | 'updated_at'>): Promise<Campus> {
    const query = `
      INSERT INTO hotspot_campuses (name, code, country, latitude, longitude, boundary_geometry, is_active)
      VALUES ($1, $2, $3, $4, $5, ST_GeomFromText($6, 4326), $7)
      RETURNING *
    `;
    const values = [
      campus.name,
      campus.code,
      campus.country,
      campus.latitude,
      campus.longitude,
      campus.boundary_geometry ? `POLYGON((${campus.boundary_geometry}))` : null,
      campus.is_active
    ];
    const result = await pool.query(query, values);
    return result.rows[0];
  }

  static async findById(id: number): Promise<Campus | null> {
    const result = await pool.query('SELECT * FROM hotspot_campuses WHERE id = $1', [id]);
    return result.rows[0] || null;
  }

  static async findByCode(code: string): Promise<Campus | null> {
    const result = await pool.query('SELECT * FROM hotspot_campuses WHERE code = $1', [code]);
    return result.rows[0] || null;
  }

  static async findByCodeInsensitive(code: string): Promise<Campus | null> {
    const result = await pool.query('SELECT * FROM hotspot_campuses WHERE LOWER(code) = LOWER($1) LIMIT 1', [code]);
    return result.rows[0] || null;
  }

  static async findByCodeOrId(input: string): Promise<Campus | null> {
    const normalized = String(input || '').trim();
    if (!normalized) return null;

    if (/^\d+$/.test(normalized)) {
      const byId = await this.findById(Number(normalized));
      if (byId) return byId;
    }

    const byCode = await this.findByCode(normalized);
    if (byCode) return byCode;

    return this.findByCodeInsensitive(normalized);
  }

  static async findAll(activeOnly: boolean = true): Promise<Campus[]> {
    const query = activeOnly
      ? 'SELECT * FROM hotspot_campuses WHERE is_active = true ORDER BY name'
      : 'SELECT * FROM hotspot_campuses ORDER BY name';
    const result = await pool.query(query);
    return result.rows;
  }

  static async update(id: number, updates: Partial<Campus>): Promise<Campus | null> {
    const allowedFields = ['name', 'code', 'country', 'latitude', 'longitude', 'is_active'];
    const fields: string[] = [];
    const values: any[] = [];
    let paramIndex = 1;

    for (const field of allowedFields) {
      if (updates[field as keyof Campus] !== undefined) {
        fields.push(`${field} = $${paramIndex}`);
        values.push(updates[field as keyof Campus]);
        paramIndex++;
      }
    }

    if (fields.length === 0) return null;

    fields.push(`updated_at = CURRENT_TIMESTAMP`);
    values.push(id);

    const query = `
      UPDATE hotspot_campuses
      SET ${fields.join(', ')}
      WHERE id = $${paramIndex}
      RETURNING *
    `;

    const result = await pool.query(query, values);
    return result.rows[0] || null;
  }
}

export class BuildingModel {
  static async create(building: Omit<Building, 'id' | 'created_at' | 'updated_at'>): Promise<Building> {
    const query = `
      INSERT INTO hotspot_buildings (campus_id, name, code, polygon_geometry, address, is_active)
      VALUES ($1, $2, $3, ST_GeomFromText($4, 4326), $5, $6)
      RETURNING *
    `;
    const values = [
      building.campus_id,
      building.name,
      building.code,
      building.polygon_geometry ? `POLYGON((${building.polygon_geometry}))` : null,
      building.address,
      building.is_active
    ];
    const result = await pool.query(query, values);
    return result.rows[0];
  }

  static async findById(id: number): Promise<Building | null> {
    const result = await pool.query('SELECT * FROM hotspot_buildings WHERE id = $1', [id]);
    return result.rows[0] || null;
  }

  static async findByCampus(campusId: number, activeOnly: boolean = true): Promise<Building[]> {
    const query = activeOnly
      ? 'SELECT * FROM hotspot_buildings WHERE campus_id = $1 AND is_active = true ORDER BY name'
      : 'SELECT * FROM hotspot_buildings WHERE campus_id = $1 ORDER BY name';
    const result = await pool.query(query, [campusId]);
    return result.rows;
  }

  static async findByCode(campusId: number, code: string): Promise<Building | null> {
    const result = await pool.query(
      'SELECT * FROM hotspot_buildings WHERE campus_id = $1 AND code = $2',
      [campusId, code]
    );
    return result.rows[0] || null;
  }
}

export class FloorModel {
  static async create(floor: Omit<Floor, 'id' | 'created_at' | 'updated_at'>): Promise<Floor> {
    const query = `
      INSERT INTO hotspot_floors (building_id, floor_number, name, is_active)
      VALUES ($1, $2, $3, $4)
      RETURNING *
    `;
    const result = await pool.query(query, [
      floor.building_id,
      floor.floor_number,
      floor.name,
      floor.is_active
    ]);
    return result.rows[0];
  }

  static async findByBuilding(buildingId: number, activeOnly: boolean = true): Promise<Floor[]> {
    const query = activeOnly
      ? 'SELECT * FROM hotspot_floors WHERE building_id = $1 AND is_active = true ORDER BY floor_number'
      : 'SELECT * FROM hotspot_floors WHERE building_id = $1 ORDER BY floor_number';
    const result = await pool.query(query, [buildingId]);
    return result.rows;
  }
}

export class RoomModel {
  static async create(room: Omit<Room, 'id' | 'created_at' | 'updated_at'>): Promise<Room> {
    const query = `
      INSERT INTO hotspot_rooms (floor_id, room_code, room_name, geometry, capacity, room_type, is_active)
      VALUES ($1, $2, $3, ST_GeomFromText($4, 4326), $5, $6, $7)
      RETURNING *
    `;
    const result = await pool.query(query, [
      room.floor_id,
      room.room_code,
      room.room_name,
      room.geometry ? `POLYGON((${room.geometry}))` : null,
      room.capacity,
      room.room_type,
      room.is_active
    ]);
    return result.rows[0];
  }

  static async findByFloor(floorId: number, activeOnly: boolean = true): Promise<Room[]> {
    const query = activeOnly
      ? 'SELECT * FROM hotspot_rooms WHERE floor_id = $1 AND is_active = true ORDER BY room_code'
      : 'SELECT * FROM hotspot_rooms WHERE floor_id = $1 ORDER BY room_code';
    const result = await pool.query(query, [floorId]);
    return result.rows;
  }

  static async findByCode(floorId: number, code: string): Promise<Room | null> {
    const result = await pool.query(
      'SELECT * FROM hotspot_rooms WHERE floor_id = $1 AND room_code = $2',
      [floorId, code]
    );
    return result.rows[0] || null;
  }
}

export class DeviceProfileModel {
  /**
   * Missing fields are stored as '' rather than NULL so the UNIQUE key on
   * (platform, manufacturer, model, os_version, app_version) matches and one
   * device does not create a new row on every upload.
   */
  static async findOrCreate(profile: Omit<DeviceProfile, 'id' | 'created_at'>): Promise<DeviceProfile> {
    const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
    const result = await pool.query(
      `INSERT INTO hotspot_device_profiles (platform, manufacturer, model, os_version, app_version, capabilities)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (platform, manufacturer, model, os_version, app_version)
       DO UPDATE SET capabilities = EXCLUDED.capabilities
       RETURNING *`,
      [
        clean(profile.platform, 20) || 'unknown',
        clean(profile.manufacturer, 100),
        clean(profile.model, 100),
        clean(profile.os_version, 20),
        clean(profile.app_version, 20),
        JSON.stringify(profile.capabilities || {}),
      ]
    );
    return result.rows[0];
  }
}

export class MeasurementModel {
  /**
   * Stores one reading and its optional speed test in a single transaction.
   * Re-sending the same idempotency key is not an error: the existing row id
   * is returned with duplicate = true.
   */
  static async insertWithSpeedTest(
    m: NewMeasurement,
    speedTest: NewSpeedTest | null
  ): Promise<{ id: number; duplicate: boolean; speedTestSaved: boolean }> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const inserted = await client.query(
        `INSERT INTO hotspot_measurements (
           user_id, carrier_id, device_profile_id, latitude, longitude, accuracy,
           measurement_timestamp, signal_strength, signal_quality, signal_level,
           radio_technology, network_type, connection_type, carrier_source, mcc_mnc,
           platform, idempotency_key, upload_status, data_version
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, 'uploaded', 1)
         ON CONFLICT (user_id, idempotency_key) DO NOTHING
         RETURNING id`,
        [
          m.userId,
          m.carrierId,
          m.deviceProfileId,
          m.latitude,
          m.longitude,
          m.accuracyM,
          m.measuredAt,
          m.signalDbm,
          m.signalQuality,
          m.signalLevel,
          m.radioTechnology,
          m.networkType,
          m.connectionType,
          m.carrierSource,
          m.mccMnc,
          m.platform,
          m.idempotencyKey,
        ]
      );

      if (inserted.rows.length === 0) {
        const existing = await client.query(
          'SELECT id FROM hotspot_measurements WHERE user_id = $1 AND idempotency_key = $2',
          [m.userId, m.idempotencyKey]
        );
        await client.query('COMMIT');
        return { id: Number(existing.rows[0]?.id), duplicate: true, speedTestSaved: false };
      }

      const id = Number(inserted.rows[0].id);
      let speedTestSaved = false;

      if (speedTest) {
        const st = await client.query(
          `INSERT INTO hotspot_speed_tests (
             measurement_id, download_speed, upload_speed, latency, jitter, packet_loss,
             server_identifier, tested_at, bytes_downloaded, bytes_uploaded
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (measurement_id) DO NOTHING
           RETURNING id`,
          [
            id,
            speedTest.downloadMbps,
            speedTest.uploadMbps,
            speedTest.latencyMs,
            speedTest.jitterMs,
            speedTest.packetLossPct,
            speedTest.server,
            speedTest.testedAt,
            speedTest.bytesDownloaded,
            speedTest.bytesUploaded,
          ]
        );
        speedTestSaved = st.rows.length > 0;
      }

      await client.query('COMMIT');
      return { id, duplicate: false, speedTestSaved };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /** Readings and speed tests this user uploaded in the last hour. */
  static async countRecentForUser(userId: string): Promise<{ measurements: number; speedTests: number }> {
    const result = await pool.query(
      `SELECT count(*)::int AS measurements, count(st.id)::int AS speed_tests
         FROM hotspot_measurements m
         LEFT JOIN hotspot_speed_tests st ON st.measurement_id = m.id
        WHERE m.user_id = $1
          AND m.data_version >= 1
          AND m.created_at >= NOW() - INTERVAL '1 hour'`,
      [userId]
    );
    return {
      measurements: Number(result.rows[0]?.measurements ?? 0),
      speedTests: Number(result.rows[0]?.speed_tests ?? 0),
    };
  }

  /** The user's own recent readings (history screen). */
  static async findByUser(
    userId: string,
    options: { limit?: number; offset?: number; carrierId?: number } = {}
  ): Promise<any[]> {
    const limit = Math.min(Math.max(1, options.limit ?? 50), 200);
    const offset = Math.max(0, options.offset ?? 0);
    const params: unknown[] = [userId];
    let carrierFilter = '';
    if (options.carrierId) {
      params.push(options.carrierId);
      carrierFilter = `AND m.carrier_id = $${params.length}`;
    }
    params.push(limit, offset);

    const result = await pool.query(
      `SELECT m.id, m.carrier_id, c.name AS carrier_name, m.latitude, m.longitude, m.accuracy,
              m.measurement_timestamp, m.signal_strength, m.signal_quality, m.signal_level,
              m.radio_technology, m.network_type, m.connection_type, m.carrier_source,
              st.download_speed, st.upload_speed, st.latency
         FROM hotspot_measurements m
         JOIN hotspot_carriers c ON c.id = m.carrier_id
         LEFT JOIN hotspot_speed_tests st ON st.measurement_id = m.id
        WHERE m.user_id = $1
          AND m.data_version >= 1
          ${carrierFilter}
        ORDER BY m.measurement_timestamp DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    return result.rows;
  }
}

export class ConfigurationModel {
  static async get(key: string): Promise<Configuration | null> {
    const result = await pool.query(
      'SELECT * FROM hotspot_configuration WHERE config_key = $1',
      [key]
    );
    return result.rows[0] || null;
  }

  static async getValue<T>(key: string): Promise<T | null> {
    const config = await this.get(key);
    return config ? config.config_value.value : null;
  }

  static async set(key: string, value: any, description?: string, isPublic: boolean = true, updatedBy?: string): Promise<Configuration> {
    const query = `
      INSERT INTO hotspot_configuration (config_key, config_value, description, is_public, updated_by)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (config_key)
      DO UPDATE SET
        config_value = EXCLUDED.config_value,
        description = EXCLUDED.description,
        is_public = EXCLUDED.is_public,
        updated_by = EXCLUDED.updated_by,
        updated_at = CURRENT_TIMESTAMP
      RETURNING *
    `;
    const result = await pool.query(query, [
      key,
      JSON.stringify({ value }),
      description,
      isPublic,
      updatedBy
    ]);
    return result.rows[0];
  }

  static async getAll(publicOnly: boolean = true): Promise<Configuration[]> {
    const query = publicOnly
      ? 'SELECT * FROM hotspot_configuration WHERE is_public = true ORDER BY config_key'
      : 'SELECT * FROM hotspot_configuration ORDER BY config_key';
    const result = await pool.query(query);
    return result.rows;
  }
}

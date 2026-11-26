import pg from 'pg';

const { Pool } = pg;

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/cnhcar',
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

export async function initDb() {
  const client = await pool.connect();

  const safeCreate = async (sql) => {
    try {
      await client.query(sql);
    } catch (error) {
      if (error.code !== '23505') {
        throw error;
      }
    }
  };

  try {
    await safeCreate(`
      CREATE TABLE IF NOT EXISTS roles (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        code TEXT,
        description TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await client.query('ALTER TABLE roles ADD COLUMN IF NOT EXISTS code TEXT');
    await client.query(`
      UPDATE roles
      SET code = CASE name
        WHEN '申請人' THEN 'applicant'
        WHEN '單位承辦' THEN 'unit_clerk'
        WHEN '調度人員' THEN 'dispatcher'
        WHEN '駕駛' THEN 'driver'
        WHEN '系統管理者' THEN 'admin'
        ELSE 'custom_' || id::TEXT
      END
      WHERE code IS NULL
    `);
    await client.query('ALTER TABLE roles ALTER COLUMN code SET NOT NULL');
    await client.query('CREATE UNIQUE INDEX IF NOT EXISTS roles_code_unique_idx ON roles(code)');

    await safeCreate(`
      CREATE TABLE IF NOT EXISTS units (
        id SERIAL PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        unit_type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        parent_unit_id INTEGER REFERENCES units(id),
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await safeCreate(`
      CREATE TABLE IF NOT EXISTS persons (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        unit_id INTEGER REFERENCES units(id),
        phone TEXT,
        email TEXT,
        is_driver BOOLEAN DEFAULT FALSE,
        self_driving_eligible BOOLEAN DEFAULT FALSE,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await safeCreate(`
      CREATE TABLE IF NOT EXISTS vehicles (
        id SERIAL PRIMARY KEY,
        plate_no TEXT NOT NULL UNIQUE,
        vehicle_no TEXT,
        vehicle_type TEXT NOT NULL,
        seats INTEGER NOT NULL,
        owner_unit_id INTEGER REFERENCES units(id),
        status TEXT NOT NULL DEFAULT 'available',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await safeCreate(`
      CREATE TABLE IF NOT EXISTS accounts (
        id SERIAL PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role_id INTEGER REFERENCES roles(id),
        person_id INTEGER REFERENCES persons(id),
        status TEXT NOT NULL DEFAULT 'active',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await safeCreate(`
      CREATE TABLE IF NOT EXISTS travel_requests (
        id SERIAL PRIMARY KEY,
        request_no TEXT NOT NULL UNIQUE,
        created_by_person_id INTEGER REFERENCES persons(id),
        actual_driver_person_id INTEGER REFERENCES persons(id),
        unit_id INTEGER REFERENCES units(id),
        booking_type TEXT NOT NULL,
        purpose TEXT NOT NULL,
        start_time TIMESTAMP NOT NULL,
        end_time TIMESTAMP NOT NULL,
        departure_location TEXT NOT NULL,
        destination TEXT NOT NULL,
        passenger_count INTEGER NOT NULL,
        contact_phone TEXT NOT NULL,
        notes TEXT,
        paper_status TEXT NOT NULL DEFAULT 'not_submitted',
        status TEXT NOT NULL DEFAULT 'submitted',
        correction_reason TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await safeCreate(`
      CREATE TABLE IF NOT EXISTS dispatches (
        id SERIAL PRIMARY KEY,
        request_id INTEGER NOT NULL REFERENCES travel_requests(id) ON DELETE CASCADE,
        vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
        driver_person_id INTEGER NOT NULL REFERENCES persons(id),
        dispatch_status TEXT NOT NULL DEFAULT 'assigned',
        scheduled_start_time TIMESTAMP NOT NULL,
        scheduled_end_time TIMESTAMP NOT NULL,
        notes TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await client.query(`
      ALTER TABLE dispatches
      ADD COLUMN IF NOT EXISTS trip_status TEXT NOT NULL DEFAULT 'assigned';
    `);

    await client.query(`
      ALTER TABLE dispatches
      ADD COLUMN IF NOT EXISTS started_at TIMESTAMP;
    `);

    await client.query(`
      ALTER TABLE dispatches
      ADD COLUMN IF NOT EXISTS completed_at TIMESTAMP;
    `);

    await client.query(`
      ALTER TABLE dispatches
      ADD COLUMN IF NOT EXISTS start_mileage INTEGER;
    `);

    await client.query(`
      ALTER TABLE dispatches
      ADD COLUMN IF NOT EXISTS end_mileage INTEGER;
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS notifications (
        id SERIAL PRIMARY KEY,
        dispatch_id INTEGER REFERENCES dispatches(id) ON DELETE CASCADE,
        request_id INTEGER REFERENCES travel_requests(id) ON DELETE CASCADE,
        type TEXT NOT NULL DEFAULT 'trip',
        message TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'unread',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS maintenance_records (
        id SERIAL PRIMARY KEY,
        vehicle_id INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
        maintenance_type TEXT NOT NULL,
        scheduled_date DATE,
        completed_date DATE,
        description TEXT,
        cost NUMERIC(10,2) DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS mileage_records (
        id SERIAL PRIMARY KEY,
        vehicle_id INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
        record_date DATE NOT NULL,
        mileage INTEGER NOT NULL,
        remark TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS incident_reports (
        id SERIAL PRIMARY KEY,
        vehicle_id INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
        incident_type TEXT NOT NULL,
        occurred_at TIMESTAMP NOT NULL,
        description TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'low',
        status TEXT NOT NULL DEFAULT 'reported',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS audit_logs (
        id SERIAL PRIMARY KEY,
        entity_type TEXT NOT NULL,
        entity_id INTEGER NOT NULL,
        action TEXT NOT NULL,
        actor TEXT NOT NULL,
        details TEXT NOT NULL,
        notes TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    const roleSeed = [
      ['申請人', 'applicant', '一般用車申請者'],
      ['單位承辦', 'unit_clerk', '單位內協調人員'],
      ['調度人員', 'dispatcher', '車輛與派車管理人員'],
      ['駕駛', 'driver', '受派駕駛'],
      ['系統管理者', 'admin', '平台維運管理者'],
    ];

    for (const [name, code, description] of roleSeed) {
      await client.query(
        `INSERT INTO roles (name, code, description)
         VALUES ($1, $2, $3)
         ON CONFLICT (name) DO UPDATE SET code = EXCLUDED.code, description = EXCLUDED.description`,
        [name, code, description],
      );
    }
  } finally {
    client.release();
  }
}

export async function query(text, params) {
  return pool.query(text, params);
}

export async function closePool() {
  await pool.end();
}

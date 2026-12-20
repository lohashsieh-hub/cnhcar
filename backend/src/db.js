import pg from 'pg';

const { Pool } = pg;

// Interpret SQL timestamps without a time zone as Taiwan wall-clock times.
process.env.TZ = 'Asia/Taipei';

const connectionString = process.env.NODE_ENV === 'test'
  ? (process.env.TEST_DATABASE_URL || 'postgresql://postgres:postgres@localhost:5433/cnhcar_test')
  : (process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/cnhcar');

if (process.env.NODE_ENV === 'test' && new URL(connectionString).pathname !== '/cnhcar_test') {
  throw new Error('Backend tests must use the isolated cnhcar_test database.');
}

export const pool = new Pool({
  connectionString,
  options: '-c timezone=Asia/Taipei',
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
        WHEN '系統管理員' THEN 'admin'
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
        driver_source TEXT,
        self_driving_eligible BOOLEAN DEFAULT FALSE,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);
    await client.query("ALTER TABLE persons ADD COLUMN IF NOT EXISTS driver_source TEXT");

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
      CREATE TABLE IF NOT EXISTS medical_institutions (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'active',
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
      CREATE TABLE IF NOT EXISTS account_roles (
        account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        role_id INTEGER NOT NULL REFERENCES roles(id),
        created_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (account_id, role_id)
      );
    `);
    await client.query(`
      INSERT INTO account_roles (account_id, role_id)
      SELECT id, role_id FROM accounts WHERE role_id IS NOT NULL
      ON CONFLICT DO NOTHING
    `);
    await client.query('ALTER TABLE accounts ALTER COLUMN role_id DROP NOT NULL');

    await client.query('ALTER TABLE units ALTER COLUMN code DROP NOT NULL');
    await client.query('ALTER TABLE units ALTER COLUMN unit_type DROP NOT NULL');
    await client.query('ALTER TABLE persons ALTER COLUMN unit_id DROP NOT NULL');
    await safeCreate(`
      CREATE TABLE IF NOT EXISTS travel_requests (
        id SERIAL PRIMARY KEY,
        request_no TEXT NOT NULL UNIQUE,
        created_by_person_id INTEGER REFERENCES persons(id),
        requester_name TEXT,
        actual_driver_person_id INTEGER REFERENCES persons(id),
        unit_id INTEGER REFERENCES units(id),
        booking_type TEXT NOT NULL,
        purpose TEXT NOT NULL,
        start_time TIMESTAMP NOT NULL,
        end_time TIMESTAMP NOT NULL,
        departure_location TEXT NOT NULL,
        destination TEXT NOT NULL,
        notes TEXT,
        paper_status TEXT NOT NULL DEFAULT 'not_submitted',
        status TEXT NOT NULL DEFAULT 'submitted',
        correction_reason TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);
    await client.query('ALTER TABLE travel_requests ADD COLUMN IF NOT EXISTS requester_name TEXT');
    await client.query('ALTER TABLE travel_requests ADD COLUMN IF NOT EXISTS case_no TEXT');
    await client.query('ALTER TABLE travel_requests ADD COLUMN IF NOT EXISTS request_category TEXT');
    await client.query('ALTER TABLE travel_requests ADD COLUMN IF NOT EXISTS has_infectious_disease BOOLEAN NOT NULL DEFAULT FALSE');
    await client.query('ALTER TABLE travel_requests ADD COLUMN IF NOT EXISTS self_drive_driver_name TEXT');
    await client.query('ALTER TABLE travel_requests ADD COLUMN IF NOT EXISTS requested_vehicle_type TEXT');
    await client.query('ALTER TABLE travel_requests ADD COLUMN IF NOT EXISTS resident_name TEXT');
    await client.query('ALTER TABLE travel_requests ADD COLUMN IF NOT EXISTS medical_institution_id INTEGER REFERENCES medical_institutions(id)');
    await client.query('ALTER TABLE travel_requests ADD COLUMN IF NOT EXISTS medical_institution_name TEXT');
    await client.query('ALTER TABLE travel_requests ADD COLUMN IF NOT EXISTS payment_type TEXT');
    await client.query('ALTER TABLE travel_requests ADD COLUMN IF NOT EXISTS business_reason TEXT');
    await client.query('ALTER TABLE travel_requests ADD COLUMN IF NOT EXISTS daily_itinerary_date DATE');
    await client.query('ALTER TABLE travel_requests ADD COLUMN IF NOT EXISTS daily_itinerary_type TEXT');
    await client.query('ALTER TABLE travel_requests ADD COLUMN IF NOT EXISTS daily_itinerary_no INTEGER NOT NULL DEFAULT 1');
    await client.query('ALTER TABLE travel_requests ALTER COLUMN departure_location DROP NOT NULL');
    await client.query('ALTER TABLE travel_requests DROP COLUMN IF EXISTS contact_phone');
    await client.query(`DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM pg_indexes
          WHERE schemaname=current_schema()
            AND indexname='travel_requests_daily_itinerary_unique_idx'
            AND position('daily_itinerary_no' IN indexdef)=0
        ) THEN
          DROP INDEX travel_requests_daily_itinerary_unique_idx;
        END IF;
      END $$`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS travel_requests_daily_itinerary_unique_idx
      ON travel_requests(daily_itinerary_date,daily_itinerary_type,daily_itinerary_no)
      WHERE daily_itinerary_type IS NOT NULL`);
    await client.query(`DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname='travel_requests_daily_itinerary_no_check'
        ) THEN
          ALTER TABLE travel_requests ADD CONSTRAINT travel_requests_daily_itinerary_no_check
            CHECK (daily_itinerary_no IN (1,2));
        END IF;
      END $$`);
    await client.query(`DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname='travel_requests_daily_itinerary_type_check'
        ) THEN
          ALTER TABLE travel_requests ADD CONSTRAINT travel_requests_daily_itinerary_type_check
            CHECK (daily_itinerary_type IS NULL OR daily_itinerary_type IN ('pickup','dropoff'));
        END IF;
      END $$`);
    await client.query(`UPDATE travel_requests SET request_category = purpose WHERE request_category IS NULL`);
    await client.query(`
      UPDATE travel_requests r SET requester_name = p.name
      FROM persons p WHERE r.created_by_person_id = p.id AND r.requester_name IS NULL
    `);

    await safeCreate(`
      CREATE TABLE IF NOT EXISTS travel_request_legs (
        id SERIAL PRIMARY KEY,
        request_id INTEGER NOT NULL REFERENCES travel_requests(id) ON DELETE CASCADE,
        leg_type TEXT NOT NULL CHECK (leg_type IN ('outbound', 'return')),
        start_time TIMESTAMP NOT NULL,
        end_time TIMESTAMP NOT NULL,
        departure_location TEXT NOT NULL,
        destination TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (request_id, leg_type)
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
    await client.query('ALTER TABLE dispatches ALTER COLUMN driver_person_id DROP NOT NULL');
    await client.query('ALTER TABLE dispatches ALTER COLUMN vehicle_id DROP NOT NULL');
    await client.query('ALTER TABLE dispatches ALTER COLUMN scheduled_start_time DROP NOT NULL');
    await client.query('ALTER TABLE dispatches ALTER COLUMN scheduled_end_time DROP NOT NULL');
    await client.query('ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS assigned_driver_name TEXT');
    await client.query('ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS transport_fee_base NUMERIC(10,2)');
    await client.query('ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS transport_fee_override NUMERIC(10,2)');

    await safeCreate(`
      CREATE TABLE IF NOT EXISTS dispatch_legs (
        id SERIAL PRIMARY KEY,
        dispatch_id INTEGER NOT NULL REFERENCES dispatches(id) ON DELETE CASCADE,
        leg_type TEXT NOT NULL CHECK (leg_type IN ('outbound', 'return')),
        scheduled_start_time TIMESTAMP NOT NULL,
        scheduled_end_time TIMESTAMP NOT NULL,
        departure_location TEXT NOT NULL,
        destination TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (dispatch_id, leg_type)
      );
    `);

    await safeCreate(`
      CREATE TABLE IF NOT EXISTS dispatch_leg_requests (
        dispatch_leg_id INTEGER NOT NULL REFERENCES dispatch_legs(id) ON DELETE CASCADE,
        travel_request_leg_id INTEGER NOT NULL UNIQUE REFERENCES travel_request_legs(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (dispatch_leg_id, travel_request_leg_id)
      );
    `);

    // Remove retired booking attributes and their stored historical values.
    await client.query('ALTER TABLE travel_request_legs DROP COLUMN IF EXISTS passenger_count');
    await client.query('ALTER TABLE travel_requests DROP COLUMN IF EXISTS passenger_count, DROP COLUMN IF EXISTS trip_type');
    await client.query(`
      INSERT INTO travel_request_legs (request_id, leg_type, start_time, end_time, departure_location, destination)
      SELECT r.id, 'outbound', r.start_time, r.end_time, r.departure_location, r.destination
      FROM travel_requests r
      WHERE NOT EXISTS (SELECT 1 FROM travel_request_legs l WHERE l.request_id = r.id AND l.leg_type = 'outbound')
    `);

    await client.query(`
      INSERT INTO dispatches (request_id,dispatch_status,notes)
      SELECT r.id,'pending_assignment',''
      FROM travel_requests r
      WHERE r.status IN ('submitted','pending')
        AND NOT EXISTS (SELECT 1 FROM dispatches d WHERE d.request_id=r.id)
    `);

    await client.query(`
      INSERT INTO dispatch_legs (dispatch_id, leg_type, scheduled_start_time, scheduled_end_time, departure_location, destination)
      SELECT d.id, trl.leg_type, trl.start_time, trl.end_time, trl.departure_location, trl.destination
      FROM dispatches d JOIN travel_request_legs trl ON trl.request_id = d.request_id
      WHERE NOT EXISTS (SELECT 1 FROM dispatch_legs l WHERE l.dispatch_id = d.id AND l.leg_type = trl.leg_type)
    `);
    await client.query(`
      INSERT INTO dispatch_leg_requests (dispatch_leg_id, travel_request_leg_id)
      SELECT dl.id, trl.id
      FROM dispatch_legs dl
      JOIN dispatches d ON d.id = dl.dispatch_id
      JOIN travel_request_legs trl ON trl.request_id = d.request_id AND trl.leg_type = dl.leg_type
      ON CONFLICT DO NOTHING
    `);

    await safeCreate(`
      CREATE TABLE IF NOT EXISTS driver_leave_requests (
        id SERIAL PRIMARY KEY,
        driver_person_id INTEGER NOT NULL REFERENCES persons(id),
        start_date DATE NOT NULL,
        end_date DATE NOT NULL,
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
        created_by_account_id INTEGER REFERENCES accounts(id),
        reviewed_by_account_id INTEGER REFERENCES accounts(id),
        reviewed_at TIMESTAMP,
        review_reason TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        CHECK (end_date >= start_date)
      );
    `);
    await client.query('ALTER TABLE driver_leave_requests ADD COLUMN IF NOT EXISTS leave_type TEXT');
    await client.query('ALTER TABLE driver_leave_requests ADD COLUMN IF NOT EXISTS leave_hours NUMERIC(6,2)');
    await client.query('ALTER TABLE driver_leave_requests ADD COLUMN IF NOT EXISTS start_time TIME');
    await client.query('ALTER TABLE driver_leave_requests ADD COLUMN IF NOT EXISTS end_time TIME');
    await client.query('ALTER TABLE driver_leave_requests ADD COLUMN IF NOT EXISTS substitute_person_id INTEGER REFERENCES persons(id)');
    // Older installations may already have this table from before review
    // metadata was part of its schema. Keep the review endpoint usable there.
    await client.query('ALTER TABLE driver_leave_requests ADD COLUMN IF NOT EXISTS reviewed_by_account_id INTEGER REFERENCES accounts(id)');
    await client.query('ALTER TABLE driver_leave_requests ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMP');
    await client.query('ALTER TABLE driver_leave_requests ADD COLUMN IF NOT EXISTS review_reason TEXT');
    await client.query('ALTER TABLE driver_leave_requests ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW()');

    await safeCreate(`
      CREATE TABLE IF NOT EXISTS driver_overtime_records (
        id SERIAL PRIMARY KEY,
        driver_person_id INTEGER NOT NULL REFERENCES persons(id),
        dispatch_id INTEGER REFERENCES dispatches(id),
        work_date DATE NOT NULL,
        start_time TIMESTAMP NOT NULL,
        end_time TIMESTAMP NOT NULL,
        hours NUMERIC(6,2) NOT NULL CHECK (hours > 0),
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
        created_by_account_id INTEGER REFERENCES accounts(id),
        reviewed_by_account_id INTEGER REFERENCES accounts(id),
        reviewed_at TIMESTAMP,
        review_reason TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        CHECK (end_time > start_time)
      );
    `);
    await client.query('ALTER TABLE driver_overtime_records ADD COLUMN IF NOT EXISTS overtime_type TEXT');
    await safeCreate(`
      CREATE TABLE IF NOT EXISTS driver_leave_allowances (
        driver_person_id INTEGER NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
        leave_year INTEGER NOT NULL CHECK (leave_year BETWEEN 2000 AND 2100),
        allotted_hours NUMERIC(6,2) NOT NULL CHECK (allotted_hours >= 0),
        updated_by_account_id INTEGER REFERENCES accounts(id),
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        PRIMARY KEY (driver_person_id, leave_year)
      );
    `);

    await client.query(`ALTER TABLE travel_requests ADD COLUMN IF NOT EXISTS cancellation_reason TEXT`);
    await client.query(`ALTER TABLE travel_requests ADD COLUMN IF NOT EXISTS cancellation_requested_at TIMESTAMP`);
    await client.query(`UPDATE travel_requests SET status = 'pending_correction' WHERE status = 'needs_correction'`);

    await client.query(`
      ALTER TABLE dispatches
      ADD COLUMN IF NOT EXISTS trip_status TEXT NOT NULL DEFAULT 'assigned';
    `);
    await client.query("UPDATE dispatches SET trip_status='pending_assignment' WHERE dispatch_status='pending_assignment'");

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

    await client.query(`CREATE SEQUENCE IF NOT EXISTS execution_number_seq START WITH 1`);
    await safeCreate(`
      CREATE TABLE IF NOT EXISTS daily_document_counters (
        document_type CHAR(1) NOT NULL CHECK (document_type IN ('A','B','G','F')),
        document_date DATE NOT NULL,
        last_number INTEGER NOT NULL CHECK (last_number BETWEEN 1 AND 9999),
        PRIMARY KEY (document_type, document_date)
      );
    `);
    await client.query('ALTER TABLE daily_document_counters DROP CONSTRAINT IF EXISTS daily_document_counters_document_type_check');
    await client.query("ALTER TABLE daily_document_counters ADD CONSTRAINT daily_document_counters_document_type_check CHECK (document_type IN ('A','B','G','F'))");
    await client.query('ALTER TABLE daily_document_counters DROP CONSTRAINT IF EXISTS daily_document_counters_last_number_check');
    await client.query('ALTER TABLE daily_document_counters ADD CONSTRAINT daily_document_counters_last_number_check CHECK (last_number BETWEEN 1 AND 9999)');
    await safeCreate(`
      CREATE TABLE IF NOT EXISTS executions (
        id SERIAL PRIMARY KEY,
        execution_no TEXT NOT NULL UNIQUE,
        legacy_dispatch_id INTEGER UNIQUE REFERENCES dispatches(id) ON DELETE SET NULL,
        status TEXT NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned','in_progress','completed','cancelled')),
        started_at TIMESTAMP,
        completed_at TIMESTAMP,
        start_mileage INTEGER,
        end_mileage INTEGER,
        notes TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        CHECK (end_mileage IS NULL OR start_mileage IS NULL OR end_mileage >= start_mileage)
      );
    `);
    await client.query('ALTER TABLE driver_overtime_records ADD COLUMN IF NOT EXISTS execution_id INTEGER REFERENCES executions(id)');
    await safeCreate(`
      CREATE TABLE IF NOT EXISTS execution_legs (
        id SERIAL PRIMARY KEY,
        execution_id INTEGER NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
        leg_type TEXT NOT NULL CHECK (leg_type IN ('outbound','return')),
        slot_no SMALLINT,
        vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
        driver_person_id INTEGER REFERENCES persons(id),
        assigned_driver_name TEXT,
        scheduled_start_time TIMESTAMP NOT NULL,
        scheduled_end_time TIMESTAMP NOT NULL,
        start_mileage INTEGER,
        end_mileage INTEGER,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        CHECK (scheduled_end_time > scheduled_start_time),
        UNIQUE (execution_id, leg_type)
      );
    `);
    await client.query('ALTER TABLE execution_legs ADD COLUMN IF NOT EXISTS start_mileage INTEGER');
    await client.query('ALTER TABLE execution_legs ADD COLUMN IF NOT EXISTS end_mileage INTEGER');
    await client.query('ALTER TABLE execution_legs ADD COLUMN IF NOT EXISTS fuel_liters NUMERIC(8,2)');
    await client.query('ALTER TABLE execution_legs ADD COLUMN IF NOT EXISTS transport_fee NUMERIC(10,2)');
    await client.query('ALTER TABLE execution_legs ADD COLUMN IF NOT EXISTS overtime_hours NUMERIC(5,2)');
    await client.query('ALTER TABLE execution_legs ADD COLUMN IF NOT EXISTS overtime_time TEXT');
    await client.query('ALTER TABLE execution_legs ADD COLUMN IF NOT EXISTS co_passengers TEXT');
    await client.query('ALTER TABLE execution_legs ADD COLUMN IF NOT EXISTS actual_time TEXT');
    await client.query('ALTER TABLE execution_legs ADD COLUMN IF NOT EXISTS actual_destination TEXT');
    await client.query('ALTER TABLE execution_legs ADD COLUMN IF NOT EXISTS destination_change_reason TEXT');
    await client.query('ALTER TABLE execution_legs ADD COLUMN IF NOT EXISTS actual_assignment_confirmed BOOLEAN NOT NULL DEFAULT FALSE');
    await client.query('ALTER TABLE execution_legs ADD COLUMN IF NOT EXISTS slot_no SMALLINT');
    await client.query("UPDATE execution_legs SET slot_no=CASE WHEN leg_type='return' THEN 2 ELSE 1 END WHERE slot_no IS NULL");
    await client.query('ALTER TABLE execution_legs ALTER COLUMN slot_no SET NOT NULL');
    await client.query('CREATE UNIQUE INDEX IF NOT EXISTS execution_legs_execution_slot_unique_idx ON execution_legs(execution_id,slot_no)');
    await safeCreate(`
      CREATE TABLE IF NOT EXISTS execution_leg_dispatches (
        execution_leg_id INTEGER NOT NULL REFERENCES execution_legs(id) ON DELETE CASCADE,
        dispatch_leg_id INTEGER NOT NULL REFERENCES dispatch_legs(id) ON DELETE CASCADE,
        slot_no SMALLINT,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        PRIMARY KEY (execution_leg_id, dispatch_leg_id)
      );
    `);
    await client.query('ALTER TABLE execution_leg_dispatches ADD COLUMN IF NOT EXISTS slot_no SMALLINT');
    await client.query('ALTER TABLE execution_leg_dispatches DROP CONSTRAINT IF EXISTS execution_leg_dispatches_dispatch_leg_id_key');
    await client.query('ALTER TABLE execution_leg_dispatches ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE');
    await client.query('ALTER TABLE execution_leg_dispatches ADD COLUMN IF NOT EXISTS transport_fee NUMERIC(10,2)');
    await client.query('ALTER TABLE execution_leg_dispatches ADD COLUMN IF NOT EXISTS transport_fee_manual BOOLEAN NOT NULL DEFAULT FALSE');
    await client.query('ALTER TABLE execution_leg_dispatches ADD COLUMN IF NOT EXISTS reported_mileage INTEGER');
    await client.query("UPDATE execution_leg_dispatches eld SET slot_no=el.slot_no FROM execution_legs el WHERE el.id=eld.execution_leg_id AND eld.slot_no IS NULL");
    await client.query('ALTER TABLE execution_leg_dispatches ALTER COLUMN slot_no SET NOT NULL');
    await client.query('DROP INDEX IF EXISTS execution_leg_dispatches_active_unique_idx');
    await client.query('CREATE INDEX IF NOT EXISTS execution_leg_dispatches_active_lookup_idx ON execution_leg_dispatches(dispatch_leg_id,active,created_at)');
    await client.query('ALTER TABLE execution_legs ADD COLUMN IF NOT EXISTS mileage_dispatch_leg_id INTEGER REFERENCES dispatch_legs(id)');
    await client.query('ALTER TABLE execution_legs ADD COLUMN IF NOT EXISTS fuel_dispatch_leg_id INTEGER REFERENCES dispatch_legs(id)');
    await client.query(`
      WITH execution_legs_to_migrate AS (
        SELECT DISTINCT el.id,el.transport_fee
        FROM execution_legs el
        JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE
        WHERE eld.transport_fee IS NULL AND el.transport_fee IS NOT NULL
      ),
      dispatch_groups AS (
        SELECT eld.execution_leg_id,dl.dispatch_id,
          ARRAY_AGG(eld.dispatch_leg_id ORDER BY CASE dl.leg_type WHEN 'outbound' THEN 1 ELSE 2 END,eld.dispatch_leg_id) AS dispatch_leg_ids,
          (ARRAY_AGG(eld.dispatch_leg_id ORDER BY CASE dl.leg_type WHEN 'outbound' THEN 1 ELSE 2 END,eld.dispatch_leg_id))[1] AS primary_dispatch_leg_id,
          migrated.transport_fee
        FROM execution_leg_dispatches eld
        JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id
        JOIN execution_legs_to_migrate migrated ON migrated.id=eld.execution_leg_id
        WHERE eld.active=TRUE
        GROUP BY eld.execution_leg_id,dl.dispatch_id,migrated.transport_fee
      ),
      ranked_dispatches AS (
        SELECT dispatch_groups.*,
          ROW_NUMBER() OVER (PARTITION BY execution_leg_id ORDER BY dispatch_id) AS position,
          COUNT(*) OVER (PARTITION BY execution_leg_id) AS dispatch_count,
          ROUND(transport_fee * 100)::bigint AS total_cents
        FROM dispatch_groups
      )
      UPDATE execution_leg_dispatches eld
      SET transport_fee = CASE WHEN eld.dispatch_leg_id=ranked.primary_dispatch_leg_id THEN (
        ranked.total_cents / ranked.dispatch_count
        + CASE WHEN ranked.position <= MOD(ranked.total_cents,ranked.dispatch_count) THEN 1 ELSE 0 END
      )::numeric / 100 ELSE 0 END
      FROM ranked_dispatches ranked
      WHERE eld.execution_leg_id=ranked.execution_leg_id
        AND eld.dispatch_leg_id=ANY(ranked.dispatch_leg_ids)
        AND eld.active=TRUE
    `);
    await client.query(`
      UPDATE execution_legs el
      SET mileage_dispatch_leg_id = (
        SELECT eld.dispatch_leg_id FROM execution_leg_dispatches eld
        WHERE eld.execution_leg_id=el.id AND eld.active=TRUE
        ORDER BY eld.dispatch_leg_id LIMIT 1
      )
      WHERE el.mileage_dispatch_leg_id IS NULL AND el.start_mileage IS NOT NULL AND el.end_mileage IS NOT NULL
    `);
    await client.query(`
      UPDATE execution_legs el
      SET fuel_dispatch_leg_id = (
        SELECT eld.dispatch_leg_id FROM execution_leg_dispatches eld
        WHERE eld.execution_leg_id=el.id AND eld.active=TRUE
        ORDER BY eld.dispatch_leg_id LIMIT 1
      )
      WHERE el.fuel_dispatch_leg_id IS NULL AND el.fuel_liters IS NOT NULL
    `);
    await safeCreate(`
      CREATE TABLE IF NOT EXISTS execution_leg_shares (
        execution_leg_id INTEGER NOT NULL REFERENCES execution_legs(id) ON DELETE CASCADE,
        shared_execution_leg_id INTEGER NOT NULL REFERENCES execution_legs(id) ON DELETE CASCADE,
        relation_type TEXT NOT NULL DEFAULT 'shared',
        mileage_representative_leg_id INTEGER REFERENCES execution_legs(id),
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        PRIMARY KEY (execution_leg_id, shared_execution_leg_id),
        CHECK (execution_leg_id < shared_execution_leg_id)
      );
    `);
    await client.query("ALTER TABLE execution_leg_shares ADD COLUMN IF NOT EXISTS relation_type TEXT NOT NULL DEFAULT 'shared'");
    await client.query("UPDATE execution_leg_shares SET relation_type='shared' WHERE relation_type IS NULL OR relation_type=''");
    await client.query("ALTER TABLE execution_leg_shares DROP CONSTRAINT IF EXISTS execution_leg_shares_relation_type_check");
    await client.query("ALTER TABLE execution_leg_shares ADD CONSTRAINT execution_leg_shares_relation_type_check CHECK (relation_type IN ('shared','pickup'))");
    await client.query('ALTER TABLE execution_leg_shares ADD COLUMN IF NOT EXISTS mileage_representative_leg_id INTEGER REFERENCES execution_legs(id)');
    await client.query('CREATE INDEX IF NOT EXISTS execution_leg_shares_shared_idx ON execution_leg_shares(shared_execution_leg_id)');
    await client.query(`
      UPDATE driver_overtime_records o
      SET execution_id = linked.execution_id
      FROM (
        SELECT dl.dispatch_id, MIN(e.id) AS execution_id
        FROM execution_legs el
        JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE
        JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id
        JOIN executions e ON e.id=el.execution_id AND e.status='completed'
        GROUP BY dl.dispatch_id
        HAVING COUNT(DISTINCT e.id)=1
      ) linked
      WHERE o.execution_id IS NULL AND o.dispatch_id=linked.dispatch_id AND linked.execution_id IS NOT NULL
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS execution_legs_vehicle_time_idx ON execution_legs(vehicle_id, scheduled_start_time, scheduled_end_time)`);
    await client.query(`CREATE INDEX IF NOT EXISTS execution_legs_driver_time_idx ON execution_legs(driver_person_id, scheduled_start_time, scheduled_end_time)`);

    await safeCreate(`
      CREATE TABLE IF NOT EXISTS official_workday_calendar (
        work_date DATE PRIMARY KEY,
        is_workday BOOLEAN NOT NULL,
        official_is_workday BOOLEAN NOT NULL,
        official_note TEXT NOT NULL DEFAULT '',
        manual_override BOOLEAN NOT NULL DEFAULT FALSE,
        override_note TEXT NOT NULL DEFAULT '',
        official_updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
    `);
    await safeCreate(`
      CREATE TABLE IF NOT EXISTS daily_itineraries (
        id SERIAL PRIMARY KEY,
        itinerary_date DATE NOT NULL,
        trip_type TEXT NOT NULL CHECK (trip_type IN ('pickup', 'dropoff')),
        location TEXT NOT NULL DEFAULT '市區',
        scheduled_start_time TIME NOT NULL,
        scheduled_end_time TIME NOT NULL,
        vehicle_id INTEGER REFERENCES vehicles(id) ON DELETE SET NULL,
        driver_person_id INTEGER REFERENCES persons(id) ON DELETE SET NULL,
        actual_start_time TIME,
        actual_end_time TIME,
        start_mileage INTEGER,
        end_mileage INTEGER,
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        UNIQUE (itinerary_date, trip_type),
        CHECK (scheduled_end_time > scheduled_start_time),
        CHECK (actual_end_time IS NULL OR actual_start_time IS NULL OR actual_end_time >= actual_start_time),
        CHECK (end_mileage IS NULL OR start_mileage IS NULL OR end_mileage >= start_mileage)
      );
    `);
    await client.query('CREATE INDEX IF NOT EXISTS daily_itineraries_date_idx ON daily_itineraries(itinerary_date,trip_type)');
    await safeCreate(`
      CREATE TABLE IF NOT EXISTS daily_itinerary_templates (
        trip_type TEXT NOT NULL CHECK (trip_type IN ('pickup','dropoff')),
        slot_no INTEGER NOT NULL CHECK (slot_no IN (1,2)),
        scheduled_start_time TIME NOT NULL,
        scheduled_end_time TIME NOT NULL,
        vehicle_id INTEGER REFERENCES vehicles(id) ON DELETE SET NULL,
        driver_person_id INTEGER REFERENCES persons(id) ON DELETE SET NULL,
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        PRIMARY KEY (trip_type,slot_no),
        CHECK (scheduled_end_time > scheduled_start_time)
      );
    `);
    await client.query('ALTER TABLE daily_itinerary_templates ADD COLUMN IF NOT EXISTS slot_no INTEGER NOT NULL DEFAULT 1');
    await client.query(`DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conrelid='daily_itinerary_templates'::regclass
            AND conname='daily_itinerary_templates_slot_no_check'
        ) THEN
          ALTER TABLE daily_itinerary_templates ADD CONSTRAINT daily_itinerary_templates_slot_no_check
            CHECK (slot_no IN (1,2));
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conrelid='daily_itinerary_templates'::regclass
            AND conname='daily_itinerary_templates_pkey'
            AND array_length(conkey,1)=2
        ) THEN
          ALTER TABLE daily_itinerary_templates DROP CONSTRAINT IF EXISTS daily_itinerary_templates_pkey;
          ALTER TABLE daily_itinerary_templates ADD CONSTRAINT daily_itinerary_templates_pkey
            PRIMARY KEY (trip_type,slot_no);
        END IF;
      END $$`);
    await client.query(`
      INSERT INTO daily_itinerary_templates (trip_type,slot_no,scheduled_start_time,scheduled_end_time)
      VALUES ('pickup',1,'08:00','09:00'),('pickup',2,'08:00','09:00'),
             ('dropoff',1,'15:30','17:00'),('dropoff',2,'15:30','17:00')
      ON CONFLICT (trip_type,slot_no) DO NOTHING
    `);

    // Migrate historical trip records once. Unstarted single-request dispatches remain
    // available to be grouped into a new execution from the dispatch screen.
    await client.query(`CREATE TABLE IF NOT EXISTS execution_schema_migrations (version INTEGER PRIMARY KEY, applied_at TIMESTAMP NOT NULL DEFAULT NOW())`);
    const executionMigration = await client.query('SELECT 1 FROM execution_schema_migrations WHERE version=1');
    if (!executionMigration.rows.length) {
      await client.query(`
        INSERT INTO executions (execution_no,legacy_dispatch_id,status,started_at,completed_at,start_mileage,end_mileage,notes,created_at,updated_at)
        SELECT to_char(d.created_at,'MMDD') || '-' || lpad(nextval('execution_number_seq')::text,3,'0'), d.id,
               CASE WHEN d.dispatch_status='cancelled' OR d.trip_status='cancelled' THEN 'cancelled'
                    WHEN d.dispatch_status='completed' OR d.trip_status='completed' THEN 'completed'
                    WHEN d.dispatch_status='in_progress' OR d.trip_status='in_progress' THEN 'in_progress' ELSE 'assigned' END,
               d.started_at,d.completed_at,d.start_mileage,d.end_mileage,
               COALESCE(d.notes,''),d.created_at,d.updated_at
        FROM dispatches d
        WHERE d.dispatch_status <> 'assigned' OR d.trip_status <> 'assigned'
           OR d.start_mileage IS NOT NULL OR d.end_mileage IS NOT NULL
           OR EXISTS (
             SELECT 1 FROM dispatch_legs dl
             JOIN dispatch_leg_requests dlr ON dlr.dispatch_leg_id=dl.id
             WHERE dl.dispatch_id=d.id
             GROUP BY dl.id HAVING COUNT(*) > 1
           )
           OR EXISTS (SELECT 1 FROM dispatch_legs dl WHERE dl.dispatch_id=d.id AND dl.leg_type='return')
        ORDER BY d.id
        ON CONFLICT (legacy_dispatch_id) DO NOTHING
      `);
      await client.query(`
        INSERT INTO execution_legs (execution_id,leg_type,slot_no,vehicle_id,driver_person_id,assigned_driver_name,scheduled_start_time,scheduled_end_time)
        SELECT e.id,dl.leg_type,CASE WHEN dl.leg_type='return' THEN 2 ELSE 1 END,d.vehicle_id,d.driver_person_id,d.assigned_driver_name,dl.scheduled_start_time,dl.scheduled_end_time
        FROM executions e
        JOIN dispatches d ON d.id=e.legacy_dispatch_id
        JOIN dispatch_legs dl ON dl.dispatch_id=d.id
        WHERE NOT EXISTS (SELECT 1 FROM execution_legs already_created WHERE already_created.execution_id=e.id AND already_created.leg_type=dl.leg_type)
          AND e.execution_no IS NOT NULL
      `);
      await client.query(`
        INSERT INTO execution_leg_dispatches (execution_leg_id,dispatch_leg_id,slot_no)
        SELECT el.id,dl.id,el.slot_no FROM execution_legs el JOIN executions e ON e.id=el.execution_id JOIN dispatches d ON d.id=e.legacy_dispatch_id
        JOIN dispatch_legs dl ON dl.dispatch_id=d.id AND dl.leg_type=el.leg_type
        WHERE NOT EXISTS (SELECT 1 FROM execution_leg_dispatches eld WHERE eld.dispatch_leg_id=dl.id)
      `);
      await client.query(`UPDATE execution_legs el SET start_mileage=e.start_mileage,end_mileage=e.end_mileage FROM executions e WHERE e.id=el.execution_id AND el.leg_type='outbound' AND (e.start_mileage IS NOT NULL OR e.end_mileage IS NOT NULL)`);
      await client.query('INSERT INTO execution_schema_migrations(version) VALUES (1) ON CONFLICT DO NOTHING');
    }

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

    // Earlier versions stored database-generated timestamps while PostgreSQL
    // was in UTC. Shift only system-generated columns once; user-entered trip
    // and request times are already Taiwan wall-clock values and stay intact.
    await client.query(`CREATE TABLE IF NOT EXISTS taipei_time_schema_migrations (version INTEGER PRIMARY KEY, applied_at TIMESTAMP NOT NULL DEFAULT NOW())`);
    const taipeiTimeMigration = await client.query('SELECT 1 FROM taipei_time_schema_migrations WHERE version=1');
    if (!taipeiTimeMigration.rows.length) {
      await client.query('BEGIN');
      try {
        const systemTimestampColumns = await client.query(`
          SELECT table_name, column_name
          FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND data_type = 'timestamp without time zone'
            AND column_name = ANY($1::text[])
            AND table_name <> 'taipei_time_schema_migrations'
        `, [['created_at', 'updated_at', 'reviewed_at', 'started_at', 'completed_at', 'cancellation_requested_at', 'occurred_at']]);
        for (const { table_name, column_name } of systemTimestampColumns.rows) {
          const table = table_name.replace(/"/g, '""');
          const column = column_name.replace(/"/g, '""');
          await client.query(`UPDATE "${table}" SET "${column}" = "${column}" + INTERVAL '8 hours' WHERE "${column}" IS NOT NULL`);
        }
        await client.query('INSERT INTO taipei_time_schema_migrations(version) VALUES (1) ON CONFLICT DO NOTHING');
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }

    const roleSeed = [
      ['申請人', 'applicant', '一般用車申請者'],
      ['單位承辦', 'unit_clerk', '單位內協調人員'],
      ['調度人員', 'dispatcher', '車輛與派車管理人員'],
      ['駕駛', 'driver', '受派駕駛'],
      ['系統管理員', 'admin', '平台最高管理者'],
      ['行政管理員', 'administrative_admin', '日常行政與派車管理人員'],
    ];

    for (const [name, code, description] of roleSeed) {
      await client.query(
        `INSERT INTO roles (name, code, description)
         VALUES ($1, $2, $3)
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, updated_at = NOW()`,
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

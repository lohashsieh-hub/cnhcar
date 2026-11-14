import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import express from 'express';
import cors from 'cors';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { initDb, query, closePool, pool } from './db.js';

export const app = express();

const allowedOrigins = new Set(
  (process.env.APP_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
);
const sessionSecret = process.env.SESSION_SECRET || (process.env.NODE_ENV === 'production' ? '' : randomBytes(32).toString('hex'));

if (!sessionSecret) {
  throw new Error('SESSION_SECRET must be configured in production.');
}

if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) {
      callback(null, true);
      return;
    }
    callback(null, false);
  },
  credentials: true,
}));
app.use(express.json());
const PgSessionStore = connectPgSimple(session);
app.use(session({
  name: 'cnhcar.sid',
  store: new PgSessionStore({ pool, tableName: 'user_sessions', createTableIfMissing: true }),
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 8 * 60 * 60 * 1000,
  },
}));

app.use('/api', (req, res, next) => {
  const origin = req.get('origin');
  if (origin && !allowedOrigins.has(origin)) {
    return res.status(403).json({ message: 'request origin is not allowed' });
  }
  next();
});

function safeUser(account) {
  return {
    id: account.id,
    username: account.username,
    email: account.email,
    roleId: account.role_id,
    role: account.role_name,
    roleCode: account.role_code,
    personId: account.person_id,
    personName: account.person_name,
    unitId: account.unit_id,
  };
}

async function findSessionUser(accountId) {
  const result = await query(
    `SELECT a.id, a.username, a.email, a.role_id, a.person_id,
            r.name AS role_name, r.code AS role_code,
            p.name AS person_name, p.unit_id, p.status AS person_status
     FROM accounts a
     JOIN roles r ON r.id = a.role_id
     LEFT JOIN persons p ON p.id = a.person_id
     WHERE a.id = $1 AND a.status = 'active'`,
    [accountId],
  );
  const account = result.rows[0];
  if (account?.person_id && account.person_status !== 'active') return null;
  return account || null;
}

async function requireAuthentication(req, res, next) {
  if (!req.session?.accountId) {
    return res.status(401).json({ message: 'authentication required' });
  }

  try {
    const account = await findSessionUser(req.session.accountId);
    if (!account) {
      req.session.destroy(() => {});
      return res.status(401).json({ message: 'authentication required' });
    }
    req.authUser = safeUser(account);
    next();
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
}

function requireRoles(...roleCodes) {
  return (req, res, next) => {
    if (roleCodes.includes(req.authUser?.roleCode)) {
      next();
      return;
    }
    res.status(403).json({ message: 'insufficient permissions' });
  };
}

function normalizeRequest(record) {
  if (!record) {
    return record;
  }

  return {
    ...record,
    requestNo: record.request_no ?? record.requestNo,
    createdByPersonId: record.created_by_person_id ?? record.createdByPersonId,
    actualDriverPersonId: record.actual_driver_person_id !== undefined ? record.actual_driver_person_id : record.actualDriverPersonId,
    unitId: record.unit_id ?? record.unitId,
    bookingType: record.booking_type ?? record.bookingType,
    startTime: record.start_time ?? record.startTime,
    endTime: record.end_time ?? record.endTime,
    departureLocation: record.departure_location ?? record.departureLocation,
    passengerCount: record.passenger_count ?? record.passengerCount,
    contactPhone: record.contact_phone ?? record.contactPhone,
    paperStatus: record.paper_status ?? record.paperStatus,
    correctionReason: record.correction_reason ?? record.correctionReason,
    createdAt: record.created_at ?? record.createdAt,
    updatedAt: record.updated_at ?? record.updatedAt,
  };
}

function normalizeDispatch(record) {
  if (!record) {
    return record;
  }

  return {
    ...record,
    requestId: record.request_id ?? record.requestId,
    vehicleId: record.vehicle_id ?? record.vehicleId,
    driverPersonId: record.driver_person_id ?? record.driverPersonId,
    dispatchStatus: record.dispatch_status ?? record.dispatchStatus,
    tripStatus: record.trip_status ?? record.tripStatus,
    scheduledStartTime: record.scheduled_start_time ?? record.scheduledStartTime,
    scheduledEndTime: record.scheduled_end_time ?? record.scheduledEndTime,
    startedAt: record.started_at ?? record.startedAt,
    completedAt: record.completed_at ?? record.completedAt,
    createdAt: record.created_at ?? record.createdAt,
    updatedAt: record.updated_at ?? record.updatedAt,
  };
}

function normalizeNotification(record) {
  if (!record) {
    return record;
  }

  return {
    ...record,
    dispatchId: record.dispatch_id ?? record.dispatchId,
    requestId: record.request_id ?? record.requestId,
    createdAt: record.created_at ?? record.createdAt,
    updatedAt: record.updated_at ?? record.updatedAt,
  };
}

function normalizeMaintenance(record) {
  if (!record) {
    return record;
  }

  return {
    ...record,
    vehicleId: record.vehicle_id ?? record.vehicleId,
    maintenanceType: record.maintenance_type ?? record.maintenanceType,
    scheduledDate: record.scheduled_date ?? record.scheduledDate,
    completedDate: record.completed_date ?? record.completedDate,
    createdAt: record.created_at ?? record.createdAt,
    updatedAt: record.updated_at ?? record.updatedAt,
  };
}

function normalizeMileage(record) {
  if (!record) {
    return record;
  }

  return {
    ...record,
    vehicleId: record.vehicle_id ?? record.vehicleId,
    recordDate: record.record_date ?? record.recordDate,
    createdAt: record.created_at ?? record.createdAt,
    updatedAt: record.updated_at ?? record.updatedAt,
  };
}

function normalizeIncident(record) {
  if (!record) {
    return record;
  }

  return {
    ...record,
    vehicleId: record.vehicle_id ?? record.vehicleId,
    incidentType: record.incident_type ?? record.incidentType,
    occurredAt: record.occurred_at ?? record.occurredAt,
    createdAt: record.created_at ?? record.createdAt,
    updatedAt: record.updated_at ?? record.updatedAt,
  };
}

function normalizeAuditLog(record) {
  if (!record) {
    return record;
  }

  return {
    ...record,
    entityType: record.entity_type ?? record.entityType,
    entityId: record.entity_id ?? record.entityId,
    createdAt: record.created_at ?? record.createdAt,
    updatedAt: record.updated_at ?? record.updatedAt,
  };
}

function generateRequestNo() {
  const now = new Date();
  const date = now.toISOString().slice(0, 10).replace(/-/g, '');
  const suffix = String(Date.now()).slice(-6);
  return `TR-${date}-${suffix}`;
}

app.get('/api/health', async (_req, res) => {
  try {
    await query('SELECT 1');
    res.json({ status: 'ok', database: 'connected' });
  } catch (error) {
    res.status(500).json({ status: 'error', message: error.message });
  }
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'login temporarily unavailable; try again later' },
});

app.post('/api/auth/login', loginLimiter, async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ message: 'username and password are required' });
  }

  try {
    const result = await query(
      `SELECT a.id, a.username, a.email, a.password_hash, a.role_id, a.person_id,
              a.status AS account_status, r.name AS role_name, r.code AS role_code,
              p.name AS person_name, p.unit_id, p.status AS person_status
       FROM accounts a
       JOIN roles r ON r.id = a.role_id
       LEFT JOIN persons p ON p.id = a.person_id
       WHERE a.username = $1`,
      [String(username).trim()],
    );
    const account = result.rows[0];
    const validPassword = account && await bcrypt.compare(String(password), account.password_hash);
    if (!validPassword || account.account_status !== 'active' || (account.person_id && account.person_status !== 'active')) {
      return res.status(401).json({ message: '帳號或密碼錯誤，或帳號目前無法使用。' });
    }

    await new Promise((resolve, reject) => {
      req.session.regenerate((error) => error ? reject(error) : resolve());
    });
    req.session.accountId = account.id;
    await new Promise((resolve, reject) => {
      req.session.save((error) => error ? reject(error) : resolve());
    });

    res.json({ user: safeUser(account) });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/auth/logout', (req, res) => {
  if (!req.session) {
    res.clearCookie('cnhcar.sid');
    return res.status(204).end();
  }

  req.session.destroy((error) => {
    if (error) return res.status(500).json({ message: '登出失敗，請稍後再試。' });
    res.clearCookie('cnhcar.sid', { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' });
    res.status(204).end();
  });
});

app.get('/api/auth/me', requireAuthentication, (req, res) => {
  res.json({ user: req.authUser });
});

app.use('/api', requireAuthentication);

app.get('/api/roles', requireRoles('admin'), async (_req, res) => {
  try {
    const result = await query('SELECT * FROM roles ORDER BY id ASC');
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.get('/api/units', requireRoles('admin', 'dispatcher', 'unit_clerk', 'applicant', 'driver'), async (_req, res) => {
  try {
    const result = await query(
      `SELECT u.*, p.name AS parent_name
       FROM units u
       LEFT JOIN units p ON p.id = u.parent_unit_id
       ORDER BY u.id ASC`,
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/units', requireRoles('admin'), async (req, res) => {
  const { code, name, unitType, status = 'active', parentUnitId = null } = req.body || {};

  if (!code || !name || !unitType) {
    return res.status(400).json({ message: 'code, name, unitType are required' });
  }

  try {
    const result = await query(
      `INSERT INTO units (code, name, unit_type, status, parent_unit_id)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [code, name, unitType, status, parentUnitId],
    );

    res.status(201).json(result.rows[0]);
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ message: 'unit code already exists' });
    }
    res.status(500).json({ message: error.message });
  }
});

app.get('/api/persons', requireRoles('admin', 'dispatcher', 'unit_clerk', 'applicant', 'driver'), async (req, res) => {
  try {
    let whereClause = '';
    let params = [];
    if (req.authUser.roleCode === 'unit_clerk') {
      whereClause = 'WHERE p.unit_id = $1';
      params = [req.authUser.unitId];
    } else if (['applicant', 'driver'].includes(req.authUser.roleCode)) {
      whereClause = 'WHERE p.id = $1';
      params = [req.authUser.personId];
    } else if (!['admin', 'dispatcher'].includes(req.authUser.roleCode)) {
      whereClause = 'WHERE FALSE';
    }
    const result = await query(
      `SELECT p.*, u.name AS unit_name
       FROM persons p
       LEFT JOIN units u ON u.id = p.unit_id
       ${whereClause}
       ORDER BY p.id ASC`,
      params,
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/persons', requireRoles('admin'), async (req, res) => {
  const {
    name,
    unitId,
    phone = '',
    email = '',
    isDriver = false,
    selfDrivingEligible = false,
    status = 'active',
  } = req.body || {};

  if (!name || !unitId) {
    return res.status(400).json({ message: 'name and unitId are required' });
  }

  try {
    const result = await query(
      `INSERT INTO persons (name, unit_id, phone, email, is_driver, self_driving_eligible, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [name, unitId, phone, email, isDriver, selfDrivingEligible, status],
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.get('/api/accounts', requireRoles('admin'), async (_req, res) => {
  try {
    const result = await query(
      `SELECT a.id, a.username, a.email, a.role_id, a.person_id, a.status,
              a.created_at, a.updated_at, r.name AS role_name, r.code AS role_code,
              p.name AS person_name
       FROM accounts a
       LEFT JOIN roles r ON r.id = a.role_id
       LEFT JOIN persons p ON p.id = a.person_id
       ORDER BY a.id ASC`,
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/accounts', requireRoles('admin'), async (req, res) => {
  const { username, email, password, roleId, personId = null, status = 'active' } = req.body || {};

  if (!username || !email || !password || !roleId || password.length < 12 || password.length > 128) {
    return res.status(400).json({ message: 'username, email, roleId and a 12-128 character password are required' });
  }

  try {
    const roleResult = await query('SELECT code FROM roles WHERE id = $1', [Number(roleId)]);
    if (!roleResult.rows[0]) return res.status(400).json({ message: 'role not found' });
    if (roleResult.rows[0].code !== 'admin' && !personId) {
      return res.status(400).json({ message: 'personId is required for this role' });
    }
    if (personId) {
      const personResult = await query('SELECT status FROM persons WHERE id = $1', [Number(personId)]);
      if (!personResult.rows[0] || personResult.rows[0].status !== 'active') {
        return res.status(400).json({ message: 'an active person is required' });
      }
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const result = await query(
      `INSERT INTO accounts (username, email, password_hash, role_id, person_id, status)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, username, email, role_id, person_id, status, created_at, updated_at`,
      [username.trim(), email.trim().toLowerCase(), passwordHash, Number(roleId), personId ? Number(personId) : null, status],
    );
    const account = await findSessionUser(result.rows[0].id);
    res.status(201).json(safeUser(account));
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ message: 'username or email already exists' });
    }
    res.status(500).json({ message: error.message });
  }
});

app.get('/api/vehicles', requireRoles('admin', 'dispatcher', 'unit_clerk', 'applicant', 'driver'), async (req, res) => {
  try {
    const whereClause = ['admin', 'dispatcher'].includes(req.authUser.roleCode) ? '' : "WHERE v.status = 'available'";
    const result = await query(
      `SELECT v.*, u.name AS owner_unit_name
       FROM vehicles v
       LEFT JOIN units u ON u.id = v.owner_unit_id
       ${whereClause}
       ORDER BY v.id ASC`,
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/vehicles', requireRoles('admin'), async (req, res) => {
  const {
    plateNo,
    vehicleNo,
    vehicleType,
    seats,
    ownerUnitId,
    status = 'available',
  } = req.body || {};

  if (!plateNo || !vehicleType || !seats || !ownerUnitId) {
    return res.status(400).json({ message: 'plateNo, vehicleType, seats, ownerUnitId are required' });
  }

  try {
    const result = await query(
      `INSERT INTO vehicles (plate_no, vehicle_no, vehicle_type, seats, owner_unit_id, status)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [plateNo, vehicleNo, vehicleType, Number(seats), ownerUnitId, status],
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ message: 'plate number already exists' });
    }
    res.status(500).json({ message: error.message });
  }
});

function requestScope(req, alias = 'r', parameterOffset = 0) {
  const personParameter = `$${1 + parameterOffset}`;
  switch (req.authUser.roleCode) {
    case 'applicant':
      return { clause: `${alias}.created_by_person_id = ${personParameter}`, params: [req.authUser.personId] };
    case 'unit_clerk':
      return { clause: `${alias}.unit_id = ${personParameter}`, params: [req.authUser.unitId] };
    case 'driver':
      return {
        clause: `EXISTS (SELECT 1 FROM dispatches scope_d WHERE scope_d.request_id = ${alias}.id AND scope_d.driver_person_id = ${personParameter})`,
        params: [req.authUser.personId],
      };
    case 'admin':
    case 'dispatcher':
      return { clause: '', params: [] };
    default:
      return { clause: 'FALSE', params: [] };
  }
}

app.get('/api/requests', requireRoles('admin', 'dispatcher', 'unit_clerk', 'applicant', 'driver'), async (req, res) => {
  try {
    const scope = requestScope(req);
    const result = await query(
      `SELECT r.*, p.name AS created_by_name, d.name AS actual_driver_name, u.name AS unit_name
       FROM travel_requests r
       LEFT JOIN persons p ON p.id = r.created_by_person_id
       LEFT JOIN persons d ON d.id = r.actual_driver_person_id
       LEFT JOIN units u ON u.id = r.unit_id
       ${scope.clause ? `WHERE ${scope.clause}` : ''}
       ORDER BY r.id ASC`,
      scope.params,
    );
    res.json(result.rows.map(normalizeRequest));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.get('/api/requests/:id', requireRoles('admin', 'dispatcher', 'unit_clerk', 'applicant', 'driver'), async (req, res) => {
  try {
    const scope = requestScope(req, 'r', 1);
    const result = await query(
      `SELECT r.*, p.name AS created_by_name, d.name AS actual_driver_name, u.name AS unit_name
       FROM travel_requests r
       LEFT JOIN persons p ON p.id = r.created_by_person_id
       LEFT JOIN persons d ON d.id = r.actual_driver_person_id
       LEFT JOIN units u ON u.id = r.unit_id
      WHERE r.id = $1 ${scope.clause ? `AND ${scope.clause}` : ''}`,
          [req.params.id, ...scope.params],
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'request not found' });
    }

    res.json(normalizeRequest(result.rows[0]));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/requests', requireRoles('admin', 'dispatcher', 'unit_clerk', 'applicant'), async (req, res) => {
  let {
    createdByPersonId,
    actualDriverPersonId,
    unitId,
    bookingType,
    purpose,
    startTime,
    endTime,
    departureLocation,
    destination,
    passengerCount,
    contactPhone,
    notes,
  } = req.body || {};

  if (req.authUser.roleCode === 'applicant') {
    createdByPersonId = req.authUser.personId;
    actualDriverPersonId = null;
    unitId = req.authUser.unitId;
  } else if (req.authUser.roleCode === 'unit_clerk') {
    unitId = req.authUser.unitId;
    actualDriverPersonId = null;
    createdByPersonId = createdByPersonId || req.authUser.personId;
    const creatorResult = await query('SELECT unit_id FROM persons WHERE id = $1 AND status = \'active\'', [createdByPersonId]);
    if (!creatorResult.rows[0] || Number(creatorResult.rows[0].unit_id) !== Number(req.authUser.unitId)) {
      return res.status(403).json({ message: 'person is outside your unit' });
    }
  }
  if (bookingType === 'self_drive' && ['applicant', 'unit_clerk'].includes(req.authUser.roleCode)) {
    actualDriverPersonId = createdByPersonId;
  }

  if (!createdByPersonId || !unitId || !bookingType || !purpose || !startTime || !endTime || !departureLocation || !destination || !passengerCount || !contactPhone) {
    return res.status(400).json({ message: 'createdByPersonId, unitId, bookingType, purpose, startTime, endTime, departureLocation, destination, passengerCount, contactPhone are required' });
  }

  const driverPersonId = bookingType === 'self_drive'
    ? actualDriverPersonId || createdByPersonId
    : ['applicant', 'unit_clerk'].includes(req.authUser.roleCode)
      ? null
      : actualDriverPersonId || createdByPersonId;

  try {
    const driverCheck = await query('SELECT * FROM persons WHERE id = $1', [driverPersonId]);
    const driver = driverCheck.rows[0];

    if (bookingType === 'self_drive') {
      if (!driver || driver.self_driving_eligible !== true) {
        return res.status(400).json({ message: 'self-driving request requires a person with self-driving eligibility' });
      }
    }

    const requestNo = generateRequestNo();
    const result = await query(
      `INSERT INTO travel_requests (
        request_no,
        created_by_person_id,
        actual_driver_person_id,
        unit_id,
        booking_type,
        purpose,
        start_time,
        end_time,
        departure_location,
        destination,
        passenger_count,
        contact_phone,
        notes,
        paper_status,
        status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'not_submitted', 'submitted')
       RETURNING *`,
      [
        requestNo,
        createdByPersonId,
        driverPersonId,
        unitId,
        bookingType,
        purpose,
        startTime,
        endTime,
        departureLocation,
        destination,
        Number(passengerCount),
        contactPhone,
        notes || '',
      ],
    );

    res.status(201).json(normalizeRequest(result.rows[0]));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.patch('/api/requests/:id/status', requireRoles('admin', 'dispatcher'), async (req, res) => {
  const { status, correctionReason } = req.body || {};

  if (!status) {
    return res.status(400).json({ message: 'status is required' });
  }

  try {
    const result = await query(
      `UPDATE travel_requests
       SET status = $1,
           correction_reason = $2,
           updated_at = NOW()
       WHERE id = $3
       RETURNING *`,
      [status, correctionReason || null, req.params.id],
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'request not found' });
    }

    res.json(normalizeRequest(result.rows[0]));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

async function findDispatchConflict({ vehicleId, driverPersonId, scheduledStartTime, scheduledEndTime, excludeDispatchId = null }) {
  const result = await query(
    `SELECT *
     FROM dispatches
     WHERE dispatch_status NOT IN ('cancelled', 'rejected', 'completed')
       AND (
            (vehicle_id = $1 AND $2 < scheduled_end_time AND $3 > scheduled_start_time)
         OR (driver_person_id = $4 AND $5 < scheduled_end_time AND $6 > scheduled_start_time)
       )
       AND ($7::integer IS NULL OR id != $7)`,
    [
      vehicleId,
      scheduledStartTime,
      scheduledEndTime,
      driverPersonId,
      scheduledStartTime,
      scheduledEndTime,
      excludeDispatchId,
    ],
  );

  return result.rows[0] || null;
}

app.get('/api/dispatches', requireRoles('admin', 'dispatcher', 'unit_clerk', 'applicant', 'driver'), async (req, res) => {
  try {
    let whereClause = '';
    let params = [];
    if (req.authUser.roleCode === 'driver') {
      whereClause = 'WHERE d.driver_person_id = $1';
      params = [req.authUser.personId];
    } else if (req.authUser.roleCode === 'applicant') {
      whereClause = 'WHERE r.created_by_person_id = $1';
      params = [req.authUser.personId];
    } else if (req.authUser.roleCode === 'unit_clerk') {
      whereClause = 'WHERE r.unit_id = $1';
      params = [req.authUser.unitId];
    }
    const result = await query(
      `SELECT d.*, r.request_no, v.plate_no, p.name AS driver_name
       FROM dispatches d
       LEFT JOIN travel_requests r ON r.id = d.request_id
       LEFT JOIN vehicles v ON v.id = d.vehicle_id
       LEFT JOIN persons p ON p.id = d.driver_person_id
       ${whereClause}
       ORDER BY d.id ASC`,
      params,
    );

    res.json(result.rows.map(normalizeDispatch));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.get('/api/notifications', requireRoles('admin', 'dispatcher', 'unit_clerk', 'applicant', 'driver'), async (req, res) => {
  try {
    let whereClause = '';
    let params = [];
    if (req.authUser.roleCode === 'driver') {
      whereClause = 'WHERE EXISTS (SELECT 1 FROM dispatches d WHERE d.id = notifications.dispatch_id AND d.driver_person_id = $1)';
      params = [req.authUser.personId];
    } else if (req.authUser.roleCode === 'applicant') {
      whereClause = 'WHERE request_id IN (SELECT id FROM travel_requests WHERE created_by_person_id = $1)';
      params = [req.authUser.personId];
    } else if (req.authUser.roleCode === 'unit_clerk') {
      whereClause = 'WHERE request_id IN (SELECT id FROM travel_requests WHERE unit_id = $1)';
      params = [req.authUser.unitId];
    }
    const result = await query(
      `SELECT *
       FROM notifications
       ${whereClause}
       ORDER BY created_at DESC, id DESC`,
      params,
    );

    res.json(result.rows.map(normalizeNotification));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.get('/api/audit-logs', requireRoles('admin', 'dispatcher'), async (_req, res) => {
  try {
    const result = await query(
      `SELECT *
       FROM audit_logs
       ORDER BY created_at DESC, id DESC`,
    );

    res.json(result.rows.map(normalizeAuditLog));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/audit-logs', requireRoles('admin'), async (req, res) => {
  const { entityType, entityId, action, actor, details, notes } = req.body || {};

  if (!entityType || !entityId || !action || !actor || !details) {
    return res.status(400).json({ message: 'entityType, entityId, action, actor, details are required' });
  }

  try {
    const result = await query(
      `INSERT INTO audit_logs (entity_type, entity_id, action, actor, details, notes)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [entityType, Number(entityId), action, actor, details, notes || ''],
    );

    res.status(201).json(normalizeAuditLog(result.rows[0]));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.get('/api/vehicles/:id/maintenance', requireRoles('admin', 'dispatcher'), async (req, res) => {
  try {
    const result = await query(
      `SELECT * FROM maintenance_records WHERE vehicle_id = $1 ORDER BY completed_date DESC, id DESC`,
      [req.params.id],
    );

    res.json(result.rows.map(normalizeMaintenance));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/vehicles/:id/maintenance', requireRoles('admin', 'dispatcher'), async (req, res) => {
  const {
    maintenanceType,
    scheduledDate,
    completedDate,
    description,
    cost = 0,
    status = 'pending',
  } = req.body || {};

  if (!maintenanceType) {
    return res.status(400).json({ message: 'maintenanceType is required' });
  }

  try {
    const vehicleCheck = await query('SELECT * FROM vehicles WHERE id = $1', [req.params.id]);
    if (vehicleCheck.rows.length === 0) {
      return res.status(404).json({ message: 'vehicle not found' });
    }

    const result = await query(
      `INSERT INTO maintenance_records (
        vehicle_id,
        maintenance_type,
        scheduled_date,
        completed_date,
        description,
        cost,
        status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [req.params.id, maintenanceType, scheduledDate || null, completedDate || null, description || '', Number(cost), status],
    );

    res.status(201).json(normalizeMaintenance(result.rows[0]));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.get('/api/vehicles/:id/mileage', requireRoles('admin', 'dispatcher'), async (req, res) => {
  try {
    const result = await query(
      `SELECT * FROM mileage_records WHERE vehicle_id = $1 ORDER BY record_date DESC, id DESC`,
      [req.params.id],
    );

    res.json(result.rows.map(normalizeMileage));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/vehicles/:id/mileage', requireRoles('admin', 'dispatcher'), async (req, res) => {
  const { recordDate, mileage, remark } = req.body || {};

  if (!recordDate || mileage === undefined || mileage === null) {
    return res.status(400).json({ message: 'recordDate and mileage are required' });
  }

  try {
    const vehicleCheck = await query('SELECT * FROM vehicles WHERE id = $1', [req.params.id]);
    if (vehicleCheck.rows.length === 0) {
      return res.status(404).json({ message: 'vehicle not found' });
    }

    const result = await query(
      `INSERT INTO mileage_records (vehicle_id, record_date, mileage, remark)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [req.params.id, recordDate, Number(mileage), remark || ''],
    );

    res.status(201).json(normalizeMileage(result.rows[0]));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.get('/api/vehicles/:id/incidents', requireRoles('admin', 'dispatcher'), async (req, res) => {
  try {
    const result = await query(
      `SELECT * FROM incident_reports WHERE vehicle_id = $1 ORDER BY occurred_at DESC, id DESC`,
      [req.params.id],
    );

    res.json(result.rows.map(normalizeIncident));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/vehicles/:id/incidents', requireRoles('admin', 'dispatcher'), async (req, res) => {
  const {
    incidentType,
    occurredAt,
    description,
    severity = 'low',
    status = 'reported',
  } = req.body || {};

  if (!incidentType || !occurredAt || !description) {
    return res.status(400).json({ message: 'incidentType, occurredAt, description are required' });
  }

  try {
    const vehicleCheck = await query('SELECT * FROM vehicles WHERE id = $1', [req.params.id]);
    if (vehicleCheck.rows.length === 0) {
      return res.status(404).json({ message: 'vehicle not found' });
    }

    const result = await query(
      `INSERT INTO incident_reports (
        vehicle_id,
        incident_type,
        occurred_at,
        description,
        severity,
        status
      ) VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [req.params.id, incidentType, occurredAt, description, severity, status],
    );

    res.status(201).json(normalizeIncident(result.rows[0]));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/requests/:id/dispatch', requireRoles('admin', 'dispatcher'), async (req, res) => {
  const {
    vehicleId,
    driverPersonId,
    dispatchStatus = 'assigned',
    scheduledStartTime,
    scheduledEndTime,
    notes,
  } = req.body || {};

  if (!vehicleId || !driverPersonId || !scheduledStartTime || !scheduledEndTime) {
    return res.status(400).json({
      message: 'vehicleId, driverPersonId, scheduledStartTime, scheduledEndTime are required',
    });
  }

  try {
    const requestResult = await query('SELECT * FROM travel_requests WHERE id = $1', [req.params.id]);
    if (requestResult.rows.length === 0) {
      return res.status(404).json({ message: 'request not found' });
    }

    const conflict = await findDispatchConflict({
      vehicleId,
      driverPersonId,
      scheduledStartTime,
      scheduledEndTime,
    });

    if (conflict) {
      const conflictTarget = conflict.vehicle_id === vehicleId && conflict.driver_person_id === driverPersonId
        ? '車輛與駕駛'
        : conflict.vehicle_id === vehicleId
          ? '車輛'
          : '駕駛';

      return res.status(409).json({
        message: `派車時段與既有${conflictTarget}安排重疊，請調整排程。`,
      });
    }

    const result = await query(
      `INSERT INTO dispatches (
        request_id,
        vehicle_id,
        driver_person_id,
        dispatch_status,
        scheduled_start_time,
        scheduled_end_time,
        notes
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [req.params.id, vehicleId, driverPersonId, dispatchStatus, scheduledStartTime, scheduledEndTime, notes || ''],
    );

    await query(
      `UPDATE travel_requests
       SET actual_driver_person_id = $1,
           status = 'approved',
           updated_at = NOW()
       WHERE id = $2`,
      [driverPersonId, req.params.id],
    );

    res.status(201).json(normalizeDispatch(result.rows[0]));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/dispatches/:id/cancel', requireRoles('admin', 'dispatcher'), async (req, res) => {
  const { reason } = req.body || {};

  try {
    const dispatchLookup = await query(
      `SELECT d.*, v.plate_no, p.name AS driver_name
       FROM dispatches d
       LEFT JOIN vehicles v ON v.id = d.vehicle_id
       LEFT JOIN persons p ON p.id = d.driver_person_id
       WHERE d.id = $1`,
      [req.params.id],
    );
    if (dispatchLookup.rows.length === 0) {
      return res.status(404).json({ message: 'dispatch not found' });
    }

    const current = dispatchLookup.rows[0];
    if (current.dispatch_status === 'completed') {
      return res.status(409).json({ message: '已完成的派車無法取消。' });
    }

    const result = await query(
      `UPDATE dispatches
       SET dispatch_status = 'cancelled',
           trip_status = 'cancelled',
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [req.params.id],
    );

    await query(
      `UPDATE travel_requests
       SET actual_driver_person_id = NULL,
           status = 'pending',
           updated_at = NOW()
       WHERE id = $1`,
      [current.request_id],
    );

    await query(
      `INSERT INTO notifications (dispatch_id, request_id, type, message, status)
       VALUES ($1, $2, 'dispatch_cancelled', $3, 'unread')`,
      [req.params.id, current.request_id, reason || '調度已取消'],
    );

    await query(
      `INSERT INTO audit_logs (entity_type, entity_id, action, actor, details, notes)
       VALUES ('dispatch', $1, 'cancel', $2, $3, $4)`,
      [
        Number(req.params.id),
        req.authUser.username,
        JSON.stringify({
          reason: reason || '調度已取消',
          vehicle: current.plate_no,
          driver: current.driver_name,
          scheduledStartTime: current.scheduled_start_time,
          scheduledEndTime: current.scheduled_end_time,
        }),
        current.notes || '',
      ],
    );

    res.json(normalizeDispatch(result.rows[0]));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.patch('/api/dispatches/:id/reassign', requireRoles('admin', 'dispatcher'), async (req, res) => {
  const {
    vehicleId,
    driverPersonId,
    scheduledStartTime,
    scheduledEndTime,
    notes,
  } = req.body || {};

  if (!vehicleId || !driverPersonId || !scheduledStartTime || !scheduledEndTime) {
    return res.status(400).json({
      message: 'vehicleId, driverPersonId, scheduledStartTime, scheduledEndTime are required',
    });
  }

  try {
    const dispatchLookup = await query(
      `SELECT d.*, v.plate_no, p.name AS driver_name
       FROM dispatches d
       LEFT JOIN vehicles v ON v.id = d.vehicle_id
       LEFT JOIN persons p ON p.id = d.driver_person_id
       WHERE d.id = $1`,
      [req.params.id],
    );
    if (dispatchLookup.rows.length === 0) {
      return res.status(404).json({ message: 'dispatch not found' });
    }

    const conflict = await findDispatchConflict({
      vehicleId,
      driverPersonId,
      scheduledStartTime,
      scheduledEndTime,
      excludeDispatchId: Number(req.params.id),
    });

    if (conflict) {
      return res.status(409).json({
        message: '重排時段與既有車輛或駕駛安排重疊，請調整時段。',
      });
    }

    const result = await query(
      `UPDATE dispatches
       SET vehicle_id = $1,
           driver_person_id = $2,
           scheduled_start_time = $3,
           scheduled_end_time = $4,
           notes = $5,
           dispatch_status = 'assigned',
           trip_status = 'assigned',
           updated_at = NOW()
       WHERE id = $6
       RETURNING *`,
      [Number(vehicleId), Number(driverPersonId), scheduledStartTime, scheduledEndTime, notes || '', Number(req.params.id)],
    );

    const requestId = dispatchLookup.rows[0].request_id;
    await query(
      `UPDATE travel_requests
       SET actual_driver_person_id = $1,
           status = 'approved',
           updated_at = NOW()
       WHERE id = $2`,
      [Number(driverPersonId), requestId],
    );

    const newResourceResult = await query(
      `SELECT v.plate_no, p.name AS driver_name
       FROM vehicles v
       CROSS JOIN persons p
       WHERE v.id = $1 AND p.id = $2`,
      [Number(vehicleId), Number(driverPersonId)],
    );
    const newResource = newResourceResult.rows[0];

    await query(
      `INSERT INTO audit_logs (entity_type, entity_id, action, actor, details, notes)
       VALUES ('dispatch', $1, 'reassign', $2, $3, $4)`,
      [
        Number(req.params.id),
        req.authUser.username,
        JSON.stringify({
          from: {
            vehicle: dispatchLookup.rows[0].plate_no,
            driver: dispatchLookup.rows[0].driver_name,
            scheduledStartTime: dispatchLookup.rows[0].scheduled_start_time,
            scheduledEndTime: dispatchLookup.rows[0].scheduled_end_time,
          },
          to: {
            vehicle: newResource?.plate_no,
            driver: newResource?.driver_name,
            scheduledStartTime,
            scheduledEndTime,
          },
        }),
        notes || '',
      ],
    );

    res.json(normalizeDispatch(result.rows[0]));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.patch('/api/dispatches/:id/status', requireRoles('admin', 'dispatcher'), async (req, res) => {
  const { dispatchStatus } = req.body || {};

  if (!dispatchStatus) {
    return res.status(400).json({ message: 'dispatchStatus is required' });
  }

  try {
    const result = await query(
      `UPDATE dispatches
       SET dispatch_status = $1,
           trip_status = $1,
           updated_at = NOW()
       WHERE id = $2
       RETURNING *`,
      [dispatchStatus, req.params.id],
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'dispatch not found' });
    }

    res.json(normalizeDispatch(result.rows[0]));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/dispatches/:id/execute', requireRoles('admin', 'dispatcher', 'driver'), async (req, res) => {
  const { tripStatus, eventType = 'update', message } = req.body || {};

  if (!tripStatus) {
    return res.status(400).json({ message: 'tripStatus is required' });
  }

  try {
    const dispatchLookup = await query('SELECT * FROM dispatches WHERE id = $1', [req.params.id]);
    if (dispatchLookup.rows.length === 0) {
      return res.status(404).json({ message: 'dispatch not found' });
    }

    const current = dispatchLookup.rows[0];
    if (req.authUser.roleCode === 'driver' && Number(current.driver_person_id) !== Number(req.authUser.personId)) {
      return res.status(403).json({ message: 'dispatch is not assigned to this driver' });
    }
    const statusMessage = message || (tripStatus === 'in_progress' ? '車輛已出發' : tripStatus === 'completed' ? '車輛已歸還' : '車輛狀態已更新');

    const result = await query(
      `UPDATE dispatches
       SET dispatch_status = $1,
           trip_status = $2,
           started_at = CASE WHEN $2 = 'in_progress' AND started_at IS NULL THEN NOW() ELSE started_at END,
           completed_at = CASE WHEN $2 = 'completed' AND completed_at IS NULL THEN NOW() ELSE completed_at END,
           updated_at = NOW()
       WHERE id = $3
       RETURNING *`,
      [tripStatus, tripStatus, req.params.id],
    );

    const requestResult = await query('SELECT request_id FROM dispatches WHERE id = $1', [req.params.id]);
    const requestId = requestResult.rows[0]?.request_id ?? null;

    await query(
      `INSERT INTO notifications (dispatch_id, request_id, type, message, status)
       VALUES ($1, $2, $3, $4, 'unread')`,
      [req.params.id, requestId, eventType, statusMessage],
    );

    const updated = result.rows[0];
    const statusCode = current.dispatch_status === 'assigned' ? 201 : 200;
    res.status(statusCode).json(normalizeDispatch(updated));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.patch('/api/requests/:id/paper-status', requireRoles('admin', 'dispatcher', 'unit_clerk'), async (req, res) => {
  const { paperStatus } = req.body || {};

  if (!paperStatus) {
    return res.status(400).json({ message: 'paperStatus is required' });
  }

  try {
    const unitScope = req.authUser.roleCode === 'unit_clerk' ? 'AND unit_id = $3' : '';
    const params = req.authUser.roleCode === 'unit_clerk'
      ? [paperStatus, req.params.id, req.authUser.unitId]
      : [paperStatus, req.params.id];
    const result = await query(
      `UPDATE travel_requests
       SET paper_status = $1,
           updated_at = NOW()
       WHERE id = $2 ${unitScope}
       RETURNING *`,
      params,
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'request not found' });
    }

    res.json(normalizeRequest(result.rows[0]));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.get('/api/reports/dashboard', requireRoles('admin', 'dispatcher'), async (_req, res) => {
  try {
    const vehicleResult = await query(
      `SELECT
         COUNT(*)::int AS total,
         SUM(CASE WHEN status = 'available' THEN 1 ELSE 0 END)::int AS available,
         SUM(CASE WHEN status = 'in_use' THEN 1 ELSE 0 END)::int AS in_use
       FROM vehicles`,
    );

    const activeDispatchResult = await query(
      `SELECT COUNT(DISTINCT vehicle_id)::int AS active
       FROM dispatches
       WHERE dispatch_status IN ('assigned', 'in_progress')`,
    );

    const requestResult = await query(
      `SELECT status, COUNT(*)::int AS count
       FROM travel_requests
       GROUP BY status`,
    );

    const maintenanceResult = await query(
      `SELECT COUNT(*)::int AS total
       FROM maintenance_records`,
    );

    const incidentResult = await query(
      `SELECT COUNT(*)::int AS total
       FROM incident_reports`,
    );

    const requestSummary = {
      total: requestResult.rows.reduce((sum, row) => sum + Number(row.count || 0), 0),
      byStatus: {},
    };

    for (const row of requestResult.rows) {
      requestSummary.byStatus[row.status] = Number(row.count || 0);
    }

    const report = {
      totalVehicles: Number(vehicleResult.rows[0]?.total || 0),
      availableVehicles: Number(vehicleResult.rows[0]?.available || 0),
      inUseVehicles: Number(activeDispatchResult.rows[0]?.active || 0),
      requestSummary,
      maintenanceSummary: {
        total: Number(maintenanceResult.rows[0]?.total || 0),
      },
      incidentSummary: {
        total: Number(incidentResult.rows[0]?.total || 0),
      },
      dispatchSummary: {
        total: Number((await query('SELECT COUNT(*)::int AS total FROM dispatches')).rows[0]?.total || 0),
        active: Number(activeDispatchResult.rows[0]?.active || 0),
      },
    };

    res.json(report);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ message: err.message || 'Unexpected server error' });
});

const PORT = Number(process.env.PORT || 4000);

if (process.env.NODE_ENV !== 'test' && process.env.AUTO_START !== 'false') {
  initDb()
    .then(() => {
      app.listen(PORT, () => {
        console.log(`API listening on http://localhost:${PORT}`);
      });
    })
    .catch((error) => {
      console.error('Failed to initialize database:', error);
      process.exit(1);
    });
}

export async function startServer() {
  await initDb();
  return app.listen(PORT, () => {
    console.log(`API listening on http://localhost:${PORT}`);
  });
}

export async function stopServer(server) {
  if (server) {
    server.close();
  }
  await closePool();
}

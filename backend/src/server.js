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

const secureCookie = process.env.COOKIE_SECURE === 'true'
  ? true
  : process.env.COOKIE_SECURE === 'false'
    ? false
    : process.env.NODE_ENV === 'production';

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
    secure: secureCookie,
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
  const roleCodes = account.role_codes || (account.role_code ? [account.role_code] : []);
  return {
    id: account.id,
    username: account.username,
    email: account.email,
    roles: account.role_names || (account.role_name ? [account.role_name] : []),
    roleCodes,
    roleCode: roleCodes.length === 1 ? roleCodes[0] : null,
    personId: account.person_id,
    personName: account.person_name,
    unitId: account.unit_id,
  };
}

async function findSessionUser(accountId) {
  const result = await query(
    `SELECT a.id, a.username, a.email, a.person_id,
            ARRAY(SELECT r.code FROM roles r WHERE r.id IN (SELECT role_id FROM account_roles WHERE account_id=a.id UNION SELECT role_id FROM accounts WHERE id=a.id AND role_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM account_roles WHERE account_id=a.id)) ORDER BY r.id) AS role_codes,
            ARRAY(SELECT r.name FROM roles r WHERE r.id IN (SELECT role_id FROM account_roles WHERE account_id=a.id UNION SELECT role_id FROM accounts WHERE id=a.id AND role_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM account_roles WHERE account_id=a.id)) ORDER BY r.id) AS role_names,
            p.name AS person_name, p.unit_id, p.status AS person_status
     FROM accounts a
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
    if (roleCodes.some((roleCode) => req.authUser?.roleCodes?.includes(roleCode) || req.authUser?.roleCode === roleCode)) {
      next();
      return;
    }
    res.status(403).json({ message: 'insufficient permissions' });
  };
}

const hasRole = (user, ...roleCodes) => roleCodes.some((code) => user?.roleCodes?.includes(code) || user?.roleCode === code);
const vehicleTypeOptions = ['復康巴士', '救護車', '電動車', '8人座', '1+12人座中巴', '2+8人座中巴', '機車'];
const bookingCategoryLabels = new Map([
  ['emergency_outbound', '急診-去'], ['emergency_return', '急診-回'], ['outpatient', '門診'],
  ['discharge', '出院'], ['official_business', '公差'], ['daycare', '日照'],
]);
const medicalBookingCategories = new Set(['emergency_outbound', 'emergency_return', 'outpatient', 'discharge']);

function getProvidedFields(body, fieldMap) {
  return Object.fromEntries(
    Object.entries(fieldMap)
      .filter(([field]) => Object.hasOwn(body, field))
      .map(([field, [column, transform = (value) => value]]) => [column, transform(body[field])]),
  );
}

async function updateRecord(table, id, updates) {
  const entries = Object.entries(updates);
  if (!entries.length) return null;
  const assignments = entries.map(([column], index) => `${column} = $${index + 1}`);
  const result = await query(
    `UPDATE ${table}
     SET ${assignments.join(', ')}, updated_at = NOW()
     WHERE id = $${entries.length + 1}
     RETURNING *`,
    [...entries.map(([, value]) => value), Number(id)],
  );
  return result.rows[0] || null;
}

async function writeMasterDataAudit(req, entityType, entityId, action, before, after) {
  await query(
    `INSERT INTO audit_logs (entity_type, entity_id, action, actor, details, notes)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [entityType, Number(entityId), action, req.authUser.username, JSON.stringify({ before, after }), '基礎資料異動'],
  );
}

async function hasUnitDescendant(unitId, candidateParentId) {
  const result = await query(
    `WITH RECURSIVE descendants(id) AS (
       SELECT id FROM units WHERE parent_unit_id = $1
       UNION ALL
       SELECT units.id FROM units JOIN descendants ON units.parent_unit_id = descendants.id
     )
     SELECT 1 FROM descendants WHERE id = $2 LIMIT 1`,
    [Number(unitId), Number(candidateParentId)],
  );
  return result.rows.length > 0;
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
    requestCategory: record.request_category ?? record.requestCategory,
    tripType: record.trip_type ?? record.tripType,
    hasInfectiousDisease: record.has_infectious_disease ?? record.hasInfectiousDisease,
    selfDriveDriverName: record.self_drive_driver_name ?? record.selfDriveDriverName,
    requestedVehicleType: record.requested_vehicle_type ?? record.requestedVehicleType,
    residentName: record.resident_name ?? record.residentName,
    medicalInstitutionId: record.medical_institution_id ?? record.medicalInstitutionId,
    medicalInstitutionName: record.medical_institution_name ?? record.medicalInstitutionName,
    paymentType: record.payment_type ?? record.paymentType,
    caseNo: record.case_no ?? record.caseNo,
    correctionReason: record.correction_reason ?? record.correctionReason,
    startTime: record.start_time ?? record.startTime,
    endTime: record.end_time ?? record.endTime,
    departureLocation: record.departure_location ?? record.departureLocation,
    passengerCount: record.passenger_count ?? record.passengerCount,
    contactPhone: record.contact_phone ?? record.contactPhone,
    paperStatus: record.paper_status ?? record.paperStatus,
    legs: record.legs || [],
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
    driverPersonId: record.driver_person_id !== undefined ? record.driver_person_id : record.driverPersonId,
    driverName: record.assigned_driver_name ?? record.driverName ?? record.driver_name,
    dispatchStatus: record.dispatch_status ?? record.dispatchStatus,
    tripStatus: record.trip_status ?? record.tripStatus,
    scheduledStartTime: record.scheduled_start_time ?? record.scheduledStartTime,
    scheduledEndTime: record.scheduled_end_time ?? record.scheduledEndTime,
    startedAt: record.started_at ?? record.startedAt,
    completedAt: record.completed_at ?? record.completedAt,
    startMileage: record.start_mileage ?? record.startMileage,
    endMileage: record.end_mileage ?? record.endMileage,
    distance: record.end_mileage != null && record.start_mileage != null
      ? Number(record.end_mileage) - Number(record.start_mileage)
      : record.distance ?? null,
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

async function generateDocumentNo(client, documentType) {
  const dateResult = await client.query(`SELECT (NOW() AT TIME ZONE 'Asia/Taipei')::date AS document_date,
    date_trunc('year', NOW() AT TIME ZONE 'Asia/Taipei')::date AS annual_date,
    (EXTRACT(YEAR FROM (NOW() AT TIME ZONE 'Asia/Taipei'))::int - 1911)::text AS roc_year,
    to_char((NOW() AT TIME ZONE 'Asia/Taipei')::date,'MMDD') AS month_day`);
  const { document_date: documentDate, annual_date: annualDate, roc_year: rocYear, month_day: monthDay } = dateResult.rows[0];
  const counterDate = documentType === 'A' ? annualDate : documentDate;
  const counterLimit = documentType === 'A' ? 9999 : 99;
  const annualRequestCount = documentType === 'A'
    ? Number((await client.query("SELECT COUNT(*)::int AS total FROM travel_requests WHERE request_no LIKE 'A' || $1::text || '%'", [rocYear])).rows[0].total)
    : 0;
  const counter = await client.query(`INSERT INTO daily_document_counters (document_type,document_date,last_number)
    VALUES ($1,$2,$4)
    ON CONFLICT (document_type,document_date) DO UPDATE
      SET last_number=CASE WHEN EXCLUDED.document_type='A' THEN
        GREATEST(daily_document_counters.last_number,
          $5::int) + 1
        ELSE daily_document_counters.last_number+1 END
      WHERE daily_document_counters.last_number < $3
    RETURNING last_number`, [documentType, counterDate, counterLimit, annualRequestCount + 1, annualRequestCount]);
  if (!counter.rows[0]) throw new Error(documentType === 'A' ? '\u672c\u5e74\u5ea6\u6d3e\u8eca\u55ae\u865f\u5df2\u9054 9999 \u7b46\u4e0a\u9650\u3002' : '\u672c\u65e5\u57f7\u884c\u55ae\u865f\u5df2\u9054 99 \u7b46\u4e0a\u9650\u3002');
  const sequenceWidth = documentType === 'A' ? 4 : 2;
  const sequence = String(counter.rows[0].last_number).padStart(sequenceWidth, '0');
  return documentType === 'A' ? `A${rocYear}-${sequence}` : `${monthDay}-${sequence}`;
}

function validateRequestLegs(legs, fallback) {
  const source = Array.isArray(legs) && legs.length ? legs : [fallback];
  const seen = new Set();
  if (source.length > 2) throw new Error('a request can contain only outbound and return legs');
  const normalized = source.map((leg) => {
    const legType = leg?.legType || leg?.leg_type;
    const startTime = leg?.startTime || leg?.start_time;
    const endTime = leg?.endTime || leg?.end_time;
    const departureLocation = String(leg?.departureLocation || leg?.departure_location || '').trim() || '中心';
    const destination = String(leg?.destination || '').trim();
    const passengerCount = Number(leg?.passengerCount ?? leg?.passenger_count ?? fallback?.passengerCount);
    if (!['outbound', 'return'].includes(legType) || seen.has(legType)) throw new Error('request legs must include unique outbound or return types');
    if (!startTime || !endTime || new Date(endTime) <= new Date(startTime)) throw new Error(`a valid ${legType} startTime and endTime are required`);
    if (!destination || !Number.isInteger(passengerCount) || passengerCount < 1) throw new Error(`valid destination and passengerCount are required for ${legType}`);
    seen.add(legType);
    return { legType, startTime, endTime, departureLocation, destination, passengerCount };
  });
  const outbound = normalized.find((leg) => leg.legType === 'outbound');
  const returning = normalized.find((leg) => leg.legType === 'return');
  if (outbound && returning && new Date(returning.startTime) < new Date(outbound.startTime)) throw new Error('return leg cannot start before outbound leg');
  return normalized;
}

async function createTravelRequestRecord(requestFields, legs) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const requestNo = await generateDocumentNo(client, 'A');
    const created = await client.query(
      `INSERT INTO travel_requests (
        request_no, created_by_person_id, requester_name, actual_driver_person_id, unit_id, booking_type, purpose,
        start_time, end_time, departure_location, destination, passenger_count, contact_phone, notes, paper_status, status,
        request_category, trip_type, has_infectious_disease, self_drive_driver_name, requested_vehicle_type,
        resident_name, medical_institution_id, medical_institution_name, payment_type, case_no
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'not_submitted','submitted',$15,$16,$17,$18,$19,$20,$21,$22,$23,$24) RETURNING *`,
      [requestNo, requestFields.createdByPersonId || null, requestFields.requesterName, requestFields.actualDriverPersonId || null, requestFields.unitId,
        requestFields.bookingType || 'dispatch', requestFields.purpose, legs[0].startTime, legs[0].endTime,
        legs[0].departureLocation, legs[0].destination, legs[0].passengerCount,
        requestFields.contactPhone || null, requestFields.notes || '', requestFields.requestCategory || null,
        requestFields.tripType || 'single', Boolean(requestFields.hasInfectiousDisease), requestFields.selfDriveDriverName || null,
        requestFields.requestedVehicleType || null, requestFields.residentName || null,
        requestFields.medicalInstitutionId || null, requestFields.medicalInstitutionName || null, requestFields.paymentType || null, requestFields.caseNo || null],
    );
    for (const leg of legs) {
      await client.query(
        `INSERT INTO travel_request_legs (request_id, leg_type, start_time, end_time, departure_location, destination, passenger_count)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [created.rows[0].id, leg.legType, leg.startTime, leg.endTime, leg.departureLocation, leg.destination, leg.passengerCount],
      );
    }
    const dispatch = await client.query(
      `INSERT INTO dispatches (request_id,dispatch_status,trip_status,notes)
       VALUES ($1,'pending_assignment','pending_assignment','') RETURNING id`,
      [created.rows[0].id],
    );
    for (const leg of legs) {
      const dispatchLeg = await client.query(
        `INSERT INTO dispatch_legs (dispatch_id,leg_type,scheduled_start_time,scheduled_end_time,departure_location,destination)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [dispatch.rows[0].id,leg.legType,leg.startTime,leg.endTime,leg.departureLocation,leg.destination],
      );
      const requestLeg = await client.query('SELECT id FROM travel_request_legs WHERE request_id=$1 AND leg_type=$2', [created.rows[0].id,leg.legType]);
      await client.query('INSERT INTO dispatch_leg_requests (dispatch_leg_id,travel_request_leg_id) VALUES ($1,$2)', [dispatchLeg.rows[0].id,requestLeg.rows[0].id]);
    }
    await client.query('COMMIT');
    return { ...created.rows[0], legs };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

const publicRequestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: '送件次數過多，請稍後再試。' },
});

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
      `SELECT a.id, a.username, a.email, a.password_hash, a.person_id,
              a.status AS account_status,
              ARRAY(SELECT r.code FROM roles r WHERE r.id IN (SELECT role_id FROM account_roles WHERE account_id=a.id UNION SELECT role_id FROM accounts WHERE id=a.id AND role_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM account_roles WHERE account_id=a.id)) ORDER BY r.id) AS role_codes,
              ARRAY(SELECT r.name FROM roles r WHERE r.id IN (SELECT role_id FROM account_roles WHERE account_id=a.id UNION SELECT role_id FROM accounts WHERE id=a.id AND role_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM account_roles WHERE account_id=a.id)) ORDER BY r.id) AS role_names,
              p.name AS person_name, p.unit_id, p.status AS person_status
       FROM accounts a
       LEFT JOIN persons p ON p.id = a.person_id
       WHERE a.username = $1`,
      [String(username).trim()],
    );
    const account = result.rows[0];
    const validPassword = account && await bcrypt.compare(String(password), account.password_hash);
    if (!validPassword || account.account_status !== 'active' || !account.role_codes.length || (account.person_id && account.person_status !== 'active')) {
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

const passwordChangeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: '更改密碼嘗試次數過多，請稍後再試。' },
});

app.post('/api/auth/change-password', requireAuthentication, passwordChangeLimiter, async (req, res) => {
  const { currentPassword, newPassword, confirmPassword } = req.body || {};
  if (typeof currentPassword !== 'string' || !currentPassword
    || typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 128
    || typeof confirmPassword !== 'string' || newPassword !== confirmPassword) {
    return res.status(400).json({ message: '請確認目前密碼，並輸入相同且長度為 8–128 字元的新密碼。' });
  }

  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    const result = await client.query('SELECT password_hash FROM accounts WHERE id=$1 AND status=\'active\' FOR UPDATE', [req.authUser.id]);
    const account = result.rows[0];
    if (!account || !(await bcrypt.compare(currentPassword, account.password_hash))) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      return res.status(400).json({ message: '目前密碼不正確。' });
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);
    await client.query('UPDATE accounts SET password_hash=$1,updated_at=NOW() WHERE id=$2', [passwordHash, req.authUser.id]);
    await client.query("DELETE FROM user_sessions WHERE sess->>'accountId'=$1 AND sid<>$2", [String(req.authUser.id), req.sessionID]);
    await client.query('COMMIT');
    transactionStarted = false;
    res.json({ message: '密碼已更新，其他裝置需要重新登入。' });
  } catch (error) {
    if (transactionStarted) await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ message: error.message });
  } finally {
    client.release();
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

// Anonymous, shareable booking form used by departments without system accounts.
app.get('/api/public/booking-options', async (_req, res) => {
  try {
    const units = await query("SELECT id,name FROM units WHERE status='active' ORDER BY name");
    const medicalInstitutions = await query("SELECT id,name FROM medical_institutions WHERE status='active' ORDER BY name");
    const vehicles = await query("SELECT id,plate_no FROM vehicles WHERE status='available' ORDER BY plate_no");
    res.json({ units: units.rows, medicalInstitutions: medicalInstitutions.rows, vehicles: vehicles.rows, vehicleTypes: vehicleTypeOptions });
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.post('/api/public/requests', publicRequestLimiter, async (req, res) => {
  try {
    const {
      unitId, requesterName, bookingType = 'dispatch', selfDriveDriverName, hasInfectiousDisease = false,
      requestedVehicleType, tripType = 'single', requestCategory, residentName, medicalInstitutionId, caseNo,
      paymentType, otherMedicalInstitutionName, useDate, startTime, endTime, destination, passengerCount, notes,
    } = req.body || {};
    if (!unitId || !String(requesterName || '').trim() || !useDate || !startTime || !endTime || !requestedVehicleType || !requestCategory || !passengerCount) {
      return res.status(400).json({ message: 'unit, requester, date/time, vehicle type, category and passenger count are required' });
    }
    if (!['dispatch', 'self_drive'].includes(bookingType)) return res.status(400).json({ message: 'booking type is invalid' });
    if (bookingType === 'self_drive' && !String(selfDriveDriverName || '').trim()) return res.status(400).json({ message: 'self-drive driver name is required' });
    if (!vehicleTypeOptions.includes(requestedVehicleType)) return res.status(400).json({ message: 'vehicle type is invalid' });
    if (!['single', 'round_trip'].includes(tripType)) return res.status(400).json({ message: 'trip type is invalid' });
    if (!bookingCategoryLabels.has(requestCategory)) return res.status(400).json({ message: 'request category is invalid' });
    if (!['official_business', 'daycare'].includes(requestCategory) && !String(caseNo || '').trim()) return res.status(400).json({ message: '除公差外，住民案號為必填欄位' });
    if (!Number.isInteger(Number(passengerCount)) || Number(passengerCount) < 1 || Number(passengerCount) > 100) return res.status(400).json({ message: 'passenger count is invalid' });
    const normalizedStart = String(startTime).replace('T', ' ');
    const normalizedEnd = String(endTime).replace('T', ' ');
    if (normalizedStart.slice(0, 10) !== String(useDate) || normalizedEnd.slice(0, 10) !== String(useDate)) return res.status(400).json({ message: 'start and end must use the selected date' });
    if (Number.isNaN(new Date(normalizedStart).getTime()) || Number.isNaN(new Date(normalizedEnd).getTime()) || new Date(normalizedEnd) <= new Date(normalizedStart)) {
      return res.status(400).json({ message: 'end time must be after start time' });
    }
    const unit = await query("SELECT id FROM units WHERE id=$1 AND status='active'", [Number(unitId)]);
    if (!unit.rows[0]) return res.status(400).json({ message: 'an active unit is required' });
    let resolvedDestination = String(destination || '').trim();
    let institutionId = null;
    let institutionName = null;
    let normalizedResidentName = null;
    let normalizedPaymentType = null;
    if (medicalBookingCategories.has(requestCategory)) {
      normalizedResidentName = String(residentName || '').trim();
      normalizedPaymentType = paymentType;
      if (!normalizedResidentName || !medicalInstitutionId || !['public', 'private'].includes(normalizedPaymentType)) {
        return res.status(400).json({ message: 'resident, medical institution and payment type are required for medical trips' });
      }
      const institution = await query("SELECT id,name FROM medical_institutions WHERE id=$1 AND status='active'", [Number(medicalInstitutionId)]);
      if (!institution.rows[0]) return res.status(400).json({ message: 'an active medical institution is required' });
      institutionId = Number(medicalInstitutionId);
      const customInstitutionName = String(otherMedicalInstitutionName || '').trim();
      if (institution.rows[0].name === '其他' && !customInstitutionName) {
        return res.status(400).json({ message: 'a medical institution name is required when selecting other' });
      }
      institutionName = institution.rows[0].name === '其他' ? `其他-${customInstitutionName.slice(0, 120)}` : institution.rows[0].name;
      resolvedDestination = institutionName;
    } else if (requestCategory === 'daycare') {
      resolvedDestination = '市區';
    } else if (!resolvedDestination) {
      return res.status(400).json({ message: 'destination is required for this category' });
    }
    const legs = validateRequestLegs([{
      legType: 'outbound', startTime: normalizedStart, endTime: normalizedEnd,
      departureLocation: '', destination: resolvedDestination, passengerCount: Number(passengerCount),
    }], null);
    const created = await createTravelRequestRecord({
      requesterName: String(requesterName).trim(), unitId: Number(unitId), bookingType,
      purpose: bookingCategoryLabels.get(requestCategory), requestCategory, tripType,
      hasInfectiousDisease: ['official_business', 'daycare'].includes(requestCategory) ? false : Boolean(hasInfectiousDisease),
      selfDriveDriverName: bookingType === 'self_drive' ? String(selfDriveDriverName).trim() : null,
      requestedVehicleType, residentName: normalizedResidentName, medicalInstitutionId: institutionId,
      medicalInstitutionName: institutionName, paymentType: normalizedPaymentType, notes, caseNo: String(caseNo || '').trim().slice(0, 80) || null,
    }, legs);
    res.status(201).json(normalizeRequest(created));
  } catch (error) {
    const unexpectedFailure = Boolean(error.code) || error instanceof TypeError;
    if (unexpectedFailure) {
      console.error('[public booking] request creation failed', {
        unitId: req.body?.unitId,
        requestCategory: req.body?.requestCategory,
        code: error.code,
        message: error.message,
      });
    }
    res.status(unexpectedFailure ? 500 : 400).json({
      message: unexpectedFailure ? '系統建立派車單時發生錯誤，請稍後重試；如仍失敗請聯絡管理員。' : error.message,
    });
  }
});

const publicRequestLookupLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 40, standardHeaders: 'draft-8', legacyHeaders: false });

app.get('/api/public/requests/lookup', publicRequestLookupLimiter, async (req, res) => {
  const requestNo = String(req.query.requestNo || '').trim();
  const requestDate = String(req.query.requestDate || '').trim();
  const unitIdInput = String(req.query.unitId || '').trim();
  const unitId = unitIdInput ? Number(unitIdInput) : null;
  const requesterName = String(req.query.requesterName || '').trim();
  if (!requestNo && !requestDate && !unitIdInput && !requesterName) {
    return res.status(400).json({ message: '請輸入派車單號，或至少填寫申請日期、單位、申請人姓名其中一項。' });
  }
  const parsedRequestDate = /^\d{4}-\d{2}-\d{2}$/.test(requestDate) ? new Date(`${requestDate}T00:00:00Z`) : null;
  if (!requestNo && requestDate && (!parsedRequestDate || Number.isNaN(parsedRequestDate.getTime()) || parsedRequestDate.toISOString().slice(0, 10) !== requestDate)) {
    return res.status(400).json({ message: '申請日期格式不正確。' });
  }
  if (!requestNo && unitIdInput && (!Number.isInteger(unitId) || unitId < 1)) {
    return res.status(400).json({ message: '單位資料不正確，請重新選擇。' });
  }
  try {
    const searchDate = requestNo ? '' : requestDate;
    const searchUnitId = requestNo ? null : unitId;
    const searchRequesterName = requestNo ? '' : requesterName;
    const result = await query(`SELECT r.id,r.request_no,r.requester_name,u.name AS unit_name,
      r.start_time,r.status,r.correction_reason
      FROM travel_requests r JOIN units u ON u.id=r.unit_id
      WHERE ($1::text<>'' AND r.request_no=$1)
         OR ($1::text='' AND ($2::text='' OR r.created_at::date=NULLIF($2,'')::date)
            AND ($3::int IS NULL OR r.unit_id=$3)
            AND ($4::text='' OR LOWER(BTRIM(r.requester_name))=LOWER(BTRIM($4))))
      ORDER BY r.created_at DESC,r.id DESC LIMIT 20`, [requestNo,searchDate,searchUnitId,searchRequesterName]);
    res.json(result.rows.map((row) => ({
      requestNo:row.request_no,requesterName:row.requester_name,unitName:row.unit_name,
      startTime:row.start_time,status:row.status,correctionReason:row.correction_reason,
    })));
  } catch (error) { res.status(500).json({ message:error.message }); }
});

app.get('/api/public/requests/:requestNo/correction', publicRequestLookupLimiter, async (req,res) => {
  try {
    const result=await query(`SELECT r.request_no,r.requester_name,r.unit_id,r.booking_type,r.purpose,r.start_time,r.end_time,
      r.destination,r.passenger_count,r.notes,r.status,r.request_category,r.trip_type,r.has_infectious_disease,
      r.self_drive_driver_name,r.requested_vehicle_type,r.resident_name,r.medical_institution_id,
      COALESCE(r.medical_institution_name,mi.name) AS medical_institution_name,r.payment_type,r.case_no,r.correction_reason,
      u.name AS unit_name,
      COALESCE((SELECT json_agg(json_build_object('id',l.id,'legType',l.leg_type,'startTime',l.start_time,'endTime',l.end_time,
        'departureLocation',l.departure_location,'destination',l.destination,'passengerCount',l.passenger_count)
        ORDER BY CASE l.leg_type WHEN 'outbound' THEN 1 ELSE 2 END) FROM travel_request_legs l WHERE l.request_id=r.id),'[]'::json) AS legs
      FROM travel_requests r JOIN units u ON u.id=r.unit_id LEFT JOIN medical_institutions mi ON mi.id=r.medical_institution_id
      WHERE r.request_no=$1 AND r.status='pending_correction'`,[req.params.requestNo]);
    if (!result.rows[0]) return res.status(404).json({message:'找不到待補正的派車單，請確認單號及案件狀態。'});
    res.json(normalizeRequest(result.rows[0]));
  } catch(error) { res.status(500).json({message:error.message}); }
});

app.put('/api/public/requests/:requestNo/correction', publicRequestLookupLimiter, async (req,res) => {
  const body=req.body||{};
  const bookingType=body.bookingType||'dispatch';
  const requestCategory=body.requestCategory;
  const tripType=body.tripType||'single';
  const requesterName=String(body.requesterName||'').trim();
  const useDate=String(body.useDate||'').trim();
  const startTime=String(body.startTime||'').replace('T',' ');
  const endTime=String(body.endTime||'').replace('T',' ');
  const requestedVehicleType=body.requestedVehicleType;
  const passengerCount=Number(body.passengerCount);
  if (!body.unitId||!requesterName||!/^\d{4}-\d{2}-\d{2}$/.test(useDate)||!startTime||!endTime||!requestedVehicleType||!requestCategory||!Number.isInteger(passengerCount)||passengerCount<1||passengerCount>100) {
    return res.status(400).json({message:'請完整填寫單位、申請人、日期時間、車種、類別及乘客人數。'});
  }
  if (!['dispatch','self_drive'].includes(bookingType)||!['single','round_trip'].includes(tripType)||!bookingCategoryLabels.has(requestCategory)||!vehicleTypeOptions.includes(requestedVehicleType)) return res.status(400).json({message:'派車資料格式不正確，請檢查後再送出。'});
  if (bookingType==='self_drive'&&!String(body.selfDriveDriverName||'').trim()) return res.status(400).json({message:'自駕案件請填寫駕駛姓名。'});
  if (startTime.slice(0,10)!==useDate||endTime.slice(0,10)!==useDate||new Date(endTime)<=new Date(startTime)) return res.status(400).json({message:'結束時間必須晚於開始時間，且日期需與申請日期相同。'});
  const unitId=Number(body.unitId);
  const unit=await query("SELECT id FROM units WHERE id=$1 AND status='active'",[unitId]);
  if (!unit.rows[0]) return res.status(400).json({message:'請選擇有效單位。'});
  let destination=String(body.destination||'').trim();
  let medicalInstitutionId=null,medicalInstitutionName=null,residentName=null,paymentType=null;
  if (medicalBookingCategories.has(requestCategory)) {
    residentName=String(body.residentName||'').trim(); paymentType=body.paymentType;
    if (!residentName||!body.medicalInstitutionId||!['public','private'].includes(paymentType)) return res.status(400).json({message:'醫療行程請填寫住民、院所及費用類別。'});
    const institution=await query("SELECT id,name FROM medical_institutions WHERE id=$1 AND status='active'",[Number(body.medicalInstitutionId)]);
    if (!institution.rows[0]) return res.status(400).json({message:'請選擇有效院所。'});
    medicalInstitutionId=Number(body.medicalInstitutionId);
    const customInstitutionName=String(body.otherMedicalInstitutionName||'').trim();
    if (institution.rows[0].name==='其他'&&!customInstitutionName) return res.status(400).json({message:'選擇其他院所時請填寫院所名稱。'});
    medicalInstitutionName=institution.rows[0].name==='其他'?`其他-${customInstitutionName.slice(0,120)}`:institution.rows[0].name;
    destination=medicalInstitutionName;
  } else if (requestCategory==='daycare') destination='日照';
  else if (!destination) return res.status(400).json({message:'請填寫目的地。'});
  const caseNo=['official_business','daycare'].includes(requestCategory)?'':String(body.caseNo||'').trim().slice(0,80);
  if (!['official_business','daycare'].includes(requestCategory)&&!caseNo) return res.status(400).json({message:'請填寫住民案號。'});
  const legs=validateRequestLegs([{legType:'outbound',startTime,endTime,departureLocation:'',destination,passengerCount}],null);
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const found=await client.query('SELECT * FROM travel_requests WHERE request_no=$1 FOR UPDATE',[req.params.requestNo]);
    const current=found.rows[0];
    if (!current||current.status!=='pending_correction') throw new Error('此派車單目前沒有待補正資料。');
    const dispatchRows=await client.query('SELECT * FROM dispatches WHERE request_id=$1 ORDER BY id DESC LIMIT 1 FOR UPDATE',[current.id]);
    let dispatch=dispatchRows.rows[0];
    if (dispatch&& !['pending_assignment','cancelled','rejected'].includes(dispatch.dispatch_status)) throw new Error('已安排派車的案件無法補件。');
    if (dispatch) {
      const linked=await client.query(`SELECT 1 FROM dispatch_legs dl JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=dl.id AND eld.active=TRUE
        JOIN execution_legs el ON el.id=eld.execution_leg_id JOIN executions e ON e.id=el.execution_id
        WHERE dl.dispatch_id=$1 AND e.status IN ('assigned','in_progress') LIMIT 1`,[dispatch.id]);
      if (linked.rows.length) throw new Error('已有執行中的行程，無法補件。');
    }
    const updated=await client.query(`UPDATE travel_requests SET requester_name=$1,unit_id=$2,booking_type=$3,purpose=$4,
      start_time=$5,end_time=$6,departure_location='',destination=$7,passenger_count=$8,status='submitted',correction_reason=NULL,
      request_category=$9,trip_type=$10,has_infectious_disease=$11,self_drive_driver_name=$12,requested_vehicle_type=$13,
      resident_name=$14,medical_institution_id=$15,medical_institution_name=$16,payment_type=$17,case_no=$18,notes=$19,updated_at=NOW()
      WHERE id=$20 RETURNING *`,[requesterName,unitId,bookingType,bookingCategoryLabels.get(requestCategory),startTime,endTime,destination,passengerCount,
      requestCategory,tripType,['official_business','daycare'].includes(requestCategory)?false:Boolean(body.hasInfectiousDisease),
      bookingType==='self_drive'?String(body.selfDriveDriverName||'').trim():null,requestedVehicleType,residentName,medicalInstitutionId,
      medicalInstitutionName,paymentType,caseNo,String(body.notes||'').trim().slice(0,500),current.id]);
    const requestLeg=await client.query(`INSERT INTO travel_request_legs (request_id,leg_type,start_time,end_time,departure_location,destination,passenger_count)
      VALUES ($1,'outbound',$2,$3,'',$4,$5) ON CONFLICT (request_id,leg_type) DO UPDATE SET start_time=EXCLUDED.start_time,end_time=EXCLUDED.end_time,
      departure_location=EXCLUDED.departure_location,destination=EXCLUDED.destination,passenger_count=EXCLUDED.passenger_count RETURNING id`,
      [current.id,startTime,endTime,destination,passengerCount]);
    if (!dispatch) {
      dispatch=(await client.query(`INSERT INTO dispatches (request_id,dispatch_status,trip_status,notes) VALUES ($1,'pending_assignment','pending_assignment','') RETURNING *`,[current.id])).rows[0];
    } else {
      dispatch=(await client.query(`UPDATE dispatches SET vehicle_id=NULL,driver_person_id=NULL,assigned_driver_name=NULL,scheduled_start_time=NULL,scheduled_end_time=NULL,
        dispatch_status='pending_assignment',trip_status='pending_assignment',updated_at=NOW() WHERE id=$1 RETURNING *`,[dispatch.id])).rows[0];
    }
    const dispatchLeg=await client.query(`INSERT INTO dispatch_legs (dispatch_id,leg_type,scheduled_start_time,scheduled_end_time,departure_location,destination)
      VALUES ($1,'outbound',$2,$3,'',$4) ON CONFLICT (dispatch_id,leg_type) DO UPDATE SET scheduled_start_time=EXCLUDED.scheduled_start_time,
      scheduled_end_time=EXCLUDED.scheduled_end_time,departure_location=EXCLUDED.departure_location,destination=EXCLUDED.destination,updated_at=NOW() RETURNING id`,
      [dispatch.id,startTime,endTime,destination]);
    await client.query('INSERT INTO dispatch_leg_requests (dispatch_leg_id,travel_request_leg_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',[dispatchLeg.rows[0].id,requestLeg.rows[0].id]);
    await client.query(`INSERT INTO audit_logs (entity_type,entity_id,action,actor,details,notes) VALUES ('request',$1,'public_resubmit','public-booking',$2,'')`,
      [Number(current.id),JSON.stringify({requestNo:current.request_no,status:'submitted'})]);
    await client.query('COMMIT');
    res.json(normalizeRequest(updated.rows[0]));
  } catch(error) {
    await client.query('ROLLBACK');
    const conflict=error.message?.includes('待補正')||error.message?.includes('無法補件')||error.message?.includes('執行中的行程');
    res.status(conflict?409:400).json({message:error.message||'補件送出失敗。'});
  } finally { client.release(); }
});

app.use('/api', requireAuthentication);

app.post('/api/admin/reset-test-data', requireRoles('admin'), async (req, res) => {
  if (req.body?.confirmation !== '重置測試資料') {
    return res.status(400).json({ message: '請輸入「重置測試資料」後再執行重置。' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`TRUNCATE TABLE
      travel_requests,
      travel_request_legs,
      dispatches,
      dispatch_legs,
      dispatch_leg_requests,
      executions,
      execution_legs,
      execution_leg_dispatches,
      execution_leg_shares,
      driver_leave_requests,
      driver_overtime_records,
      notifications,
      maintenance_records,
      mileage_records,
      incident_reports,
      audit_logs,
      daily_document_counters
      RESTART IDENTITY CASCADE`);
    await client.query('ALTER SEQUENCE IF EXISTS execution_number_seq RESTART WITH 1');
    await client.query('COMMIT');
    res.json({ message: '測試資料已重置。主檔、帳號及角色均已保留。' });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Failed to reset test data:', error);
    res.status(500).json({ message: '重置測試資料失敗，資料未完成清除。請稍後再試。' });
  } finally {
    client.release();
  }
});

const canManageDriverRecords = (req) => hasRole(req.authUser, 'admin', 'administrative_admin');
const driverRecordScope = (req) => canManageDriverRecords(req) ? { clause: '', params: [] } : { clause: 'driver_person_id = $1', params: [req.authUser.personId] };
const driverEligibilitySql = `EXISTS (
  SELECT 1 FROM accounts a WHERE a.person_id=p.id AND a.status='active' AND (
    EXISTS (SELECT 1 FROM account_roles ar JOIN roles r ON r.id=ar.role_id WHERE ar.account_id=a.id AND r.code='driver')
    OR (a.role_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM account_roles ar WHERE ar.account_id=a.id)
      AND EXISTS (SELECT 1 FROM roles r WHERE r.id=a.role_id AND r.code='driver'))
  )
)`;

const driverLeaveTypes = new Set(['特休', '補休', '事假', '病假', '公假', '婚假', '喪假', '其他']);
const driverOvertimeTypes = new Set(['平日加班', '假日加班']);
const validAttendanceYear = (value) => Number.isInteger(Number(value)) && Number(value) >= 2000 && Number(value) <= 2100;

app.get('/api/driver-leaves', requireRoles('admin', 'administrative_admin', 'driver'), async (req, res) => {
  try {
    const scope = driverRecordScope(req);
    const rows = await query(`SELECT l.*,p.name AS driver_name,s.name AS substitute_name
      FROM driver_leave_requests l JOIN persons p ON p.id=l.driver_person_id
      LEFT JOIN persons s ON s.id=l.substitute_person_id
      ${scope.clause ? `WHERE ${scope.clause}` : ''} ORDER BY l.start_date DESC,l.id DESC`, scope.params);
    res.json(rows.rows);
  } catch (error) { res.status(500).json({ message: '讀取請假紀錄失敗。' }); }
});

app.post('/api/driver-leaves', requireRoles('admin', 'driver'), async (req, res) => {
  const manager = canManageDriverRecords(req);
  const driverId = manager ? req.body?.driverPersonId : req.authUser.personId;
  const { leaveType, leaveDate, leaveHours, startTime, endTime, substitutePersonId } = req.body || {};
  const hours = Number(leaveHours);
  if (!driverId || !leaveDate || !startTime || !endTime || !driverLeaveTypes.has(leaveType)) return res.status(400).json({ message: '請填寫駕駛、假別、請假日期與起訖時間。' });
  if (!Number.isFinite(hours) || hours <= 0 || hours > 24) return res.status(400).json({ message: '請假時數必須大於 0 且不超過 24 小時。' });
  if (String(endTime) <= String(startTime)) return res.status(400).json({ message: '結束時間必須晚於開始時間；跨日請假請分日登錄。' });
  try {
    const driver = await query(`SELECT p.id FROM persons p WHERE p.id=$1 AND p.status='active' AND ${driverEligibilitySql}`, [driverId]);
    if (!driver.rows[0]) return res.status(400).json({ message: '請選擇有效的在職駕駛。' });
    if (substitutePersonId) {
      const substitute = await query(`SELECT p.id FROM persons p WHERE p.id=$1 AND p.status='active' AND ${driverEligibilitySql}`, [Number(substitutePersonId)]);
      if (!substitute.rows[0]) return res.status(400).json({ message: '代理人必須是有效的在職駕駛。' });
    }
    const created = await query(`INSERT INTO driver_leave_requests
      (driver_person_id,start_date,end_date,leave_type,leave_hours,start_time,end_time,substitute_person_id,reason,created_by_account_id)
      VALUES ($1,$2,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [driverId,leaveDate,leaveType,hours,startTime,endTime,substitutePersonId ? Number(substitutePersonId) : null,'',req.authUser.id]);
    res.status(201).json(created.rows[0]);
  } catch (error) { res.status(500).json({ message: '建立請假紀錄失敗。' }); }
});

app.patch('/api/driver-leaves/:id/review', requireRoles('admin', 'administrative_admin'), async (req, res) => {
  const { status, reviewReason = '' } = req.body || {};
  if (!['approved', 'rejected'].includes(status)) return res.status(400).json({ message: '審核狀態無效。' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT *, EXTRACT(YEAR FROM start_date)::int AS leave_year FROM driver_leave_requests WHERE id=$1 FOR UPDATE', [req.params.id]);
    const leave = found.rows[0];
    if (!leave) { await client.query('ROLLBACK'); return res.status(404).json({ message: '找不到請假紀錄。' }); }
    if (leave.status !== 'pending') { await client.query('ROLLBACK'); return res.status(409).json({ message: '此請假紀錄已處理。' }); }
    await client.query('SELECT id FROM persons WHERE id=$1 FOR UPDATE', [leave.driver_person_id]);
    if (status === 'approved' && ['特休', '補休'].includes(leave.leave_type)) {
      const year = Number(leave.leave_year);
      const leaveYearStart = `${year}-01-01`;
      const nextYearStart = `${year + 1}-01-01`;
      if (leave.leave_type === '特休') {
        const allowance = await client.query('SELECT allotted_hours FROM driver_leave_allowances WHERE driver_person_id=$1 AND leave_year=$2 FOR UPDATE', [leave.driver_person_id,year]);
        if (!allowance.rows[0]) { await client.query('ROLLBACK'); return res.status(409).json({ message: `尚未設定 ${year} 年特休額度，無法核准。` }); }
        const used = await client.query(`SELECT COALESCE(SUM(leave_hours),0)::numeric AS hours FROM driver_leave_requests
          WHERE driver_person_id=$1 AND leave_type='特休' AND status='approved' AND start_date >= $2 AND start_date < $3`, [leave.driver_person_id,leaveYearStart,nextYearStart]);
        const remaining = Number(allowance.rows[0].allotted_hours) - Number(used.rows[0].hours);
        if (Number(leave.leave_hours) > remaining) { await client.query('ROLLBACK'); return res.status(409).json({ message: `特休餘額不足；${year} 年目前剩餘 ${Math.max(0,remaining).toFixed(2)} 小時。` }); }
      } else {
        const balance = await client.query(`SELECT
          COALESCE((SELECT SUM(hours) FROM driver_overtime_records WHERE driver_person_id=$1 AND status='approved' AND work_date >= $2 AND work_date < $3),0)
          - COALESCE((SELECT SUM(leave_hours) FROM driver_leave_requests WHERE driver_person_id=$1 AND leave_type='補休' AND status='approved' AND start_date >= $2 AND start_date < $3),0) AS hours`, [leave.driver_person_id,leaveYearStart,nextYearStart]);
        const remaining = Number(balance.rows[0].hours);
        if (Number(leave.leave_hours) > remaining) { await client.query('ROLLBACK'); return res.status(409).json({ message: `加班補休餘額不足；${year} 年目前剩餘 ${Math.max(0,remaining).toFixed(2)} 小時。` }); }
      }
    }
    const updated = await client.query(`UPDATE driver_leave_requests SET status=$1,reviewed_by_account_id=$2,reviewed_at=NOW(),review_reason=$3,updated_at=NOW() WHERE id=$4 RETURNING *`, [status,req.authUser.id,String(reviewReason).trim(),req.params.id]);
    await client.query('COMMIT');
    res.json(updated.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Failed to review driver leave:', error);
    res.status(500).json({ message: '處理請假審核失敗。' });
  } finally { client.release(); }
});

app.get('/api/driver-overtime', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  try {
    const scope = driverRecordScope(req);
    const result = await query(`SELECT o.*,p.name AS driver_name,e.execution_no FROM driver_overtime_records o JOIN persons p ON p.id=o.driver_person_id LEFT JOIN executions e ON e.id=o.execution_id ${scope.clause ? `WHERE ${scope.clause}` : ''} ORDER BY work_date DESC,o.id DESC`, scope.params);
    res.json(result.rows);
  } catch (error) { res.status(500).json({ message: '讀取加班紀錄失敗。' }); }
});

app.get('/api/driver-overtime/summary', requireRoles('admin', 'administrative_admin'), async (req, res) => {
  try {
    const { startDate, endDate, driverPersonId } = req.query;
    const result = await query(`SELECT o.driver_person_id,p.name AS driver_name,COUNT(*)::int AS record_count,SUM(o.hours)::numeric(8,2) AS total_hours FROM driver_overtime_records o JOIN persons p ON p.id=o.driver_person_id WHERE o.status='approved' AND ($1::date IS NULL OR o.work_date >= $1::date) AND ($2::date IS NULL OR o.work_date <= $2::date) AND ($3::int IS NULL OR o.driver_person_id=$3::int) GROUP BY o.driver_person_id,p.name ORDER BY p.name`, [startDate || null,endDate || null,driverPersonId || null]);
    res.json(result.rows);
  } catch (error) { res.status(500).json({ message: '讀取加班統計失敗。' }); }
});

app.get('/api/driver-attendance', requireRoles('admin', 'administrative_admin', 'driver'), async (req, res) => {
  const year = Number(req.query.year);
  if (!validAttendanceYear(year)) return res.status(400).json({ message: '請提供有效年度。' });
  const start = `${year}-01-01`, end = `${year + 1}-01-01`;
  try {
    const result = await query(`SELECT p.id AS driver_person_id,p.name AS driver_name,
        COALESCE(a.allotted_hours,0)::numeric(8,2) AS special_leave_allotted,
        COALESCE(l.special_leave_used,0)::numeric(8,2) AS special_leave_used,
        GREATEST(COALESCE(a.allotted_hours,0)-COALESCE(l.special_leave_used,0),0)::numeric(8,2) AS special_leave_remaining,
        COALESCE(l.total_leave_hours,0)::numeric(8,2) AS total_leave_hours,
        COALESCE(l.comp_leave_used,0)::numeric(8,2) AS comp_leave_used,
        COALESCE(o.overtime_hours,0)::numeric(8,2) AS overtime_hours,
        GREATEST(COALESCE(o.overtime_hours,0)-COALESCE(l.comp_leave_used,0),0)::numeric(8,2) AS overtime_remaining
      FROM persons p
      LEFT JOIN driver_leave_allowances a ON a.driver_person_id=p.id AND a.leave_year=$1
      LEFT JOIN (SELECT driver_person_id,
        SUM(leave_hours) FILTER (WHERE leave_type='特休') AS special_leave_used,
        SUM(leave_hours) FILTER (WHERE leave_type='補休') AS comp_leave_used,
        SUM(leave_hours) AS total_leave_hours
        FROM driver_leave_requests WHERE status='approved' AND start_date >= $2 AND start_date < $3 GROUP BY driver_person_id) l ON l.driver_person_id=p.id
      LEFT JOIN (SELECT driver_person_id,SUM(hours) AS overtime_hours FROM driver_overtime_records
        WHERE status='approved' AND work_date >= $2 AND work_date < $3 GROUP BY driver_person_id) o ON o.driver_person_id=p.id
      WHERE ${driverEligibilitySql} AND p.status='active' AND ($4::integer IS NULL OR p.id=$4) ORDER BY p.name,p.id`, [year,start,end,canManageDriverRecords(req) ? null : req.authUser.personId]);
    res.json(result.rows);
  } catch (error) { res.status(500).json({ message: '讀取駕駛差勤統計失敗。' }); }
});

app.put('/api/driver-attendance/allowance', requireRoles('admin', 'administrative_admin'), async (req, res) => {
  const { driverPersonId, year, allottedHours } = req.body || {};
  const numericYear = Number(year), hours = Number(allottedHours), driverId = Number(driverPersonId);
  if (!Number.isInteger(driverId) || driverId < 1 || !validAttendanceYear(numericYear) || !Number.isFinite(hours) || hours < 0 || hours > 9999) return res.status(400).json({ message: '請提供有效駕駛、年度與特休時數。' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const driver = await client.query(`SELECT p.id FROM persons p WHERE p.id=$1 AND p.status='active' AND ${driverEligibilitySql} FOR UPDATE`, [driverId]);
    if (!driver.rows[0]) { await client.query('ROLLBACK'); return res.status(400).json({ message: '請選擇有效的在職駕駛。' }); }
    const used = await client.query(`SELECT COALESCE(SUM(leave_hours),0)::numeric AS hours FROM driver_leave_requests
      WHERE driver_person_id=$1 AND leave_type='特休' AND status='approved' AND start_date >= $2 AND start_date < $3`, [driverId,`${numericYear}-01-01`,`${numericYear + 1}-01-01`]);
    if (hours < Number(used.rows[0].hours)) { await client.query('ROLLBACK'); return res.status(409).json({ message: `特休額度不可低於已核准使用的 ${Number(used.rows[0].hours).toFixed(2)} 小時。` }); }
    const saved = await client.query(`INSERT INTO driver_leave_allowances (driver_person_id,leave_year,allotted_hours,updated_by_account_id)
      VALUES ($1,$2,$3,$4) ON CONFLICT (driver_person_id,leave_year) DO UPDATE SET allotted_hours=EXCLUDED.allotted_hours,updated_by_account_id=EXCLUDED.updated_by_account_id,updated_at=NOW() RETURNING *`, [driverId,numericYear,hours,req.authUser.id]);
    await client.query('COMMIT');
    res.json(saved.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    res.status(500).json({ message: '儲存特休額度失敗。' });
  } finally { client.release(); }
});

app.post('/api/driver-overtime', requireRoles('admin', 'driver'), async (req, res) => {
  const manager = canManageDriverRecords(req);
  const driverId = manager ? req.body?.driverPersonId : req.authUser.personId;
  const { overtimeType, workDate, startTime, endTime, hours, reason, executionId } = req.body || {};
  const numericHours = Number(hours);
  if (!driverId || !executionId || !workDate || !startTime || !endTime || !String(reason || '').trim() || !driverOvertimeTypes.has(overtimeType)) return res.status(400).json({ message: '\u8acb\u9078\u64c7\u5df2\u5b8c\u6210\u57f7\u884c\u55ae\uff0c\u4e26\u586b\u5beb\u99d5\u99db\u3001\u52a0\u73ed\u65e5\u671f\u8207\u8d77\u8fc4\u6642\u9593\u53ca\u4e8b\u7531\u3002' });
  if (!Number.isFinite(numericHours) || numericHours <= 0 || numericHours > 24) return res.status(400).json({ message: '\u52a0\u73ed\u6642\u6578\u5fc5\u9808\u5927\u65bc 0 \u4e14\u4e0d\u5f97\u8d85\u904e 24 \u5c0f\u6642\u3002' });
  if (String(endTime) <= String(startTime)) return res.status(400).json({ message: '\u7d50\u675f\u6642\u9593\u5fc5\u9808\u665a\u65bc\u958b\u59cb\u6642\u9593\u3002' });
  try {
    const person = await query(`SELECT p.id FROM persons p WHERE p.id=$1 AND p.status='active' AND ${driverEligibilitySql}`, [driverId]);
    if (!person.rows[0]) return res.status(400).json({ message: '\u8acb\u9078\u64c7\u6709\u6548\u7684\u5728\u8077\u99d5\u99db\u3002' });
    const linkedExecution = await query(`SELECT e.id,
        EXISTS (SELECT 1 FROM execution_legs el WHERE el.execution_id=e.id AND el.driver_person_id=$2 AND el.scheduled_start_time::date=$3::date) AS driver_matches,
        (SELECT MIN(dl.dispatch_id) FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id WHERE el.execution_id=e.id) AS dispatch_id,
        (SELECT COUNT(DISTINCT dl.dispatch_id) FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id WHERE el.execution_id=e.id) AS dispatch_count
      FROM executions e WHERE e.id=$1 AND e.status='completed'`, [Number(executionId), Number(driverId), workDate]);
    if (!linkedExecution.rows[0] || linkedExecution.rows[0].driver_matches !== true) return res.status(400).json({ message: '\u6240\u9078\u57f7\u884c\u55ae\u5fc5\u9808\u5df2\u5b8c\u6210\uff0c\u4e14\u5305\u542b\u8a72\u99d5\u99db\u5728\u52a0\u73ed\u65e5\u671f\u7684\u884c\u7a0b\u3002' });
    const starts = `${workDate} ${startTime}:00`, ends = `${workDate} ${endTime}:00`;
    const dispatchId = Number(linkedExecution.rows[0].dispatch_count) === 1 ? linkedExecution.rows[0].dispatch_id : null;
    const created = await query(`INSERT INTO driver_overtime_records (driver_person_id,dispatch_id,execution_id,work_date,start_time,end_time,hours,reason,overtime_type,created_by_account_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`, [driverId,dispatchId,Number(executionId),workDate,starts,ends,numericHours,String(reason).trim(),overtimeType,req.authUser.id]);
    res.status(201).json(created.rows[0]);
  } catch (error) { res.status(500).json({ message: '\u5efa\u7acb\u52a0\u73ed\u7d00\u9304\u5931\u6557\u3002' }); }
});

app.patch('/api/driver-overtime/:id/link', requireRoles('admin', 'administrative_admin'), async (req, res) => {
  const executionId = Number(req.body?.executionId);
  if (!Number.isInteger(executionId) || executionId < 1) return res.status(400).json({ message: '\u8acb\u9078\u64c7\u57f7\u884c\u55ae\u3002' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const overtime = await client.query('SELECT * FROM driver_overtime_records WHERE id=$1 FOR UPDATE', [req.params.id]);
    if (!overtime.rows[0]) { await client.query('ROLLBACK'); return res.status(404).json({ message: '\u627e\u4e0d\u5230\u52a0\u73ed\u7d00\u9304\u3002' }); }
    const row = overtime.rows[0];
    const linked = await client.query(`SELECT e.id,
        EXISTS (SELECT 1 FROM execution_legs el WHERE el.execution_id=e.id AND el.driver_person_id=$2 AND el.scheduled_start_time::date=$3::date) AS driver_matches,
        (SELECT MIN(dl.dispatch_id) FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id WHERE el.execution_id=e.id) AS dispatch_id,
        (SELECT COUNT(DISTINCT dl.dispatch_id) FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id WHERE el.execution_id=e.id) AS dispatch_count
      FROM executions e WHERE e.id=$1 AND e.status='completed' FOR UPDATE`, [executionId,row.driver_person_id,row.work_date]);
    if (!linked.rows[0] || linked.rows[0].driver_matches !== true) { await client.query('ROLLBACK'); return res.status(400).json({ message: '\u6240\u9078\u57f7\u884c\u55ae\u5fc5\u9808\u5df2\u5b8c\u6210\uff0c\u4e14\u5305\u542b\u8a72\u99d5\u99db\u5728\u52a0\u73ed\u65e5\u671f\u7684\u884c\u7a0b\u3002' }); }
    const dispatchId = Number(linked.rows[0].dispatch_count) === 1 ? linked.rows[0].dispatch_id : null;
    const updated = await client.query('UPDATE driver_overtime_records SET execution_id=$1,dispatch_id=$2,updated_at=NOW() WHERE id=$3 RETURNING *', [executionId,dispatchId,req.params.id]);
    await client.query('COMMIT');
    res.json(updated.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    res.status(500).json({ message: '\u52a0\u73ed\u7d00\u9304\u95dc\u806f\u57f7\u884c\u55ae\u5931\u6557\u3002' });
  } finally { client.release(); }
});

app.patch('/api/driver-overtime/:id/review', requireRoles('admin', 'administrative_admin'), async (req, res) => {
  const { status, reviewReason = '' } = req.body || {};
  if (!['approved', 'rejected'].includes(status)) return res.status(400).json({ message: '審核狀態無效。' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT * FROM driver_overtime_records WHERE id=$1 FOR UPDATE', [req.params.id]);
    const overtime = found.rows[0];
    if (!overtime) { await client.query('ROLLBACK'); return res.status(404).json({ message: '找不到加班紀錄。' }); }
    if (overtime.status !== 'pending') { await client.query('ROLLBACK'); return res.status(409).json({ message: '此加班紀錄已處理。' }); }
    await client.query('SELECT id FROM persons WHERE id=$1 FOR UPDATE', [overtime.driver_person_id]);
    const updated = await client.query(`UPDATE driver_overtime_records SET status=$1,reviewed_by_account_id=$2,reviewed_at=NOW(),review_reason=$3,updated_at=NOW() WHERE id=$4 RETURNING *`, [status,req.authUser.id,String(reviewReason).trim(),req.params.id]);
    await client.query('COMMIT');
    res.json(updated.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    res.status(500).json({ message: '處理加班審核失敗。' });
  } finally { client.release(); }
});

app.get('/api/roles', requireRoles('admin'), async (_req, res) => {
  try {
    const result = await query("SELECT * FROM roles WHERE code IN ('admin','administrative_admin','dispatcher','driver') ORDER BY id ASC");
    res.json(result.rows);
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.get('/api/units', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (_req, res) => {
  try {
    const result = await query('SELECT id, name, status, created_at, updated_at FROM units ORDER BY id ASC');
    res.json(result.rows);
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.post('/api/units', requireRoles('admin', 'administrative_admin'), async (req, res) => {
  const name = String(req.body?.name || '').trim();
  const legacyCode = req.body?.code ? String(req.body.code).trim() : null;
  const legacyType = req.body?.unitType || null;
  if (!name) return res.status(400).json({ message: 'name is required' });
  try {
    const result = await query('INSERT INTO units (code,name,unit_type,status) VALUES ($1,$2,$3,$4) RETURNING *', [legacyCode,name,legacyType,req.body?.status || 'active']);
    res.status(201).json(result.rows[0]);
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.patch('/api/units/:id', requireRoles('admin', 'administrative_admin'), async (req, res) => {
  const updates = getProvidedFields(req.body || {}, { name: ['name', (value) => String(value).trim()], status: ['status'], isDriver: ['is_driver', (value) => Boolean(value)] });
  if (!Object.keys(updates).length) return res.status(400).json({ message: 'no unit fields provided' });
  if (updates.name === '') return res.status(400).json({ message: 'name cannot be empty' });
  if (Object.hasOwn(updates, 'status') && !['active', 'disabled'].includes(updates.status)) return res.status(400).json({ message: 'status must be active or disabled' });
  try {
    const currentResult = await query('SELECT * FROM units WHERE id=$1', [req.params.id]);
    const current = currentResult.rows[0];
    if (!current) return res.status(404).json({ message: 'unit not found' });
    if (updates.status === 'disabled' && current.status !== 'disabled') {
      const relations = await query(`SELECT
        (SELECT COUNT(*)::int FROM persons WHERE unit_id=$1 AND status='active') AS persons,
        (SELECT COUNT(*)::int FROM vehicles WHERE owner_unit_id=$1 AND status!='disabled') AS vehicles,
        (SELECT COUNT(*)::int FROM travel_requests WHERE unit_id=$1 AND status NOT IN ('completed','cancelled','rejected')) AS open_requests`, [req.params.id]);
      if (relations.rows[0].persons || relations.rows[0].vehicles || relations.rows[0].open_requests) return res.status(409).json({ message: 'unit still has active records' });
    }
    const updated = await updateRecord('units', req.params.id, updates);
    await writeMasterDataAudit(req, 'unit', req.params.id, updates.status ? (updates.status === 'disabled' ? 'deactivate' : 'reactivate') : 'update', current, updated);
    res.json(updated);
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.get('/api/medical-institutions', requireRoles('admin', 'administrative_admin'), async (_req, res) => {
  try {
    const result = await query('SELECT id,name,status,created_at,updated_at FROM medical_institutions ORDER BY name,id');
    res.json(result.rows);
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.post('/api/medical-institutions', requireRoles('admin', 'administrative_admin'), async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ message: 'name is required' });
  try {
    const created = await query('INSERT INTO medical_institutions (name) VALUES ($1) RETURNING *', [name]);
    res.status(201).json(created.rows[0]);
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ message: 'medical institution already exists' });
    res.status(500).json({ message: error.message });
  }
});

app.patch('/api/medical-institutions/:id', requireRoles('admin', 'administrative_admin'), async (req, res) => {
  const updates = getProvidedFields(req.body || {}, {
    name: ['name', (value) => String(value).trim()],
    status: ['status'],
  });
  if (!Object.keys(updates).length) return res.status(400).json({ message: 'no medical institution fields provided' });
  if (updates.name === '') return res.status(400).json({ message: 'name cannot be empty' });
  if (updates.status && !['active', 'disabled'].includes(updates.status)) return res.status(400).json({ message: 'status must be active or disabled' });
  try {
    const result = await updateRecord('medical_institutions', req.params.id, updates);
    if (!result) return res.status(404).json({ message: 'medical institution not found' });
    res.json(result);
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ message: 'medical institution already exists' });
    res.status(500).json({ message: error.message });
  }
});

app.get('/api/persons', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  try {
    const result = await query(`SELECT p.id, p.name, p.status,
      ${driverEligibilitySql} AS is_eligible_driver,
      p.self_driving_eligible, p.created_at, p.updated_at FROM persons p ORDER BY p.id ASC`);
    res.json(result.rows);
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.post('/api/persons', requireRoles('admin', 'administrative_admin'), async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ message: 'name is required' });
  try {
    const result = await query(`INSERT INTO persons (name,unit_id,phone,email,self_driving_eligible,status)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [name,req.body?.unitId || null,req.body?.phone || null,req.body?.email || null,Boolean(req.body?.selfDrivingEligible),req.body?.status || 'active']);
    res.status(201).json(result.rows[0]);
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.patch('/api/persons/:id', requireRoles('admin', 'administrative_admin'), async (req, res) => {
  const updates = getProvidedFields(req.body || {}, { name: ['name', (value) => String(value).trim()], status: ['status'] });
  if (!Object.keys(updates).length) return res.status(400).json({ message: 'no person fields provided' });
  if (updates.name === '') return res.status(400).json({ message: 'name cannot be empty' });
  if (Object.hasOwn(updates, 'status') && !['active', 'disabled'].includes(updates.status)) return res.status(400).json({ message: 'status must be active or disabled' });
  try {
    const currentResult = await query('SELECT * FROM persons WHERE id=$1', [req.params.id]);
    const current = currentResult.rows[0];
    if (!current) return res.status(404).json({ message: 'person not found' });
    if (updates.status === 'disabled') {
      const dispatch = await query("SELECT 1 FROM dispatches WHERE driver_person_id=$1 AND dispatch_status IN ('assigned','in_progress') LIMIT 1", [req.params.id]);
      if (dispatch.rows.length) return res.status(409).json({ message: 'person has an active dispatch' });
    }
    const updated = await updateRecord('persons', req.params.id, updates);
    await writeMasterDataAudit(req, 'person', req.params.id, updates.status ? (updates.status === 'disabled' ? 'deactivate' : 'reactivate') : 'update', current, updated);
    if (updates.status === 'disabled') {
      const linked = await query("UPDATE accounts SET status='disabled',updated_at=NOW() WHERE person_id=$1 AND status='active' RETURNING id", [req.params.id]);
      for (const account of linked.rows) await writeMasterDataAudit(req, 'account', account.id, 'deactivate', { status: 'active' }, { status: 'disabled' });
    }
    res.json(updated);
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.get('/api/accounts', requireRoles('admin'), async (_req, res) => {
  try {
    const result = await query(`SELECT a.id,a.username,a.email,a.person_id,a.status,a.created_at,a.updated_at,
      p.name AS person_name,
      COALESCE((SELECT array_agg(r.id ORDER BY r.id) FROM roles r WHERE r.id IN (SELECT role_id FROM account_roles WHERE account_id=a.id UNION SELECT role_id FROM accounts WHERE id=a.id AND role_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM account_roles WHERE account_id=a.id))), '{}') AS role_ids,
      COALESCE((SELECT array_agg(r.name ORDER BY r.id) FROM roles r WHERE r.id IN (SELECT role_id FROM account_roles WHERE account_id=a.id UNION SELECT role_id FROM accounts WHERE id=a.id AND role_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM account_roles WHERE account_id=a.id))), '{}') AS role_names,
      COALESCE((SELECT string_agg(r.name, ' / ' ORDER BY r.id) FROM roles r WHERE r.id IN (SELECT role_id FROM account_roles WHERE account_id=a.id UNION SELECT role_id FROM accounts WHERE id=a.id AND role_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM account_roles WHERE account_id=a.id))), '') AS role_name
      FROM accounts a LEFT JOIN persons p ON p.id=a.person_id ORDER BY a.id`);
    res.json(result.rows);
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.post('/api/accounts', requireRoles('admin'), async (req, res) => {
  const { username, email, password, roleIds, personId = null, status = 'active' } = req.body || {};
  const normalizedRoleIds = Array.isArray(roleIds) ? [...new Set(roleIds.map(Number))] : [];
  if (!username || !email || !password || !normalizedRoleIds.length || password.length < 8 || password.length > 128) return res.status(400).json({ message: 'username, email, roles and an 8-128 character password are required' });
  try {
    const roleResult = await query("SELECT id,code FROM roles WHERE id=ANY($1::int[]) AND code IN ('admin','administrative_admin','dispatcher','driver')", [normalizedRoleIds]);
    if (roleResult.rows.length !== normalizedRoleIds.length) return res.status(400).json({ message: 'one or more roles are unavailable' });
    if (roleResult.rows.some((role) => role.code === 'driver') && !personId) return res.status(400).json({ message: 'a person is required for the driver role' });
    if (personId) {
      const person = await query("SELECT status FROM persons WHERE id=$1", [Number(personId)]);
      if (!person.rows[0] || person.rows[0].status !== 'active') return res.status(400).json({ message: 'an active person is required' });
    }
    const hash = await bcrypt.hash(password, 12);
    const client = await pool.connect();
    let accountId;
    try {
      await client.query('BEGIN');
      const inserted = await client.query(`INSERT INTO accounts (username,email,password_hash,person_id,status) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [username.trim(),email.trim().toLowerCase(),hash,personId ? Number(personId) : null,status]);
      accountId = inserted.rows[0].id;
      for (const roleId of normalizedRoleIds) await client.query('INSERT INTO account_roles (account_id,role_id) VALUES ($1,$2)', [accountId,roleId]);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
    res.status(201).json(safeUser(await findSessionUser(accountId)));
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ message: 'username or email already exists' });
    res.status(500).json({ message: error.message });
  }
});

app.patch('/api/accounts/:id', requireRoles('admin'), async (req, res) => {
  const { roleIds, personId, status, password } = req.body || {};
  const updates = getProvidedFields(req.body || {}, {
    username: ['username', (value) => String(value).trim()],
    email: ['email', (value) => String(value).trim().toLowerCase()],
    personId: ['person_id', (value) => value === '' || value === null ? null : Number(value)],
    status: ['status'],
  });
  const hasRoles = Object.hasOwn(req.body || {}, 'roleIds');
  const nextRoleIds = hasRoles && Array.isArray(roleIds) ? [...new Set(roleIds.map(Number))] : null;
  if (password !== undefined && (typeof password !== 'string' || password.length < 8 || password.length > 128)) return res.status(400).json({ message: 'password must be 8-128 characters' });
  if (!Object.keys(updates).length && !hasRoles && password === undefined) return res.status(400).json({ message: 'no account fields provided' });
  if (updates.username === '' || updates.email === '') return res.status(400).json({ message: 'username and email cannot be empty' });
  if (updates.status && !['active','disabled'].includes(updates.status)) return res.status(400).json({ message: 'status must be active or disabled' });
  if (hasRoles && !nextRoleIds?.length) return res.status(400).json({ message: 'at least one role is required' });
  try {
    const currentResult = await query('SELECT * FROM accounts WHERE id=$1', [req.params.id]);
    const current = currentResult.rows[0];
    if (!current) return res.status(404).json({ message: 'account not found' });
    if (updates.status === 'disabled' && Number(current.id) === Number(req.authUser.id)) return res.status(409).json({ message: 'cannot disable the current account' });
    const currentRoles = await query(`SELECT id,code FROM roles WHERE id IN (
      SELECT role_id FROM account_roles WHERE account_id=$1
      UNION SELECT role_id FROM accounts WHERE id=$1 AND role_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM account_roles WHERE account_id=$1)
    )`, [req.params.id]);
    const roles = hasRoles ? await query("SELECT id,code FROM roles WHERE id=ANY($1::int[]) AND code IN ('admin','administrative_admin','dispatcher','driver')", [nextRoleIds]) : currentRoles;
    if (hasRoles && roles.rows.length !== nextRoleIds.length) return res.status(400).json({ message: 'one or more roles are unavailable' });
    const effectivePersonId = Object.hasOwn(updates,'person_id') ? updates.person_id : current.person_id;
    const effectiveStatus = updates.status || current.status;
    if (roles.rows.some((role) => role.code === 'driver') && !effectivePersonId) return res.status(400).json({ message: 'a person is required for the driver role' });
    if (effectivePersonId && effectiveStatus === 'active') {
      const person = await query("SELECT status FROM persons WHERE id=$1", [effectivePersonId]);
      if (!person.rows[0] || person.rows[0].status !== 'active') return res.status(400).json({ message: 'an active person is required for an active account' });
    }
    const beforeHasAdmin = currentRoles.rows.some((role) => role.code === 'admin') && current.status === 'active';
    const afterHasAdmin = roles.rows.some((role) => role.code === 'admin') && effectiveStatus === 'active';
    if (beforeHasAdmin && !afterHasAdmin) {
      const otherAdmins = await query(`SELECT COUNT(DISTINCT a.id)::int AS count FROM accounts a WHERE a.status='active' AND a.id!=$1 AND EXISTS (
        SELECT 1 FROM roles r WHERE r.code='admin' AND r.id IN (
          SELECT role_id FROM account_roles ar WHERE ar.account_id=a.id
          UNION SELECT role_id FROM accounts legacy WHERE legacy.id=a.id AND legacy.role_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM account_roles ar WHERE ar.account_id=a.id)
        )
      )`, [req.params.id]);
      if (!otherAdmins.rows[0].count) return res.status(409).json({ message: 'at least one active administrator must remain' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (password !== undefined) updates.password_hash = await bcrypt.hash(password, 12);
      if (Object.keys(updates).length) {
        const entries = Object.entries(updates); const vals = entries.map(([,value]) => value); const sets = entries.map(([key],i) => `${key}=$${i+1}`);
        await client.query(`UPDATE accounts SET ${sets.join(',')},updated_at=NOW() WHERE id=$${vals.length+1}`, [...vals,Number(req.params.id)]);
      }
      if (hasRoles) {
        await client.query('DELETE FROM account_roles WHERE account_id=$1', [req.params.id]);
        for (const roleId of nextRoleIds) await client.query('INSERT INTO account_roles (account_id,role_id) VALUES ($1,$2)', [req.params.id,roleId]);
      }
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
    const after = await query(`SELECT a.id,a.username,a.email,a.person_id,a.status,p.name AS person_name,
      COALESCE((SELECT array_agg(r.id ORDER BY r.id) FROM roles r WHERE r.id IN (SELECT role_id FROM account_roles WHERE account_id=a.id UNION SELECT role_id FROM accounts WHERE id=a.id AND role_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM account_roles WHERE account_id=a.id))), '{}') AS role_ids,
      COALESCE((SELECT string_agg(r.name,' / ' ORDER BY r.id) FROM roles r WHERE r.id IN (SELECT role_id FROM account_roles WHERE account_id=a.id UNION SELECT role_id FROM accounts WHERE id=a.id AND role_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM account_roles WHERE account_id=a.id))), '') AS role_name
      FROM accounts a LEFT JOIN persons p ON p.id=a.person_id WHERE a.id=$1`, [req.params.id]);
    await writeMasterDataAudit(req, 'account', req.params.id, updates.status ? (updates.status === 'disabled' ? 'deactivate' : 'reactivate') : 'update', current, after.rows[0]);
    res.json(after.rows[0]);
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ message: 'username or email already exists' });
    res.status(500).json({ message: error.message });
  }
});

app.get('/api/vehicles', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  try {
    const whereClause = hasRole(req.authUser, 'admin', 'administrative_admin', 'dispatcher', 'driver') ? '' : "WHERE v.status = 'available'";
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

app.post('/api/vehicles', requireRoles('admin', 'administrative_admin'), async (req, res) => {
  const {
    plateNo,
    vehicleNo,
    vehicleType,
    seats,
    ownerUnitId,
    status = 'available',
  } = req.body || {};

  if (!plateNo || !vehicleTypeOptions.includes(vehicleType) || !seats) {
    return res.status(400).json({ message: 'plateNo, vehicleType and seats are required' });
  }

  try {
    const result = await query(
      `INSERT INTO vehicles (plate_no, vehicle_no, vehicle_type, seats, owner_unit_id, status)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [plateNo, vehicleNo || null, vehicleType, Number(seats), ownerUnitId ? Number(ownerUnitId) : null, status],
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ message: 'plate number already exists' });
    }
    res.status(500).json({ message: error.message });
  }
});

app.patch('/api/vehicles/:id', requireRoles('admin', 'administrative_admin'), async (req, res) => {
  const updates = getProvidedFields(req.body || {}, {
    plateNo: ['plate_no', (value) => String(value).trim().toUpperCase()],
    vehicleNo: ['vehicle_no', (value) => String(value).trim()],
    vehicleType: ['vehicle_type'],
    seats: ['seats', (value) => Number(value)],
    ownerUnitId: ['owner_unit_id', (value) => value === '' || value === null ? null : Number(value)],
    status: ['status'],
  });

  if (!Object.keys(updates).length) return res.status(400).json({ message: 'no vehicle fields provided' });
  if (updates.plate_no === '' || updates.seats !== undefined && (!Number.isInteger(updates.seats) || updates.seats < 1)) {
    return res.status(400).json({ message: 'plateNo and seats must be valid' });
  }
  if (updates.vehicle_type !== undefined && !vehicleTypeOptions.includes(updates.vehicle_type)) return res.status(400).json({ message: 'vehicleType is invalid' });
  if (Object.hasOwn(updates, 'status') && !['available', 'in_use', 'maintenance', 'disabled'].includes(updates.status)) {
    return res.status(400).json({ message: 'status is invalid' });
  }

  try {
    const lookup = await query('SELECT * FROM vehicles WHERE id = $1', [req.params.id]);
    if (!lookup.rows[0]) return res.status(404).json({ message: 'vehicle not found' });
    const current = lookup.rows[0];

    if (Object.hasOwn(updates, 'owner_unit_id') && updates.owner_unit_id !== null && Number(updates.owner_unit_id) !== Number(current.owner_unit_id)) {
      const unit = await query('SELECT status FROM units WHERE id = $1', [updates.owner_unit_id]);
      if (!unit.rows[0] || unit.rows[0].status !== 'active') {
        return res.status(400).json({ message: 'vehicle must belong to an active unit' });
      }
    }

    const effectiveOwnerUnitId = Object.hasOwn(updates, 'owner_unit_id') ? updates.owner_unit_id : current.owner_unit_id;
    if (updates.status === 'available' && current.status === 'disabled') {
      const unit = effectiveOwnerUnitId ? await query('SELECT status FROM units WHERE id = $1', [effectiveOwnerUnitId]) : null;
      if (unit && unit.rows[0]?.status !== 'active') {
        return res.status(409).json({ message: '保管單位已停用，無法啟用此車輛。' });
      }
    }

    const activeDispatch = await query(
      `SELECT r.passenger_count
       FROM dispatches d
       JOIN travel_requests r ON r.id = d.request_id
       WHERE d.vehicle_id = $1 AND d.dispatch_status IN ('assigned', 'in_progress')
       AND ($2::boolean OR ($3::boolean AND r.passenger_count > $4))
       LIMIT 1`,
      [
        req.params.id,
        updates.status === 'disabled',
        updates.seats !== undefined && updates.seats < current.seats,
        updates.seats ?? current.seats,
      ],
    );
    const ownerUnitChanged = Object.hasOwn(updates, 'owner_unit_id') && Number(updates.owner_unit_id) !== Number(current.owner_unit_id);
    const seatsReduced = updates.seats !== undefined && updates.seats < current.seats;
    if (activeDispatch.rows.length && (updates.status === 'disabled' || seatsReduced || ownerUnitChanged)) {
      return res.status(409).json({ message: '此車輛仍有進行中的派車，完成或取消派車後才能停用或調降座位數。' });
    }

    const updated = await updateRecord('vehicles', req.params.id, updates);
    await writeMasterDataAudit(req, 'vehicle', req.params.id, updates.status === 'disabled' ? 'deactivate' : updates.status === 'available' ? 'reactivate' : 'update', current, updated);
    res.json(updated);
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ message: 'plate number already exists' });
    res.status(500).json({ message: error.message });
  }
});

function requestScope(req, alias = 'r', parameterOffset = 0) {
  if (hasRole(req.authUser, 'admin', 'administrative_admin', 'dispatcher', 'driver')) return { clause: '', params: [] };
  if (hasRole(req.authUser, 'driver') && req.authUser.personId) {
    const parameter = `$${1 + parameterOffset}`;
    return { clause: `(EXISTS (SELECT 1 FROM dispatches scope_d WHERE scope_d.request_id=${alias}.id AND scope_d.driver_person_id=${parameter}) OR EXISTS (SELECT 1 FROM travel_request_legs scope_trl JOIN dispatch_leg_requests scope_dlr ON scope_dlr.travel_request_leg_id=scope_trl.id JOIN execution_leg_dispatches scope_eld ON scope_eld.dispatch_leg_id=scope_dlr.dispatch_leg_id AND scope_eld.active=TRUE JOIN execution_legs scope_el ON scope_el.id=scope_eld.execution_leg_id WHERE scope_trl.request_id=${alias}.id AND scope_el.driver_person_id=${parameter}))`, params: [req.authUser.personId] };
  }
  return { clause: 'FALSE', params: [] };
}

app.get('/api/requests', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  try {
    const scope = requestScope(req);
    const result = await query(
      `SELECT r.*, COALESCE(r.requester_name,p.name) AS created_by_name, COALESCE(r.self_drive_driver_name,d.name) AS actual_driver_name, u.name AS unit_name, COALESCE(r.medical_institution_name,mi.name) AS medical_institution_name,
        COALESCE((SELECT json_agg(json_build_object('id', l.id, 'legType', l.leg_type, 'startTime', l.start_time, 'endTime', l.end_time, 'departureLocation', l.departure_location, 'destination', l.destination, 'passengerCount', l.passenger_count) ORDER BY CASE l.leg_type WHEN 'outbound' THEN 1 ELSE 2 END) FROM travel_request_legs l WHERE l.request_id=r.id), '[]'::json) AS legs
       FROM travel_requests r
       LEFT JOIN persons p ON p.id = r.created_by_person_id
       LEFT JOIN persons d ON d.id = r.actual_driver_person_id
       LEFT JOIN units u ON u.id = r.unit_id
       LEFT JOIN medical_institutions mi ON mi.id = r.medical_institution_id
       ${scope.clause ? `WHERE ${scope.clause}` : ''}
       ORDER BY r.id ASC`,
      scope.params,
    );
    res.json(result.rows.map(normalizeRequest));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.get('/api/requests/:id', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  try {
    const scope = requestScope(req, 'r', 1);
    const result = await query(
      `SELECT r.*, COALESCE(r.requester_name,p.name) AS created_by_name, COALESCE(r.self_drive_driver_name,d.name) AS actual_driver_name, u.name AS unit_name, COALESCE(r.medical_institution_name,mi.name) AS medical_institution_name,
        COALESCE((SELECT json_agg(json_build_object('id', l.id, 'legType', l.leg_type, 'startTime', l.start_time, 'endTime', l.end_time, 'departureLocation', l.departure_location, 'destination', l.destination, 'passengerCount', l.passenger_count) ORDER BY CASE l.leg_type WHEN 'outbound' THEN 1 ELSE 2 END) FROM travel_request_legs l WHERE l.request_id=r.id), '[]'::json) AS legs
       FROM travel_requests r
       LEFT JOIN persons p ON p.id = r.created_by_person_id
       LEFT JOIN persons d ON d.id = r.actual_driver_person_id
       LEFT JOIN units u ON u.id = r.unit_id
       LEFT JOIN medical_institutions mi ON mi.id = r.medical_institution_id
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

app.post('/api/requests', requireRoles('admin','administrative_admin','dispatcher','driver'), async (req,res) => {
  const { requesterName, createdByPersonId, actualDriverPersonId, unitId, bookingType='dispatch', purpose, contactPhone, notes, caseNo, requestCategory, legs: requestLegs, startTime, endTime, departureLocation, destination, passengerCount } = req.body || {};
  if ((!String(requesterName || '').trim() && !createdByPersonId) || !unitId || !purpose?.trim() || !contactPhone?.trim()) return res.status(400).json({ message: 'requester name, unitId, purpose and contactPhone are required' });
  if (!['official_business', 'daycare'].includes(requestCategory) && !String(caseNo || '').trim()) return res.status(400).json({ message: '除公差外，住民案號為必填欄位' });
  try {
    const unit = await query("SELECT id FROM units WHERE id=$1 AND status='active'", [Number(unitId)]);
    if (!unit.rows[0]) return res.status(400).json({ message: 'an active unit is required' });
    let requesterId = createdByPersonId ? Number(createdByPersonId) : null;
    let requester = String(requesterName || '').trim();
    if (!requester && requesterId) {
      const linked = await query("SELECT name,status,unit_id FROM persons WHERE id=$1", [requesterId]);
      if (!linked.rows[0] || linked.rows[0].status !== 'active' || Number(linked.rows[0].unit_id) !== Number(unitId)) return res.status(400).json({ message: 'requester must be an active person in the selected unit' });
      requester = linked.rows[0].name;
    }
    const driverId = bookingType === 'self_drive' ? Number(actualDriverPersonId || requesterId) : null;
    if (bookingType === 'self_drive') {
      const driver = await query("SELECT id FROM persons WHERE id=$1 AND status='active'", [driverId]);
      if (!driver.rows[0]) return res.status(400).json({ message: 'an active person is required for self driving' });
    }
    const legs = validateRequestLegs(requestLegs, { legType:'outbound',startTime,endTime,departureLocation,destination,passengerCount });
    const created = await createTravelRequestRecord({ requesterName:requester, createdByPersonId:requesterId, actualDriverPersonId:driverId, unitId:Number(unitId), bookingType, purpose:purpose.trim(), contactPhone:contactPhone.trim(), notes, caseNo:String(caseNo || '').trim().slice(0,80) || null }, legs);
    res.status(201).json(normalizeRequest(created));
  } catch (error) { res.status(400).json({ message:error.message }); }
});

app.post('/api/requests/:id/void', requireRoles('admin','administrative_admin','dispatcher','driver'), async (req, res) => {
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (!reason) return res.status(400).json({ message: '請填寫作廢原因' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT * FROM travel_requests WHERE id=$1 FOR UPDATE', [req.params.id]);
    const current = found.rows[0];
    if (!current) { await client.query('ROLLBACK'); return res.status(404).json({ message: '找不到派車單' }); }
    if (['completed', 'cancelled', 'rejected', 'voided'].includes(current.status)) { await client.query('ROLLBACK'); return res.status(409).json({ message: '此派車單目前狀態不可作廢' }); }
    const execution = await client.query(`SELECT e.execution_no, e.status FROM dispatches d JOIN dispatch_legs dl ON dl.dispatch_id=d.id JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=dl.id AND eld.active=TRUE JOIN execution_legs el ON el.id=eld.execution_leg_id JOIN executions e ON e.id=el.execution_id WHERE d.request_id=$1 LIMIT 1`, [req.params.id]);
    if (execution.rows.length) { await client.query('ROLLBACK'); return res.status(409).json({ message: `請先取消關聯的執行紀錄 ${execution.rows[0].execution_no}，再作廢派車單` }); }
    await client.query("UPDATE dispatches SET dispatch_status='cancelled',trip_status='cancelled',updated_at=NOW() WHERE request_id=$1 AND dispatch_status NOT IN ('completed','cancelled','rejected')", [req.params.id]);
    const updated = await client.query("UPDATE travel_requests SET status='voided',cancellation_reason=$1,updated_at=NOW() WHERE id=$2 RETURNING *", [reason, req.params.id]);
    await client.query(`INSERT INTO audit_logs (entity_type,entity_id,action,actor,details,notes) VALUES ('request',$1,'void',$2,$3,$4)`, [Number(req.params.id), req.authUser.username, JSON.stringify({ fromStatus: current.status, toStatus: 'voided', reason }), reason]);
    await client.query('COMMIT');
    res.json(normalizeRequest(updated.rows[0]));
  } catch (error) { await client.query('ROLLBACK'); res.status(500).json({ message: error.message }); }
  finally { client.release(); }
});

app.patch('/api/requests/:id/status', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  const { status, correctionReason } = req.body || {};
  const reason = typeof correctionReason === 'string' ? correctionReason.trim() : '';
  if (status !== 'pending_correction') return res.status(400).json({ message: 'only pending_correction is supported by this action' });
  if (!reason) return res.status(400).json({ message: 'correctionReason is required' });

  try {
    const currentResult = await query('SELECT * FROM travel_requests WHERE id = $1', [req.params.id]);
    const current = currentResult.rows[0];
    if (!current) return res.status(404).json({ message: 'request not found' });
    if (!['submitted', 'pending'].includes(current.status)) return res.status(409).json({ message: 'request cannot be returned from its current state' });
    const assigned = await query("SELECT 1 FROM dispatches WHERE request_id = $1 AND dispatch_status NOT IN ('cancelled', 'rejected', 'pending_assignment') LIMIT 1", [req.params.id]);
    if (assigned.rows.length) return res.status(409).json({ message: '已安排派車的案件無法退回補正。' });
    const activeExecution = await query(`SELECT 1 FROM dispatches d JOIN dispatch_legs dl ON dl.dispatch_id=d.id
      JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=dl.id AND eld.active=TRUE
      JOIN execution_legs el ON el.id=eld.execution_leg_id JOIN executions e ON e.id=el.execution_id
      WHERE d.request_id=$1 AND e.status IN ('assigned','in_progress') LIMIT 1`, [req.params.id]);
    if (activeExecution.rows.length) return res.status(409).json({ message: '已有執行中的行程，無法退回補正。' });
    const result = await query("UPDATE travel_requests SET status = 'pending_correction', correction_reason = $1, updated_at = NOW() WHERE id = $2 RETURNING *", [reason, req.params.id]);
    await query(`INSERT INTO audit_logs (entity_type, entity_id, action, actor, details, notes) VALUES ('request', $1, 'return_for_correction', $2, $3, $4)`, [Number(req.params.id), req.authUser.username, JSON.stringify({ fromStatus: current.status, toStatus: 'pending_correction', reason }), reason]);
    res.json(normalizeRequest(result.rows[0]));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.put('/api/requests/:id', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  const fields = ['purpose', 'startTime', 'endTime', 'departureLocation', 'destination', 'passengerCount', 'contactPhone', 'notes'];
  const values = fields.map((key) => req.body?.[key]);
  if (fields.slice(0, 7).some((_, index) => values[index] == null || String(values[index]).trim() === '')) return res.status(400).json({ message: 'all required request fields must be provided' });
  if (new Date(values[2]) <= new Date(values[1])) return res.status(400).json({ message: 'endTime must be after startTime' });
  try {
    const scope = requestScope(req, 'r', 1);
    const found = await query(`SELECT r.* FROM travel_requests r WHERE r.id = $1 ${scope.clause ? `AND ${scope.clause}` : ''}`, [req.params.id, ...scope.params]);
    const current = found.rows[0];
    if (!current) return res.status(404).json({ message: 'request not found' });
    if (current.status !== 'pending_correction') return res.status(409).json({ message: 'only requests pending correction can be edited and resubmitted' });
    const assigned = await query("SELECT 1 FROM dispatches WHERE request_id = $1 AND dispatch_status NOT IN ('cancelled', 'rejected', 'pending_assignment') LIMIT 1", [req.params.id]);
    if (assigned.rows.length) return res.status(409).json({ message: '已安排派車的案件無法補件。' });
    const updated = await query(`UPDATE travel_requests SET purpose=$1, start_time=$2, end_time=$3, departure_location=$4, destination=$5, passenger_count=$6, contact_phone=$7, notes=$8, status='submitted', correction_reason=NULL, updated_at=NOW() WHERE id=$9 RETURNING *`, [...values.slice(0, 7), values[7] || '', req.params.id]);
    await query(`INSERT INTO audit_logs (entity_type, entity_id, action, actor, details, notes) VALUES ('request', $1, 'resubmit', $2, $3, $4)`, [Number(req.params.id), req.authUser.username, JSON.stringify({ fromStatus: current.status, toStatus: 'submitted', before: current, after: updated.rows[0] }), 'request corrected and resubmitted']);
    res.json(normalizeRequest(updated.rows[0]));
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.post('/api/requests/:id/cancel', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (!reason) return res.status(400).json({ message: 'reason is required' });
  try {
    const scope = requestScope(req, 'r', 1);
    const found = await query(`SELECT r.* FROM travel_requests r WHERE r.id=$1 ${scope.clause ? `AND ${scope.clause}` : ''}`, [req.params.id, ...scope.params]);
    const current = found.rows[0];
    if (!current) return res.status(404).json({ message: 'request not found' });
    const activeDispatch = await query("SELECT id, dispatch_status FROM dispatches WHERE request_id=$1 AND dispatch_status NOT IN ('cancelled','rejected') ORDER BY id DESC LIMIT 1", [req.params.id]);
    if (activeDispatch.rows.length) {
      return res.status(409).json({ message: 'use cancellation review for dispatched requests' });
    }
    if (!['submitted', 'pending', 'pending_correction'].includes(current.status)) return res.status(409).json({ message: 'request cannot be cancelled from its current state' });
    const updated = await query("UPDATE travel_requests SET status='cancelled', cancellation_reason=$1, updated_at=NOW() WHERE id=$2 RETURNING *", [reason, req.params.id]);
    await query(`INSERT INTO audit_logs (entity_type, entity_id, action, actor, details, notes) VALUES ('request',$1,'cancel',$2,$3,$4)`, [Number(req.params.id), req.authUser.username, JSON.stringify({ fromStatus: current.status, toStatus: 'cancelled', reason }), reason]);
    res.json(normalizeRequest(updated.rows[0]));
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.post('/api/requests/:id/cancellation-review', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  const decision = req.body?.decision;
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (!['approve', 'reject'].includes(decision)) return res.status(400).json({ message: 'decision must be approve or reject' });
  if (!reason) return res.status(400).json({ message: 'reason is required' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const currentResult = await client.query('SELECT * FROM travel_requests WHERE id=$1 FOR UPDATE', [req.params.id]);
    const current = currentResult.rows[0];
    if (!current) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'request not found' }); }
    if (current.status !== 'cancellation_requested') { await client.query('ROLLBACK'); return res.status(409).json({ message: 'request has no pending cancellation request' }); }
    if (decision === 'approve') {
      const activeExecution = await client.query(`SELECT 1 FROM travel_request_legs trl JOIN dispatch_leg_requests x ON x.travel_request_leg_id=trl.id JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=x.dispatch_leg_id AND eld.active=TRUE JOIN execution_legs el ON el.id=eld.execution_leg_id JOIN executions e ON e.id=el.execution_id WHERE trl.request_id=$1 AND e.status IN ('assigned','in_progress') LIMIT 1`, [req.params.id]);
      if (activeExecution.rows.length) { await client.query('ROLLBACK'); return res.status(409).json({ message: 'cancel the linked execution before approving this request cancellation' }); }
    }
    const requestStatus = decision === 'approve' ? 'cancelled' : 'approved';
    if (decision === 'approve') await client.query("UPDATE dispatches SET dispatch_status='cancelled', trip_status='cancelled', updated_at=NOW() WHERE request_id=$1 AND dispatch_status NOT IN ('completed','cancelled','rejected')", [req.params.id]);
    const updated = await client.query('UPDATE travel_requests SET status=$1, cancellation_reason=$2, updated_at=NOW() WHERE id=$3 RETURNING *', [requestStatus, decision === 'approve' ? current.cancellation_reason : null, req.params.id]);
    await client.query(`INSERT INTO audit_logs (entity_type, entity_id, action, actor, details, notes) VALUES ('request',$1,'cancellation_review',$2,$3,$4)`, [Number(req.params.id), req.authUser.username, JSON.stringify({ fromStatus: current.status, toStatus: requestStatus, decision, reason, cancellationReason: current.cancellation_reason }), reason]);
    if (decision === 'approve') await client.query(`INSERT INTO notifications (request_id,type,message,status) VALUES ($1,'request_cancelled',$2,'unread')`, [req.params.id, current.cancellation_reason]);
    await client.query('COMMIT');
    res.json(normalizeRequest(updated.rows[0]));
  } catch (error) { await client.query('ROLLBACK'); res.status(500).json({ message: error.message }); }
  finally { client.release(); }
});

async function findDispatchConflict({ vehicleId, driverPersonId, scheduledStartTime, scheduledEndTime, excludeDispatchId = null }) {
  const result = await query(
    `SELECT d.*,r.request_no
     FROM dispatches d JOIN travel_requests r ON r.id=d.request_id
     WHERE d.dispatch_status NOT IN ('cancelled', 'rejected', 'completed')
       AND (
            (d.vehicle_id = $1 AND $2 < d.scheduled_end_time AND $3 > d.scheduled_start_time)
         OR (d.driver_person_id = $4 AND $5 < d.scheduled_end_time AND $6 > d.scheduled_start_time)
       )
       AND ($7::integer IS NULL OR d.id != $7)`,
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

  if (result.rows[0]) return result.rows[0];
  const executionResult = await query(
    `SELECT el.* FROM execution_legs el JOIN executions e ON e.id=el.execution_id
     WHERE e.status NOT IN ('cancelled','completed')
       AND ((el.vehicle_id=$1 AND $2 < el.scheduled_end_time AND $3 > el.scheduled_start_time)
         OR (el.driver_person_id=$4 AND $5 < el.scheduled_end_time AND $6 > el.scheduled_start_time))
       AND ($7::integer IS NULL OR e.id NOT IN (SELECT exclude_el.execution_id FROM execution_legs exclude_el JOIN execution_leg_dispatches exclude_eld ON exclude_eld.execution_leg_id=exclude_el.id AND exclude_eld.active=TRUE JOIN dispatch_legs exclude_dl ON exclude_dl.id=exclude_eld.dispatch_leg_id WHERE exclude_dl.dispatch_id=$7)) LIMIT 1`,
    [vehicleId,scheduledStartTime,scheduledEndTime,driverPersonId,scheduledStartTime,scheduledEndTime,excludeDispatchId],
  );
  return executionResult.rows[0] || null;
}

async function dispatchHasExecution(dispatchId) {
  const result = await query(`SELECT 1 FROM dispatch_legs dl JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=dl.id WHERE dl.dispatch_id=$1 AND eld.active=TRUE LIMIT 1`, [dispatchId]);
  return result.rows.length > 0;
}

app.get('/api/dispatches', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  try {
    const result = await query(
      `SELECT d.*, r.request_no, v.plate_no, COALESCE(d.assigned_driver_name,p.name) AS driver_name,
        COALESCE((SELECT json_agg(json_build_object('id',dl.id,'legType',dl.leg_type,'scheduledStartTime',dl.scheduled_start_time,'scheduledEndTime',dl.scheduled_end_time,'departureLocation',dl.departure_location,'destination',dl.destination,
          'executionId',(SELECT el.execution_id FROM execution_leg_dispatches eld JOIN execution_legs el ON el.id=eld.execution_leg_id WHERE eld.dispatch_leg_id=dl.id AND eld.active=TRUE),
          'executionNo',(SELECT e.execution_no FROM execution_leg_dispatches eld JOIN execution_legs el ON el.id=eld.execution_leg_id JOIN executions e ON e.id=el.execution_id WHERE eld.dispatch_leg_id=dl.id AND eld.active=TRUE),
          'executionStatus',(SELECT e.status FROM execution_leg_dispatches eld JOIN execution_legs el ON el.id=eld.execution_leg_id JOIN executions e ON e.id=el.execution_id WHERE eld.dispatch_leg_id=dl.id AND eld.active=TRUE),
          'executionLinks',(SELECT COALESCE(json_agg(json_build_object('id',e.id,'executionNo',e.execution_no,'status',e.status,'active',eld.active) ORDER BY eld.active DESC,eld.created_at DESC),'[]'::json)
            FROM execution_leg_dispatches eld JOIN execution_legs el ON el.id=eld.execution_leg_id JOIN executions e ON e.id=el.execution_id WHERE eld.dispatch_leg_id=dl.id),
          'requests',(SELECT json_agg(json_build_object('id',tr.id,'requestNo',tr.request_no,'passengerCount',trl.passenger_count,'createdByName',COALESCE(tr.requester_name,person.name))) FROM dispatch_leg_requests x JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id JOIN travel_requests tr ON tr.id=trl.request_id LEFT JOIN persons person ON person.id=tr.created_by_person_id WHERE x.dispatch_leg_id=dl.id)) ORDER BY CASE dl.leg_type WHEN 'outbound' THEN 1 ELSE 2 END) FROM dispatch_legs dl WHERE dl.dispatch_id=d.id), '[]'::json) AS legs
       FROM dispatches d
       LEFT JOIN travel_requests r ON r.id = d.request_id
       LEFT JOIN vehicles v ON v.id = d.vehicle_id
       LEFT JOIN persons p ON p.id = d.driver_person_id
       ORDER BY d.id ASC`,
    );

    res.json(result.rows.map(normalizeDispatch));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

async function getExecutionRecord(executionId) {
  const result = await query(
    `SELECT e.*,
      COALESCE((SELECT json_agg(json_build_object(
        'id',el.id,'legType',el.leg_type,'vehicleId',el.vehicle_id,'plateNo',v.plate_no,
        'driverPersonId',el.driver_person_id,'driverName',COALESCE(el.assigned_driver_name,p.name),
        'scheduledStartTime',el.scheduled_start_time,'scheduledEndTime',el.scheduled_end_time,
        'startMileage',el.start_mileage,'endMileage',el.end_mileage,
        'fuelLiters',el.fuel_liters,'transportFee',el.transport_fee,'overtimeHours',el.overtime_hours,'overtimeTime',el.overtime_time,'coPassengers',el.co_passengers,'actualTime',el.actual_time,
        'sharedExecutions',(SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object(
          'executionId',shared_e.id,'executionNo',shared_e.execution_no,'status',shared_e.status,'legType',shared_el.leg_type
        )),'[]'::jsonb)
          FROM execution_leg_shares share_link
          JOIN execution_legs shared_el ON shared_el.id=CASE WHEN share_link.execution_leg_id=el.id THEN share_link.shared_execution_leg_id ELSE share_link.execution_leg_id END
          JOIN executions shared_e ON shared_e.id=shared_el.execution_id
          WHERE share_link.execution_leg_id=el.id OR share_link.shared_execution_leg_id=el.id),
        'dispatches',(SELECT COALESCE(json_agg(json_build_object(
          'id',d.id,'dispatchLegId',dl.id,'requestNo',r.request_no,
          'departureLocation',dl.departure_location,'destination',dl.destination,
          'requestNumbers',(SELECT COALESCE(json_agg(tr.request_no ORDER BY tr.request_no),'[]'::json) FROM dispatch_leg_requests x JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id JOIN travel_requests tr ON tr.id=trl.request_id WHERE x.dispatch_leg_id=dl.id),
          'passengerCount',(SELECT COALESCE(SUM(trl.passenger_count),0)::int FROM dispatch_leg_requests x JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id WHERE x.dispatch_leg_id=dl.id),
          'requests',(SELECT COALESCE(json_agg(json_build_object(
            'id',tr.id,'requestNo',tr.request_no,'unitName',u.name,'purpose',tr.purpose,'requestCategory',tr.request_category,
            'bookingType',tr.booking_type,'caseNo',tr.case_no,'paymentType',tr.payment_type,'requesterName',tr.requester_name,
            'residentName',tr.resident_name,'medicalInstitutionName',tr.medical_institution_name,'selfDriveDriverName',tr.self_drive_driver_name,
            'hasInfectiousDisease',tr.has_infectious_disease,'tripType',tr.trip_type,'startTime',trl.start_time,'endTime',trl.end_time,
            'departureLocation',trl.departure_location,'destination',trl.destination,'passengerCount',trl.passenger_count,
            'contactPhone',tr.contact_phone,'notes',tr.notes
          ) ORDER BY tr.request_no),'[]'::json)
            FROM dispatch_leg_requests x JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id JOIN travel_requests tr ON tr.id=trl.request_id LEFT JOIN units u ON u.id=tr.unit_id WHERE x.dispatch_leg_id=dl.id)
        ) ORDER BY d.id),'[]'::json)
         FROM execution_leg_dispatches eld JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id
         JOIN dispatches d ON d.id=dl.dispatch_id LEFT JOIN travel_requests r ON r.id=d.request_id
         WHERE eld.execution_leg_id=el.id)
      ) ORDER BY CASE el.leg_type WHEN 'outbound' THEN 1 ELSE 2 END) FROM execution_legs el
       JOIN vehicles v ON v.id=el.vehicle_id LEFT JOIN persons p ON p.id=el.driver_person_id
       WHERE el.execution_id=e.id),'[]'::json) AS legs
     FROM executions e WHERE e.id=$1`, [executionId]);
  const record = result.rows[0];
  const segmentDistances = (record?.legs || []).filter((leg) => leg.startMileage != null && leg.endMileage != null).map((leg) => Number(leg.endMileage) - Number(leg.startMileage));
  return record ? { ...record, executionNo: record.execution_no, startedAt: record.started_at, completedAt: record.completed_at,
    startMileage: record.start_mileage, endMileage: record.end_mileage, distance: segmentDistances.length ? segmentDistances.reduce((sum,value)=>sum+value,0) : record.start_mileage != null && record.end_mileage != null ? Number(record.end_mileage) - Number(record.start_mileage) : null } : null;
}

app.put('/api/execution-legs/:id/paper-record', requireRoles('admin','administrative_admin','dispatcher','driver'), async (req,res) => {
  const { fuelLiters, transportFee, overtimeHours, overtimeTime = '', coPassengers = '', actualTime = '' } = req.body || {};
  const numericValues = [fuelLiters, transportFee, overtimeHours].map((value) => value === '' || value == null ? null : Number(value));
  if (numericValues.some((value) => value !== null && (!Number.isFinite(value) || value < 0))) return res.status(400).json({ message: '油量、交通費及加班時數必須是大於或等於 0 的數字' });
  if (String(overtimeTime).length > 120 || String(actualTime).length > 120 || String(coPassengers).length > 500) return res.status(400).json({ message: '時間或共乘人欄位過長' });
  try {
    const updated = await query(`UPDATE execution_legs SET fuel_liters=$1,transport_fee=$2,overtime_hours=$3,overtime_time=$4,co_passengers=$5,actual_time=$6,updated_at=NOW() WHERE id=$7 RETURNING id`,
      [...numericValues,String(overtimeTime).trim() || null,String(coPassengers).trim() || null,String(actualTime).trim() || null,req.params.id]);
    if (!updated.rows[0]) return res.status(404).json({ message: '找不到行駛紀錄' });
    const record = await getExecutionRecord((await query('SELECT execution_id FROM execution_legs WHERE id=$1',[req.params.id])).rows[0].execution_id);
    res.json(record);
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.put('/api/executions/:id/paper-record', requireRoles('admin','administrative_admin','dispatcher','driver'), async (req,res) => {
  const { action = 'draft', legs = [] } = req.body || {};
  if (!['draft','complete'].includes(action) || !Array.isArray(legs)) return res.status(400).json({ message: 'Invalid paper record action or leg list.' });
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const executionResult=await client.query('SELECT * FROM executions WHERE id=$1 FOR UPDATE',[req.params.id]);
    const execution=executionResult.rows[0];
    if (!execution) { await client.query('ROLLBACK'); return res.status(404).json({message:'Execution not found.'}); }
    if (execution.status==='cancelled') { await client.query('ROLLBACK'); return res.status(409).json({message:'Cancelled executions cannot be updated.'}); }
    if (action==='complete' && !['assigned','in_progress'].includes(execution.status)) { await client.query('ROLLBACK'); return res.status(409).json({message:'Only an open execution can be completed.'}); }
    const existing=(await client.query('SELECT * FROM execution_legs WHERE execution_id=$1 ORDER BY scheduled_start_time,id FOR UPDATE',[execution.id])).rows;
    const submittedIds=legs.map((leg)=>Number(leg.id));
    if (!existing.length || submittedIds.length!==existing.length || new Set(submittedIds).size!==existing.length || existing.some((leg)=>!submittedIds.includes(Number(leg.id)))) {
      await client.query('ROLLBACK'); return res.status(400).json({message:'Submit each execution leg exactly once.'});
    }
    const valuesById=new Map(legs.map((leg)=>[Number(leg.id),leg]));
    const normalized=new Map();
    for (const leg of existing) {
      const values=valuesById.get(Number(leg.id));
      const numbers=['startMileage','endMileage','fuelLiters','transportFee','overtimeHours'].map((key)=>{
        const value=values[key]; return value==='' || value==null ? null : Number(value);
      });
      if (numbers.some((value)=>value!==null && (!Number.isFinite(value)||value<0))) { await client.query('ROLLBACK'); return res.status(400).json({message:'Mileage, fuel, fee, and overtime values must be non-negative numbers.'}); }
      const [startMileage,endMileage,fuelLiters,transportFee,overtimeHours]=numbers;
      if ((startMileage!==null && !Number.isSafeInteger(startMileage)) || (endMileage!==null && !Number.isSafeInteger(endMileage))) { await client.query('ROLLBACK'); return res.status(400).json({message:'Mileage must be a whole number.'}); }
      const actualTime=String(values.actualTime||'').trim(); const overtimeTime=String(values.overtimeTime||'').trim(); const coPassengers=String(values.coPassengers||'').trim();
      if (actualTime.length>120 || overtimeTime.length>120 || coPassengers.length>500) { await client.query('ROLLBACK'); return res.status(400).json({message:'A paper record field exceeds its maximum length.'}); }
      if (action==='complete' && (startMileage===null || endMileage===null || endMileage<startMileage)) { await client.query('ROLLBACK'); return res.status(400).json({message:'Every leg needs valid departure and return mileage before completion.'}); }
      normalized.set(Number(leg.id),{startMileage,endMileage,fuelLiters,transportFee,overtimeHours,actualTime,overtimeTime,coPassengers});
    }
    const linkedDispatchIds=(await client.query('SELECT DISTINCT dl.dispatch_id FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id WHERE el.execution_id=$1',[execution.id])).rows.map((row)=>Number(row.dispatch_id));
    if (action==='complete') {
      const latestByVehicle=new Map();
      for (const leg of existing) {
        const entry=normalized.get(Number(leg.id));
        if (!latestByVehicle.has(Number(leg.vehicle_id))) {
          const latest=await client.query(`SELECT GREATEST(
            COALESCE((SELECT MAX(GREATEST(COALESCE(el.start_mileage,0),COALESCE(el.end_mileage,0))) FROM execution_legs el JOIN executions e ON e.id=el.execution_id WHERE el.vehicle_id=$1 AND el.execution_id<>$2 AND e.status IN ('in_progress','completed')
              AND NOT EXISTS (SELECT 1 FROM execution_leg_shares share_link WHERE (share_link.execution_leg_id=el.id AND share_link.shared_execution_leg_id=ANY($4::int[])) OR (share_link.shared_execution_leg_id=el.id AND share_link.execution_leg_id=ANY($4::int[])))),0),
            COALESCE((SELECT MAX(GREATEST(COALESCE(d.start_mileage,0),COALESCE(d.end_mileage,0))) FROM dispatches d WHERE d.vehicle_id=$1 AND d.id<>ALL($3::int[])),0),
            COALESCE((SELECT MAX(mileage) FROM mileage_records WHERE vehicle_id=$1),0))::int AS mileage`,[leg.vehicle_id,execution.id,linkedDispatchIds,existing.map((item)=>Number(item.id))]);
          latestByVehicle.set(Number(leg.vehicle_id),Number(latest.rows[0].mileage));
        }
        const prior=latestByVehicle.get(Number(leg.vehicle_id));
        if (entry.startMileage<prior) { await client.query('ROLLBACK'); return res.status(409).json({message:`Departure mileage cannot be below the vehicle's latest recorded mileage (${prior}).`}); }
        latestByVehicle.set(Number(leg.vehicle_id),entry.endMileage);
      }
    }
    for (const leg of existing) {
      const value=normalized.get(Number(leg.id));
      await client.query(`UPDATE execution_legs SET start_mileage=$1,end_mileage=$2,fuel_liters=$3,transport_fee=$4,overtime_hours=$5,overtime_time=$6,co_passengers=$7,actual_time=$8,updated_at=NOW() WHERE id=$9`,[value.startMileage,value.endMileage,value.fuelLiters,value.transportFee,value.overtimeHours,value.overtimeTime||null,value.coPassengers||null,value.actualTime||null,leg.id]);
    }
    if (action==='complete') {
      const single=existing.length===1 ? normalized.get(Number(existing[0].id)) : null;
      await client.query(`UPDATE executions SET status='completed',started_at=COALESCE(started_at,NOW()),completed_at=NOW(),start_mileage=$1,end_mileage=$2,updated_at=NOW() WHERE id=$3`,[single?.startMileage ?? null,single?.endMileage ?? null,execution.id]);
      const touched=(await client.query('SELECT DISTINCT dl.dispatch_id FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id WHERE el.execution_id=$1',[execution.id])).rows;
      for (const row of touched) {
        const state=(await client.query(`SELECT COUNT(*)::int AS total,COUNT(*) FILTER (WHERE e.status='completed')::int AS completed,BOOL_OR(e.status='in_progress') AS in_progress,COUNT(*) FILTER (WHERE e.status='cancelled')::int AS cancelled FROM dispatch_legs dl LEFT JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=dl.id AND eld.active=TRUE LEFT JOIN execution_legs el ON el.id=eld.execution_leg_id LEFT JOIN executions e ON e.id=el.execution_id WHERE dl.dispatch_id=$1`,[row.dispatch_id])).rows[0];
        const dispatchStatus=state.total>0&&state.completed===state.total?'completed':state.in_progress?'in_progress':state.cancelled===state.total?'cancelled':'assigned';
        await client.query('UPDATE dispatches SET dispatch_status=$1,trip_status=$1,completed_at=CASE WHEN $1=\'completed\' THEN NOW() ELSE completed_at END,updated_at=NOW() WHERE id=$2',[dispatchStatus,row.dispatch_id]);
      }
      const requestRows=(await client.query('SELECT DISTINCT trl.request_id FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE JOIN dispatch_leg_requests x ON x.dispatch_leg_id=eld.dispatch_leg_id JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id WHERE el.execution_id=$1',[execution.id])).rows;
      for (const row of requestRows) {
        const state=(await client.query(`SELECT COUNT(*)::int AS total,COUNT(*) FILTER (WHERE e.status='completed')::int AS completed FROM travel_request_legs trl LEFT JOIN dispatch_leg_requests x ON x.travel_request_leg_id=trl.id LEFT JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=x.dispatch_leg_id AND eld.active=TRUE LEFT JOIN execution_legs el ON el.id=eld.execution_leg_id LEFT JOIN executions e ON e.id=el.execution_id WHERE trl.request_id=$1`,[row.request_id])).rows[0];
        if (state.total) await client.query("UPDATE travel_requests SET status=$1,updated_at=NOW() WHERE id=$2 AND status NOT IN ('cancelled','rejected')",[state.completed===state.total?'completed':'approved',row.request_id]);
      }
    }
    await client.query('COMMIT');
    res.json(await getExecutionRecord(execution.id));
  } catch(error) { await client.query('ROLLBACK'); res.status(500).json({message:error.message}); }
  finally { client.release(); }
});

app.get('/api/executions', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  try {
    const ids = await query('SELECT e.id FROM executions e ORDER BY e.created_at DESC,e.id DESC');
    const records = await Promise.all(ids.rows.map((row) => getExecutionRecord(row.id)));
    res.json(records.filter(Boolean));
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.get('/api/execution-transport-fees', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  const { startDate = '', endDate = '', caseNo = '', unitId = '' } = req.query;
  const isDate = (value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };
  if ([startDate, endDate, caseNo, unitId].some((value) => typeof value !== 'string')) {
    return res.status(400).json({ message: '查詢條件格式無效。' });
  }
  if ((startDate && !isDate(startDate)) || (endDate && !isDate(endDate))) {
    return res.status(400).json({ message: '日期格式須為 YYYY-MM-DD。' });
  }
  if (unitId && (!/^\d+$/.test(unitId) || Number(unitId) < 1)) {
    return res.status(400).json({ message: '單位篩選條件無效。' });
  }
  if (startDate && endDate && startDate > endDate) {
    return res.status(400).json({ message: '起始日期不可晚於結束日期。' });
  }
  try {
    const result = await query(
      `WITH fee_totals AS (
         SELECT e.id AS execution_id,
           MAX(el.transport_fee) FILTER (WHERE el.leg_type='outbound') AS outbound_fee,
           MAX(el.transport_fee) FILTER (WHERE el.leg_type='return') AS return_fee,
           MAX(el.scheduled_start_time::date) FILTER (WHERE el.leg_type='outbound') AS outbound_date,
           MAX(el.scheduled_start_time::date) FILTER (WHERE el.leg_type='return') AS return_date,
           COALESCE(SUM(el.transport_fee),0) AS total_fee
         FROM executions e JOIN execution_legs el ON el.execution_id=e.id
         WHERE e.status='completed'
         GROUP BY e.id
       ), case_rows AS (
         SELECT DISTINCT e.id AS execution_id, tr.case_no, tr.unit_id, u.name AS unit_name
         FROM executions e
         JOIN execution_legs el ON el.execution_id=e.id
         JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE
         JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id
         JOIN dispatch_leg_requests dlr ON dlr.dispatch_leg_id=dl.id
         JOIN travel_request_legs trl ON trl.id=dlr.travel_request_leg_id
         JOIN travel_requests tr ON tr.id=trl.request_id
         LEFT JOIN units u ON u.id=tr.unit_id
         WHERE e.status='completed' AND NULLIF(BTRIM(tr.case_no),'') IS NOT NULL
       )
       SELECT e.id, e.execution_no, e.status, cr.case_no, cr.unit_id, cr.unit_name,
         ft.outbound_fee, ft.return_fee, ft.total_fee, ft.outbound_date, ft.return_date,
         COALESCE((
           SELECT ARRAY_AGG(DISTINCT peer.execution_no ORDER BY peer.execution_no)
           FROM execution_legs current_leg
           JOIN execution_leg_shares s ON s.execution_leg_id=current_leg.id OR s.shared_execution_leg_id=current_leg.id
           JOIN execution_legs peer_leg ON peer_leg.id=CASE WHEN s.execution_leg_id=current_leg.id THEN s.shared_execution_leg_id ELSE s.execution_leg_id END
           JOIN executions peer ON peer.id=peer_leg.execution_id
           WHERE current_leg.execution_id=e.id AND peer.id<>e.id
         ), ARRAY[]::text[]) AS shared_execution_numbers
       FROM case_rows cr
       JOIN executions e ON e.id=cr.execution_id
       JOIN fee_totals ft ON ft.execution_id=e.id
       WHERE EXISTS (SELECT 1 FROM execution_legs date_leg WHERE date_leg.execution_id=e.id
         AND ($1::date IS NULL OR date_leg.scheduled_start_time::date >= $1::date)
         AND ($2::date IS NULL OR date_leg.scheduled_start_time::date <= $2::date))
         AND ($3::text='' OR cr.case_no ILIKE '%' || $3 || '%')
         AND ($4::int IS NULL OR cr.unit_id=$4::int)
       ORDER BY ft.outbound_date DESC NULLS LAST, ft.return_date DESC NULLS LAST, e.execution_no, cr.case_no, cr.unit_id`,
      [startDate || null, endDate || null, String(caseNo).trim(), unitId ? Number(unitId) : null],
    );
    res.json(result.rows.map((row) => ({
      id: row.id,
      executionNo: row.execution_no,
      status: row.status,
      caseNo: row.case_no,
      unitId: row.unit_id,
      unitName: row.unit_name,
      outboundFee: row.outbound_fee == null ? null : Number(row.outbound_fee),
      returnFee: row.return_fee == null ? null : Number(row.return_fee),
      totalFee: Number(row.total_fee),
      outboundDate: row.outbound_date,
      returnDate: row.return_date,
      sharedExecutionNumbers: row.shared_execution_numbers,
    })));
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.post('/api/dispatches/:id/executions', requireRoles('admin','administrative_admin','dispatcher','driver'), async (req,res) => {
  const { sharedDispatchLegIds = {} } = req.body || {};
  if (!sharedDispatchLegIds || typeof sharedDispatchLegIds !== 'object' || Array.isArray(sharedDispatchLegIds)) return res.status(400).json({ message: 'Invalid shared dispatch leg selection.' });
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const mainResult=await client.query(`SELECT d.*,v.vehicle_type,v.seats,v.status AS vehicle_status FROM dispatches d JOIN vehicles v ON v.id=d.vehicle_id WHERE d.id=$1 FOR UPDATE OF d`,[req.params.id]);
    const main=mainResult.rows[0];
    if (!main) { await client.query('ROLLBACK'); return res.status(404).json({message:'Dispatch order not found.'}); }
    if (!['assigned','in_progress'].includes(main.dispatch_status)) { await client.query('ROLLBACK'); return res.status(409).json({message:'This dispatch order is not ready for execution.'}); }
    if (main.vehicle_status!=='available') throw new Error('The assigned vehicle is not available.');

    const legQuery=`SELECT dl.id,dl.dispatch_id,dl.leg_type,dl.scheduled_start_time,dl.scheduled_end_time,dl.departure_location,dl.destination,
      d.dispatch_status,d.vehicle_id,d.driver_person_id,d.assigned_driver_name,v.vehicle_type,v.seats,v.status AS vehicle_status,
      COALESCE((SELECT SUM(trl.passenger_count) FROM dispatch_leg_requests x JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id WHERE x.dispatch_leg_id=dl.id),0)::int AS passenger_count,
      COALESCE((SELECT BOOL_AND(r.status IN ('submitted','pending','approved')) FROM dispatch_leg_requests x JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id JOIN travel_requests r ON r.id=trl.request_id WHERE x.dispatch_leg_id=dl.id),FALSE) AS requests_available
      FROM dispatch_legs dl JOIN dispatches d ON d.id=dl.dispatch_id JOIN vehicles v ON v.id=d.vehicle_id`;
    const mainLegResult=await client.query(`${legQuery} WHERE dl.dispatch_id=$1 ORDER BY CASE dl.leg_type WHEN 'outbound' THEN 1 ELSE 2 END FOR UPDATE OF dl`,[req.params.id]);
    const mainLegs=mainLegResult.rows;
    if (!mainLegs.length) throw new Error('The dispatch order has no trip legs.');
    for (const [direction,ids] of Object.entries(sharedDispatchLegIds)) {
      if (!['outbound','return'].includes(direction)||!Array.isArray(ids)) throw new Error('Invalid shared dispatch leg selection.');
      if (ids.length&&!mainLegs.some((leg)=>leg.leg_type===direction)) throw new Error('The selected shared direction is not on this dispatch.');
    }
    const mainLegIds=new Set(mainLegs.map((leg)=>Number(leg.id)));
    const peerIdsByDirection=new Map();
    const selectedPeerIds=[];
    for (const direction of ['outbound','return']) {
      const ids=(sharedDispatchLegIds[direction]||[]).map(Number);
      if (ids.some((id)=>!Number.isInteger(id)||id<1)||new Set(ids).size!==ids.length||ids.some((id)=>mainLegIds.has(id))) throw new Error('Invalid or duplicate shared dispatch leg selection.');
      peerIdsByDirection.set(direction,ids);
      selectedPeerIds.push(...ids);
    }
    if (new Set(selectedPeerIds).size!==selectedPeerIds.length) throw new Error('A dispatch leg cannot be selected as a carpool partner more than once.');
    if (selectedPeerIds.length&&main.vehicle_type!=='\u5fa9\u5eb7\u5df4\u58eb') throw new Error('Only an accessible van can create a carpool execution.');

    const participantIds=[Number(req.params.id)];
    if (selectedPeerIds.length) {
      const peerDispatches=await client.query('SELECT DISTINCT dispatch_id FROM dispatch_legs WHERE id=ANY($1::int[])',[selectedPeerIds]);
      participantIds.push(...peerDispatches.rows.map((row)=>Number(row.dispatch_id)));
    }
    const allLegResult=await client.query(`${legQuery} WHERE dl.dispatch_id=ANY($1::int[]) ORDER BY dl.dispatch_id,CASE dl.leg_type WHEN 'outbound' THEN 1 ELSE 2 END FOR UPDATE OF dl`,[participantIds]);
    const allLegs=allLegResult.rows;
    if (!allLegs.length||allLegs.some((leg)=>!['assigned','in_progress'].includes(leg.dispatch_status)||!leg.requests_available)) throw new Error('All participating dispatch orders must be assigned and open.');
    if (allLegs.some((leg)=>leg.vehicle_status!=='available')) throw new Error('A vehicle assigned to a participating dispatch is unavailable.');
    const activeLinks=await client.query('SELECT dispatch_leg_id FROM execution_leg_dispatches WHERE dispatch_leg_id=ANY($1::int[]) AND active=TRUE',[allLegs.map((leg)=>Number(leg.id))]);
    if (activeLinks.rows.length) throw new Error('participant dispatch already has an execution; handle its current execution first.');
    const legById=new Map(allLegs.map((leg)=>[Number(leg.id),leg]));
    const mainByDirection=new Map(mainLegs.map((leg)=>[leg.leg_type,leg]));
    const sharedGroups=[];
    for (const direction of ['outbound','return']) {
      const primary=mainByDirection.get(direction);
      const peerIds=peerIdsByDirection.get(direction)||[];
      if (!peerIds.length) continue;
      const peerLegs=peerIds.map((id)=>legById.get(id));
      if (peerLegs.some((leg)=>!leg||leg.leg_type!==direction||Number(leg.dispatch_id)===Number(req.params.id))) throw new Error('Carpool partners must be different dispatch orders with matching trip directions.');
      if (peerLegs.some((leg)=>new Date(leg.scheduled_start_time).getTime()!==new Date(primary.scheduled_start_time).getTime()||new Date(leg.scheduled_end_time).getTime()!==new Date(primary.scheduled_end_time).getTime())) throw new Error('Carpool trips must have matching scheduled start and end times.');
      if ([primary,...peerLegs].reduce((sum,leg)=>sum+Number(leg.passenger_count),0)>Number(main.seats)) throw new Error('Carpool passenger count exceeds the assigned vehicle capacity.');
      sharedGroups.push({direction,dispatchLegIds:[Number(primary.id),...peerIds]});
    }

    const plannedLegs=[];
    for (const leg of allLegs) {
      const sharedGroup=sharedGroups.find((group)=>group.dispatchLegIds.includes(Number(leg.id)));
      const primary=sharedGroup?mainByDirection.get(sharedGroup.direction):null;
      const vehicleId=sharedGroup?Number(main.vehicle_id):Number(leg.vehicle_id);
      const driverId=sharedGroup?(main.driver_person_id?Number(main.driver_person_id):null):(leg.driver_person_id?Number(leg.driver_person_id):null);
      const start=sharedGroup?primary.scheduled_start_time:leg.scheduled_start_time;
      const end=sharedGroup?primary.scheduled_end_time:leg.scheduled_end_time;
      const vehicle=sharedGroup?main:leg;
      if (!sharedGroup&&Number(leg.passenger_count)>Number(vehicle.seats)) throw new Error('Trip passenger count exceeds vehicle capacity.');
      if (driverId) {
        const driver=await client.query(`SELECT p.id,p.name,p.status,${driverEligibilitySql} AS is_eligible_driver FROM persons p WHERE p.id=$1`,[driverId]);
        if (!driver.rows[0]||driver.rows[0].status!=='active'||driver.rows[0].is_eligible_driver!==true) throw new Error('An assigned driver is inactive or no longer eligible.');
        const leave=await client.query("SELECT 1 FROM driver_leave_requests WHERE driver_person_id=$1 AND status='approved' AND start_date <= $3::date AND end_date >= $2::date LIMIT 1",[driverId,start,end]);
        if (leave.rows.length) throw new Error(`Driver ${driver.rows[0].name} has approved leave during the scheduled trip.`);
      }
      const executionConflict=await client.query(`SELECT 1 FROM execution_legs el JOIN executions e ON e.id=el.execution_id
        WHERE e.status IN ('assigned','in_progress') AND el.scheduled_start_time<$2 AND el.scheduled_end_time>$1
          AND (el.vehicle_id=$3 OR ($4::int IS NOT NULL AND el.driver_person_id=$4)) LIMIT 1`,[start,end,vehicleId,driverId]);
      if (executionConflict.rows.length) throw new Error('overlapping execution: the selected vehicle or driver has another execution at this time.');
      const dispatchConflict=await client.query(`SELECT 1 FROM dispatches d WHERE d.dispatch_status NOT IN ('cancelled','rejected','completed')
        AND NOT (d.id=ANY($5::int[])) AND d.scheduled_start_time<$3 AND d.scheduled_end_time>$2
        AND (d.vehicle_id=$1 OR ($4::int IS NOT NULL AND d.driver_person_id=$4)) LIMIT 1`,[vehicleId,start,end,driverId,participantIds]);
      if (dispatchConflict.rows.length) throw new Error('overlapping dispatch assignment: the selected vehicle or driver has another dispatch at this time.');
      plannedLegs.push({...leg,vehicleId,driverId,start,end,assignedDriverName:sharedGroup?main.assigned_driver_name:leg.assigned_driver_name,sharedDirection:sharedGroup?.direction||null});
    }
    for (let i=0;i<plannedLegs.length;i++) for (let j=i+1;j<plannedLegs.length;j++) {
      const left=plannedLegs[i],right=plannedLegs[j];
      const sharedSameTrip=left.sharedDirection&&left.sharedDirection===right.sharedDirection;
      const overlaps=new Date(left.start)<new Date(right.end)&&new Date(left.end)>new Date(right.start);
      if (!sharedSameTrip&&overlaps&&(left.vehicleId===right.vehicleId||(left.driverId&&left.driverId===right.driverId))) throw new Error('The same vehicle or driver cannot have overlapping trips.');
    }

    const executionIdByDispatch=new Map();
    for (const dispatchId of participantIds) {
      const executionNo=await generateDocumentNo(client,'B');
      const inserted=await client.query('INSERT INTO executions (execution_no,notes) VALUES ($1,$2) RETURNING id',[executionNo,'']);
      executionIdByDispatch.set(dispatchId,Number(inserted.rows[0].id));
    }
    const executionLegIdByDispatchLeg=new Map();
    for (const leg of plannedLegs) {
      const executionId=executionIdByDispatch.get(Number(leg.dispatch_id));
      const inserted=await client.query(`INSERT INTO execution_legs (execution_id,leg_type,vehicle_id,driver_person_id,assigned_driver_name,scheduled_start_time,scheduled_end_time)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[executionId,leg.leg_type,leg.vehicleId,leg.driverId,leg.driverId?null:leg.assignedDriverName,leg.start,leg.end]);
      const executionLegId=Number(inserted.rows[0].id);
      executionLegIdByDispatchLeg.set(Number(leg.id),executionLegId);
      await client.query('INSERT INTO execution_leg_dispatches (execution_leg_id,dispatch_leg_id) VALUES ($1,$2)',[executionLegId,Number(leg.id)]);
      const requestIds=await client.query('SELECT DISTINCT trl.request_id FROM dispatch_leg_requests x JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id WHERE x.dispatch_leg_id=$1',[Number(leg.id)]);
      await client.query("UPDATE travel_requests SET status='approved',actual_driver_person_id=$1,updated_at=NOW() WHERE id=ANY($2::int[]) AND status NOT IN ('cancelled','rejected')",[leg.driverId,requestIds.rows.map((row)=>Number(row.request_id))]);
    }
    for (const group of sharedGroups) {
      const executionLegIds=group.dispatchLegIds.map((dispatchLegId)=>executionLegIdByDispatchLeg.get(dispatchLegId));
      for (let i=0;i<executionLegIds.length;i++) for (let j=i+1;j<executionLegIds.length;j++) {
        const pair=executionLegIds[i]<executionLegIds[j]?[executionLegIds[i],executionLegIds[j]]:[executionLegIds[j],executionLegIds[i]];
        await client.query('INSERT INTO execution_leg_shares (execution_leg_id,shared_execution_leg_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',pair);
      }
    }
    await client.query('COMMIT');
    const records=await Promise.all([...executionIdByDispatch.values()].map((id)=>getExecutionRecord(id)));
    res.status(201).json({executions:records.filter(Boolean)});
  } catch(error) {
    await client.query('ROLLBACK');
    const conflict=['participant dispatch already has an execution','overlapping execution','overlapping dispatch assignment'].some((message)=>error.message?.includes(message));
    res.status(conflict?409:400).json({message:error.message});
  } finally { client.release(); }
});

app.post('/api/executions', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  const { notes = '', legs } = req.body || {};
  if (!Array.isArray(legs) || legs.length < 1 || legs.length > 2) return res.status(400).json({ message: '一張執行單需包含一至兩個行程方向。' });
  const validLegs = legs.filter((leg) => Array.isArray(leg.dispatchLegIds) && leg.dispatchLegIds.length);
  if (!validLegs.length || validLegs.some((leg) => !['outbound','return'].includes(leg.legType) || !leg.vehicleId || !leg.scheduledStartTime || !leg.scheduledEndTime || new Date(leg.scheduledEndTime) <= new Date(leg.scheduledStartTime))) return res.status(400).json({ message: '每筆行駛紀錄都需選擇車輛，並填寫正確的起訖時間。' });
  if (new Set(validLegs.map((leg) => leg.legType)).size !== validLegs.length) return res.status(400).json({ message: '去程或回程不可重複選取。' });
  const selectedIds = validLegs.flatMap((leg) => leg.dispatchLegIds.map(Number));
  if (selectedIds.some((id) => !Number.isInteger(id) || id < 1) || new Set(selectedIds).size !== selectedIds.length) return res.status(400).json({ message: '派車方向資料無效或重複，請重新選取。' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM dispatch_legs WHERE id=ANY($1::int[]) FOR UPDATE', [selectedIds]);
    const details = await client.query(`SELECT dl.id,dl.dispatch_id,dl.leg_type,dl.scheduled_start_time,d.dispatch_status,d.vehicle_id AS current_vehicle_id,d.driver_person_id AS current_driver_id,d.assigned_driver_name,
      COALESCE(SUM(trl.passenger_count),0)::int AS passenger_count,
      COALESCE(BOOL_AND(r.status IN ('submitted','pending','approved')),FALSE) AS requests_available
      FROM dispatch_legs dl JOIN dispatches d ON d.id=dl.dispatch_id
      LEFT JOIN dispatch_leg_requests x ON x.dispatch_leg_id=dl.id
      LEFT JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id
      LEFT JOIN travel_requests r ON r.id=trl.request_id
      WHERE dl.id=ANY($1::int[]) GROUP BY dl.id,d.id`, [selectedIds]);
    if (details.rows.length !== selectedIds.length) throw new Error('部分派車資料已不存在，請重新整理後再試。');
    const busy = await client.query('SELECT dispatch_leg_id FROM execution_leg_dispatches WHERE dispatch_leg_id=ANY($1::int[]) AND active=TRUE', [selectedIds]);
    if (busy.rows.length) throw new Error('部分派車方向已建立執行單，請取消重複選取。');
    const selectedDrivers = new Map();
    for (const leg of validLegs) {
      const linked = details.rows.filter((row) => leg.dispatchLegIds.map(Number).includes(Number(row.id)));
      const inheritedDrivers = [...new Set(linked.map((row) => row.current_driver_id).filter(Boolean).map(Number))];
      if (!leg.driverPersonId && inheritedDrivers.length > 1) throw new Error(`${leg.legType === 'outbound' ? '去程' : '回程'}派車安排有多位駕駛，請在執行單明確選擇一位駕駛。`);
      const selectedDriverId = leg.driverPersonId ? Number(leg.driverPersonId) : inheritedDrivers[0] || null;
      selectedDrivers.set(leg.legType, selectedDriverId);
      if (linked.some((row) => row.leg_type !== leg.legType)) throw new Error('所選派車方向與執行單的行駛方向不符。');
      if (linked.some((row) => new Date(row.scheduled_start_time).getTime() !== new Date(linked[0].scheduled_start_time).getTime() || new Date(row.scheduled_start_time).getTime() !== new Date(leg.scheduledStartTime).getTime())) throw new Error('共乘派車單必須安排在相同日期及出發時間，並與執行單時間一致');
      if (linked.some((row) => row.dispatch_status !== 'assigned' || !row.requests_available)) throw new Error('僅能將尚有效且已安排的派車資料加入執行單。');
      const vehicle = await client.query("SELECT id,seats FROM vehicles WHERE id=$1 AND status='available'", [Number(leg.vehicleId)]);
      if (!vehicle.rows[0]) throw new Error('所選車輛目前不可用，請重新選擇車輛。');
      if (linked.reduce((sum, row) => sum + Number(row.passenger_count), 0) > Number(vehicle.rows[0].seats)) throw new Error(`${leg.legType === 'outbound' ? '去程' : '回程'}乘車人數超過車輛可乘載人數。`);
      if (selectedDriverId) {
        const driver = await client.query(`SELECT p.id,p.name,p.status,${driverEligibilitySql} AS is_eligible_driver FROM persons p WHERE p.id=$1`, [selectedDriverId]);
        if (!driver.rows[0]) throw new Error('找不到所選駕駛的人員資料，請重新選擇駕駛。');
        if (driver.rows[0].status !== 'active') throw new Error(`駕駛「${driver.rows[0].name}」目前已停用，請重新選擇有效駕駛。`);
        if (driver.rows[0].is_eligible_driver !== true) throw new Error(`人員「${driver.rows[0].name}」尚未關聯啟用中的駕駛角色帳號，請重新選擇有效駕駛。`);
        const leave = await client.query("SELECT 1 FROM driver_leave_requests WHERE driver_person_id=$1 AND status='approved' AND start_date <= $3::date AND end_date >= $2::date LIMIT 1", [selectedDriverId,leg.scheduledStartTime,leg.scheduledEndTime]);
        if (leave.rows.length) throw new Error(`駕駛「${driver.rows[0].name}」於執行時間已有核准假別，請重新安排。`);
      }
      const conflict = await client.query(`SELECT 1 FROM execution_legs el JOIN executions e ON e.id=el.execution_id
        WHERE e.status IN ('assigned','in_progress') AND el.scheduled_start_time < $2 AND el.scheduled_end_time > $1
          AND (el.vehicle_id=$3 OR ($4::int IS NOT NULL AND el.driver_person_id=$4)) LIMIT 1`, [leg.scheduledStartTime,leg.scheduledEndTime,Number(leg.vehicleId),selectedDriverId]);
      if (conflict.rows.length) throw new Error('所選車輛或駕駛在此時段已有其他執行單。');
      const selectedDispatchIds = [...new Set(details.rows.map((row) => Number(row.dispatch_id)))];
      const dispatchConflict = await client.query(`SELECT 1 FROM dispatches d WHERE d.dispatch_status NOT IN ('cancelled','rejected','completed')
        AND NOT EXISTS (SELECT 1 FROM dispatch_legs linked_dl WHERE linked_dl.dispatch_id=d.id AND NOT EXISTS (SELECT 1 FROM execution_leg_dispatches linked_eld WHERE linked_eld.dispatch_leg_id=linked_dl.id AND linked_eld.active=TRUE))
        AND NOT (d.id=ANY($5::int[])) AND (($2 < d.scheduled_end_time AND $3 > d.scheduled_start_time)
          AND (d.vehicle_id=$1 OR ($4::int IS NOT NULL AND d.driver_person_id=$4))) LIMIT 1`,
      [Number(leg.vehicleId),leg.scheduledStartTime,leg.scheduledEndTime,selectedDriverId,selectedDispatchIds]);
      if (dispatchConflict.rows.length) throw new Error('所選車輛或駕駛在此時段已安排其他派車。');
    }
    for (let i=0;i<validLegs.length;i++) for (let j=i+1;j<validLegs.length;j++) {
      const left=validLegs[i],right=validLegs[j];
      const overlaps=new Date(left.scheduledStartTime)<new Date(right.scheduledEndTime)&&new Date(left.scheduledEndTime)>new Date(right.scheduledStartTime);
      if (overlaps&&(Number(left.vehicleId)===Number(right.vehicleId)||(selectedDrivers.get(left.legType)&&selectedDrivers.get(left.legType)===selectedDrivers.get(right.legType)))) throw new Error('重疊時段的行駛紀錄不可使用同一車輛或同一駕駛。');
    }
    const executionNo = await generateDocumentNo(client, 'B');
    const execution = await client.query('INSERT INTO executions (execution_no,notes) VALUES ($1,$2) RETURNING id', [executionNo,String(notes || '').trim()]);
    for (const leg of validLegs) {
      const selectedDriverId = selectedDrivers.get(leg.legType) || null;
      const linked = details.rows.filter((row) => leg.dispatchLegIds.map(Number).includes(Number(row.id)));
      const inheritedName = linked.find((row) => row.assigned_driver_name)?.assigned_driver_name || null;
      const created = await client.query(`INSERT INTO execution_legs (execution_id,leg_type,vehicle_id,driver_person_id,assigned_driver_name,scheduled_start_time,scheduled_end_time)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [execution.rows[0].id,leg.legType,Number(leg.vehicleId),selectedDriverId,selectedDriverId ? null : inheritedName,leg.scheduledStartTime,leg.scheduledEndTime]);
      for (const dispatchLegId of leg.dispatchLegIds) await client.query('INSERT INTO execution_leg_dispatches (execution_leg_id,dispatch_leg_id) VALUES ($1,$2)', [created.rows[0].id,Number(dispatchLegId)]);
      const requestIds = await client.query('SELECT DISTINCT trl.request_id FROM dispatch_leg_requests x JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id WHERE x.dispatch_leg_id=ANY($1::int[])', [leg.dispatchLegIds]);
      await client.query("UPDATE travel_requests SET status='approved',actual_driver_person_id=$1,updated_at=NOW() WHERE id=ANY($2::int[]) AND status NOT IN ('cancelled','rejected')", [selectedDriverId,requestIds.rows.map((row) => row.request_id)]);
    }
    await client.query('COMMIT');
    res.status(201).json(await getExecutionRecord(execution.rows[0].id));
  } catch (error) {
    await client.query('ROLLBACK');
    const conflict = ['部分派車方向已建立', '時段已有其他執行單', '時段已安排其他派車'].some((message) => error.message?.includes(message));
    res.status(conflict ? 409 : 400).json({ message: error.message });
  }
  finally { client.release(); }
});

app.put('/api/executions/:id', requireRoles('admin','administrative_admin','dispatcher','driver'), async (req,res) => {
  const { notes = '', legs } = req.body || {};
  if (!Array.isArray(legs) || legs.length !== 1) return res.status(400).json({ message: '一筆執行單只能記錄一趟去程或回程' });
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const current=await client.query('SELECT * FROM executions WHERE id=$1 FOR UPDATE',[req.params.id]);
    if (!current.rows[0]) { await client.query('ROLLBACK'); return res.status(404).json({message:'找不到執行單。'}); }
    if (current.rows[0].status!=='assigned') { await client.query('ROLLBACK'); return res.status(409).json({message:'執行單已開始或完成，無法修改安排。'}); }
    const existing=await client.query(`SELECT el.*,array_agg(eld.dispatch_leg_id ORDER BY eld.dispatch_leg_id) AS dispatch_leg_ids,
      EXISTS (SELECT 1 FROM execution_leg_shares share_link WHERE share_link.execution_leg_id=el.id OR share_link.shared_execution_leg_id=el.id) AS is_shared
      FROM execution_legs el LEFT JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE WHERE el.execution_id=$1 GROUP BY el.id`,[req.params.id]);
    const changes=new Map(legs.map((leg)=>[leg.legType,leg]));
    if (changes.size!==legs.length || existing.rows.some((leg)=>!changes.has(leg.leg_type)) || existing.rows.length!==changes.size) throw new Error('修改時需保留原有的行駛方向。');
    for (let i=0;i<existing.rows.length;i++) for (let j=i+1;j<existing.rows.length;j++) {
      const left=changes.get(existing.rows[i].leg_type),right=changes.get(existing.rows[j].leg_type);
      const overlaps=new Date(left.scheduledStartTime)<new Date(right.scheduledEndTime)&&new Date(left.scheduledEndTime)>new Date(right.scheduledStartTime);
      if (overlaps&&(Number(left.vehicleId)===Number(right.vehicleId)||(left.driverPersonId&&Number(left.driverPersonId)===Number(right.driverPersonId)))) throw new Error('重疊時段的行駛紀錄不可使用同一車輛或同一駕駛。');
    }
    for (const currentLeg of existing.rows) {
      const next=changes.get(currentLeg.leg_type);
      if (currentLeg.is_shared && (Number(next.vehicleId)!==Number(currentLeg.vehicle_id) || (next.driverPersonId ? Number(next.driverPersonId) : null)!==(currentLeg.driver_person_id ? Number(currentLeg.driver_person_id) : null) || new Date(next.scheduledStartTime).getTime()!==new Date(currentLeg.scheduled_start_time).getTime() || new Date(next.scheduledEndTime).getTime()!==new Date(currentLeg.scheduled_end_time).getTime())) throw new Error('共乘趟次已與其他執行單關聯，請取消後重新建立共乘安排再調整車輛、駕駛或時間。');
      const original=(currentLeg.dispatch_leg_ids||[]).map(Number).sort((a,b)=>a-b);
      const requested=(next.dispatchLegIds||[]).map(Number).sort((a,b)=>a-b);
      if (original.join(',')!==requested.join(',')) throw new Error('執行單建立後不可變更關聯的派車資料。');
      const planned=await client.query('SELECT scheduled_start_time FROM dispatch_legs WHERE id=ANY($1::int[])',[currentLeg.dispatch_leg_ids||[]]);
      if (planned.rows.some((row)=>new Date(row.scheduled_start_time).getTime()!==new Date(next.scheduledStartTime).getTime())) throw new Error('執行時間必須與關聯派車單的安排時間相同');
      if (!next.vehicleId || !next.scheduledStartTime || !next.scheduledEndTime || new Date(next.scheduledEndTime)<=new Date(next.scheduledStartTime)) throw new Error('每筆行駛紀錄都需選擇車輛，並填寫正確的起訖時間。');
      const vehicle=await client.query("SELECT seats FROM vehicles WHERE id=$1 AND status='available'",[Number(next.vehicleId)]);
      if (!vehicle.rows[0]) throw new Error('所選車輛目前不可用，請重新選擇車輛。');
      const linked=await client.query(`SELECT COALESCE(SUM(trl.passenger_count),0)::int AS passenger_count FROM execution_leg_dispatches eld JOIN dispatch_leg_requests x ON x.dispatch_leg_id=eld.dispatch_leg_id JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id WHERE eld.execution_leg_id=$1 AND eld.active=TRUE`,[currentLeg.id]);
      if (Number(linked.rows[0].passenger_count)>Number(vehicle.rows[0].seats)) throw new Error(`${currentLeg.leg_type==='outbound'?'去程':'回程'}乘車人數超過車輛可乘載人數。`);
      if (next.driverPersonId) {
        const driver=await client.query(`SELECT p.id,p.name,p.status,${driverEligibilitySql} AS is_eligible_driver FROM persons p WHERE p.id=$1`,[Number(next.driverPersonId)]);
        if (!driver.rows[0]) throw new Error('找不到所選駕駛的人員資料，請重新選擇駕駛。');
        if (driver.rows[0].status!=='active') throw new Error(`駕駛「${driver.rows[0].name}」目前已停用，請重新選擇有效駕駛。`);
        if (driver.rows[0].is_eligible_driver!==true) throw new Error(`人員「${driver.rows[0].name}」尚未關聯啟用中的駕駛角色帳號，請重新選擇有效駕駛。`);
        const leave=await client.query("SELECT 1 FROM driver_leave_requests WHERE driver_person_id=$1 AND status='approved' AND start_date <= $3::date AND end_date >= $2::date LIMIT 1",[Number(next.driverPersonId),next.scheduledStartTime,next.scheduledEndTime]);
        if (leave.rows.length) throw new Error(`駕駛「${driver.rows[0].name}」於執行時間已有核准假別，請重新安排。`);
      }
      const conflict=await client.query(`SELECT 1 FROM execution_legs el JOIN executions e ON e.id=el.execution_id WHERE e.status IN ('assigned','in_progress') AND e.id<>$1 AND el.scheduled_start_time<$3 AND el.scheduled_end_time>$2 AND (el.vehicle_id=$4 OR ($5::int IS NOT NULL AND el.driver_person_id=$5)) LIMIT 1`,[req.params.id,next.scheduledStartTime,next.scheduledEndTime,Number(next.vehicleId),next.driverPersonId?Number(next.driverPersonId):null]);
      if (conflict.rows.length) throw new Error('所選車輛或駕駛在此時段已有其他執行單。');
      await client.query(`UPDATE execution_legs SET vehicle_id=$1,driver_person_id=$2,assigned_driver_name=CASE WHEN $2::int IS NOT NULL THEN NULL ELSE assigned_driver_name END,scheduled_start_time=$3,scheduled_end_time=$4,updated_at=NOW() WHERE id=$5`,[Number(next.vehicleId),next.driverPersonId?Number(next.driverPersonId):null,next.scheduledStartTime,next.scheduledEndTime,currentLeg.id]);
      if (next.driverPersonId) await client.query(`UPDATE travel_requests SET actual_driver_person_id=$1,updated_at=NOW() WHERE id IN (SELECT DISTINCT trl.request_id FROM execution_leg_dispatches eld JOIN dispatch_leg_requests x ON x.dispatch_leg_id=eld.dispatch_leg_id JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id WHERE eld.execution_leg_id=$2 AND eld.active=TRUE)`,[Number(next.driverPersonId),currentLeg.id]);
    }
    await client.query('UPDATE executions SET notes=$1,updated_at=NOW() WHERE id=$2',[String(notes||'').trim(),req.params.id]);
    await client.query('COMMIT');
    res.json(await getExecutionRecord(req.params.id));
  } catch(error) { await client.query('ROLLBACK'); res.status(error.message?.includes('已')?409:400).json({message:error.message}); }
  finally { client.release(); }
});

app.post('/api/executions/:id/cancel', requireRoles('admin','administrative_admin','dispatcher','driver'), async (req,res) => {
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const found=await client.query('SELECT * FROM executions WHERE id=$1 FOR UPDATE',[req.params.id]);
    if (!found.rows[0]) { await client.query('ROLLBACK'); return res.status(404).json({message:'找不到執行單。'}); }
    if (found.rows[0].status!=='assigned') { await client.query('ROLLBACK'); return res.status(409).json({message:'執行單已開始或完成，無法取消。'}); }
    const dispatches=await client.query('SELECT DISTINCT dl.dispatch_id FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id WHERE el.execution_id=$1',[req.params.id]);
    const requests=await client.query('SELECT DISTINCT trl.request_id FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE JOIN dispatch_leg_requests x ON x.dispatch_leg_id=eld.dispatch_leg_id JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id WHERE el.execution_id=$1',[req.params.id]);
    await client.query("UPDATE executions SET status='cancelled',updated_at=NOW() WHERE id=$1",[req.params.id]);
    await client.query('UPDATE execution_leg_dispatches SET active=FALSE WHERE execution_leg_id IN (SELECT id FROM execution_legs WHERE execution_id=$1) AND active=TRUE',[req.params.id]);
    for (const row of dispatches.rows) {
      const state=await client.query(`SELECT COUNT(*)::int AS total,COUNT(*) FILTER (WHERE e.status='completed')::int AS completed,BOOL_OR(e.status='in_progress') AS in_progress
        FROM dispatch_legs dl LEFT JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=dl.id AND eld.active=TRUE LEFT JOIN execution_legs el ON el.id=eld.execution_leg_id LEFT JOIN executions e ON e.id=el.execution_id WHERE dl.dispatch_id=$1`,[row.dispatch_id]);
      const s=state.rows[0]; const status=s.total>0&&s.total===s.completed?'completed':s.in_progress?'in_progress':'assigned';
      await client.query('UPDATE dispatches SET dispatch_status=$1,trip_status=$1,updated_at=NOW() WHERE id=$2 AND dispatch_status NOT IN (\'cancelled\',\'completed\')',[status,row.dispatch_id]);
    }
    for (const row of requests.rows) {
      const state=await client.query(`SELECT COUNT(*)::int AS total,COUNT(*) FILTER (WHERE e.status='completed')::int AS completed,BOOL_OR(e.status='in_progress') AS in_progress
        FROM travel_request_legs trl LEFT JOIN dispatch_leg_requests x ON x.travel_request_leg_id=trl.id LEFT JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=x.dispatch_leg_id AND eld.active=TRUE LEFT JOIN execution_legs el ON el.id=eld.execution_leg_id LEFT JOIN executions e ON e.id=el.execution_id WHERE trl.request_id=$1`,[row.request_id]);
      const s=state.rows[0]; const status=s.total>0&&s.total===s.completed?'completed':'approved';
      await client.query("UPDATE travel_requests SET status=$1,updated_at=NOW() WHERE id=$2 AND status NOT IN ('cancelled','rejected')",[status,row.request_id]);
    }
    await client.query(`INSERT INTO audit_logs (entity_type,entity_id,action,actor,details,notes) VALUES ('execution',$1,'cancel',$2,$3,$4)`,[Number(req.params.id),req.authUser.username,JSON.stringify({executionNo:found.rows[0].execution_no,reason:String(req.body?.reason||'').trim()}),String(req.body?.reason||'').trim()]);
    await client.query('COMMIT');
    res.json(await getExecutionRecord(req.params.id));
  } catch(error) { await client.query('ROLLBACK'); res.status(500).json({message:error.message}); }
  finally { client.release(); }
});

app.post('/api/executions/:id/execute', requireRoles('admin','administrative_admin','dispatcher','driver'), async (req,res) => {
  const { tripStatus,startMileage,endMileage,segmentMileages,eventType='update' } = req.body || {};
  if (!['in_progress','completed'].includes(tripStatus)) return res.status(400).json({ message: '執行狀態無效，請重新操作。' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT * FROM executions WHERE id=$1 FOR UPDATE',[req.params.id]);
    const current = found.rows[0];
    if (!current) { await client.query('ROLLBACK'); return res.status(404).json({ message: '找不到執行單。' }); }
    const segments = await client.query('SELECT * FROM execution_legs WHERE execution_id=$1',[req.params.id]);
    if (tripStatus==='in_progress' && current.status!=='assigned') { await client.query('ROLLBACK'); return res.status(409).json({ message: '只有尚未出車的執行單可以登錄出車。' }); }
    if (tripStatus==='completed' && current.status!=='in_progress') { await client.query('ROLLBACK'); return res.status(409).json({ message: '只有行程中的執行單可以登錄完成。' }); }
    const mileageValues=segmentMileages && typeof segmentMileages==='object' ? segmentMileages : segments.rows.length===1 ? { [segments.rows[0].leg_type]: tripStatus==='in_progress'?startMileage:endMileage } : {};
    const linkedDispatchIds=await client.query('SELECT DISTINCT dl.dispatch_id FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id WHERE el.execution_id=$1 AND eld.active=TRUE',[req.params.id]);
    for (const segment of segments.rows) {
      const reading=Number(mileageValues[segment.leg_type]);
      const direction=segment.leg_type==='outbound'?'去程':'回程';
      if (!Number.isSafeInteger(reading)||reading<0) { await client.query('ROLLBACK'); return res.status(400).json({ message: `${direction}里程必須為 0 或正整數。` }); }
      const priorValue=tripStatus==='completed' ? segment.start_mileage ?? (segments.rows.length===1 ? current.start_mileage : null) : null;
      const prior=priorValue==null ? null : Number(priorValue);
      if (tripStatus==='completed' && (prior==null||!Number.isSafeInteger(prior)||reading<prior)) { await client.query('ROLLBACK'); return res.status(400).json({ message: `${direction}需先登錄起始里程，結束里程不可小於起始里程。` }); }
      const latest=await client.query(`SELECT GREATEST(
        COALESCE((SELECT MAX(GREATEST(COALESCE(start_mileage,0),COALESCE(end_mileage,0))) FROM execution_legs el JOIN executions e ON e.id=el.execution_id WHERE el.vehicle_id=$1 AND el.execution_id<>$2 AND e.status IN ('in_progress','completed')),0),
        COALESCE((SELECT MAX(GREATEST(COALESCE(start_mileage,0),COALESCE(end_mileage,0))) FROM dispatches WHERE vehicle_id=$1 AND id<>ALL($3::int[])),0),
        COALESCE((SELECT MAX(mileage) FROM mileage_records WHERE vehicle_id=$1),0))::int AS mileage`,[segment.vehicle_id,req.params.id,linkedDispatchIds.rows.map((row)=>Number(row.dispatch_id))]);
      if (reading<Number(latest.rows[0].mileage)) { await client.query('ROLLBACK'); return res.status(409).json({message:`${direction}里程不可小於該車輛最近登錄的里程數（${latest.rows[0].mileage}）。`}); }
      await client.query(`UPDATE execution_legs SET start_mileage=CASE WHEN $1='in_progress' THEN $2 ELSE start_mileage END,end_mileage=CASE WHEN $1='completed' THEN $2 ELSE end_mileage END,updated_at=NOW() WHERE id=$3`,[tripStatus,reading,segment.id]);
    }
    const firstReading=Number(mileageValues[segments.rows[0].leg_type]);
    const updated=await client.query(`UPDATE executions SET status=$1,started_at=CASE WHEN $1='in_progress' THEN NOW() ELSE started_at END,completed_at=CASE WHEN $1='completed' THEN NOW() ELSE completed_at END,start_mileage=CASE WHEN $1='in_progress' AND $4=1 THEN $2 ELSE start_mileage END,end_mileage=CASE WHEN $1='completed' AND $4=1 THEN $3 ELSE end_mileage END,updated_at=NOW() WHERE id=$5 RETURNING *`,[tripStatus,tripStatus==='in_progress'?firstReading:null,tripStatus==='completed'?firstReading:null,segments.rows.length,req.params.id]);
    const touched=await client.query('SELECT DISTINCT dl.dispatch_id FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id WHERE el.execution_id=$1 AND eld.active=TRUE',[req.params.id]);
    for (const row of touched.rows) {
      const state=await client.query(`SELECT COUNT(*)::int AS total,COUNT(*) FILTER (WHERE e.status='completed')::int AS completed,BOOL_OR(e.status='in_progress') AS in_progress,COUNT(*) FILTER (WHERE e.status='cancelled')::int AS cancelled
        FROM dispatch_legs dl LEFT JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=dl.id AND eld.active=TRUE LEFT JOIN execution_legs el ON el.id=eld.execution_leg_id LEFT JOIN executions e ON e.id=el.execution_id WHERE dl.dispatch_id=$1`,[row.dispatch_id]);
      const s=state.rows[0]; const dispatchStatus=s.total>0&&s.completed===s.total?'completed':s.in_progress?'in_progress':s.cancelled===s.total?'cancelled':'assigned';
      await client.query('UPDATE dispatches SET dispatch_status=$1,trip_status=$1,started_at=CASE WHEN $1=\'in_progress\' AND started_at IS NULL THEN NOW() ELSE started_at END,completed_at=CASE WHEN $1=\'completed\' THEN NOW() ELSE completed_at END,updated_at=NOW() WHERE id=$2',[dispatchStatus,row.dispatch_id]);
    }
    const requests=await client.query('SELECT DISTINCT trl.request_id FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE JOIN dispatch_leg_requests x ON x.dispatch_leg_id=eld.dispatch_leg_id JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id WHERE el.execution_id=$1',[req.params.id]);
    for (const row of requests.rows) {
      const requestState=await client.query(`SELECT COUNT(*)::int AS total,COUNT(*) FILTER (WHERE e.status='completed')::int AS completed FROM travel_request_legs trl LEFT JOIN dispatch_leg_requests x ON x.travel_request_leg_id=trl.id LEFT JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=x.dispatch_leg_id AND eld.active=TRUE LEFT JOIN execution_legs el ON el.id=eld.execution_leg_id LEFT JOIN executions e ON e.id=el.execution_id WHERE trl.request_id=$1`,[row.request_id]);
      if (requestState.rows[0].total) await client.query("UPDATE travel_requests SET status=$1,updated_at=NOW() WHERE id=$2 AND status NOT IN ('cancelled','rejected')",[requestState.rows[0].completed===requestState.rows[0].total?'completed':'approved',row.request_id]);
    }
    await client.query('COMMIT');
    res.json(await getExecutionRecord(updated.rows[0].id));
  } catch(error) { await client.query('ROLLBACK'); res.status(500).json({message:error.message}); }
  finally { client.release(); }
});

app.get('/api/notifications', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  try {
    const result = await query(
      `SELECT *
       FROM notifications
       ORDER BY created_at DESC, id DESC`,
    );

    res.json(result.rows.map(normalizeNotification));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.get('/api/audit-logs', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  try {
    const scope = hasRole(req.authUser, 'admin') ? '' : "WHERE entity_type='dispatch'";
    const result = await query(
      `SELECT *
       FROM audit_logs
       ${scope}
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

app.get('/api/vehicles/:id/maintenance', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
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

app.post('/api/vehicles/:id/maintenance', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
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

app.get('/api/vehicles/:id/mileage', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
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

app.post('/api/vehicles/:id/mileage', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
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

app.get('/api/vehicles/:id/incidents', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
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

app.post('/api/vehicles/:id/incidents', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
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

app.post('/api/requests/:id/dispatch', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  const {
    vehicleId,
    driverPersonId,
    dispatchStatus = 'assigned',
    scheduledStartTime,
    scheduledEndTime,
    notes,
  } = req.body || {};

  if (!vehicleId || !scheduledStartTime || !scheduledEndTime) {
    return res.status(400).json({
      message: 'vehicleId, scheduledStartTime and scheduledEndTime are required',
    });
  }

  try {
    const requestResult = await query('SELECT * FROM travel_requests WHERE id = $1', [req.params.id]);
    if (requestResult.rows.length === 0) {
      return res.status(404).json({ message: 'request not found' });
    }
    const requestRecord = requestResult.rows[0];
    const alreadyCreated = await query('SELECT id FROM dispatches WHERE request_id=$1 ORDER BY id DESC LIMIT 1', [req.params.id]);
    if (alreadyCreated.rows[0]) return res.status(409).json({ message: 'Dispatch order already exists; assign the existing dispatch record.', dispatchId: alreadyCreated.rows[0].id });
    const selectedVehicle = await query("SELECT id,vehicle_type,status FROM vehicles WHERE id=$1", [Number(vehicleId)]);
    if (!selectedVehicle.rows[0] || selectedVehicle.rows[0].status !== 'available') return res.status(400).json({ message: 'an available vehicle is required' });
    if (requestRecord.requested_vehicle_type && selectedVehicle.rows[0].vehicle_type !== requestRecord.requested_vehicle_type) {
      return res.status(400).json({ message: 'selected vehicle does not match the requested vehicle type' });
    }
    const selfDrive = requestRecord.booking_type === 'self_drive';
    const assignedDriverId = selfDrive ? null : Number(driverPersonId);
    const assignedDriverName = selfDrive ? String(requestRecord.self_drive_driver_name || '').trim() : null;
    if (selfDrive && !assignedDriverName) return res.status(400).json({ message: 'self-drive driver name is missing from the dispatch order' });
    if (!selfDrive && !driverPersonId) return res.status(400).json({ message: 'driverPersonId is required for dispatched driving' });
    if (!selfDrive) {
      const driver = await query("SELECT id FROM persons WHERE id=$1 AND status='active'", [assignedDriverId]);
      if (!driver.rows[0]) return res.status(400).json({ message: 'an active driver is required' });
    }

    const conflict = await findDispatchConflict({
      vehicleId,
      driverPersonId: assignedDriverId,
      scheduledStartTime,
      scheduledEndTime,
    });

    if (conflict) {
      const conflictTarget = conflict.vehicle_id === Number(vehicleId) && assignedDriverId && Number(conflict.driver_person_id) === assignedDriverId
        ? '車輛與駕駛'
        : Number(conflict.vehicle_id) === Number(vehicleId)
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
        assigned_driver_name,
        dispatch_status,
        scheduled_start_time,
        scheduled_end_time,
        notes
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [req.params.id, vehicleId, assignedDriverId, assignedDriverName, dispatchStatus, scheduledStartTime, scheduledEndTime, notes || ''],
    );

    const requestedLegs = await query('SELECT * FROM travel_request_legs WHERE request_id=$1 ORDER BY CASE leg_type WHEN \'outbound\' THEN 1 ELSE 2 END', [req.params.id]);
    for (const requestLeg of requestedLegs.rows) {
      const dispatchLeg = await query(`INSERT INTO dispatch_legs (dispatch_id,leg_type,scheduled_start_time,scheduled_end_time,departure_location,destination)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [result.rows[0].id,requestLeg.leg_type,requestLeg.start_time,requestLeg.end_time,requestLeg.departure_location,requestLeg.destination]);
      await query('INSERT INTO dispatch_leg_requests (dispatch_leg_id,travel_request_leg_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [dispatchLeg.rows[0].id,requestLeg.id]);
    }

    await query(
      `UPDATE travel_requests
       SET actual_driver_person_id = $1,
           status = 'approved',
           updated_at = NOW()
       WHERE id = $2`,
      [assignedDriverId, req.params.id],
    );

    res.status(201).json(normalizeDispatch(result.rows[0]));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/dispatches/:id/cancel', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  const { reason } = req.body || {};

  try {
    const dispatchLookup = await query(
      `SELECT d.*, v.plate_no, COALESCE(d.assigned_driver_name,p.name) AS driver_name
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
    if (await dispatchHasExecution(req.params.id)) return res.status(409).json({ message: 'manage this trip through its execution sheet' });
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

    const requestBeforeResult = await query('SELECT status FROM travel_requests WHERE id = $1', [current.request_id]);
    const requestBefore = requestBeforeResult.rows[0];
    await query(
      `UPDATE travel_requests
       SET actual_driver_person_id = NULL,
           status = 'pending',
           updated_at = NOW()
       WHERE id = $1`,
      [current.request_id],
    );
    await query(
      `INSERT INTO audit_logs (entity_type, entity_id, action, actor, details, notes)
       VALUES ('request', $1, 'dispatch_cancelled', $2, $3, $4)`,
      [Number(current.request_id), req.authUser.username, JSON.stringify({ fromStatus: requestBefore?.status, toStatus: 'pending', reason: reason || 'dispatcher cancelled dispatch' }), reason || 'dispatcher cancelled dispatch'],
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

app.patch('/api/dispatches/:id/reassign', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  const { vehicleId, driverPersonId, scheduledStartTime, scheduledEndTime, notes, allowOverlap = false } = req.body || {};
  if (!vehicleId || !scheduledStartTime || !scheduledEndTime || new Date(scheduledEndTime) <= new Date(scheduledStartTime)) {
    return res.status(400).json({ message: '\u8eca\u8f1b\u3001\u6709\u6548\u7684\u6d3e\u8eca\u8d77\u8fc4\u6642\u9593\u70ba\u5fc5\u586b\u6b04\u4f4d\u3002' });
  }
  try {
    const lookup = await query(`SELECT d.*,r.booking_type,r.self_drive_driver_name,r.requested_vehicle_type,v.plate_no,
      COALESCE(d.assigned_driver_name,p.name) AS driver_name
      FROM dispatches d JOIN travel_requests r ON r.id=d.request_id
      LEFT JOIN vehicles v ON v.id=d.vehicle_id LEFT JOIN persons p ON p.id=d.driver_person_id WHERE d.id=$1`, [req.params.id]);
    const current = lookup.rows[0];
    if (!current) return res.status(404).json({ message: '\u627e\u4e0d\u5230\u6d3e\u8eca\u55ae\u3002' });
    if (await dispatchHasExecution(req.params.id)) return res.status(409).json({ message: '\u8acb\u81f3\u95dc\u806f\u57f7\u884c\u55ae\u8abf\u6574\u6b64\u884c\u7a0b\u3002' });
    const selectedDriverId = driverPersonId ? Number(driverPersonId) : null;
    if (current.booking_type !== 'self_drive' && !selectedDriverId) return res.status(400).json({ message: '\u6b64\u6d3e\u8eca\u55ae\u9700\u8981\u6307\u5b9a\u99d5\u99db\u3002' });
    const vehicle = await query("SELECT id,vehicle_type FROM vehicles WHERE id=$1 AND status='available'", [Number(vehicleId)]);
    if (!vehicle.rows[0]) return res.status(400).json({ message: '\u8acb\u9078\u64c7\u53ef\u7528\u8eca\u8f1b\u3002' });
    if (current.requested_vehicle_type && current.requested_vehicle_type !== vehicle.rows[0].vehicle_type) return res.status(400).json({ message: '\u8eca\u7a2e\u4e0d\u7b26\u5408\u6d3e\u8eca\u9700\u6c42\u3002' });
    if (selectedDriverId) {
      const driver = await query(`SELECT p.id FROM persons p WHERE p.id=$1 AND p.status='active' AND ${driverEligibilitySql}`, [selectedDriverId]);
      if (!driver.rows[0]) return res.status(400).json({ message: '\u8acb\u9078\u64c7\u6709\u6548\u99d5\u99db\u3002' });
    }
    const conflict = await findDispatchConflict({ vehicleId:Number(vehicleId), driverPersonId:selectedDriverId, scheduledStartTime, scheduledEndTime, excludeDispatchId:Number(req.params.id) });
    if (conflict && !allowOverlap) return res.status(409).json({ warning:'\u8eca\u8f1b\u6216\u99d5\u99db\u6642\u6bb5\u8207\u65e2\u6709\u6d3e\u8eca\u91cd\u758a\uff0c\u4ecd\u8981\u78ba\u8a8d\u5b89\u6392\u55ce\uff1f', conflict:{ id:conflict.id, requestNo:conflict.request_no } });
    const updated = await query(`UPDATE dispatches SET vehicle_id=$1,driver_person_id=$2,
      assigned_driver_name=CASE WHEN $2::int IS NULL THEN $7 ELSE NULL END,
      scheduled_start_time=$3,scheduled_end_time=$4,notes=$5,
      dispatch_status='assigned',trip_status='assigned',updated_at=NOW() WHERE id=$6 RETURNING *`,
      [Number(vehicleId),selectedDriverId,scheduledStartTime,scheduledEndTime,notes||'',Number(req.params.id),current.self_drive_driver_name]);
    await query('UPDATE dispatch_legs SET scheduled_start_time=$1,scheduled_end_time=$2,updated_at=NOW() WHERE dispatch_id=$3', [scheduledStartTime,scheduledEndTime,Number(req.params.id)]);
    await query("UPDATE travel_requests SET actual_driver_person_id=$1,status='approved',updated_at=NOW() WHERE id=$2", [selectedDriverId,current.request_id]);
    await query(`INSERT INTO audit_logs (entity_type,entity_id,action,actor,details,notes) VALUES ('dispatch',$1,'assign',$2,$3,$4)`,
      [Number(req.params.id),req.authUser.username,JSON.stringify({vehicleId:Number(vehicleId),driverPersonId:selectedDriverId,scheduledStartTime,scheduledEndTime}),notes||'']);
    res.json({...normalizeDispatch(updated.rows[0]),warning:conflict?'\u8eca\u8f1b\u6216\u99d5\u99db\u7684\u6642\u6bb5\u8207\u65e2\u6709\u6d3e\u8eca\u91cd\u758a\uff0c\u8acb\u78ba\u8a8d\u662f\u5426\u70ba\u5171\u4e58\u5b89\u6392\u6216\u5df2\u8abf\u6574\u8cc7\u6e90\u3002':''});
  } catch (error) { res.status(500).json({ message:error.message }); }
});

app.patch('/api/dispatches/:id/status', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  const { dispatchStatus } = req.body || {};

  if (!dispatchStatus) {
    return res.status(400).json({ message: 'dispatchStatus is required' });
  }

  try {
    if (await dispatchHasExecution(req.params.id)) return res.status(409).json({ message: 'manage this trip through its execution sheet' });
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

app.post('/api/dispatches/:id/execute', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  const { tripStatus, startMileage, endMileage, eventType = 'update', message } = req.body || {};

  if (!['in_progress', 'completed'].includes(tripStatus)) {
    return res.status(400).json({ message: 'tripStatus must be in_progress or completed' });
  }

  try {
    const dispatchLookup = await query('SELECT * FROM dispatches WHERE id = $1', [req.params.id]);
    if (dispatchLookup.rows.length === 0) {
      return res.status(404).json({ message: 'dispatch not found' });
    }

    const current = dispatchLookup.rows[0];
    if (await dispatchHasExecution(req.params.id)) return res.status(409).json({ message: 'manage this trip through its execution sheet' });

    if (tripStatus === 'in_progress') {
      if (current.dispatch_status !== 'assigned') {
        return res.status(409).json({ message: 'only assigned dispatches can be started' });
      }
      if (!Number.isInteger(startMileage) || startMileage < 0) {
        return res.status(400).json({ message: 'a non-negative integer startMileage is required' });
      }
    } else {
      if (current.dispatch_status !== 'in_progress') {
        return res.status(409).json({ message: 'only in-progress dispatches can be completed' });
      }
      if (!Number.isInteger(endMileage) || endMileage < 0) {
        return res.status(400).json({ message: 'a non-negative integer endMileage is required' });
      }
      if (current.start_mileage !== null && current.start_mileage !== undefined && endMileage < current.start_mileage) {
        return res.status(400).json({ message: 'endMileage cannot be less than startMileage' });
      }
    }

    const latestMileageResult = await query(
      `SELECT GREATEST(
         COALESCE((SELECT MAX(start_mileage) FROM dispatches WHERE vehicle_id = $1 AND id != $2), 0),
         COALESCE((SELECT MAX(end_mileage) FROM dispatches WHERE vehicle_id = $1 AND id != $2), 0),
         COALESCE((SELECT MAX(mileage) FROM mileage_records WHERE vehicle_id = $1), 0)
       )::int AS mileage`,
      [Number(current.vehicle_id), Number(req.params.id)],
    );
    const latestMileage = latestMileageResult.rows[0].mileage;
    const submittedMileage = tripStatus === 'in_progress' ? startMileage : endMileage;
    if (submittedMileage < latestMileage) {
      return res.status(409).json({ message: `里程數不可低於此車前次紀錄（${latestMileage} 公里）。` });
    }

    const statusMessage = message || (tripStatus === 'in_progress' ? '車輛已出發' : tripStatus === 'completed' ? '車輛已歸還' : '車輛狀態已更新');

    const result = await query(
      `UPDATE dispatches
       SET dispatch_status = $1,
           trip_status = $2,
           started_at = CASE WHEN $2 = 'in_progress' AND started_at IS NULL THEN NOW() ELSE started_at END,
           completed_at = CASE WHEN $2 = 'completed' AND completed_at IS NULL THEN NOW() ELSE completed_at END,
           start_mileage = CASE WHEN $2 = 'in_progress' THEN $3 ELSE start_mileage END,
           end_mileage = CASE WHEN $2 = 'completed' THEN $4 ELSE end_mileage END,
           updated_at = NOW()
       WHERE id = $5
       RETURNING *`,
      [tripStatus, tripStatus, tripStatus === 'in_progress' ? startMileage : null, tripStatus === 'completed' ? endMileage : null, req.params.id],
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

app.patch('/api/requests/:id/paper-status', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  const { paperStatus } = req.body || {};

  if (!paperStatus) {
    return res.status(400).json({ message: 'paperStatus is required' });
  }

  try {
    const unitScope = '';
    const params = [paperStatus, req.params.id];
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

app.get('/api/reports/dashboard', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (_req, res) => {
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
  const initializeDatabase = process.env.DB_INIT_ON_START !== 'false' ? initDb() : Promise.resolve();
  initializeDatabase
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
  if (process.env.DB_INIT_ON_START !== 'false') await initDb();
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

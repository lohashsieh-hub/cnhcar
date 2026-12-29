import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import express from 'express';
import path from 'node:path';
import cors from 'cors';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { initDb, query, closePool, pool } from './db.js';
import {
  getSessionCookieMaxAge,
  getSessionDeadlines,
  initializeSessionTiming,
  isSessionExpired,
  recordSessionActivity,
  SESSION_IDLE_TIMEOUT_MS,
  SESSION_MAX_DURATION_MS,
  SESSION_WARNING_MS,
} from './sessionPolicy.js';
import { getOfficialCalendarResource, parseOfficialCalendarCsv } from './workdayCalendar.js';
import {
  createDatabaseBackup,
  deleteAdminBackup,
  getAdminBackupPath,
  listAdminBackups,
  listAdminOperations,
  restoreDatabaseBackup,
  uploadDatabaseBackup,
  validateDatabaseBackupUploadSize,
} from './systemBackups.js';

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
const sessionCookieOptions = { httpOnly: true, sameSite: 'lax', secure: secureCookie };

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
    ...sessionCookieOptions,
    maxAge: SESSION_IDLE_TIMEOUT_MS,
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
    res.clearCookie('cnhcar.sid', sessionCookieOptions);
    return res.status(401).json({ message: 'authentication required' });
  }

  try {
    const now = Date.now();
    initializeSessionTiming(req.session, now);
    if (isSessionExpired(req.session, now)) {
      return invalidateSession(req, res);
    }

    const account = await findSessionUser(req.session.accountId);
    if (!account) {
      return invalidateSession(req, res);
    }
    recordSessionActivity(req.session, now);
    req.session.cookie.maxAge = getSessionCookieMaxAge(req.session, now);
    req.authUser = safeUser(account);
    next();
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
}

function invalidateSession(req, res) {
  req.session.destroy((error) => {
    if (error) {
      console.error('[auth] failed to destroy expired session:', error);
      return res.status(500).json({ message: '無法安全結束登入狀態，請稍後重試。' });
    }
    res.clearCookie('cnhcar.sid', sessionCookieOptions);
    return res.status(401).json({ message: 'authentication required' });
  });
}

function sessionTimingPayload(session) {
  return {
    ...getSessionDeadlines(session),
    idleTimeoutMs: SESSION_IDLE_TIMEOUT_MS,
    maxDurationMs: SESSION_MAX_DURATION_MS,
    warningMs: SESSION_WARNING_MS,
    serverNow: Date.now(),
  };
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
    hasInfectiousDisease: record.has_infectious_disease ?? record.hasInfectiousDisease,
    selfDriveDriverName: record.self_drive_driver_name ?? record.selfDriveDriverName,
    requestedVehicleType: record.requested_vehicle_type ?? record.requestedVehicleType,
    residentName: record.resident_name ?? record.residentName,
    medicalInstitutionId: record.medical_institution_id ?? record.medicalInstitutionId,
    medicalInstitutionName: record.medical_institution_name ?? record.medicalInstitutionName,
    paymentType: record.payment_type ?? record.paymentType,
    businessReason: record.business_reason ?? record.businessReason,
    dailyItineraryDate: record.daily_itinerary_date ?? record.dailyItineraryDate,
    dailyItineraryType: record.daily_itinerary_type ?? record.dailyItineraryType,
    caseNo: record.case_no ?? record.caseNo,
    correctionReason: record.correction_reason ?? record.correctionReason,
    startTime: record.start_time ?? record.startTime,
    endTime: record.end_time ?? record.endTime,
    departureLocation: record.departure_location ?? record.departureLocation,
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
    vehicleType: record.vehicle_type ?? record.vehicleType,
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
  const annualDocument = ['G', 'F'].includes(documentType);
  const counterDate = annualDocument ? annualDate : documentDate;
  const counterLimit = documentType === 'B' ? 99 : documentType === 'G' ? 4999 : 9999;
  let startingNumber = 0;
  if (documentType === 'G') {
    startingNumber = Number((await client.query(
      `SELECT COALESCE(MAX(SUBSTRING(request_no FROM 6)::int),0) AS last_number
       FROM travel_requests
       WHERE daily_itinerary_type IS NULL AND request_no ~ ('^A' || $1::text || '-[0-9]{4}$')`,
      [rocYear],
    )).rows[0].last_number);
  } else if (documentType === 'F') {
    startingNumber = Math.max(4999, Number((await client.query(
      `SELECT COALESCE(MAX(SUBSTRING(request_no FROM 6)::int),4999) AS last_number
       FROM travel_requests
       WHERE daily_itinerary_type IS NOT NULL AND request_no ~ ('^A' || $1::text || '-[0-9]{4}$')`,
      [rocYear],
    )).rows[0].last_number));
  }
  if (annualDocument && startingNumber >= counterLimit) {
    throw new Error(documentType === 'G'
      ? '\u672c\u5e74\u5ea6\u4e00\u822c\u6d3e\u8eca\u55ae\u865f\u5df2\u9054 4999 \u7b46\u4e0a\u9650\u3002'
      : '\u672c\u5e74\u5ea6\u56fa\u5b9a\u884c\u7a0b\u6d3e\u8eca\u55ae\u865f\u5df2\u9054 9999 \u7b46\u4e0a\u9650\u3002');
  }
  const counter = await client.query(`INSERT INTO daily_document_counters (document_type,document_date,last_number)
    VALUES ($1,$2,$3)
    ON CONFLICT (document_type,document_date) DO UPDATE
      SET last_number=GREATEST(daily_document_counters.last_number, EXCLUDED.last_number - 1) + 1
      WHERE daily_document_counters.last_number < $4
    RETURNING last_number`, [documentType, counterDate, startingNumber + 1, counterLimit]);
  if (!counter.rows[0]) throw new Error(documentType === 'B'
    ? '\u672c\u65e5\u57f7\u884c\u55ae\u865f\u5df2\u9054 99 \u7b46\u4e0a\u9650\u3002'
    : documentType === 'G'
      ? '\u672c\u5e74\u5ea6\u4e00\u822c\u6d3e\u8eca\u55ae\u865f\u5df2\u9054 4999 \u7b46\u4e0a\u9650\u3002'
      : '\u672c\u5e74\u5ea6\u56fa\u5b9a\u884c\u7a0b\u6d3e\u8eca\u55ae\u865f\u5df2\u9054 9999 \u7b46\u4e0a\u9650\u3002');
  const sequenceWidth = documentType === 'B' ? 2 : 4;
  const sequence = String(counter.rows[0].last_number).padStart(sequenceWidth, '0');
  if (documentType === 'B') return `${monthDay}-${sequence}`;
  return `A${rocYear}-${sequence}`;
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
    if (!['outbound', 'return'].includes(legType) || seen.has(legType)) throw new Error('request legs must include unique outbound or return types');
    if (!startTime || !endTime || new Date(endTime) <= new Date(startTime)) throw new Error(`a valid ${legType} startTime and endTime are required`);
    if (!destination) throw new Error(`a destination is required for ${legType}`);
    seen.add(legType);
    return { legType, startTime, endTime, departureLocation, destination };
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
    const requestNo = await generateDocumentNo(client, 'G');
    const created = await client.query(
      `INSERT INTO travel_requests (
        request_no, created_by_person_id, requester_name, actual_driver_person_id, unit_id, booking_type, purpose,
        start_time, end_time, departure_location, destination, notes, paper_status, status,
        request_category, has_infectious_disease, self_drive_driver_name, requested_vehicle_type,
        resident_name, medical_institution_id, medical_institution_name, payment_type, case_no, business_reason
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'not_submitted','submitted',$13,$14,$15,$16,$17,$18,$19,$20,$21,$22) RETURNING *`,
      [requestNo, requestFields.createdByPersonId || null, requestFields.requesterName, requestFields.actualDriverPersonId || null, requestFields.unitId,
        requestFields.bookingType || 'dispatch', requestFields.purpose, legs[0].startTime, legs[0].endTime,
        legs[0].departureLocation, legs[0].destination,
        requestFields.notes || '', requestFields.requestCategory || null,
        Boolean(requestFields.hasInfectiousDisease), requestFields.selfDriveDriverName || null,
        requestFields.requestedVehicleType || null, requestFields.residentName || null,
        requestFields.medicalInstitutionId || null, requestFields.medicalInstitutionName || null, requestFields.paymentType || null, requestFields.caseNo || null, requestFields.businessReason || null],
    );
    for (const leg of legs) {
      await client.query(
        `INSERT INTO travel_request_legs (request_id, leg_type, start_time, end_time, departure_location, destination)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [created.rows[0].id, leg.legType, leg.startTime, leg.endTime, leg.departureLocation, leg.destination],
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
    const now = Date.now();
    req.session.loginAt = now;
    req.session.lastActivityAt = now;
    req.session.cookie.maxAge = SESSION_IDLE_TIMEOUT_MS;
    await new Promise((resolve, reject) => {
      req.session.save((error) => error ? reject(error) : resolve());
    });

    res.json({ user: safeUser(account), session: sessionTimingPayload(req.session) });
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
  if (!req.session?.accountId) {
    res.clearCookie('cnhcar.sid', sessionCookieOptions);
    return res.status(204).end();
  }

  req.session.destroy((error) => {
    if (error) return res.status(500).json({ message: '登出失敗，請稍後再試。' });
    res.clearCookie('cnhcar.sid', sessionCookieOptions);
    res.status(204).end();
  });
});

app.get('/api/auth/me', requireAuthentication, (req, res) => {
  res.json({ user: req.authUser, session: sessionTimingPayload(req.session) });
});

app.post('/api/auth/session/heartbeat', requireAuthentication, (req, res) => {
  res.json(sessionTimingPayload(req.session));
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
      requestedVehicleType, requestCategory, residentName, medicalInstitutionId, caseNo,
      paymentType, otherMedicalInstitutionName, useDate, startTime, endTime, destination, notes, businessReason,
    } = req.body || {};
    if (!unitId || !String(requesterName || '').trim() || !useDate || !startTime || !endTime || !requestedVehicleType || !requestCategory) {
      return res.status(400).json({ message: 'unit, requester, date/time, vehicle type and category are required' });
    }
    if (!['dispatch', 'self_drive'].includes(bookingType)) return res.status(400).json({ message: 'booking type is invalid' });
    if (bookingType === 'self_drive' && !String(selfDriveDriverName || '').trim()) return res.status(400).json({ message: 'self-drive driver name is required' });
    if (!vehicleTypeOptions.includes(requestedVehicleType)) return res.status(400).json({ message: 'vehicle type is invalid' });
    if (!bookingCategoryLabels.has(requestCategory)) return res.status(400).json({ message: 'request category is invalid' });
    if (!['official_business', 'daycare'].includes(requestCategory) && !String(caseNo || '').trim()) return res.status(400).json({ message: '除公差外，住民案號為必填欄位' });
    if (requestCategory === 'official_business' && !String(businessReason || '').trim()) return res.status(400).json({ message: '公差案件請填寫事由' });
    if (requestCategory === 'daycare' && !['接日照', '送日照'].includes(String(businessReason || '').trim())) return res.status(400).json({ message: '日照案件請選擇接日照或送日照' });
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
      departureLocation: '', destination: resolvedDestination,
    }], null);
    const created = await createTravelRequestRecord({
      requesterName: String(requesterName).trim(), unitId: Number(unitId), bookingType,
      purpose: bookingCategoryLabels.get(requestCategory), requestCategory,
      hasInfectiousDisease: ['official_business', 'daycare'].includes(requestCategory) ? false : Boolean(hasInfectiousDisease),
      selfDriveDriverName: bookingType === 'self_drive' ? String(selfDriveDriverName).trim() : null,
      requestedVehicleType, residentName: normalizedResidentName, medicalInstitutionId: institutionId,
      medicalInstitutionName: institutionName, paymentType: normalizedPaymentType, notes, caseNo: String(caseNo || '').trim().slice(0, 80) || null,
      businessReason: ['official_business', 'daycare'].includes(requestCategory) ? String(businessReason).trim().slice(0, 240) : null,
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
  const useDate = String(req.query.useDate || '').trim();
  const unitIdInput = String(req.query.unitId || '').trim();
  const unitId = unitIdInput ? Number(unitIdInput) : null;
  const requesterName = String(req.query.requesterName || '').trim();
  if (!requestNo && !requestDate && !useDate && !unitIdInput && !requesterName) {
    return res.status(400).json({ message: '請輸入派車單號，或至少填寫申請日期、用車日期、單位、申請人姓名其中一項。' });
  }
  const parsedRequestDate = /^\d{4}-\d{2}-\d{2}$/.test(requestDate) ? new Date(`${requestDate}T00:00:00Z`) : null;
  if (!requestNo && requestDate && (!parsedRequestDate || Number.isNaN(parsedRequestDate.getTime()) || parsedRequestDate.toISOString().slice(0, 10) !== requestDate)) {
    return res.status(400).json({ message: '申請日期格式不正確。' });
  }
  const parsedUseDate = /^\d{4}-\d{2}-\d{2}$/.test(useDate) ? new Date(`${useDate}T00:00:00Z`) : null;
  if (!requestNo && useDate && (!parsedUseDate || Number.isNaN(parsedUseDate.getTime()) || parsedUseDate.toISOString().slice(0, 10) !== useDate)) {
    return res.status(400).json({ message: '用車日期格式不正確。' });
  }
  if (!requestNo && unitIdInput && (!Number.isInteger(unitId) || unitId < 1)) {
    return res.status(400).json({ message: '單位資料不正確，請重新選擇。' });
  }
  try {
    const searchDate = requestNo ? '' : requestDate;
    const searchUseDate = requestNo ? '' : useDate;
    const searchUnitId = requestNo ? null : unitId;
    const searchRequesterName = requestNo ? '' : requesterName;
    const result = await query(`SELECT r.id,r.request_no,r.requester_name,u.name AS unit_name,
      r.start_time,r.end_time,r.status,r.correction_reason,r.request_category,r.purpose,
      r.destination,r.resident_name,r.business_reason,r.payment_type
      FROM travel_requests r JOIN units u ON u.id=r.unit_id
      WHERE r.daily_itinerary_type IS NULL AND (($1::text<>'' AND r.request_no=$1)
         OR ($1::text='' AND ($2::text='' OR r.created_at::date=NULLIF($2,'')::date)
            AND ($3::int IS NULL OR r.unit_id=$3)
            AND ($4::text='' OR LOWER(BTRIM(r.requester_name))=LOWER(BTRIM($4)))
            AND ($5::text='' OR r.start_time::date=NULLIF($5,'')::date)))
      ORDER BY r.created_at DESC,r.id DESC LIMIT 20`, [requestNo,searchDate,searchUnitId,searchRequesterName,searchUseDate]);
    res.json(result.rows.map((row) => ({
      requestNo:row.request_no,requesterName:row.requester_name,unitName:row.unit_name,
      startTime:row.start_time,endTime:row.end_time,status:row.status,correctionReason:row.correction_reason,
      requestCategory:row.request_category,purpose:row.purpose,destination:row.destination,
      residentName:row.resident_name,businessReason:row.business_reason,paymentType:row.payment_type,
    })));
  } catch (error) {
    console.error('[public request lookup] 查詢失敗', error);
    res.status(500).json({ message: '查詢派車單時發生錯誤，請稍後再試；如持續發生，請聯絡系統管理員。' });
  }
});

app.get('/api/public/requests/:requestNo/correction', publicRequestLookupLimiter, async (req,res) => {
  try {
    const result=await query(`SELECT r.request_no,r.requester_name,r.unit_id,r.booking_type,r.purpose,r.start_time,r.end_time,
      r.destination,r.notes,r.status,r.request_category,r.has_infectious_disease,
      r.self_drive_driver_name,r.requested_vehicle_type,r.resident_name,r.medical_institution_id,
      COALESCE(r.medical_institution_name,mi.name) AS medical_institution_name,r.payment_type,r.case_no,r.correction_reason,
      u.name AS unit_name,
      COALESCE((SELECT json_agg(json_build_object('id',l.id,'legType',l.leg_type,'startTime',l.start_time,'endTime',l.end_time,
        'departureLocation',l.departure_location,'destination',l.destination)
        ORDER BY CASE l.leg_type WHEN 'outbound' THEN 1 ELSE 2 END) FROM travel_request_legs l WHERE l.request_id=r.id),'[]'::json) AS legs
      FROM travel_requests r JOIN units u ON u.id=r.unit_id LEFT JOIN medical_institutions mi ON mi.id=r.medical_institution_id
      WHERE r.request_no=$1 AND r.status='pending_correction' AND r.daily_itinerary_type IS NULL`,[req.params.requestNo]);
    if (!result.rows[0]) return res.status(404).json({message:'找不到待補正的派車單，請確認單號及案件狀態。'});
    res.json(normalizeRequest(result.rows[0]));
  } catch(error) {
    console.error('[public request correction lookup] 查詢失敗', error);
    res.status(500).json({message:'載入補正資料時發生錯誤，請稍後再試；如持續發生，請聯絡系統管理員。'});
  }
});

app.put('/api/public/requests/:requestNo/correction', publicRequestLookupLimiter, async (req,res) => {
  const body=req.body||{};
  const bookingType=body.bookingType||'dispatch';
  const requestCategory=body.requestCategory;
  const requesterName=String(body.requesterName||'').trim();
  const useDate=String(body.useDate||'').trim();
  const startTime=String(body.startTime||'').replace('T',' ');
  const endTime=String(body.endTime||'').replace('T',' ');
  const requestedVehicleType=body.requestedVehicleType;
  const businessReason=String(body.businessReason||'').trim().slice(0,240);
  if (!body.unitId||!requesterName||!/^\d{4}-\d{2}-\d{2}$/.test(useDate)||!startTime||!endTime||!requestedVehicleType||!requestCategory) {
    return res.status(400).json({message:'請完整填寫單位、申請人、日期時間、車種及類別。'});
  }
  if (!['dispatch','self_drive'].includes(bookingType)||!bookingCategoryLabels.has(requestCategory)||!vehicleTypeOptions.includes(requestedVehicleType)) return res.status(400).json({message:'派車資料格式不正確，請檢查後再送出。'});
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
  if (requestCategory==='official_business'&&!businessReason) return res.status(400).json({message:'公差案件請填寫事由。'});
  if (requestCategory==='daycare'&&!['接日照','送日照'].includes(businessReason)) return res.status(400).json({message:'日照案件請選擇接日照或送日照。'});
  const legs=validateRequestLegs([{legType:'outbound',startTime,endTime,departureLocation:'',destination}],null);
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
      start_time=$5,end_time=$6,departure_location='',destination=$7,status='submitted',correction_reason=NULL,
      request_category=$8,has_infectious_disease=$9,self_drive_driver_name=$10,requested_vehicle_type=$11,
      resident_name=$12,medical_institution_id=$13,medical_institution_name=$14,payment_type=$15,case_no=$16,notes=$17,business_reason=$18,updated_at=NOW()
      WHERE id=$19 RETURNING *`,[requesterName,unitId,bookingType,bookingCategoryLabels.get(requestCategory),startTime,endTime,destination,
      requestCategory,['official_business','daycare'].includes(requestCategory)?false:Boolean(body.hasInfectiousDisease),
      bookingType==='self_drive'?String(body.selfDriveDriverName||'').trim():null,requestedVehicleType,residentName,medicalInstitutionId,
      medicalInstitutionName,paymentType,caseNo,String(body.notes||'').trim().slice(0,500),['official_business','daycare'].includes(requestCategory)?businessReason:null,current.id]);
    const requestLeg=await client.query(`INSERT INTO travel_request_legs (request_id,leg_type,start_time,end_time,departure_location,destination)
      VALUES ($1,'outbound',$2,$3,'',$4) ON CONFLICT (request_id,leg_type) DO UPDATE SET start_time=EXCLUDED.start_time,end_time=EXCLUDED.end_time,
      departure_location=EXCLUDED.departure_location,destination=EXCLUDED.destination RETURNING id`,
      [current.id,startTime,endTime,destination]);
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
    if (conflict) return res.status(409).json({message:error.message});
    console.error('[public request correction] 補件失敗', error);
    res.status(500).json({message:'補件送出時發生錯誤，請稍後再試；如持續發生，請聯絡系統管理員。'});
  } finally { client.release(); }
});

app.use('/api', requireAuthentication);

app.get('/api/admin/backups', requireRoles('admin'), async (_req, res) => {
  try {
    res.json(await listAdminBackups());
  } catch (error) {
    console.error('[admin backups] failed to list backups:', error);
    res.status(error.statusCode || 503).json({ message: error.message || '無法讀取備份清單。' });
  }
});

app.get('/api/admin/backups/:filename/download', requireRoles('admin'), async (req, res) => {
  try {
    const file = await getAdminBackupPath(req.params.filename);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${path.basename(file)}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const stream = createReadStream(file);
    stream.on('error', (error) => {
      console.error('[admin backup download] failed:', error);
      if (!res.headersSent) res.status(500).json({ message: '下載備份失敗。' });
      else res.destroy(error);
    });
    stream.pipe(res);
  } catch (error) {
    res.status(error.statusCode || (error.code === 'ENOENT' ? 404 : 400))
      .json({ message: error.message || '找不到備份檔。' });
  }
});

app.post('/api/admin/backups/database', requireRoles('admin'), async (req, res) => {
  try {
    res.status(201).json(await createDatabaseBackup(req.authUser.username));
  } catch (error) {
    console.error('[admin database backup] failed:', error);
    res.status(error.statusCode || 500).json({ message: error.message || '資料庫備份失敗。' });
  }
});

app.post('/api/admin/backups/database/upload', requireRoles('admin'), async (req, res) => {
  if (!req.is('application/octet-stream')) {
    req.resume();
    return res.status(415).json({ message: '請上傳 PostgreSQL 資料庫 dump 檔案。' });
  }
  try {
    validateDatabaseBackupUploadSize(req.headers['content-length']);
    req.setTimeout(30 * 60 * 1000);
    res.status(201).json(await uploadDatabaseBackup(
      req, req.headers['content-length'], req.authUser.username,
    ));
  } catch (error) {
    console.error('[admin database backup upload] failed:', error);
    res.status(error.statusCode || 500).json({ message: error.message || '資料庫備份上傳失敗。' });
  }
});

app.post('/api/admin/backups/database/restore', requireRoles('admin'), async (req, res) => {
  try {
    const result = await restoreDatabaseBackup(
      req.body?.filename, req.body?.confirmation, req.authUser.username,
    );
    res.status(202).json(result);
  } catch (error) {
    console.error('[admin database restore] failed:', error);
    res.status(error.statusCode || 400).json({ message: error.message || '資料庫還原失敗。' });
  }
});

app.delete('/api/admin/backups/:filename', requireRoles('admin'), async (req, res) => {
  try {
    res.json(await deleteAdminBackup(req.params.filename, req.authUser.username));
  } catch (error) {
    console.error('[admin backup delete] failed:', error);
    res.status(error.statusCode || 400).json({ message: error.message || '刪除備份失敗。' });
  }
});

app.get('/api/admin/operations', requireRoles('admin'), async (_req, res) => {
  try {
    res.json(await listAdminOperations());
  } catch (error) {
    console.error('[admin operations] failed to read operation history:', error);
    res.status(error.statusCode || 503).json({ message: error.message || '無法讀取操作紀錄。' });
  }
});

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
      daily_itineraries,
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
const driverRecordScope = (req, alias) => canManageDriverRecords(req) ? { clause: '', params: [] } : { clause: `${alias}.driver_person_id = $1`, params: [req.authUser.personId] };
const internalDriverEligibilitySql = `EXISTS (
  SELECT 1 FROM accounts a WHERE a.person_id=p.id AND a.status='active' AND (
    EXISTS (SELECT 1 FROM account_roles ar JOIN roles r ON r.id=ar.role_id WHERE ar.account_id=a.id AND r.code='driver')
    OR (a.role_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM account_roles ar WHERE ar.account_id=a.id)
      AND EXISTS (SELECT 1 FROM roles r WHERE r.id=a.role_id AND r.code='driver'))
  )
)`;
const driverEligibilitySql = `(COALESCE(p.driver_source,'')='vendor' OR ${internalDriverEligibilitySql})`;
const officialCalendarCache = new Map();
const officialCalendarCacheTtl = 12 * 60 * 60 * 1000;
const dailyItineraryLabels = { pickup: '接日照', dropoff: '送日照' };
const dailyItineraryVehicleTypes = new Set(['1+12人座中巴', '2+8人座中巴']);

function isValidCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

async function getOfficialCalendar(year, forceRefresh = false) {
  const cached = officialCalendarCache.get(year);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < officialCalendarCacheTtl) return cached;

  const timeout = AbortSignal.timeout(20000);
  const datasetResponse = await fetch('https://data.gov.tw/api/v2/rest/dataset/14718', { signal: timeout });
  if (!datasetResponse.ok) throw new Error(`讀取政府資料開放平臺失敗（${datasetResponse.status}）。`);
  const dataset = await datasetResponse.json();
  const resource = getOfficialCalendarResource(dataset, year);
  const resourceUrl = new URL(resource.resourceDownloadUrl);
  if (resourceUrl.protocol !== 'https:' || resourceUrl.hostname !== 'www.dgpa.gov.tw') {
    throw new Error('人事總處辦公日曆來源網址無效。');
  }
  const calendarResponse = await fetch(resourceUrl, { signal: timeout });
  if (!calendarResponse.ok) throw new Error(`下載人事總處辦公日曆失敗（${calendarResponse.status}）。`);
  const entries = parseOfficialCalendarCsv(await calendarResponse.text(), year);
  const importedAt = Date.now();
  await query(
    `INSERT INTO official_workday_calendar
       (work_date,is_workday,official_is_workday,official_note,official_updated_at,updated_at)
     SELECT imported.work_date::date,imported.is_workday,imported.is_workday,imported.note,NOW(),NOW()
     FROM unnest($1::text[],$2::boolean[],$3::text[]) AS imported(work_date,is_workday,note)
     ON CONFLICT (work_date) DO UPDATE SET
       is_workday=CASE WHEN official_workday_calendar.manual_override
         THEN official_workday_calendar.is_workday ELSE EXCLUDED.official_is_workday END,
       official_is_workday=EXCLUDED.official_is_workday,
       official_note=EXCLUDED.official_note,
       official_updated_at=NOW(),
       updated_at=NOW()`,
    [entries.map((entry) => entry.date), entries.map((entry) => entry.isWorkday), entries.map((entry) => entry.note)],
  );
  const result = { entries, fetchedAt: importedAt, resourceDescription: resource.resourceDescription };
  officialCalendarCache.set(year, result);
  return result;
}

async function getDailyItineraryTemplates() {
  return query(
    `SELECT trip_type,slot_no,scheduled_start_time,scheduled_end_time,vehicle_id,driver_person_id
     FROM daily_itinerary_templates ORDER BY scheduled_start_time,slot_no,trip_type`,
  );
}

function areDailyItineraryTemplatesConfigured(templates) {
  const vehiclesByType = new Map();
  for (const template of templates) {
    const assigned = vehiclesByType.get(template.trip_type) || new Set();
    if (template.vehicle_id) assigned.add(Number(template.vehicle_id));
    vehiclesByType.set(template.trip_type, assigned);
  }
  return templates.length === 4
    && templates.every((template) => template.vehicle_id && template.driver_person_id)
    && [...vehiclesByType.values()].every((assigned) => assigned.size === 2);
}

async function ensureDailyItineraryDispatches(startDate, endDate) {
  const templateResult = await getDailyItineraryTemplates();
  const templates = templateResult.rows;
  if (!areDailyItineraryTemplatesConfigured(templates)) {
    return { created: 0, configured: false };
  }
  const unitResult = await query("SELECT id FROM units WHERE name='社工科' AND status='active' ORDER BY id LIMIT 1");
  if (!unitResult.rows[0]) throw new Error('請先在基礎資料中建立並啟用「社工科」單位，才能產生日照固定行程。');
  const workdays = await query(
    `SELECT to_char(work_date,'YYYY-MM-DD') AS date
     FROM official_workday_calendar
     WHERE is_workday=TRUE AND work_date BETWEEN $1::date AND $2::date
     ORDER BY work_date`,
    [startDate, endDate],
  );
  const client = await pool.connect();
  let created = 0;
  try {
    await client.query('BEGIN');
    for (const { date } of workdays.rows) {
      for (const template of templates) {
        const startClock = String(template.scheduled_start_time).slice(0, 5);
        const endClock = String(template.scheduled_end_time).slice(0, 5);
        const startTime = `${date} ${startClock}:00`;
        const endTime = `${date} ${endClock}:00`;
        const requestNo = await generateDocumentNo(client, 'F');
        const request = await client.query(
          `INSERT INTO travel_requests (
             request_no,actual_driver_person_id,unit_id,booking_type,purpose,start_time,end_time,
             departure_location,destination,paper_status,status,request_category,daily_itinerary_date,daily_itinerary_type,daily_itinerary_no
           ) VALUES ($1,$2,$3,'dispatch','日照',$4,$5,'市區','市區','not_submitted','approved','daycare',$6::date,$7,$8)
           ON CONFLICT (daily_itinerary_date,daily_itinerary_type,daily_itinerary_no)
             WHERE daily_itinerary_type IS NOT NULL DO NOTHING
           RETURNING id`,
          [requestNo, template.driver_person_id, unitResult.rows[0].id, startTime, endTime, date, template.trip_type, template.slot_no],
        );
        if (!request.rows[0]) continue;
        const requestLeg = await client.query(
          `INSERT INTO travel_request_legs
             (request_id,leg_type,start_time,end_time,departure_location,destination)
           VALUES ($1,'outbound',$2,$3,'市區','市區') RETURNING id`,
          [request.rows[0].id, startTime, endTime],
        );
        const dispatch = await client.query(
          `INSERT INTO dispatches (
             request_id,vehicle_id,driver_person_id,dispatch_status,trip_status,
             scheduled_start_time,scheduled_end_time,notes
           ) VALUES ($1,$2,$3,'assigned','assigned',$4,$5,'') RETURNING id`,
          [request.rows[0].id, template.vehicle_id, template.driver_person_id, startTime, endTime],
        );
        const dispatchLeg = await client.query(
          `INSERT INTO dispatch_legs
             (dispatch_id,leg_type,scheduled_start_time,scheduled_end_time,departure_location,destination)
           VALUES ($1,'outbound',$2,$3,'市區','市區') RETURNING id`,
          [dispatch.rows[0].id, startTime, endTime],
        );
        await client.query(
          'INSERT INTO dispatch_leg_requests (dispatch_leg_id,travel_request_leg_id) VALUES ($1,$2)',
          [dispatchLeg.rows[0].id, requestLeg.rows[0].id],
        );
        created += 1;
      }
    }
    await client.query('COMMIT');
    return { created, configured: true };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function removeDailyItineraryDispatchesOnHolidays(startDate, endDate) {
  const result = await query(
    `DELETE FROM travel_requests r
     USING official_workday_calendar c
     WHERE c.work_date=r.daily_itinerary_date AND c.is_workday=FALSE
       AND r.daily_itinerary_date BETWEEN $1::date AND $2::date
       AND r.daily_itinerary_type IS NOT NULL
       AND r.status IN ('approved','submitted','pending')
       AND NOT EXISTS (
         SELECT 1 FROM travel_request_legs trl
         JOIN dispatch_leg_requests x ON x.travel_request_leg_id=trl.id
         JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=x.dispatch_leg_id AND eld.active=TRUE
         WHERE trl.request_id=r.id
       )`,
    [startDate, endDate],
  );
  return result.rowCount;
}

async function syncDailyItineraryMonthCalendar(year, month, refreshCalendar = false) {
  const monthStart = `${year}-${String(month).padStart(2, '0')}-01`;
  const monthEnd = `${year}-${String(month).padStart(2, '0')}-${String(new Date(year, month, 0).getDate()).padStart(2, '0')}`;
  let calendarWarning = '';
  try {
    await getOfficialCalendar(year, refreshCalendar);
  } catch (calendarError) {
    const existing = await query(
      'SELECT COUNT(*)::int AS total FROM official_workday_calendar WHERE work_date BETWEEN $1::date AND $2::date',
      [monthStart, monthEnd],
    );
    if (Number(existing.rows[0]?.total || 0) === 0) throw calendarError;
    calendarWarning = `目前無法更新人事總處辦公日曆，以下使用已匯入資料：${calendarError.message}`;
  }
  return { calendarWarning, monthStart, monthEnd };
}

async function prepareDailyItineraryMonth(year, month, refreshCalendar = false) {
  const { calendarWarning, monthStart, monthEnd } =
    await syncDailyItineraryMonthCalendar(year, month, refreshCalendar);
  const taipeiToday = (await query("SELECT to_char((NOW() AT TIME ZONE 'Asia/Taipei')::date,'YYYY-MM-DD') AS today")).rows[0].today;
  const cleanupStartDate = String(taipeiToday) < monthStart ? monthStart : String(taipeiToday);
  const removedDispatchCount = cleanupStartDate <= monthEnd
    ? await removeDailyItineraryDispatchesOnHolidays(cleanupStartDate, monthEnd)
    : 0;
  const result = await ensureDailyItineraryDispatches(monthStart, monthEnd);
  return { ...result, removedDispatchCount, calendarWarning, monthStart, monthEnd };
}

async function dispatchDailyItineraryMonth(year, month) {
  const prepared = await prepareDailyItineraryMonth(year, month);
  return {
    year,
    month,
    calendarWarning: prepared.calendarWarning,
    createdDispatchCount: prepared.created,
    removedDispatchCount: prepared.removedDispatchCount,
    templatesConfigured: prepared.configured,
  };
}

const driverLeaveTypes = new Set(['特休', '補休', '事假', '病假', '公假', '婚假', '喪假', '其他']);
const driverOvertimeTypes = new Set(['平日加班', '假日加班']);
const validAttendanceYear = (value) => Number.isInteger(Number(value)) && Number(value) >= 2000 && Number(value) <= 2100;

async function saveLinkedOvertimeRecord(client, {
  executionId,
  executionLegId,
  driverPersonId,
  dispatchId,
  workDate,
  startTime,
  endTime,
  hours,
  reason,
  overtimeType,
  createdByAccountId,
  allowApprovedUnchanged = false,
}) {
  const relatedExecutions = await client.query(
    `SELECT DISTINCT related_leg.execution_id
     FROM execution_leg_shares shares
     JOIN execution_legs related_leg
       ON related_leg.id=CASE WHEN shares.execution_leg_id=$1 THEN shares.shared_execution_leg_id ELSE shares.execution_leg_id END
     WHERE shares.execution_leg_id=$1 OR shares.shared_execution_leg_id=$1
     UNION SELECT $2::integer AS execution_id`,
    [executionLegId, executionId],
  );
  const relatedExecutionIds = relatedExecutions.rows.map((row) => Number(row.execution_id));
  await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [Math.min(...relatedExecutionIds)]);
  const records = await client.query(
    `SELECT id,execution_id,driver_person_id,dispatch_id,work_date::text AS work_date,
       to_char(start_time,'HH24:MI') AS start_clock,to_char(end_time,'HH24:MI') AS end_clock,
       hours,reason,overtime_type,status
     FROM driver_overtime_records
     WHERE execution_id=ANY($1::integer[]) AND status IN ('pending','approved','rejected')
     ORDER BY id DESC FOR UPDATE`,
    [relatedExecutionIds],
  );
  const activeRecords = records.rows.filter((row) => row.status !== 'rejected');
  const conflictingSharedRecord = activeRecords.find((row) => Number(row.execution_id) !== Number(executionId));
  if (conflictingSharedRecord) {
    const error = new Error('此共乘趟次已在另一張派車單登錄加班，請勿重複建立。');
    error.statusCode = 409;
    throw error;
  }
  const executionRecords = records.rows.filter((row) => Number(row.execution_id) === Number(executionId));
  if (activeRecords.some((row) => Number(row.driver_person_id) !== Number(driverPersonId))) {
    const error = new Error('此執行單已有其他駕駛的加班紀錄，請先確認駕駛資料。');
    error.statusCode = 409;
    throw error;
  }
  const existing = executionRecords.find((row) => row.status === 'approved')
    || executionRecords.find((row) => row.status === 'pending')
    || executionRecords[0];
  if (existing?.status === 'approved') {
    const unchanged = Number(existing.dispatch_id) === Number(dispatchId)
      && existing.work_date === workDate
      && Number(existing.hours) === Number(hours)
      && existing.start_clock === startTime
      && existing.end_clock === endTime
      && existing.reason === reason
      && existing.overtime_type === overtimeType;
    if (allowApprovedUnchanged && unchanged) return existing;
    const error = new Error('此加班紀錄已核准，不能從執行單重複修改或申請。');
    error.statusCode = 409;
    throw error;
  }
  if (existing?.status === 'rejected') {
    const unchanged = Number(existing.driver_person_id) === Number(driverPersonId)
      && Number(existing.dispatch_id) === Number(dispatchId)
      && existing.work_date === workDate
      && Number(existing.hours) === Number(hours)
      && existing.start_clock === startTime
      && existing.end_clock === endTime
      && existing.reason === reason
      && existing.overtime_type === overtimeType;
    if (allowApprovedUnchanged && unchanged) return existing;
  }
  if (existing?.status === 'pending') {
    const updated = await client.query(
      `UPDATE driver_overtime_records
       SET dispatch_id=$1,work_date=$2,start_time=$3,end_time=$4,hours=$5,reason=$6,overtime_type=$7,updated_at=NOW()
       WHERE id=$8
       RETURNING *,to_char(start_time,'HH24:MI') AS start_clock,to_char(end_time,'HH24:MI') AS end_clock`,
      [dispatchId, workDate, `${workDate} ${startTime}:00`, `${workDate} ${endTime}:00`, hours, reason, overtimeType, existing.id],
    );
    return updated.rows[0];
  }
  const created = await client.query(
    `INSERT INTO driver_overtime_records
       (driver_person_id,dispatch_id,execution_id,work_date,start_time,end_time,hours,reason,overtime_type,created_by_account_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     RETURNING *,to_char(start_time,'HH24:MI') AS start_clock,to_char(end_time,'HH24:MI') AS end_clock`,
    [driverPersonId, dispatchId, executionId, workDate, `${workDate} ${startTime}:00`, `${workDate} ${endTime}:00`, hours, reason, overtimeType, createdByAccountId],
  );
  return created.rows[0];
}

async function syncExecutionOvertimeFields(client, executionLegId, overtime) {
  await client.query(
    `UPDATE execution_legs SET overtime_hours=$1,overtime_time=$2,updated_at=NOW() WHERE id=$3`,
    [overtime.hours, `${overtime.start_clock}–${overtime.end_clock}`, executionLegId],
  );
}

app.get('/api/driver-leaves', requireRoles('admin', 'administrative_admin', 'driver'), async (req, res) => {
  try {
    const scope = driverRecordScope(req, 'l');
    const rows = await query(`SELECT l.*,
        to_char(l.start_date,'YYYY-MM-DD') AS start_date_iso,
        to_char(l.end_date,'YYYY-MM-DD') AS end_date_iso,
        p.name AS driver_name,s.name AS substitute_name
      FROM driver_leave_requests l JOIN persons p ON p.id=l.driver_person_id
      LEFT JOIN persons s ON s.id=l.substitute_person_id
      ${scope.clause ? `WHERE ${scope.clause}` : ''} ORDER BY l.start_date DESC,l.id DESC`, scope.params);
    res.json(rows.rows.map(({ start_date_iso, end_date_iso, ...row }) => ({
      ...row,
      start_date: start_date_iso,
      end_date: end_date_iso,
    })));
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
    const scope = driverRecordScope(req, 'o');
    const result = await query(`SELECT o.*,to_char(o.work_date,'YYYY-MM-DD') AS work_date_iso,
        p.name AS driver_name,e.execution_no,r.request_no AS dispatch_no
      FROM driver_overtime_records o
      JOIN persons p ON p.id=o.driver_person_id
      LEFT JOIN executions e ON e.id=o.execution_id
      LEFT JOIN dispatches d ON d.id=o.dispatch_id
      LEFT JOIN travel_requests r ON r.id=d.request_id
      ${scope.clause ? `WHERE ${scope.clause}` : ''} ORDER BY work_date DESC,o.id DESC`, scope.params);
    res.json(result.rows.map(({ work_date_iso, ...row }) => ({ ...row, work_date: work_date_iso })));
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

app.post('/api/driver-overtime', requireRoles('admin', 'administrative_admin', 'driver'), async (req, res) => {
  const manager = canManageDriverRecords(req);
  const driverId = manager ? req.body?.driverPersonId : req.authUser.personId;
  const { overtimeType, workDate, startTime, endTime, hours, reason, executionId } = req.body || {};
  const dispatchId = Number(req.body?.dispatchId);
  const numericHours = Number(hours);
  const cleanReason = String(reason || '').trim();
  const validClock = (value) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(value || ''));
  if (!driverId || !executionId || !Number.isInteger(dispatchId) || dispatchId < 1 || !workDate || !startTime || !endTime || !cleanReason || cleanReason.length > 500 || !driverOvertimeTypes.has(overtimeType)) return res.status(400).json({ message: '\u8acb\u9078\u64c7\u5df2\u5b8c\u6210\u57f7\u884c\u55ae\u3001\u95dc\u806f\u6d3e\u8eca\u55ae\uff0c\u4e26\u586b\u5beb\u99d5\u99db\u3001\u52a0\u73ed\u65e5\u671f\u8207\u8d77\u8fc4\u6642\u9593\u53ca\u4e8b\u7531\u3002' });
  if (!Number.isFinite(numericHours) || numericHours <= 0 || numericHours > 24) return res.status(400).json({ message: '\u52a0\u73ed\u6642\u6578\u5fc5\u9808\u5927\u65bc 0 \u4e14\u4e0d\u5f97\u8d85\u904e 24 \u5c0f\u6642\u3002' });
  if (!validClock(startTime) || !validClock(endTime) || String(endTime) <= String(startTime)) return res.status(400).json({ message: '\u7d50\u675f\u6642\u9593\u5fc5\u9808\u665a\u65bc\u958b\u59cb\u6642\u9593\u3002' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const person = await client.query(`SELECT p.id FROM persons p WHERE p.id=$1 AND p.status='active' AND ${driverEligibilitySql}`, [driverId]);
    if (!person.rows[0]) { await client.query('ROLLBACK'); return res.status(400).json({ message: '\u8acb\u9078\u64c7\u6709\u6548\u7684\u5728\u8077\u99d5\u99db\u3002' }); }
    const linkedExecution = await client.query(`SELECT e.id,
        (SELECT el.id FROM execution_legs el
          JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE
          JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id
          WHERE el.execution_id=e.id AND el.driver_person_id=$2 AND el.scheduled_start_time::date=$3::date
            AND dl.dispatch_id=$4 ORDER BY el.id LIMIT 1) AS execution_leg_id
      FROM executions e WHERE e.id=$1 AND e.status='completed' FOR UPDATE`, [Number(executionId), Number(driverId), workDate, dispatchId]);
    if (!linkedExecution.rows[0]?.execution_leg_id) { await client.query('ROLLBACK'); return res.status(400).json({ message: '\u6240\u9078\u6d3e\u8eca\u55ae\u5fc5\u9808\u96b8\u5c6c\u65bc\u8a72\u99d5\u99db\u7684\u5df2\u5b8c\u6210\u57f7\u884c\u55ae\u3002' }); }
    const saved = await saveLinkedOvertimeRecord(client, {
      executionId: Number(executionId),
      executionLegId: Number(linkedExecution.rows[0].execution_leg_id),
      driverPersonId: Number(driverId),
      dispatchId,
      workDate,
      startTime,
      endTime,
      hours: numericHours,
      reason: cleanReason,
      overtimeType,
      createdByAccountId: req.authUser.id,
    });
    await syncExecutionOvertimeFields(client, Number(linkedExecution.rows[0].execution_leg_id), saved);
    await client.query('COMMIT');
    res.status(201).json(saved);
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    console.error('Failed to create driver overtime record:', error);
    res.status(500).json({ message: '\u5efa\u7acb\u52a0\u73ed\u7d00\u9304\u5931\u6557\u3002' });
  } finally { client.release(); }
});

app.patch('/api/driver-overtime/:id/link', requireRoles('admin', 'administrative_admin'), async (req, res) => {
  const executionId = Number(req.body?.executionId);
  const dispatchId = Number(req.body?.dispatchId);
  if (!Number.isInteger(executionId) || executionId < 1 || !Number.isInteger(dispatchId) || dispatchId < 1) return res.status(400).json({ message: '\u8acb\u9078\u64c7\u57f7\u884c\u55ae\u8207\u95dc\u806f\u6d3e\u8eca\u55ae\u3002' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const overtime = await client.query(`SELECT *,work_date::text AS work_date_text,
      to_char(start_time,'HH24:MI') AS start_clock,to_char(end_time,'HH24:MI') AS end_clock
      FROM driver_overtime_records WHERE id=$1 FOR UPDATE`, [req.params.id]);
    if (!overtime.rows[0]) { await client.query('ROLLBACK'); return res.status(404).json({ message: '\u627e\u4e0d\u5230\u52a0\u73ed\u7d00\u9304\u3002' }); }
    const row = overtime.rows[0];
    if (row.status === 'approved' && (Number(row.execution_id) !== executionId || Number(row.dispatch_id) !== dispatchId)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: '\u5df2\u6838\u51c6\u7684\u52a0\u73ed\u7d00\u9304\u4e0d\u53ef\u8b8a\u66f4\u95dc\u806f\u3002' });
    }
    let previousExecutionLegId = null;
    if (row.execution_id && Number(row.execution_id) !== executionId) {
      const previousLeg = await client.query(`SELECT id FROM execution_legs
        WHERE execution_id=$1 AND driver_person_id=$2 AND scheduled_start_time::date=$3::date
        ORDER BY id LIMIT 1 FOR UPDATE`, [row.execution_id,row.driver_person_id,row.work_date_text]);
      previousExecutionLegId = previousLeg.rows[0]?.id || null;
    }
    const linked = await client.query(`SELECT e.id,
        (SELECT el.id FROM execution_legs el
          JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE
          JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id
          WHERE el.execution_id=e.id AND el.driver_person_id=$2 AND el.scheduled_start_time::date=$3::date
            AND dl.dispatch_id=$4 ORDER BY el.id LIMIT 1) AS execution_leg_id,
        EXISTS (SELECT 1 FROM execution_legs el
          JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE
          JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id
          WHERE el.execution_id=e.id AND el.driver_person_id=$2 AND el.scheduled_start_time::date=$3::date
            AND dl.dispatch_id=$4) AS link_matches
      FROM executions e WHERE e.id=$1 AND e.status='completed' FOR UPDATE`, [executionId,row.driver_person_id,row.work_date,dispatchId]);
    if (!linked.rows[0] || linked.rows[0].link_matches !== true) { await client.query('ROLLBACK'); return res.status(400).json({ message: '\u6240\u9078\u6d3e\u8eca\u55ae\u5fc5\u9808\u96b8\u5c6c\u65bc\u8a72\u99d5\u99db\u7684\u5df2\u5b8c\u6210\u57f7\u884c\u55ae\u3002' }); }
    const updated = await client.query(`UPDATE driver_overtime_records SET execution_id=$1,dispatch_id=$2,updated_at=NOW() WHERE id=$3
      RETURNING *,to_char(start_time,'HH24:MI') AS start_clock,to_char(end_time,'HH24:MI') AS end_clock`, [executionId,dispatchId,req.params.id]);
    const saved = await saveLinkedOvertimeRecord(client, {
      executionId,
      executionLegId: Number(linked.rows[0].execution_leg_id),
      driverPersonId: Number(row.driver_person_id),
      dispatchId,
      workDate: row.work_date_text,
      startTime: row.start_clock,
      endTime: row.end_clock,
      hours: Number(row.hours),
      reason: row.reason,
      overtimeType: row.overtime_type,
      createdByAccountId: row.created_by_account_id,
      allowApprovedUnchanged: true,
    });
    await syncExecutionOvertimeFields(client, Number(linked.rows[0].execution_leg_id), saved);
    if (previousExecutionLegId) {
      const remaining = await client.query(`SELECT 1 FROM driver_overtime_records
        WHERE execution_id=$1 AND driver_person_id=$2 AND id<>$3 LIMIT 1`,
      [row.execution_id,row.driver_person_id,row.id]);
      if (!remaining.rows.length) {
        await client.query(`UPDATE execution_legs SET overtime_hours=NULL,overtime_time=NULL,updated_at=NOW()
          WHERE id=$1`, [previousExecutionLegId]);
      }
    }
    await client.query('COMMIT');
    res.json(saved);
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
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
      p.driver_source,
      ${driverEligibilitySql} AS is_eligible_driver,
      p.self_driving_eligible, p.created_at, p.updated_at FROM persons p ORDER BY p.id ASC`);
    res.json(result.rows);
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.post('/api/persons', requireRoles('admin', 'administrative_admin'), async (req, res) => {
  const name = String(req.body?.name || '').trim();
  const driverSource = req.body?.driverSource === 'vendor' ? 'vendor' : 'internal';
  if (!name) return res.status(400).json({ message: 'name is required' });
  try {
    const result = await query(`INSERT INTO persons (name,unit_id,phone,email,driver_source,self_driving_eligible,status)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [name,req.body?.unitId || null,req.body?.phone || null,req.body?.email || null,driverSource,Boolean(req.body?.selfDrivingEligible),req.body?.status || 'active']);
    res.status(201).json(result.rows[0]);
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.patch('/api/persons/:id', requireRoles('admin', 'administrative_admin'), async (req, res) => {
  const updates = getProvidedFields(req.body || {}, { name: ['name', (value) => String(value).trim()], status: ['status'], driverSource: ['driver_source', (value) => value === 'vendor' ? 'vendor' : 'internal'] });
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
  if (!['available', 'maintenance', 'disabled'].includes(status)) {
    return res.status(400).json({ message: 'status is invalid' });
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
      `SELECT r.id
       FROM dispatches d
       JOIN travel_requests r ON r.id = d.request_id
       WHERE d.vehicle_id = $1 AND d.dispatch_status IN ('assigned', 'in_progress')
       AND $2::boolean
       LIMIT 1`,
      [
        req.params.id,
        ['disabled', 'maintenance'].includes(updates.status),
      ],
    );
    const ownerUnitChanged = Object.hasOwn(updates, 'owner_unit_id') && Number(updates.owner_unit_id) !== Number(current.owner_unit_id);
    if (activeDispatch.rows.length && (['disabled', 'maintenance'].includes(updates.status) || ownerUnitChanged)) {
      return res.status(409).json({ message: '此車輛仍有進行中的派車，完成或取消派車後才能停用、設為維修或變更保管單位。' });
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
        (SELECT al.notes FROM audit_logs al JOIN dispatches ad ON ad.id=al.entity_id WHERE al.entity_type='dispatch' AND ad.request_id=r.id AND al.action='destination_change' ORDER BY al.created_at DESC,al.id DESC LIMIT 1) AS "destinationChangeReason",
        COALESCE((SELECT json_agg(json_build_object('id', l.id, 'legType', l.leg_type, 'startTime', l.start_time, 'endTime', l.end_time, 'departureLocation', l.departure_location, 'destination', l.destination) ORDER BY CASE l.leg_type WHEN 'outbound' THEN 1 ELSE 2 END) FROM travel_request_legs l WHERE l.request_id=r.id), '[]'::json) AS legs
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
        (SELECT al.notes FROM audit_logs al JOIN dispatches ad ON ad.id=al.entity_id WHERE al.entity_type='dispatch' AND ad.request_id=r.id AND al.action='destination_change' ORDER BY al.created_at DESC,al.id DESC LIMIT 1) AS "destinationChangeReason",
        COALESCE((SELECT json_agg(json_build_object('id', l.id, 'legType', l.leg_type, 'startTime', l.start_time, 'endTime', l.end_time, 'departureLocation', l.departure_location, 'destination', l.destination) ORDER BY CASE l.leg_type WHEN 'outbound' THEN 1 ELSE 2 END) FROM travel_request_legs l WHERE l.request_id=r.id), '[]'::json) AS legs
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
  const { requesterName, createdByPersonId, actualDriverPersonId, unitId, bookingType='dispatch', purpose, notes, caseNo, requestCategory, legs: requestLegs, startTime, endTime, departureLocation, destination } = req.body || {};
  if ((!String(requesterName || '').trim() && !createdByPersonId) || !unitId || !purpose?.trim()) return res.status(400).json({ message: 'requester name, unitId and purpose are required' });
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
    const legs = validateRequestLegs(requestLegs, { legType:'outbound',startTime,endTime,departureLocation,destination });
    const created = await createTravelRequestRecord({ requesterName:requester, createdByPersonId:requesterId, actualDriverPersonId:driverId, unitId:Number(unitId), bookingType, purpose:purpose.trim(), notes, caseNo:String(caseNo || '').trim().slice(0,80) || null }, legs);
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
  if (status !== 'pending_correction') return res.status(400).json({ message: '此操作僅支援退回補正。' });
  if (!reason) return res.status(400).json({ message: '請填寫退回補正原因。' });

  try {
    const currentResult = await query('SELECT * FROM travel_requests WHERE id = $1', [req.params.id]);
    const current = currentResult.rows[0];
    if (!current) return res.status(404).json({ message: '找不到派車單。' });
    if (!['submitted', 'pending'].includes(current.status)) return res.status(409).json({ message: '此派車單目前狀態不可退回補正。' });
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
    console.error('[request correction] 退回補正失敗', error);
    res.status(500).json({ message: '退回補正時發生錯誤，請稍後再試；如持續發生，請聯絡系統管理員。' });
  }
});

app.patch('/api/requests/:id/schedule-date', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
  const body = req.body || {};
  const date = typeof body.date === 'string' ? body.date.trim() : '';
  const dateParts = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const parsedDate = dateParts ? new Date(`${date}T00:00:00.000Z`) : null;
  if (Object.keys(body).some((key) => key !== 'date')
    || !dateParts
    || Number.isNaN(parsedDate?.getTime())
    || parsedDate.toISOString().slice(0, 10) !== date) {
    return res.status(400).json({ message: '請提供有效的新用車日期；此操作只能修改日期。' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const requestResult = await client.query(
      `SELECT r.*, r.start_time::date::text AS original_date
       FROM travel_requests r WHERE r.id=$1 FOR UPDATE`,
      [req.params.id],
    );
    const current = requestResult.rows[0];
    if (!current) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: '找不到派車單。' });
    }
    if (!['submitted', 'pending'].includes(current.status) || current.daily_itinerary_type) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: '只有一般待處理申請可以更改用車日期。' });
    }

    const dispatchResult = await client.query(
      'SELECT id,dispatch_status,trip_status,vehicle_id,driver_person_id FROM dispatches WHERE request_id=$1 ORDER BY id FOR UPDATE',
      [current.id],
    );
    const pendingDispatch = dispatchResult.rows[0];
    if (dispatchResult.rows.length !== 1
      || pendingDispatch.dispatch_status !== 'pending_assignment'
      || pendingDispatch.trip_status !== 'pending_assignment'
      || pendingDispatch.vehicle_id !== null
      || pendingDispatch.driver_person_id !== null) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: '派車已安排或案件狀態已變更，無法直接修改日期。' });
    }
    const dispatchId = Number(pendingDispatch.id);
    const executionResult = await client.query(
      `SELECT 1 FROM dispatch_legs dl
       JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=dl.id AND eld.active=TRUE
       WHERE dl.dispatch_id=$1 LIMIT 1`,
      [dispatchId],
    );
    if (executionResult.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: '已有執行單的派車案件無法直接修改日期。' });
    }

    const dayShiftResult = await client.query(
      'SELECT ($1::date - $2::date)::int AS day_shift',
      [date, current.original_date],
    );
    const dayShift = Number(dayShiftResult.rows[0].day_shift);
    if (dayShift !== 0) {
      await client.query(
        `UPDATE travel_requests
         SET start_time=start_time + ($1 * INTERVAL '1 day'),
             end_time=end_time + ($1 * INTERVAL '1 day'),
             updated_at=NOW()
         WHERE id=$2`,
        [dayShift, current.id],
      );
      await client.query(
        `UPDATE travel_request_legs
         SET start_time=start_time + ($1 * INTERVAL '1 day'),
             end_time=end_time + ($1 * INTERVAL '1 day'),
             updated_at=NOW()
         WHERE request_id=$2`,
        [dayShift, current.id],
      );
      await client.query(
        `UPDATE dispatches
         SET scheduled_start_time=scheduled_start_time + ($1 * INTERVAL '1 day'),
             scheduled_end_time=scheduled_end_time + ($1 * INTERVAL '1 day'),
             updated_at=NOW()
         WHERE id=$2`,
        [dayShift, dispatchId],
      );
      await client.query(
        `UPDATE dispatch_legs
         SET scheduled_start_time=scheduled_start_time + ($1 * INTERVAL '1 day'),
             scheduled_end_time=scheduled_end_time + ($1 * INTERVAL '1 day'),
             updated_at=NOW()
         WHERE dispatch_id=$2`,
        [dayShift, dispatchId],
      );
      await client.query(
        `INSERT INTO audit_logs (entity_type,entity_id,action,actor,details,notes)
         VALUES ('dispatch',$1,'date_change',$2,$3,$4)`,
        [
          dispatchId,
          req.authUser.username,
          JSON.stringify({ requestId: Number(current.id), fromDate: current.original_date, toDate: date, dayShift }),
          `用車日期由 ${current.original_date} 調整為 ${date}；申請內容不變。`,
        ],
      );
    }

    const updated = await client.query('SELECT * FROM travel_requests WHERE id=$1', [current.id]);
    await client.query('COMMIT');
    res.json(normalizeRequest(updated.rows[0]));
  } catch (error) {
    await client.query('ROLLBACK');
    res.status(500).json({ message: error.message });
  } finally {
    client.release();
  }
});

app.put('/api/requests/:id', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  const fields = ['purpose', 'startTime', 'endTime', 'departureLocation', 'destination', 'notes'];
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
    const updated = await query(`UPDATE travel_requests SET purpose=$1, start_time=$2, end_time=$3, departure_location=$4, destination=$5, notes=$6, status='submitted', correction_reason=NULL, updated_at=NOW() WHERE id=$7 RETURNING *`, [...values.slice(0, 5), values[5] || '', req.params.id]);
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

async function dispatchHasExecution(dispatchId) {
  const result = await query(`SELECT 1 FROM dispatch_legs dl JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=dl.id WHERE dl.dispatch_id=$1 AND eld.active=TRUE LIMIT 1`, [dispatchId]);
  return result.rows.length > 0;
}

app.get('/api/dispatches', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  try {
    const result = await query(
      `SELECT d.*, r.request_no, v.plate_no, v.vehicle_type, COALESCE(d.assigned_driver_name,p.name) AS driver_name,
        COALESCE((SELECT json_agg(json_build_object(
          'executionNo',overtime_execution.execution_no,'driverName',overtime_driver.name,
          'hours',overtime.hours,'startTime',to_char(overtime.start_time,'HH24:MI'),'endTime',to_char(overtime.end_time,'HH24:MI'),
          'status',overtime.status
        ) ORDER BY overtime.id) FROM driver_overtime_records overtime
          LEFT JOIN executions overtime_execution ON overtime_execution.id=overtime.execution_id
          LEFT JOIN persons overtime_driver ON overtime_driver.id=overtime.driver_person_id
          WHERE overtime.dispatch_id=d.id), '[]'::json) AS "overtimeRecords",
        (SELECT al.notes FROM audit_logs al WHERE al.entity_type='dispatch' AND al.entity_id=d.id AND al.action='destination_change' ORDER BY al.created_at DESC,al.id DESC LIMIT 1) AS "destinationChangeReason",
        COALESCE((SELECT json_agg(json_build_object('id',dl.id,'legType',dl.leg_type,'scheduledStartTime',dl.scheduled_start_time,'scheduledEndTime',dl.scheduled_end_time,'departureLocation',dl.departure_location,'destination',dl.destination,
          'destinationChangeReason',(SELECT al.notes FROM audit_logs al WHERE al.entity_type='dispatch' AND al.entity_id=d.id AND al.action='destination_change' ORDER BY al.created_at DESC,al.id DESC LIMIT 1),
          'executionId',(SELECT el.execution_id FROM execution_leg_dispatches eld JOIN execution_legs el ON el.id=eld.execution_leg_id WHERE eld.dispatch_leg_id=dl.id AND eld.active=TRUE AND eld.slot_no=1 ORDER BY eld.created_at DESC LIMIT 1),
          'executionNo',(SELECT e.execution_no FROM execution_leg_dispatches eld JOIN execution_legs el ON el.id=eld.execution_leg_id JOIN executions e ON e.id=el.execution_id WHERE eld.dispatch_leg_id=dl.id AND eld.active=TRUE AND eld.slot_no=1 ORDER BY eld.created_at DESC LIMIT 1),
          'executionStatus',(SELECT e.status FROM execution_leg_dispatches eld JOIN execution_legs el ON el.id=eld.execution_leg_id JOIN executions e ON e.id=el.execution_id WHERE eld.dispatch_leg_id=dl.id AND eld.active=TRUE AND eld.slot_no=1 ORDER BY eld.created_at DESC LIMIT 1),
          'executionLinks',(SELECT COALESCE(json_agg(json_build_object('id',e.id,'executionNo',e.execution_no,'status',e.status,'slotNo',eld.slot_no,'active',eld.active) ORDER BY eld.slot_no,eld.active DESC,eld.created_at DESC),'[]'::json)
            FROM execution_leg_dispatches eld JOIN execution_legs el ON el.id=eld.execution_leg_id JOIN executions e ON e.id=el.execution_id WHERE eld.dispatch_leg_id=dl.id),
          'requests',(SELECT json_agg(json_build_object('id',tr.id,'requestNo',tr.request_no,'createdByName',COALESCE(tr.requester_name,person.name),'requestCategory',tr.request_category,'dailyItineraryType',tr.daily_itinerary_type)) FROM dispatch_leg_requests x JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id JOIN travel_requests tr ON tr.id=trl.request_id LEFT JOIN persons person ON person.id=tr.created_by_person_id WHERE x.dispatch_leg_id=dl.id)) ORDER BY CASE dl.leg_type WHEN 'outbound' THEN 1 ELSE 2 END) FROM dispatch_legs dl WHERE dl.dispatch_id=d.id), '[]'::json) AS legs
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
        'id',el.id,'legType',el.leg_type,'slotNo',el.slot_no,'vehicleId',el.vehicle_id,'plateNo',v.plate_no,'vehicleType',v.vehicle_type,'assignmentConfirmed',el.actual_assignment_confirmed,
        'driverPersonId',el.driver_person_id,'driverName',COALESCE(el.assigned_driver_name,p.name),
        'scheduledStartTime',el.scheduled_start_time,'scheduledEndTime',el.scheduled_end_time,
        'startMileage',el.start_mileage,'endMileage',el.end_mileage,
        'mileageDispatchLegId',el.mileage_dispatch_leg_id,'fuelDispatchLegId',el.fuel_dispatch_leg_id,
        'fuelLiters',el.fuel_liters,'transportFee',el.transport_fee,
        'overtimeHours',COALESCE((SELECT o.hours FROM driver_overtime_records o
          WHERE o.execution_id=el.execution_id AND o.driver_person_id=el.driver_person_id ORDER BY o.id DESC LIMIT 1),el.overtime_hours),
        'overtimeTime',COALESCE((SELECT to_char(o.start_time,'HH24:MI')||'–'||to_char(o.end_time,'HH24:MI') FROM driver_overtime_records o
          WHERE o.execution_id=el.execution_id AND o.driver_person_id=el.driver_person_id ORDER BY o.id DESC LIMIT 1),el.overtime_time),
        'overtimeRecord',(SELECT json_build_object('id',o.id,'driverPersonId',o.driver_person_id,'dispatchId',o.dispatch_id,
          'workDate',o.work_date,'hours',o.hours,'startTime',to_char(o.start_time,'HH24:MI'),'endTime',to_char(o.end_time,'HH24:MI'),
          'reason',o.reason,'overtimeType',o.overtime_type,'status',o.status)
          FROM driver_overtime_records o WHERE o.execution_id=el.execution_id AND o.driver_person_id=el.driver_person_id
          ORDER BY o.id DESC LIMIT 1),
        'coPassengers',el.co_passengers,'actualTime',el.actual_time,
        'sharedExecutions',(SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object(
          'executionId',shared_e.id,'executionNo',shared_e.execution_no,'status',shared_e.status,'slotNo',shared_el.slot_no,
          'sharedExecutionLegId',shared_el.id,'dispatchNo',shared_r.request_no,
          'relationType',share_link.relation_type,'mileageRepresentativeLegId',share_link.mileage_representative_leg_id,
          'residentNames',(SELECT COALESCE(jsonb_agg(residents.resident_name),'[]'::jsonb) FROM (
            SELECT DISTINCT BTRIM(shared_request.resident_name) AS resident_name
            FROM execution_leg_dispatches shared_resident_link
            JOIN dispatch_leg_requests shared_request_link ON shared_request_link.dispatch_leg_id=shared_resident_link.dispatch_leg_id
            JOIN travel_request_legs shared_request_leg ON shared_request_leg.id=shared_request_link.travel_request_leg_id
            JOIN travel_requests shared_request ON shared_request.id=shared_request_leg.request_id
            WHERE shared_resident_link.execution_leg_id=shared_el.id AND shared_resident_link.active=TRUE
              AND NULLIF(BTRIM(shared_request.resident_name),'') IS NOT NULL
            ORDER BY resident_name
          ) residents)
        )),'[]'::jsonb)
          FROM execution_leg_shares share_link
          JOIN execution_legs shared_el ON shared_el.id=CASE WHEN share_link.execution_leg_id=el.id THEN share_link.shared_execution_leg_id ELSE share_link.execution_leg_id END
          JOIN executions shared_e ON shared_e.id=shared_el.execution_id
          LEFT JOIN execution_leg_dispatches shared_eld ON shared_eld.execution_leg_id=shared_el.id AND shared_eld.active=TRUE
          LEFT JOIN dispatch_legs shared_dl ON shared_dl.id=shared_eld.dispatch_leg_id
          LEFT JOIN dispatches shared_d ON shared_d.id=shared_dl.dispatch_id
          LEFT JOIN travel_requests shared_r ON shared_r.id=shared_d.request_id
          WHERE share_link.execution_leg_id=el.id OR share_link.shared_execution_leg_id=el.id),
        'dispatches',(SELECT COALESCE(json_agg(json_build_object(
          'id',d.id,'dispatchId',d.id,'dispatchLegId',linked.dispatch_leg_id,'dispatchLegIds',linked.dispatch_leg_ids,'requestNo',r.request_no,
          'executionSlotNo',linked.execution_slot_no,
          'transportFee',linked.transport_fee,
          'transportFeeManual',linked.transport_fee_manual,
          'mileage',COALESCE(linked.reported_mileage,CASE WHEN el.mileage_dispatch_leg_id=ANY(linked.dispatch_leg_ids)
            AND el.start_mileage IS NOT NULL AND el.end_mileage IS NOT NULL
            THEN el.end_mileage-el.start_mileage ELSE NULL END),
          'fuelLiters',CASE WHEN el.fuel_dispatch_leg_id=ANY(linked.dispatch_leg_ids)
            THEN el.fuel_liters ELSE NULL END,
          'overtimeRecords',(SELECT COALESCE(json_agg(json_build_object(
            'executionNo',overtime_execution.execution_no,'driverName',overtime_driver.name,
            'hours',overtime.hours,'startTime',to_char(overtime.start_time,'HH24:MI'),'endTime',to_char(overtime.end_time,'HH24:MI'),
            'status',overtime.status
          ) ORDER BY overtime.id),'[]'::json)
            FROM driver_overtime_records overtime
            JOIN executions overtime_execution ON overtime_execution.id=overtime.execution_id
            LEFT JOIN persons overtime_driver ON overtime_driver.id=overtime.driver_person_id
            WHERE overtime.execution_id=el.execution_id AND overtime.driver_person_id=el.driver_person_id AND overtime.dispatch_id=d.id),
          'vehicleId',d.vehicle_id,'plateNo',dispatch_vehicle.plate_no,'driverName',COALESCE(d.assigned_driver_name,dispatch_driver.name),
          'dispatchStatus',d.dispatch_status,'notes',d.notes,'scheduledStartTime',linked.scheduled_start_time,'scheduledEndTime',linked.scheduled_end_time,
          'departureLocation',linked.departure_location,
          'destination',linked.destination,
          'destinationChangeReason',(SELECT al.notes FROM audit_logs al WHERE al.entity_type='dispatch' AND al.entity_id=d.id AND al.action='destination_change' ORDER BY al.created_at DESC,al.id DESC LIMIT 1),
          'requestNumbers',(SELECT COALESCE(json_agg(DISTINCT detail_request.request_no ORDER BY detail_request.request_no),'[]'::json) FROM dispatch_legs detail_dl JOIN dispatch_leg_requests detail_link ON detail_link.dispatch_leg_id=detail_dl.id JOIN travel_request_legs detail_request_leg ON detail_request_leg.id=detail_link.travel_request_leg_id JOIN travel_requests detail_request ON detail_request.id=detail_request_leg.request_id WHERE detail_dl.dispatch_id=d.id),
          'requests',(SELECT COALESCE(json_agg(json_build_object(
            'id',request_detail.id,'requestNo',request_detail.request_no,'unitName',request_detail.unit_name,'purpose',request_detail.purpose,'requestCategory',request_detail.request_category,'dailyItineraryType',request_detail.daily_itinerary_type,
            'bookingType',request_detail.booking_type,'status',request_detail.status,'caseNo',request_detail.case_no,'paymentType',request_detail.payment_type,'businessReason',request_detail.business_reason,'requesterName',request_detail.requester_name,
            'residentName',request_detail.resident_name,'medicalInstitutionName',request_detail.medical_institution_name,'selfDriveDriverName',request_detail.self_drive_driver_name,
            'requestedVehicleType',request_detail.requested_vehicle_type,'hasInfectiousDisease',request_detail.has_infectious_disease,'startTime',request_detail.start_time,'endTime',request_detail.end_time,
            'departureLocation',request_detail.departure_location,'destination',request_detail.destination,
            'notes',request_detail.notes,'correctionReason',request_detail.correction_reason,'destinationChangeReason',request_detail.destination_change_reason
          ) ORDER BY request_detail.request_no),'[]'::json)
            FROM (
              SELECT tr.id,tr.request_no,u.name AS unit_name,tr.purpose,tr.request_category,tr.daily_itinerary_type,tr.booking_type,tr.status,tr.case_no,tr.payment_type,tr.business_reason,tr.requester_name,
                tr.resident_name,tr.medical_institution_name,tr.self_drive_driver_name,tr.requested_vehicle_type,tr.has_infectious_disease,tr.notes,tr.correction_reason,
                MIN(trl.start_time) AS start_time,MAX(trl.end_time) AS end_time,
                string_agg(DISTINCT trl.departure_location,' / ' ORDER BY trl.departure_location) AS departure_location,
                string_agg(DISTINCT trl.destination,' / ' ORDER BY trl.destination) AS destination,
                (SELECT al.notes FROM audit_logs al WHERE al.entity_type='dispatch' AND al.entity_id=d.id AND al.action='destination_change' ORDER BY al.created_at DESC,al.id DESC LIMIT 1) AS destination_change_reason
              FROM dispatch_legs detail_dl
              JOIN dispatch_leg_requests detail_link ON detail_link.dispatch_leg_id=detail_dl.id
              JOIN travel_request_legs trl ON trl.id=detail_link.travel_request_leg_id
              JOIN travel_requests tr ON tr.id=trl.request_id
              LEFT JOIN units u ON u.id=tr.unit_id
              WHERE detail_dl.dispatch_id=d.id
              GROUP BY tr.id,u.name
            ) request_detail)
        ) ORDER BY d.id),'[]'::json)
         FROM (
           SELECT linked_dl.dispatch_id,
             (ARRAY_AGG(linked_dl.id ORDER BY CASE linked_dl.leg_type WHEN 'outbound' THEN 1 ELSE 2 END,linked_dl.id))[1] AS dispatch_leg_id,
             ARRAY_AGG(linked_dl.id ORDER BY CASE linked_dl.leg_type WHEN 'outbound' THEN 1 ELSE 2 END,linked_dl.id) AS dispatch_leg_ids,
             (ARRAY_AGG(linked_dl.scheduled_start_time ORDER BY CASE linked_dl.leg_type WHEN 'outbound' THEN 1 ELSE 2 END,linked_dl.id))[1] AS scheduled_start_time,
             (ARRAY_AGG(linked_dl.scheduled_end_time ORDER BY CASE linked_dl.leg_type WHEN 'outbound' THEN 1 ELSE 2 END,linked_dl.id))[1] AS scheduled_end_time,
             (ARRAY_AGG(linked_dl.departure_location ORDER BY CASE linked_dl.leg_type WHEN 'outbound' THEN 1 ELSE 2 END,linked_dl.id))[1] AS departure_location,
             (ARRAY_AGG(linked_dl.destination ORDER BY CASE linked_dl.leg_type WHEN 'outbound' THEN 1 ELSE 2 END,linked_dl.id))[1] AS destination,
             MIN(linked_eld.slot_no) AS execution_slot_no,
             MAX(linked_eld.reported_mileage) AS reported_mileage,
             BOOL_OR(linked_eld.transport_fee_manual) AS transport_fee_manual,
             SUM(linked_eld.transport_fee) AS transport_fee
           FROM execution_leg_dispatches linked_eld JOIN dispatch_legs linked_dl ON linked_dl.id=linked_eld.dispatch_leg_id
           WHERE linked_eld.execution_leg_id=el.id AND linked_eld.active=TRUE
           GROUP BY linked_dl.dispatch_id
         ) linked
         JOIN dispatches d ON d.id=linked.dispatch_id
         LEFT JOIN travel_requests r ON r.id=d.request_id
         LEFT JOIN vehicles dispatch_vehicle ON dispatch_vehicle.id=d.vehicle_id
         LEFT JOIN persons dispatch_driver ON dispatch_driver.id=d.driver_person_id)
      ) ORDER BY el.slot_no) FROM execution_legs el
       JOIN vehicles v ON v.id=el.vehicle_id LEFT JOIN persons p ON p.id=el.driver_person_id
       WHERE el.execution_id=e.id),'[]'::json) AS legs
     FROM executions e WHERE e.id=$1`, [executionId]);
  const record = result.rows[0];
  const segmentDistances = (record?.legs || []).filter((leg) => leg.startMileage != null && leg.endMileage != null).map((leg) => Number(leg.endMileage) - Number(leg.startMileage));
  return record ? { ...record, executionNo: record.execution_no, startedAt: record.started_at, completedAt: record.completed_at,
    startMileage: record.start_mileage, endMileage: record.end_mileage, distance: segmentDistances.length ? segmentDistances.reduce((sum,value)=>sum+value,0) : record.start_mileage != null && record.end_mileage != null ? Number(record.end_mileage) - Number(record.start_mileage) : null } : null;
}

async function refreshDispatchExecutionStatus(client, dispatchId) {
  const result = await client.query(`SELECT COUNT(DISTINCT e.id)::int AS total,
      COUNT(DISTINCT e.id) FILTER (WHERE e.status='completed')::int AS completed,
      COUNT(DISTINCT e.id) FILTER (WHERE e.status='completed' AND eld.slot_no=1)::int AS primary_completed,
      COUNT(DISTINCT e.id) FILTER (WHERE eld.slot_no=2)::int AS secondary_total,
      COUNT(DISTINCT e.id) FILTER (WHERE e.status='completed' AND eld.slot_no=2)::int AS secondary_completed,
      BOOL_OR(e.status='in_progress') AS in_progress
    FROM dispatch_legs dl
    JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=dl.id AND eld.active=TRUE
    JOIN execution_legs el ON el.id=eld.execution_leg_id AND el.leg_type='outbound'
    JOIN executions e ON e.id=el.execution_id AND e.status<>'cancelled'
    WHERE dl.dispatch_id=$1 AND dl.leg_type='outbound'`,
    [dispatchId]);
  const state = result.rows[0];
  const hasNoSecondary = Number(state.secondary_total) === 0;
  const secondaryDone = Number(state.secondary_total) > 0 && Number(state.secondary_completed) === Number(state.secondary_total);
  const status = Number(state.primary_completed) > 0 && (hasNoSecondary || secondaryDone) ? 'completed' : state.in_progress ? 'in_progress' : 'assigned';
  await client.query(`UPDATE dispatches SET dispatch_status=$1,trip_status=$1,
      started_at=CASE WHEN $1='assigned' THEN NULL WHEN $1='in_progress' THEN COALESCE(started_at,NOW()) ELSE started_at END,
      completed_at=CASE WHEN $1='completed' THEN COALESCE(completed_at,NOW()) ELSE NULL END,updated_at=NOW()
    WHERE id=$2 AND dispatch_status NOT IN ('cancelled','rejected')`, [status, dispatchId]);
}

async function refreshRequestExecutionStatus(client, requestId) {
  const result = await client.query(`SELECT COUNT(DISTINCT e.id)::int AS total,
      COUNT(DISTINCT e.id) FILTER (WHERE e.status='completed')::int AS completed,
      COUNT(DISTINCT e.id) FILTER (WHERE e.status='completed' AND eld.slot_no=1)::int AS primary_completed,
      COUNT(DISTINCT e.id) FILTER (WHERE eld.slot_no=2)::int AS secondary_total,
      COUNT(DISTINCT e.id) FILTER (WHERE e.status='completed' AND eld.slot_no=2)::int AS secondary_completed,
      BOOL_OR(e.status='in_progress') AS in_progress
    FROM travel_request_legs trl
    JOIN dispatch_leg_requests dlr ON dlr.travel_request_leg_id=trl.id
    JOIN dispatch_legs dl ON dl.id=dlr.dispatch_leg_id AND dl.leg_type='outbound'
    JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=dl.id AND eld.active=TRUE
    JOIN execution_legs el ON el.id=eld.execution_leg_id AND el.leg_type='outbound'
    JOIN executions e ON e.id=el.execution_id AND e.status<>'cancelled'
    WHERE trl.request_id=$1`, [requestId]);
  const state = result.rows[0];
  const hasNoSecondary = Number(state.secondary_total) === 0;
  const secondaryDone = Number(state.secondary_total) > 0 && Number(state.secondary_completed) === Number(state.secondary_total);
  const status = Number(state.primary_completed) > 0 && (hasNoSecondary || secondaryDone) ? 'completed' : state.in_progress ? 'in_progress' : 'approved';
  await client.query(`UPDATE travel_requests SET status=$1,updated_at=NOW()
    WHERE id=$2 AND status NOT IN ('cancelled','rejected')`, [status, requestId]);
}

app.post('/api/executions/:id/dispatches', requireRoles('admin','administrative_admin','dispatcher','driver'), async (req,res) => {
  const executionId = Number(req.params.id);
  const dispatchId = Number(req.body?.dispatchId);
  const requestedExecutionSlot = req.body?.executionSlotNo == null ? null : Number(req.body.executionSlotNo);
  if (!Number.isInteger(executionId) || executionId < 1 || !Number.isInteger(dispatchId) || dispatchId < 1) {
    return res.status(400).json({ message: '執行單與派車單編號必須是有效數字。' });
  }
  if (requestedExecutionSlot != null && ![1, 2].includes(requestedExecutionSlot)) {
    return res.status(400).json({ message: '執行單號僅能選擇 1 或 2。' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const executionResult = await client.query('SELECT id,status FROM executions WHERE id=$1 FOR UPDATE', [executionId]);
    const execution = executionResult.rows[0];
    if (!execution) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: '找不到執行單。' });
    }
    if (!['assigned','in_progress'].includes(execution.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: '只有尚未結案的執行單可以新增共乘派車單。' });
    }
    const executionLegResult = await client.query(
      `SELECT * FROM execution_legs WHERE execution_id=$1 AND leg_type='outbound' FOR UPDATE`,
      [executionId],
    );
    if (executionLegResult.rows.length !== 1) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: '僅支援新版單趟執行單新增共乘派車單。' });
    }
    const executionLeg = executionLegResult.rows[0];
    const dispatchLock = await client.query('SELECT id FROM dispatches WHERE id=$1 FOR UPDATE', [dispatchId]);
    if (!dispatchLock.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: '找不到所選派車單。' });
    }
    const linkedDispatches = await client.query(
      `SELECT eld.dispatch_leg_id,eld.slot_no,dl.dispatch_id,r.daily_itinerary_type,
         to_char(dl.scheduled_start_time::date,'YYYY-MM-DD') AS scheduled_date
       FROM execution_leg_dispatches eld
       JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id AND dl.leg_type='outbound'
       JOIN dispatches d ON d.id=dl.dispatch_id
       JOIN travel_requests r ON r.id=d.request_id
       WHERE eld.execution_leg_id=$1 AND eld.active=TRUE
       ORDER BY dl.dispatch_id FOR UPDATE OF eld`,
      [executionLeg.id],
    );
    if (!linkedDispatches.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: '執行單目前沒有有效的主要派車單，無法新增共乘。' });
    }
    if (linkedDispatches.rows.some((row) => ![1, 2].includes(Number(row.slot_no)))) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: '本趟已有無效的派車單執行單號，無法新增共乘。' });
    }
    if (linkedDispatches.rows.some((row) => row.daily_itinerary_type)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: '日照固定行程不可加入共乘派車單。' });
    }
    if (linkedDispatches.rows.some((row) => Number(row.dispatch_id) === dispatchId)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: '此派車單已加入本趟執行單。' });
    }
    const targetResult = await client.query(
      `SELECT dl.id AS dispatch_leg_id,dl.scheduled_start_time,dl.scheduled_end_time,
         d.id,d.dispatch_status,r.daily_itinerary_type,
         to_char(dl.scheduled_start_time::date,'YYYY-MM-DD') AS scheduled_date,
         COALESCE((SELECT BOOL_AND(request.status IN ('submitted','pending','approved','completed'))
           FROM dispatch_legs request_dl
           JOIN dispatch_leg_requests x ON x.dispatch_leg_id=request_dl.id
           JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id
           JOIN travel_requests request ON request.id=trl.request_id
           WHERE request_dl.dispatch_id=d.id),FALSE) AS requests_available
       FROM dispatches d
       JOIN travel_requests r ON r.id=d.request_id
       JOIN dispatch_legs dl ON dl.dispatch_id=d.id AND dl.leg_type='outbound'
       WHERE d.id=$1`,
      [dispatchId],
    );
    const targetDispatch = targetResult.rows[0];
    if (!targetDispatch || !targetDispatch.requests_available
      || !['assigned','in_progress','completed'].includes(targetDispatch.dispatch_status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: '只能加入已安排且尚未取消的派車單。' });
    }
    if (targetDispatch.daily_itinerary_type) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: '日照固定行程不可加入共乘派車單。' });
    }
    const executionDate = linkedDispatches.rows[0].scheduled_date;
    if (linkedDispatches.rows.some((row) => row.scheduled_date !== executionDate)
      || targetDispatch.scheduled_date !== executionDate) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: '共乘派車單必須與執行單使用相同用車日期。' });
    }
    const occupiedSlotResult = await client.query(
      `SELECT COALESCE(ARRAY_AGG(DISTINCT eld.slot_no ORDER BY eld.slot_no),ARRAY[]::smallint[]) AS execution_slots
       FROM execution_leg_dispatches eld
       JOIN execution_legs el ON el.id=eld.execution_leg_id
       JOIN executions e ON e.id=el.execution_id AND e.status<>'cancelled'
       WHERE eld.dispatch_leg_id=$1 AND eld.active=TRUE`,
      [targetDispatch.dispatch_leg_id],
    );
    const occupiedSlots = new Set((occupiedSlotResult.rows[0].execution_slots || []).map(Number));
    const nextExecutionSlot = [1, 2].find((candidate) => !occupiedSlots.has(candidate));
    const executionSlotNo = requestedExecutionSlot == null ? nextExecutionSlot : requestedExecutionSlot;
    if (!executionSlotNo) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: '此派車單的執行單號 1、2 都已建立，無法再加入共乘。' });
    }
    if (occupiedSlots.has(executionSlotNo)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: `此派車單的執行單號 ${executionSlotNo} 已建立，無法重複關聯。` });
    }
    if (nextExecutionSlot !== executionSlotNo) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        message: nextExecutionSlot
          ? `此派車單需依序建立執行單號 ${nextExecutionSlot}，不能直接關聯為 ${executionSlotNo}。`
          : '此派車單的執行單號 1、2 都已建立，無法再加入共乘。',
      });
    }
    await client.query(
      `INSERT INTO execution_leg_dispatches (execution_leg_id,dispatch_leg_id,slot_no,active)
       VALUES ($1,$2,$3,TRUE)
       ON CONFLICT (execution_leg_id,dispatch_leg_id)
       DO UPDATE SET slot_no=EXCLUDED.slot_no,active=TRUE`,
      [executionLeg.id,targetDispatch.dispatch_leg_id,executionSlotNo],
    );
    await client.query(
      `UPDATE execution_legs
       SET scheduled_start_time=LEAST(scheduled_start_time,$1),
           scheduled_end_time=GREATEST(scheduled_end_time,$2),
           updated_at=NOW()
       WHERE id=$3`,
      [targetDispatch.scheduled_start_time,targetDispatch.scheduled_end_time,executionLeg.id],
    );
    if (executionLeg.driver_person_id) {
      await client.query(
        `UPDATE travel_requests SET actual_driver_person_id=$1,updated_at=NOW()
         WHERE id IN (
           SELECT DISTINCT trl.request_id FROM dispatch_leg_requests x
           JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id
           WHERE x.dispatch_leg_id=$2
         ) AND status NOT IN ('cancelled','rejected')`,
        [executionLeg.driver_person_id,targetDispatch.dispatch_leg_id],
      );
    }
    await refreshDispatchExecutionStatus(client, dispatchId);
    const requestIds = await client.query(
      `SELECT DISTINCT trl.request_id FROM dispatch_leg_requests x
       JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id
       WHERE x.dispatch_leg_id=$1`,
      [targetDispatch.dispatch_leg_id],
    );
    for (const row of requestIds.rows) await refreshRequestExecutionStatus(client, Number(row.request_id));
    await client.query('COMMIT');
    return res.status(201).json(await getExecutionRecord(executionId));
  } catch (error) {
    await client.query('ROLLBACK');
    return res.status(400).json({ message: error.message || '加入共乘派車單失敗，請稍後再試。' });
  } finally {
    client.release();
  }
});

app.put('/api/executions/:id/paper-record', requireRoles('admin','administrative_admin','dispatcher','driver'), async (req,res) => {
  const { action = 'draft', legs = [] } = req.body || {};
  if (!['draft','complete'].includes(action) || !Array.isArray(legs)) return res.status(400).json({ message: '執行單回填動作或資料格式無效。' });
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const executionResult=await client.query('SELECT * FROM executions WHERE id=$1 FOR UPDATE',[req.params.id]);
    const execution=executionResult.rows[0];
    if (!execution) { await client.query('ROLLBACK'); return res.status(404).json({message:'找不到執行單。'}); }
    if (execution.status==='cancelled') { await client.query('ROLLBACK'); return res.status(409).json({message:'已取消的執行單無法修改。'}); }
    if (action==='complete' && !['assigned','in_progress'].includes(execution.status)) { await client.query('ROLLBACK'); return res.status(409).json({message:'只有尚未結案的執行單可以完成結案。'}); }
    const existing=(await client.query('SELECT *,scheduled_start_time::date::text AS scheduled_date FROM execution_legs WHERE execution_id=$1 ORDER BY scheduled_start_time,id FOR UPDATE',[execution.id])).rows;
    const submittedIds=legs.map((leg)=>Number(leg.id));
    if (existing.length !== 1 || existing[0].leg_type !== 'outbound') {
      await client.query('ROLLBACK'); return res.status(409).json({ message: '僅支援新版單趟執行單，請使用測試資料重置後重新建立。' });
    }
    if (submittedIds.length!==existing.length || new Set(submittedIds).size!==existing.length || existing.some((leg)=>!submittedIds.includes(Number(leg.id)))) {
      await client.query('ROLLBACK'); return res.status(400).json({message:'每筆執行資料必須且只能提交一次。'});
    }
    const linksByLegId = new Map();
    for (const leg of existing) {
      const linkRows = await client.query(
        `SELECT eld.dispatch_leg_id,dl.dispatch_id
         FROM execution_leg_dispatches eld JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id
         WHERE eld.execution_leg_id=$1 AND eld.active=TRUE ORDER BY dl.dispatch_id,eld.dispatch_leg_id FOR UPDATE OF eld`,
        [leg.id],
      );
      const grouped = new Map();
      for (const row of linkRows.rows) {
        const dispatchId = Number(row.dispatch_id);
        const group = grouped.get(dispatchId) || [];
        group.push(Number(row.dispatch_leg_id));
        grouped.set(dispatchId, group);
      }
      linksByLegId.set(Number(leg.id), grouped);
    }
    if ([...linksByLegId.values()].some((dispatches) => dispatches.size === 0)) {
      await client.query('ROLLBACK'); return res.status(400).json({ message: '執行單必須至少關聯一張派車單。' });
    }
    const linkedDispatchIds = [...new Set([...linksByLegId.values()].flatMap((dispatches) => [...dispatches.keys()]))];
    const dailyTypeRows = await client.query(
      `SELECT d.id,r.daily_itinerary_type,r.request_category
       FROM dispatches d JOIN travel_requests r ON r.id=d.request_id
       WHERE d.id=ANY($1::int[])`,
      [linkedDispatchIds],
    );
    const dailyTypeByDispatchId = new Map(dailyTypeRows.rows.map((row) => [Number(row.id), row.daily_itinerary_type]));
    const noFeeCategoryByDispatchId = new Map(dailyTypeRows.rows.map((row) => [Number(row.id),
      row.daily_itinerary_type != null || ['official_business', 'daycare'].includes(row.request_category)]));
    const dailyItineraryLeg = [...linksByLegId.values()]
      .some((dispatches) => [...dispatches.keys()].some((dispatchId) => Boolean(dailyTypeByDispatchId.get(dispatchId))));
    const valuesById=new Map(legs.map((leg)=>[Number(leg.id),leg]));
    const normalized=new Map();
    let mileageOwnerCount=0;
    let fuelRecordCount=0;
    for (const leg of existing) {
      const values=valuesById.get(Number(leg.id));
      const linkedDispatches = linksByLegId.get(Number(leg.id));
      let dispatchRecords = null;
      let mileageDispatchLegId = leg.mileage_dispatch_leg_id == null ? null : Number(leg.mileage_dispatch_leg_id);
      let fuelDispatchLegId = leg.fuel_dispatch_leg_id == null ? null : Number(leg.fuel_dispatch_leg_id);
      let fuelValue = null;
      if (!Array.isArray(values.dispatchRecords) || values.dispatchRecords.length !== linkedDispatches.size) {
        await client.query('ROLLBACK'); return res.status(400).json({ message: '每張關聯派車單都必須各有一筆回填資料。' });
      }
      if (values.dispatchRecords != null) {
        if (!Array.isArray(values.dispatchRecords) || values.dispatchRecords.length !== linkedDispatches.size) {
          await client.query('ROLLBACK'); return res.status(400).json({ message: '每張關聯派車單都必須各有一筆回填資料。' });
        }
        const submittedRecords = new Map();
        for (const record of values.dispatchRecords) {
          const dispatchId = Number(record.dispatchId);
          if (!Number.isInteger(dispatchId) || !linkedDispatches.has(dispatchId) || submittedRecords.has(dispatchId)) {
            await client.query('ROLLBACK'); return res.status(400).json({ message: '派車單回填資料與執行單關聯不符。' });
          }
          if (!Object.prototype.hasOwnProperty.call(record, 'transportFee')) {
            await client.query('ROLLBACK'); return res.status(400).json({ message: '每張派車單都必須填寫本趟紙本交通費。' });
          }
          const fuelLiters = record.fuelLiters === '' || record.fuelLiters == null ? null : Number(record.fuelLiters);
          if (fuelLiters !== null && (!Number.isFinite(fuelLiters) || fuelLiters < 0)) {
            await client.query('ROLLBACK'); return res.status(400).json({ message: '加油公升數必須是大於或等於 0 的數字。' });
          }
          const noFeeCategory = noFeeCategoryByDispatchId.get(dispatchId) === true;
          if (record.transportFeeManual !== undefined && typeof record.transportFeeManual !== 'boolean') {
            await client.query('ROLLBACK'); return res.status(400).json({ message: '交通費人工修正標記格式錯誤。' });
          }
          const transportFee = noFeeCategory
            || record.transportFee === '' || record.transportFee == null
            ? null
            : Number(record.transportFee);
          if (transportFee !== null && (!Number.isFinite(transportFee) || transportFee < 0)) {
            await client.query('ROLLBACK'); return res.status(400).json({ message: '派車單交通費必須是大於或等於 0 的有效數字。' });
          }
          submittedRecords.set(dispatchId, {
            dispatchId,
            dispatchLegIds: linkedDispatches.get(dispatchId),
            fuelLiters,
            mileageOwner: record.mileageOwner === true,
            transportFee,
            transportFeeManual: noFeeCategory ? false : record.transportFeeManual ?? true,
            noFeeCategory,
          });
        }
        if (submittedRecords.size !== linkedDispatches.size) {
          await client.query('ROLLBACK'); return res.status(400).json({ message: '每張關聯派車單都必須各有一筆回填資料。' });
        }
        const records = [...submittedRecords.values()];
        const mileageOwners = records.filter((record) => record.mileageOwner);
        const fuelRecords = records.filter((record) => record.fuelLiters != null);
        if (mileageOwners.length > 1 || fuelRecords.length > 1) {
          await client.query('ROLLBACK'); return res.status(400).json({ message: '里程與加油資料各只能歸屬一張派車單。' });
        }
        mileageOwnerCount += mileageOwners.length;
        fuelRecordCount += fuelRecords.length;
        dispatchRecords = records;
        mileageDispatchLegId = mileageOwners.length
          ? mileageOwners[0].dispatchLegIds[0]
          : records.sort((first, second) => first.dispatchId - second.dispatchId)[0]?.dispatchLegIds[0] ?? null;
        fuelDispatchLegId = fuelRecords.length ? fuelRecords[0].dispatchLegIds[0] : null;
        fuelValue = fuelRecords.length ? fuelRecords[0].fuelLiters : null;
        if (action === 'complete' && records.some((record) => record.transportFee == null && !record.noFeeCategory)) {
          await client.query('ROLLBACK'); return res.status(400).json({ message: '完成執行單前，請逐張派車單填寫交通費；無費用請填 0。' });
        }
      }
      const numbers=['startMileage','endMileage','fuelLiters','overtimeHours'].map((key)=>{
        const value=key==='fuelLiters' ? fuelValue : values[key];
        return value==='' || value==null ? null : Number(value);
      });
      if (numbers.some((value)=>value!==null && (!Number.isFinite(value)||value<0))) { await client.query('ROLLBACK'); return res.status(400).json({message:'里程、加油量與加班時數須為大於或等於 0 的有效數字。'}); }
      const [startMileage,endMileage,fuelLiters,overtimeHours]=numbers;
      const transportFee = null;
      if (action==='complete' && (startMileage===null || endMileage===null)) {
        await client.query('ROLLBACK'); return res.status(400).json({ message: '請填寫出車與還車里程。' });
      }
      if ((startMileage!==null && !Number.isSafeInteger(startMileage)) || (endMileage!==null && !Number.isSafeInteger(endMileage))) { await client.query('ROLLBACK'); return res.status(400).json({message:'出車與還車里程須為整數。'}); }
      const vehicleId=Number(values.vehicleId || leg.vehicle_id);
      const driverPersonId=values.driverPersonId === '' || values.driverPersonId == null ? (leg.driver_person_id == null ? null : Number(leg.driver_person_id)) : Number(values.driverPersonId);
      if (!Number.isInteger(vehicleId) || vehicleId < 1) { await client.query('ROLLBACK'); return res.status(400).json({message:'請為本筆執行資料選擇有效車輛。'}); }
      if (driverPersonId !== null && (!Number.isInteger(driverPersonId) || driverPersonId < 1)) { await client.query('ROLLBACK'); return res.status(400).json({message:'請選擇有效的駕駛。'}); }
      const actualTime=String(values.actualTime||'').trim(); const overtimeTime=String(values.overtimeTime||'').trim(); const coPassengers=String(values.coPassengers||'').trim();
      if (actualTime.length>120 || overtimeTime.length>120 || coPassengers.length>500) { await client.query('ROLLBACK'); return res.status(400).json({message:'執行單回填欄位超過可輸入長度。'}); }
      if (action==='complete' && !actualTime) { await client.query('ROLLBACK'); return res.status(400).json({message:'請填寫本趟實際起訖時間。'}); }
      const dailyActualTimes = actualTime.match(/^((?:[01]\d|2[0-3]):[0-5]\d)[–-]((?:[01]\d|2[0-3]):[0-5]\d)$/);
      if (action === 'complete' && dailyItineraryLeg
        && (!dailyActualTimes || dailyActualTimes[2] < dailyActualTimes[1]
          || startMileage === null || endMileage === null)) {
        await client.query('ROLLBACK'); return res.status(400).json({ message: '日照固定行程請填妥實際開始與結束時間，以及出車與還車里程。' });
      }
      if (action==='complete' && startMileage!==null && endMileage!==null && endMileage<startMileage) { await client.query('ROLLBACK'); return res.status(400).json({message:'還車里程不可小於出車里程。'}); }
      const vehicleExists=await client.query('SELECT id,vehicle_type FROM vehicles WHERE id=$1',[vehicleId]);
      if (!vehicleExists.rows[0]) { await client.query('ROLLBACK'); return res.status(400).json({message:'找不到所選車輛。'}); }
      if (driverPersonId) {
        const driverExists = await client.query("SELECT id FROM persons WHERE id=$1 AND status='active'", [driverPersonId]);
        if (!driverExists.rows[0]) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            message: '請選擇有效的在職人員作為駕駛。',
          });
        }
      }
      const overtimeType = String(values.overtimeType || '').trim();
      const overtimeReason = String(values.overtimeReason || '').trim();
      const overtimeDispatchId = Number(values.overtimeDispatchId);
      const hasOvertimeEntry = overtimeHours !== null || Boolean(overtimeTime);
      const legacyOvertimeUnchanged = !values.overtimeRecord
        && leg.overtime_hours != null
        && overtimeHours != null
        && Number(overtimeHours) === Number(leg.overtime_hours)
        && overtimeTime === String(leg.overtime_time || '')
        && !overtimeReason;
      let overtimeStartTime = '';
      let overtimeEndTime = '';
      if (hasOvertimeEntry && !legacyOvertimeUnchanged) {
        const range = overtimeTime.match(/^((?:[01]\d|2[0-3]):[0-5]\d)[–-]((?:[01]\d|2[0-3]):[0-5]\d)$/);
        if (!driverPersonId || overtimeHours === null || overtimeHours <= 0 || overtimeHours > 24
          || !range || range[2] <= range[1] || !driverOvertimeTypes.has(overtimeType)
          || !overtimeReason || overtimeReason.length > 500
          || !Number.isInteger(overtimeDispatchId) || !linkedDispatches.has(overtimeDispatchId)) {
          const error = new Error('若要從執行單登錄加班，請填妥加班時數、起訖時間、類別、事由與所屬派車單。');
          error.statusCode = 400;
          throw error;
        }
        overtimeStartTime = range[1];
        overtimeEndTime = range[2];
      } else if (!hasOvertimeEntry) {
        const existingOvertime = await client.query(
          `SELECT id FROM driver_overtime_records
           WHERE execution_id=$1 AND status IN ('pending','approved','rejected') ORDER BY id DESC LIMIT 1 FOR UPDATE`,
          [execution.id],
        );
        if (existingOvertime.rows[0]) {
          const error = new Error('已有加班紀錄；請保留該筆資料並從駕駛加班紀錄處理。');
          error.statusCode = 409;
          throw error;
        }
      }
      const assignmentConfirmed=Boolean(values.vehicleId || values.driverPersonId || leg.actual_assignment_confirmed);
      const sharedRelationProvided=Object.hasOwn(values,'sharedLegRelation') || Object.hasOwn(values,'sharedExecutionLegIds');
      const sharedRelation=leg.sharedLegRelation && typeof leg.sharedLegRelation==='object' ? leg.sharedLegRelation : null;
      const sharedExecutionLegIds=sharedRelation
        ? (Array.isArray(sharedRelation.legIds)?sharedRelation.legIds:[])
        : (values.sharedExecutionLegIds||[]);
      if(!Array.isArray(sharedExecutionLegIds)||sharedExecutionLegIds.some((id)=>!Number.isInteger(Number(id))||Number(id)<1)||new Set(sharedExecutionLegIds.map(Number)).size!==sharedExecutionLegIds.length){await client.query('ROLLBACK');return res.status(400).json({message:'共乘關聯資料格式錯誤。'});}
      const relationType=sharedRelation?.relationType;
      if(relationType!=null&&!['shared','pickup'].includes(relationType)){await client.query('ROLLBACK');return res.status(400).json({message:'關聯類型格式錯誤。'});}
      normalized.set(Number(leg.id),{vehicleId,vehicleType:vehicleExists.rows[0].vehicle_type,driverPersonId,assignmentConfirmed,startMileage,endMileage,fuelLiters,transportFee,overtimeHours,actualTime,overtimeTime,overtimeType,overtimeReason,overtimeDispatchId,overtimeStartTime,overtimeEndTime,legacyOvertimeUnchanged,coPassengers,sharedRelationProvided,sharedExecutionLegIds:sharedExecutionLegIds.map(Number),sharedRelationType:relationType||'shared',sharedMileageRepresentativeLegId:sharedRelation?.mileageRepresentativeLegId?Number(sharedRelation.mileageRepresentativeLegId):null,dispatchRecords,mileageDispatchLegId,fuelDispatchLegId});
    }
    if (mileageOwnerCount > 1 || fuelRecordCount > 1) {
      await client.query('ROLLBACK'); return res.status(400).json({ message: '同一張執行單的里程與加油資料各只能歸屬一張派車單。' });
    }
    for (const leg of existing) {
      const value=normalized.get(Number(leg.id));
      await client.query(`UPDATE execution_legs SET vehicle_id=$1,driver_person_id=$2,assigned_driver_name=CASE WHEN $2::int IS NOT NULL THEN NULL ELSE assigned_driver_name END,actual_assignment_confirmed=$3,start_mileage=$4,end_mileage=$5,fuel_liters=$6,transport_fee=$7,overtime_hours=$8,overtime_time=$9,co_passengers=$10,actual_time=$11,mileage_dispatch_leg_id=$12,fuel_dispatch_leg_id=$13,updated_at=NOW() WHERE id=$14`,[value.vehicleId,value.driverPersonId,value.assignmentConfirmed,value.startMileage,value.endMileage,value.fuelLiters,value.transportFee,value.overtimeHours,value.overtimeTime||null,value.vehicleType==='復康巴士'?value.coPassengers||null:null,value.actualTime||null,value.mileageDispatchLegId,value.fuelDispatchLegId,leg.id]);
      if (value.overtimeHours !== null && value.overtimeTime && !value.legacyOvertimeUnchanged) {
        const workDate = leg.scheduled_date;
        const savedOvertime = await saveLinkedOvertimeRecord(client, {
          executionId: Number(execution.id),
          executionLegId: Number(leg.id),
          driverPersonId: value.driverPersonId,
          dispatchId: value.overtimeDispatchId,
          workDate,
          startTime: value.overtimeStartTime,
          endTime: value.overtimeEndTime,
          hours: value.overtimeHours,
          reason: value.overtimeReason,
          overtimeType: value.overtimeType,
          createdByAccountId: req.authUser.id,
          allowApprovedUnchanged: true,
        });
        await syncExecutionOvertimeFields(client, Number(leg.id), savedOvertime);
      }
      const dispatchRecords = [...(value.dispatchRecords || [])].sort((first, second) => first.dispatchId - second.dispatchId);
      for (const record of dispatchRecords) {
        const primaryDispatchLegId = record.dispatchLegIds[0];
        await client.query(
          `UPDATE execution_leg_dispatches SET
             transport_fee=CASE WHEN dispatch_leg_id=$2 THEN $3::numeric ELSE 0 END,
             transport_fee_manual=CASE WHEN dispatch_leg_id=$2 THEN $4::boolean ELSE FALSE END,
             reported_mileage=NULL
           WHERE execution_leg_id=$1 AND dispatch_leg_id=ANY($5::int[]) AND active=TRUE`,
          [leg.id,primaryDispatchLegId,record.transportFee,record.transportFeeManual,record.dispatchLegIds],
        );
      }
      if (Number(leg.slot_no)===1 && value.driverPersonId) {
        await client.query(
          `UPDATE travel_requests SET actual_driver_person_id=$1,updated_at=NOW()
           WHERE id IN (
             SELECT DISTINCT trl.request_id FROM execution_leg_dispatches eld
             JOIN dispatch_leg_requests x ON x.dispatch_leg_id=eld.dispatch_leg_id
             JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id
             WHERE eld.execution_leg_id=$2 AND eld.active=TRUE
           )`,
          [value.driverPersonId, leg.id],
        );
        if (dailyItineraryLeg) {
          await client.query(
            `UPDATE dispatches SET driver_person_id=$1,updated_at=NOW()
             WHERE id IN (
               SELECT DISTINCT dl.dispatch_id FROM execution_leg_dispatches eld
               JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id
               WHERE eld.execution_leg_id=$2 AND eld.active=TRUE
             )`,
            [value.driverPersonId, leg.id],
          );
        }
      }
      if(value.sharedRelationProvided){
        const targets=value.sharedExecutionLegIds.filter((id)=>id!==Number(leg.id));
        await client.query('DELETE FROM execution_leg_shares WHERE execution_leg_id=$1 OR shared_execution_leg_id=$1',[leg.id]);
        for(const targetId of targets){
          const pair=Number(leg.id)<targetId?[Number(leg.id),targetId]:[targetId,Number(leg.id)];
          const representative=value.sharedMileageRepresentativeLegId && [Number(leg.id),targetId].includes(value.sharedMileageRepresentativeLegId)
            ? value.sharedMileageRepresentativeLegId : Number(leg.id);
          await client.query('INSERT INTO execution_leg_shares(execution_leg_id,shared_execution_leg_id,relation_type,mileage_representative_leg_id) VALUES($1,$2,$3,$4) ON CONFLICT (execution_leg_id,shared_execution_leg_id) DO UPDATE SET relation_type=EXCLUDED.relation_type,mileage_representative_leg_id=EXCLUDED.mileage_representative_leg_id',
            [pair[0],pair[1],value.sharedRelationType,representative]);
        }
      }
    }
    if (action==='complete') {
      const single=existing.length===1 ? normalized.get(Number(existing[0].id)) : null;
      await client.query(`UPDATE executions SET status='completed',started_at=COALESCE(started_at,NOW()),completed_at=NOW(),start_mileage=$1,end_mileage=$2,updated_at=NOW() WHERE id=$3`,[single?.startMileage ?? null,single?.endMileage ?? null,execution.id]);
      const touched=(await client.query('SELECT DISTINCT dl.dispatch_id FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id WHERE el.execution_id=$1',[execution.id])).rows;
      for (const row of touched) await refreshDispatchExecutionStatus(client, Number(row.dispatch_id));
      const requestRows=(await client.query('SELECT DISTINCT trl.request_id FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE JOIN dispatch_leg_requests x ON x.dispatch_leg_id=eld.dispatch_leg_id JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id WHERE el.execution_id=$1',[execution.id])).rows;
      for (const row of requestRows) await refreshRequestExecutionStatus(client, Number(row.request_id));
    }
    await client.query('COMMIT');
    res.json(await getExecutionRecord(execution.id));
  } catch(error) {
    await client.query('ROLLBACK');
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    console.error('[execution paper record] 儲存失敗', error);
    res.status(500).json({ message: '儲存執行單失敗，請稍後再試。' });
  }
  finally { client.release(); }
});

app.get('/api/executions', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  try {
    const ids = await query('SELECT e.id FROM executions e ORDER BY e.created_at DESC,e.id DESC');
    const records = await Promise.all(ids.rows.map((row) => getExecutionRecord(row.id)));
    res.json(records.filter(Boolean));
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.get('/api/daily-itinerary-templates', requireRoles('admin', 'administrative_admin'), async (_req, res) => {
  try {
    const result = await query(
      `SELECT t.trip_type AS "tripType",
         t.slot_no AS "slotNo",
         to_char(t.scheduled_start_time,'HH24:MI') AS "scheduledStartTime",
         to_char(t.scheduled_end_time,'HH24:MI') AS "scheduledEndTime",
         t.vehicle_id AS "vehicleId",v.plate_no AS "vehiclePlateNo",
         t.driver_person_id AS "driverPersonId",p.name AS "driverName"
       FROM daily_itinerary_templates t
       LEFT JOIN vehicles v ON v.id=t.vehicle_id
       LEFT JOIN persons p ON p.id=t.driver_person_id
       ORDER BY t.scheduled_start_time,t.slot_no,CASE t.trip_type WHEN 'pickup' THEN 1 ELSE 2 END`,
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.put('/api/daily-itinerary-templates/:tripType/:slotNo', requireRoles('admin', 'administrative_admin'), async (req, res) => {
  const { tripType } = req.params;
  const slotNo = Number(req.params.slotNo);
  const { scheduledStartTime, scheduledEndTime, vehicleId, driverPersonId } = req.body || {};
  const isClock = (value) => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  const selectedVehicleId = Number(vehicleId);
  const selectedDriverId = Number(driverPersonId);
  if (!Object.hasOwn(dailyItineraryLabels, tripType) || ![1, 2].includes(slotNo) || !isClock(scheduledStartTime)
    || !isClock(scheduledEndTime) || scheduledEndTime <= scheduledStartTime
    || !Number.isInteger(selectedVehicleId) || selectedVehicleId < 1
    || !Number.isInteger(selectedDriverId) || selectedDriverId < 1) {
    return res.status(400).json({ message: '固定行程時間、車輛或駕駛資料無效。' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const vehicle = await client.query(
      `SELECT id FROM vehicles WHERE id=$1 AND status='available'
       AND vehicle_type IN ('1+12人座中巴','2+8人座中巴')`,
      [selectedVehicleId],
    );
    if (!vehicle.rows[0]) throw new Error('每日固定行程的車輛須選擇啟用中的中巴。');
    const otherSlotVehicle = await client.query(
      `SELECT vehicle_id FROM daily_itinerary_templates
       WHERE trip_type=$1 AND slot_no<>$2 AND vehicle_id=$3`,
      [tripType, slotNo, selectedVehicleId],
    );
    if (otherSlotVehicle.rows.length) throw new Error('同方向的兩組固定行程需設定不同車輛。');
    const driver = await client.query(
      "SELECT id FROM persons WHERE id=$1 AND status='active'",
      [selectedDriverId],
    );
    if (!driver.rows[0]) throw new Error('請選擇有效的在職人員作為駕駛。');
    await client.query(
      `UPDATE daily_itinerary_templates
       SET scheduled_start_time=$1::time,scheduled_end_time=$2::time,
           vehicle_id=$3,driver_person_id=$4,updated_at=NOW()
       WHERE trip_type=$5 AND slot_no=$6`,
      [scheduledStartTime, scheduledEndTime, selectedVehicleId, selectedDriverId, tripType, slotNo],
    );
    await client.query(
      `UPDATE travel_requests r
       SET start_time=r.daily_itinerary_date + $1::time,
           end_time=r.daily_itinerary_date + $2::time,
           actual_driver_person_id=$3,updated_at=NOW()
       WHERE r.daily_itinerary_type=$4 AND r.daily_itinerary_no=$5 AND r.daily_itinerary_date >=
         (NOW() AT TIME ZONE 'Asia/Taipei')::date
         AND r.status IN ('approved','submitted','pending')
         AND NOT EXISTS (
           SELECT 1 FROM travel_request_legs trl
           JOIN dispatch_leg_requests x ON x.travel_request_leg_id=trl.id
           JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=x.dispatch_leg_id AND eld.active=TRUE
           WHERE trl.request_id=r.id
         )`,
      [scheduledStartTime, scheduledEndTime, selectedDriverId, tripType, slotNo],
    );
    await client.query(
      `UPDATE travel_request_legs trl
       SET start_time=r.start_time,end_time=r.end_time,departure_location='市區',destination='市區',updated_at=NOW()
       FROM travel_requests r
       WHERE trl.request_id=r.id AND r.daily_itinerary_type=$1 AND r.daily_itinerary_no=$2
         AND r.daily_itinerary_date >= (NOW() AT TIME ZONE 'Asia/Taipei')::date
         AND r.status IN ('approved','submitted','pending')
         AND NOT EXISTS (
           SELECT 1 FROM dispatch_leg_requests x
           JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=x.dispatch_leg_id AND eld.active=TRUE
           WHERE x.travel_request_leg_id=trl.id
         )`,
      [tripType, slotNo],
    );
    await client.query(
      `UPDATE dispatches d
       SET vehicle_id=$1,driver_person_id=$2,
           scheduled_start_time=r.start_time,scheduled_end_time=r.end_time,updated_at=NOW()
       FROM travel_requests r
       WHERE d.request_id=r.id AND r.daily_itinerary_type=$3 AND r.daily_itinerary_no=$4
         AND r.daily_itinerary_date >= (NOW() AT TIME ZONE 'Asia/Taipei')::date
         AND d.dispatch_status='assigned'
         AND NOT EXISTS (
           SELECT 1 FROM dispatch_legs dl
           JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=dl.id AND eld.active=TRUE
           WHERE dl.dispatch_id=d.id
         )`,
      [selectedVehicleId, selectedDriverId, tripType, slotNo],
    );
    await client.query(
      `UPDATE dispatch_legs dl
       SET scheduled_start_time=r.start_time,scheduled_end_time=r.end_time,
           departure_location='市區',destination='市區',updated_at=NOW()
       FROM dispatches d JOIN travel_requests r ON r.id=d.request_id
       WHERE dl.dispatch_id=d.id AND r.daily_itinerary_type=$1 AND r.daily_itinerary_no=$2
         AND r.daily_itinerary_date >= (NOW() AT TIME ZONE 'Asia/Taipei')::date
         AND d.dispatch_status='assigned'
         AND NOT EXISTS (
           SELECT 1 FROM execution_leg_dispatches eld
           WHERE eld.dispatch_leg_id=dl.id AND eld.active=TRUE
         )`,
      [tripType, slotNo],
    );
    await client.query('COMMIT');
    const saved = await query(
      `SELECT t.trip_type AS "tripType",
         t.slot_no AS "slotNo",
         to_char(t.scheduled_start_time,'HH24:MI') AS "scheduledStartTime",
         to_char(t.scheduled_end_time,'HH24:MI') AS "scheduledEndTime",
         t.vehicle_id AS "vehicleId",v.plate_no AS "vehiclePlateNo",
         t.driver_person_id AS "driverPersonId",p.name AS "driverName"
       FROM daily_itinerary_templates t
       LEFT JOIN vehicles v ON v.id=t.vehicle_id
       LEFT JOIN persons p ON p.id=t.driver_person_id
       WHERE t.trip_type=$1 AND t.slot_no=$2`,
      [tripType, slotNo],
    );
    res.json(saved.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    res.status(400).json({ message: error.message });
  } finally {
    client.release();
  }
});

app.get('/api/daily-itineraries', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  const now = new Date();
  const year = Number(req.query.year || now.getFullYear());
  const month = Number(req.query.month || now.getMonth() + 1);
  if (!Number.isInteger(year) || year < 2017 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) {
    return res.status(400).json({ message: '每日行程查詢年度或月份無效。' });
  }
  const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
  const endDate = `${year}-${String(month).padStart(2, '0')}-${String(new Date(year, month, 0).getDate()).padStart(2, '0')}`;
  try {
    const prepared = await syncDailyItineraryMonthCalendar(year, month, req.query.refreshCalendar === 'true');
    const [calendarResult, syncResult, templateResult] = await Promise.all([
      query(
        `SELECT to_char(work_date,'YYYY-MM-DD') AS date,is_workday AS "isWorkday",
           official_is_workday AS "officialIsWorkday",official_note AS "officialNote",
           manual_override AS "manualOverride",override_note AS "overrideNote"
         FROM official_workday_calendar WHERE work_date BETWEEN $1::date AND $2::date ORDER BY work_date`,
        [startDate, endDate],
      ),
      query(
        `SELECT MAX(official_updated_at) AS "syncedAt"
         FROM official_workday_calendar WHERE work_date BETWEEN $1::date AND $2::date`,
        [startDate, endDate],
      ),
      getDailyItineraryTemplates(),
    ]);
    res.json({
      year,
      month,
      calendar: calendarResult.rows,
      calendarSyncedAt: syncResult.rows[0]?.syncedAt || null,
      calendarWarning: prepared.calendarWarning,
      createdDispatchCount: 0,
      removedDispatchCount: 0,
      templatesConfigured: areDailyItineraryTemplatesConfigured(templateResult.rows),
    });
  } catch (error) {
    res.status(502).json({ message: error.message || '讀取每日行程失敗。' });
  }
});

app.post('/api/daily-itineraries/dispatch', requireRoles('admin', 'administrative_admin'), async (req, res) => {
  const year = Number(req.body?.year);
  const month = Number(req.body?.month);
  if (!Number.isInteger(year) || year < 2017 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) {
    return res.status(400).json({ message: '每日行程派車年度或月份無效。' });
  }
  try {
    res.json(await dispatchDailyItineraryMonth(year, month));
  } catch (error) {
    res.status(502).json({ message: error.message || '派發每日固定行程失敗。' });
  }
});

app.post('/api/daily-itineraries/dispatch-current-month', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (_req, res) => {
  try {
    const currentMonth = await query(
      `SELECT EXTRACT(YEAR FROM (NOW() AT TIME ZONE 'Asia/Taipei'))::int AS year,
         EXTRACT(MONTH FROM (NOW() AT TIME ZONE 'Asia/Taipei'))::int AS month`,
    );
    const { year, month } = currentMonth.rows[0];
    res.json(await dispatchDailyItineraryMonth(year, month));
  } catch (error) {
    res.status(502).json({ message: error.message || '派發本月固定行程失敗。' });
  }
});

app.patch('/api/daily-itinerary-calendar/:date', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
  const { date } = req.params;
  const { isWorkday, note = '' } = req.body || {};
  if (!isValidCalendarDate(date) || (isWorkday !== null && typeof isWorkday !== 'boolean')
    || typeof note !== 'string' || note.trim().length > 200) {
    return res.status(400).json({ message: '上班日調整資料格式無效。' });
  }
  try {
    const existing = await query('SELECT 1 FROM official_workday_calendar WHERE work_date=$1::date', [date]);
    if (!existing.rows[0]) await getOfficialCalendar(Number(date.slice(0, 4)));
    const result = await query(
      `UPDATE official_workday_calendar
       SET is_workday=CASE WHEN $2::boolean IS NULL THEN official_is_workday ELSE $2::boolean END,
           manual_override=$2::boolean IS NOT NULL,
           override_note=CASE WHEN $2::boolean IS NULL THEN '' ELSE $3 END,
           updated_at=NOW()
       WHERE work_date=$1::date
       RETURNING to_char(work_date,'YYYY-MM-DD') AS date,is_workday AS "isWorkday",
         official_is_workday AS "officialIsWorkday",official_note AS "officialNote",
         manual_override AS "manualOverride",override_note AS "overrideNote"`,
      [date, isWorkday, note.trim()],
    );
    if (!result.rows[0]) return res.status(404).json({ message: '找不到該日期的人事總處辦公日曆資料。' });
    if (result.rows[0].isWorkday) {
      const { configured } = await ensureDailyItineraryDispatches(date, date);
      if (!configured) result.rows[0].templateWarning = '請先完成每日固定行程設定，才會自動產生派車單。';
    } else {
      await query(
        `DELETE FROM travel_requests r
         WHERE r.daily_itinerary_date=$1::date AND r.daily_itinerary_type IS NOT NULL
           AND r.status IN ('approved','submitted','pending')
           AND NOT EXISTS (
             SELECT 1 FROM travel_request_legs trl
             JOIN dispatch_leg_requests x ON x.travel_request_leg_id=trl.id
             JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=x.dispatch_leg_id AND eld.active=TRUE
             WHERE trl.request_id=r.id
           )`,
        [date],
      );
    }
    res.json(result.rows[0]);
  } catch (error) {
    res.status(502).json({ message: error.message || '調整上班日失敗。' });
  }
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
           SUM(eld.transport_fee) FILTER (WHERE el.leg_type='outbound') AS outbound_fee,
           SUM(eld.transport_fee) FILTER (WHERE el.leg_type='return') AS return_fee,
           MAX(el.scheduled_start_time::date) FILTER (WHERE el.leg_type='outbound') AS outbound_date,
           MAX(el.scheduled_start_time::date) FILTER (WHERE el.leg_type='return') AS return_date,
           COALESCE(SUM(eld.transport_fee),0) AS total_fee
         FROM executions e JOIN execution_legs el ON el.execution_id=e.id
         LEFT JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE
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

app.post('/api/executions', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  if (Object.prototype.hasOwnProperty.call(req.body || {}, 'tripDispatchIds')) {
    const dispatchIds = Array.isArray(req.body.tripDispatchIds) ? req.body.tripDispatchIds.map(Number) : [];
    const { vehicleId, driverPersonId, notes = '' } = req.body;
    const primaryDispatchId = req.body.primaryDispatchId == null
      ? dispatchIds[0]
      : Number(req.body.primaryDispatchId);
    const requestedExecutionSlot = req.body.executionSlotNo == null
      ? null
      : Number(req.body.executionSlotNo);
    if (!dispatchIds.length || dispatchIds.some((id) => !Number.isInteger(id) || id < 1)
      || new Set(dispatchIds).size !== dispatchIds.length) {
      return res.status(400).json({ message: '請選擇一張以上且不重複的派車單。' });
    }
    if (!Number.isInteger(primaryDispatchId) || !dispatchIds.includes(primaryDispatchId)) {
      return res.status(400).json({ message: '主要派車單必須包含在本趟選取的派車單中。' });
    }
    if (requestedExecutionSlot != null && ![1, 2].includes(requestedExecutionSlot)) {
      return res.status(400).json({ message: '執行單號僅能選擇 1 或 2。' });
    }
    if (!Number.isInteger(Number(vehicleId)) || Number(vehicleId) < 1) return res.status(400).json({ message: '請選擇執行車輛。' });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const locked = await client.query('SELECT id FROM dispatches WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE', [dispatchIds]);
      if (locked.rows.length !== dispatchIds.length) throw new Error('部分派車單已不存在，請重新整理後再試。');
      const details = await client.query(
        `SELECT dl.id AS dispatch_leg_id,dl.scheduled_start_time,dl.scheduled_end_time,r.daily_itinerary_type,
           d.id,d.dispatch_status,d.vehicle_id,d.driver_person_id,d.assigned_driver_name,
           to_char(dl.scheduled_start_time::date,'YYYY-MM-DD') AS scheduled_date,
           COALESCE((SELECT BOOL_AND(r.status IN ('submitted','pending','approved','completed'))
             FROM dispatch_legs request_dl JOIN dispatch_leg_requests x ON x.dispatch_leg_id=request_dl.id
             JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id JOIN travel_requests r ON r.id=trl.request_id
             WHERE request_dl.dispatch_id=d.id),FALSE) AS requests_available,
           COALESCE((SELECT ARRAY_AGG(DISTINCT eld.slot_no ORDER BY eld.slot_no)
             FROM execution_leg_dispatches eld
             JOIN execution_legs el ON el.id=eld.execution_leg_id
             JOIN executions e ON e.id=el.execution_id AND e.status<>'cancelled'
             WHERE eld.dispatch_leg_id=dl.id AND eld.active=TRUE),ARRAY[]::smallint[]) AS execution_slots
         FROM dispatches d
         JOIN travel_requests r ON r.id=d.request_id
         JOIN dispatch_legs dl ON dl.dispatch_id=d.id AND dl.leg_type='outbound'
         WHERE d.id=ANY($1::int[])
         ORDER BY dl.scheduled_start_time,d.id`,
        [dispatchIds],
      );
      if (details.rows.length !== dispatchIds.length) throw new Error('部分派車單沒有有效行程，請重新整理後再試。');
      if (details.rows.some((row) => !row.requests_available || !['assigned','in_progress','completed'].includes(row.dispatch_status))) {
        throw new Error('只能選擇已安排且尚未取消的派車單。');
      }
      if (details.rows.some((row) => row.daily_itinerary_type) && details.rows.length > 1) {
        throw new Error('日照固定行程需各自建立執行單，不可與其他派車單共用同一趟。');
      }
      const getNextExecutionSlot = (dispatch) => {
        const maxSlots = dispatch.daily_itinerary_type ? 1 : 2;
        const occupiedSlots = new Set((dispatch.execution_slots || []).map(Number));
        return Array.from({ length: maxSlots }, (_, index) => index + 1)
          .find((slotNo) => !occupiedSlots.has(slotNo)) || null;
      };
      const primaryDispatch = details.rows.find((row) => Number(row.id) === primaryDispatchId);
      if (!primaryDispatch) throw new Error('找不到所選的主要派車單，請重新整理後再試。');
      const primaryNextSlot = getNextExecutionSlot(primaryDispatch);
      if (requestedExecutionSlot != null) {
        if ((primaryDispatch.daily_itinerary_type && requestedExecutionSlot !== 1)
          || (primaryDispatch.execution_slots || []).map(Number).includes(requestedExecutionSlot)) {
          throw new Error(`此派車單的執行單號 ${requestedExecutionSlot} 已建立或不適用，請重新整理後再試。`);
        }
        if (primaryNextSlot !== requestedExecutionSlot) {
          throw new Error(primaryNextSlot
            ? `請先建立執行單號 ${primaryNextSlot}。`
            : '此派車單的執行單號已建立完成。');
        }
      }
      if (details.rows.some((row) => getNextExecutionSlot(row) == null)) {
        throw new Error('所選派車單的執行單號都已建立完成，請重新選擇共乘派車單。');
      }
      const tripExecutionSlot = requestedExecutionSlot ?? primaryNextSlot;
      if (details.rows.some((row) => getNextExecutionSlot(row) !== tripExecutionSlot)) {
        throw new Error(`同一趟共乘的派車單必須建立相同的執行單號 ${tripExecutionSlot}，請先建立各自前一筆執行單。`);
      }
      if (new Set(details.rows.map((row) => row.scheduled_date)).size !== 1) throw new Error('同一趟共乘只能選擇相同用車日期的派車單。');
      const vehicle = await client.query("SELECT id,seats FROM vehicles WHERE id=$1 AND status='available'", [Number(vehicleId)]);
      if (!vehicle.rows[0]) throw new Error('所選車輛目前不可用，請重新選擇車輛。');
      const inheritedDrivers = [...new Set(details.rows.map((row) => row.driver_person_id).filter(Boolean).map(Number))];
      if (!driverPersonId && inheritedDrivers.length > 1) throw new Error('共乘派車單安排了不同駕駛，請明確選擇一位駕駛。');
      const selectedDriverId = driverPersonId ? Number(driverPersonId) : inheritedDrivers[0] || null;
      if (selectedDriverId) {
        const driver = await client.query('SELECT id,name,status FROM persons WHERE id=$1', [selectedDriverId]);
        if (!driver.rows[0]) throw new Error('找不到所選駕駛的人員資料，請重新選擇駕駛。');
        if (driver.rows[0].status !== 'active') throw new Error(`人員「${driver.rows[0].name}」已停用，請重新選擇。`);
        const starts = details.rows.map((row) => row.scheduled_start_time).sort();
        const ends = details.rows.map((row) => row.scheduled_end_time).sort();
        const leave = await client.query(
          "SELECT 1 FROM driver_leave_requests WHERE driver_person_id=$1 AND status='approved' AND start_date <= $3::date AND end_date >= $2::date LIMIT 1",
          [selectedDriverId, starts[0], ends[ends.length - 1]],
        );
        if (leave.rows.length) throw new Error(`駕駛「${driver.rows[0].name}」於派車時段已有核准假別，請重新安排。`);
      }
      const starts = details.rows.map((row) => new Date(row.scheduled_start_time).getTime());
      const ends = details.rows.map((row) => new Date(row.scheduled_end_time).getTime());
      const scheduledStartTime = new Date(Math.min(...starts));
      const scheduledEndTime = new Date(Math.max(...ends));
      if (scheduledEndTime <= scheduledStartTime) throw new Error('派車單缺少有效的預計用車時間。');
      const executionNo = await generateDocumentNo(client, 'B');
      const execution = await client.query('INSERT INTO executions (execution_no,notes) VALUES ($1,$2) RETURNING id', [executionNo,String(notes || '').trim()]);
      const executionId = Number(execution.rows[0].id);
      const inheritedName = details.rows.find((row) => row.assigned_driver_name)?.assigned_driver_name || null;
      const createdLeg = await client.query(
        `INSERT INTO execution_legs (execution_id,leg_type,slot_no,vehicle_id,driver_person_id,assigned_driver_name,scheduled_start_time,scheduled_end_time,actual_assignment_confirmed)
         VALUES ($1,'outbound',1,$2,$3,$4,$5,$6,TRUE) RETURNING id`,
        [executionId,Number(vehicleId),selectedDriverId,selectedDriverId ? null : inheritedName,scheduledStartTime,scheduledEndTime],
      );
      const requestIds = new Set();
      for (const dispatch of details.rows) {
        await client.query(
          'INSERT INTO execution_leg_dispatches (execution_leg_id,dispatch_leg_id,slot_no) VALUES ($1,$2,$3)',
          [createdLeg.rows[0].id,Number(dispatch.dispatch_leg_id),tripExecutionSlot],
        );
        const linkedRequests = await client.query(
          `SELECT DISTINCT trl.request_id FROM dispatch_leg_requests x
           JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id
           WHERE x.dispatch_leg_id=$1`,
          [Number(dispatch.dispatch_leg_id)],
        );
        for (const row of linkedRequests.rows) requestIds.add(Number(row.request_id));
      }
      if (selectedDriverId) {
        await client.query("UPDATE travel_requests SET actual_driver_person_id=$1,updated_at=NOW() WHERE id=ANY($2::int[]) AND status NOT IN ('cancelled','rejected')", [selectedDriverId,[...requestIds]]);
      }
      for (const dispatchId of dispatchIds) await refreshDispatchExecutionStatus(client, dispatchId);
      for (const requestId of requestIds) await refreshRequestExecutionStatus(client, requestId);
      await client.query('COMMIT');
      return res.status(201).json(await getExecutionRecord(executionId));
    } catch (error) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: error.message });
    } finally {
      client.release();
    }
  }
  return res.status(400).json({ message: '僅支援新版單趟執行單格式。' });
});

app.post('/api/executions/:id/cancel', requireRoles('admin','administrative_admin','dispatcher','driver'), async (req,res) => {
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const found=await client.query('SELECT * FROM executions WHERE id=$1 FOR UPDATE',[req.params.id]);
    if (!found.rows[0]) { await client.query('ROLLBACK'); return res.status(404).json({message:'找不到執行單。'}); }
    const slotRows=await client.query('SELECT DISTINCT slot_no FROM execution_legs WHERE execution_id=$1',[req.params.id]);
    const slotNumbers=new Set(slotRows.rows.map((row)=>Number(row.slot_no)));
    const isSecondary=slotNumbers.size===1 && slotNumbers.has(2);
    const allowedStatuses=isSecondary ? ['assigned','in_progress','completed'] : ['assigned'];
    if (!allowedStatuses.includes(found.rows[0].status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({message:isSecondary?'執行單號 2 狀態無法取消。':'執行單已開始或完成，無法取消。'});
    }
    const dispatches=await client.query('SELECT DISTINCT dl.dispatch_id FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id WHERE el.execution_id=$1',[req.params.id]);
    const requests=await client.query('SELECT DISTINCT trl.request_id FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE JOIN dispatch_leg_requests x ON x.dispatch_leg_id=eld.dispatch_leg_id JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id WHERE el.execution_id=$1',[req.params.id]);
    await client.query("UPDATE executions SET status='cancelled',started_at=NULL,completed_at=NULL,start_mileage=NULL,end_mileage=NULL,notes='',updated_at=NOW() WHERE id=$1",[req.params.id]);
    await client.query(`UPDATE execution_legs SET start_mileage=NULL,end_mileage=NULL,fuel_liters=NULL,transport_fee=NULL,overtime_hours=NULL,overtime_time=NULL,
      co_passengers=NULL,actual_time=NULL,actual_destination=NULL,destination_change_reason=NULL,mileage_dispatch_leg_id=NULL,fuel_dispatch_leg_id=NULL,updated_at=NOW()
      WHERE execution_id=$1`,[req.params.id]);
    await client.query(`DELETE FROM execution_leg_shares WHERE execution_leg_id IN (SELECT id FROM execution_legs WHERE execution_id=$1)
      OR shared_execution_leg_id IN (SELECT id FROM execution_legs WHERE execution_id=$1)`,[req.params.id]);
    await client.query('UPDATE driver_overtime_records SET execution_id=NULL,updated_at=NOW() WHERE execution_id=$1',[req.params.id]);
    await client.query('UPDATE execution_leg_dispatches SET active=FALSE WHERE execution_leg_id IN (SELECT id FROM execution_legs WHERE execution_id=$1) AND active=TRUE',[req.params.id]);
    const touchedDispatchIds=dispatches.rows.map((row)=>Number(row.dispatch_id));
    for (const dispatchId of touchedDispatchIds) await refreshDispatchExecutionStatus(client, dispatchId);
    for (const row of requests.rows) await refreshRequestExecutionStatus(client, Number(row.request_id));
    await client.query(`INSERT INTO audit_logs (entity_type,entity_id,action,actor,details,notes) VALUES ('execution',$1,'cancel',$2,$3,$4)`,[Number(req.params.id),req.authUser.username,JSON.stringify({executionNo:found.rows[0].execution_no,reason:String(req.body?.reason||'').trim()}),String(req.body?.reason||'').trim()]);
    await client.query('COMMIT');
    res.json(await getExecutionRecord(req.params.id));
  } catch(error) { await client.query('ROLLBACK'); res.status(500).json({message:error.message}); }
  finally { client.release(); }
});

app.post('/api/executions/:id/reopen', requireRoles('admin','administrative_admin','dispatcher','driver'), async (req,res) => {
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const found=await client.query('SELECT * FROM executions WHERE id=$1 FOR UPDATE',[req.params.id]);
    if (!found.rows[0]) { await client.query('ROLLBACK'); return res.status(404).json({message:'找不到執行單。'}); }
    if (found.rows[0].status!=='completed') { await client.query('ROLLBACK'); return res.status(409).json({message:'只有已完成的執行單可以重開。'}); }
    await client.query("UPDATE executions SET status='assigned',started_at=NULL,completed_at=NULL,updated_at=NOW() WHERE id=$1",[req.params.id]);
    const dispatches=await client.query('SELECT DISTINCT dl.dispatch_id FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id WHERE el.execution_id=$1',[req.params.id]);
    const requests=await client.query('SELECT DISTINCT trl.request_id FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE JOIN dispatch_leg_requests x ON x.dispatch_leg_id=eld.dispatch_leg_id JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id WHERE el.execution_id=$1',[req.params.id]);
    for (const row of dispatches.rows) await refreshDispatchExecutionStatus(client, Number(row.dispatch_id));
    for (const row of requests.rows) await refreshRequestExecutionStatus(client, Number(row.request_id));
    await client.query(`INSERT INTO audit_logs (entity_type,entity_id,action,actor,details,notes) VALUES ('execution',$1,'reopen',$2,$3,$4)`,
      [Number(req.params.id),req.authUser.username,JSON.stringify({executionNo:found.rows[0].execution_no}),String(req.body?.reason||'')]);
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
    for (const segment of segments.rows) {
      const reading=Number(mileageValues[segment.leg_type]);
      if (!Number.isSafeInteger(reading)||reading<0) { await client.query('ROLLBACK'); return res.status(400).json({ message: '里程必須為 0 或正整數。' }); }
      const priorValue=tripStatus==='completed' ? segment.start_mileage ?? (segments.rows.length===1 ? current.start_mileage : null) : null;
      const prior=priorValue==null ? null : Number(priorValue);
      if (tripStatus==='completed' && (prior==null||!Number.isSafeInteger(prior)||reading<prior)) { await client.query('ROLLBACK'); return res.status(400).json({ message: '需先登錄出車里程，還車里程不可小於出車里程。' }); }
      await client.query(`UPDATE execution_legs SET start_mileage=CASE WHEN $1='in_progress' THEN $2 ELSE start_mileage END,end_mileage=CASE WHEN $1='completed' THEN $2 ELSE end_mileage END,updated_at=NOW() WHERE id=$3`,[tripStatus,reading,segment.id]);
    }
    const firstReading=Number(mileageValues[segments.rows[0].leg_type]);
    const updated=await client.query(`UPDATE executions SET status=$1,started_at=CASE WHEN $1='in_progress' THEN NOW() ELSE started_at END,completed_at=CASE WHEN $1='completed' THEN NOW() ELSE completed_at END,start_mileage=CASE WHEN $1='in_progress' AND $4=1 THEN $2 ELSE start_mileage END,end_mileage=CASE WHEN $1='completed' AND $4=1 THEN $3 ELSE end_mileage END,updated_at=NOW() WHERE id=$5 RETURNING *`,[tripStatus,tripStatus==='in_progress'?firstReading:null,tripStatus==='completed'?firstReading:null,segments.rows.length,req.params.id]);
    const touched=await client.query('SELECT DISTINCT dl.dispatch_id FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id WHERE el.execution_id=$1 AND eld.active=TRUE',[req.params.id]);
    for (const row of touched.rows) await refreshDispatchExecutionStatus(client, Number(row.dispatch_id));
    const requests=await client.query('SELECT DISTINCT trl.request_id FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE JOIN dispatch_leg_requests x ON x.dispatch_leg_id=eld.dispatch_leg_id JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id WHERE el.execution_id=$1',[req.params.id]);
    for (const row of requests.rows) await refreshRequestExecutionStatus(client, Number(row.request_id));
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

  if (!vehicleId || !scheduledStartTime || !scheduledEndTime || new Date(scheduledEndTime) <= new Date(scheduledStartTime)) {
    return res.status(400).json({
      message: 'vehicle and a valid start/end time are required',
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
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const dispatchLookup = await client.query(`SELECT d.*,v.plate_no,COALESCE(d.assigned_driver_name,p.name) AS driver_name
      FROM dispatches d LEFT JOIN vehicles v ON v.id=d.vehicle_id LEFT JOIN persons p ON p.id=d.driver_person_id
      WHERE d.id=$1 FOR UPDATE OF d`, [req.params.id]);
    const current = dispatchLookup.rows[0];
    if (!current) { await client.query('ROLLBACK'); return res.status(404).json({ message: '\u627e\u4e0d\u5230\u6d3e\u8eca\u55ae\u3002' }); }
    if (['completed', 'cancelled', 'rejected'].includes(current.dispatch_status)) { await client.query('ROLLBACK'); return res.status(409).json({ message: '\u5df2\u5b8c\u6210\u6216\u53d6\u6d88\u7684\u6d3e\u8eca\u55ae\u7121\u6cd5\u518d\u6b21\u53d6\u6d88\u3002' }); }

    const dispatchLegIds = (await client.query('SELECT id FROM dispatch_legs WHERE dispatch_id=$1 FOR UPDATE', [Number(req.params.id)])).rows.map((row) => Number(row.id));
    const linked = await client.query(`SELECT eld.execution_leg_id,el.execution_id,e.status AS execution_status FROM execution_leg_dispatches eld
      JOIN execution_legs el ON el.id=eld.execution_leg_id JOIN executions e ON e.id=el.execution_id
      JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id WHERE dl.dispatch_id=$1 AND eld.active=TRUE FOR UPDATE OF eld,el,e`, [Number(req.params.id)]);
    if (linked.rows.some((row) => row.execution_status === 'completed')) {
      await client.query('ROLLBACK'); return res.status(409).json({ message: '\u5df2\u5b8c\u6210\u7684\u57f7\u884c\u55ae\u7121\u6cd5\u53d6\u6d88\u95dc\u806f\u6d3e\u8eca\u3002' });
    }
    const linkedLegIds = [...new Set(linked.rows.map((row) => Number(row.execution_leg_id)))];
    const executionIds = [...new Set(linked.rows.map((row) => Number(row.execution_id)))];
    if (linkedLegIds.length) {
      await client.query('DELETE FROM execution_leg_shares WHERE execution_leg_id=ANY($1::int[]) OR shared_execution_leg_id=ANY($1::int[])', [linkedLegIds]);
      await client.query('UPDATE execution_leg_dispatches SET active=FALSE WHERE dispatch_leg_id=ANY($1::int[]) AND active=TRUE', [dispatchLegIds]);
      for (const executionId of executionIds) {
        const remaining = await client.query(`SELECT 1 FROM execution_legs el JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id
          WHERE el.execution_id=$1 AND eld.active=TRUE LIMIT 1`, [executionId]);
        if (!remaining.rows.length) {
          await client.query("UPDATE executions SET status='cancelled',updated_at=NOW() WHERE id=$1 AND status IN ('assigned','in_progress')", [executionId]);
          await client.query('UPDATE execution_leg_dispatches SET active=FALSE WHERE execution_leg_id IN (SELECT id FROM execution_legs WHERE execution_id=$1)', [executionId]);
        }
      }
    }

    const result = await client.query(`UPDATE dispatches SET dispatch_status='cancelled',trip_status='cancelled',updated_at=NOW()
      WHERE id=$1 RETURNING *`, [req.params.id]);
    const requestBefore = (await client.query('SELECT status FROM travel_requests WHERE id=$1 FOR UPDATE', [current.request_id])).rows[0];
    await client.query("UPDATE travel_requests SET actual_driver_person_id=NULL,status='pending',updated_at=NOW() WHERE id=$1", [current.request_id]);
    const cancelReason = reason || '\u8abf\u5ea6\u5ba4\u53d6\u6d88\u6d3e\u8eca\u3002';
    await client.query(`INSERT INTO audit_logs (entity_type,entity_id,action,actor,details,notes)
      VALUES ('request',$1,'dispatch_cancelled',$2,$3,$4)`, [Number(current.request_id), req.authUser.username, JSON.stringify({ fromStatus:requestBefore?.status,toStatus:'pending',reason:cancelReason }), cancelReason]);
    await client.query(`INSERT INTO notifications (dispatch_id,request_id,type,message,status) VALUES ($1,$2,'dispatch_cancelled',$3,'unread')`, [req.params.id,current.request_id,cancelReason]);
    await client.query(`INSERT INTO audit_logs (entity_type,entity_id,action,actor,details,notes)
      VALUES ('dispatch',$1,'cancel',$2,$3,$4)`, [Number(req.params.id),req.authUser.username,JSON.stringify({ reason:cancelReason,vehicle:current.plate_no,driver:current.driver_name,scheduledStartTime:current.scheduled_start_time,scheduledEndTime:current.scheduled_end_time,detachedExecutionIds:executionIds }),current.notes || '']);
    await client.query('COMMIT');
    res.json(normalizeDispatch(result.rows[0]));
  } catch (error) {
    await client.query('ROLLBACK'); res.status(500).json({ message:error.message });
  } finally { client.release(); }
});

app.patch('/api/dispatches/:id/destination', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
  const destination = String(req.body?.destination || '').trim();
  const reason = String(req.body?.reason || '').trim();
  if (!destination || destination.length > 200 || !reason || reason.length > 500) return res.status(400).json({ message: '請填寫有效的新地點與異動原因。' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query(`SELECT d.id,d.request_id,d.trip_status,d.dispatch_status,r.destination
      FROM dispatches d JOIN travel_requests r ON r.id=d.request_id WHERE d.id=$1 FOR UPDATE OF d,r`, [req.params.id]);
    if (!current.rows[0]) { await client.query('ROLLBACK'); return res.status(404).json({ message: '找不到派車單。' }); }
    const dispatch = current.rows[0];
    const started = dispatch.trip_status === 'in_progress' || (await client.query(`SELECT 1 FROM dispatch_legs dl JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=dl.id AND eld.active=TRUE JOIN execution_legs el ON el.id=eld.execution_leg_id JOIN executions e ON e.id=el.execution_id WHERE dl.dispatch_id=$1 AND e.status='in_progress' LIMIT 1`, [dispatch.id])).rows.length > 0;
    if (started || !['assigned','approved'].includes(dispatch.dispatch_status) || !['assigned','approved'].includes(dispatch.trip_status || dispatch.dispatch_status)) { await client.query('ROLLBACK'); return res.status(409).json({ message: started ? '車輛已出發，無法修正派車地點。' : '目前派車狀態不可修正預定地點。' }); }
    const before = dispatch.destination;
    await client.query('UPDATE travel_requests SET destination=$1,updated_at=NOW() WHERE id=$2', [destination, dispatch.request_id]);
    await client.query('UPDATE travel_request_legs SET destination=$1,updated_at=NOW() WHERE request_id=$2 AND leg_type=\'outbound\'', [destination, dispatch.request_id]);
    await client.query('UPDATE dispatch_legs SET destination=$1,updated_at=NOW() WHERE dispatch_id=$2 AND leg_type=\'outbound\'', [destination, dispatch.id]);
    await client.query(`INSERT INTO audit_logs (entity_type,entity_id,action,actor,details,notes) VALUES ('dispatch',$1,'destination_change',$2,$3,$4)`, [Number(dispatch.id), req.authUser.username, JSON.stringify({ from: before, to: destination, requestId: Number(dispatch.request_id) }), reason]);
    await client.query('COMMIT');
    res.json({ id: Number(dispatch.id), destination, previousDestination: before });
  } catch (error) { await client.query('ROLLBACK'); res.status(500).json({ message: error.message }); }
  finally { client.release(); }
});

app.patch('/api/dispatches/:id/reassign', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  const { vehicleId, driverPersonId, scheduledStartTime, scheduledEndTime, notes } = req.body || {};
  if (!vehicleId || !scheduledStartTime || !scheduledEndTime || new Date(scheduledEndTime) <= new Date(scheduledStartTime)) {
    return res.status(400).json({ message: '\u8acb\u9078\u64c7\u8eca\u8f1b\u4e26\u8f38\u5165\u6709\u6548\u7684\u6d3e\u8eca\u8d77\u8fc4\u6642\u9593\u3002' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lookup = await client.query(`SELECT d.*,r.booking_type,r.self_drive_driver_name,r.requested_vehicle_type,v.plate_no,
      COALESCE(d.assigned_driver_name,p.name) AS driver_name
      FROM dispatches d JOIN travel_requests r ON r.id=d.request_id
      LEFT JOIN vehicles v ON v.id=d.vehicle_id LEFT JOIN persons p ON p.id=d.driver_person_id WHERE d.id=$1 FOR UPDATE OF d`, [req.params.id]);
    const current = lookup.rows[0];
    if (!current) { await client.query('ROLLBACK'); return res.status(404).json({ message: '\u627e\u4e0d\u5230\u6d3e\u8eca\u55ae\u3002' }); }
    if (['completed', 'cancelled', 'rejected'].includes(current.dispatch_status)) { await client.query('ROLLBACK'); return res.status(409).json({ message: '\u5df2\u5b8c\u6210\u6216\u53d6\u6d88\u7684\u6d3e\u8eca\u55ae\u7121\u6cd5\u91cd\u6392\u3002' }); }
    const selectedDriverId = driverPersonId ? Number(driverPersonId) : null;
    if (current.booking_type !== 'self_drive' && !selectedDriverId) { await client.query('ROLLBACK'); return res.status(400).json({ message: '\u6b64\u6d3e\u8eca\u55ae\u9700\u8981\u6307\u5b9a\u99d5\u99db\u3002' }); }
    const vehicle = await client.query("SELECT id,vehicle_type FROM vehicles WHERE id=$1 AND status='available'", [Number(vehicleId)]);
    if (!vehicle.rows[0]) { await client.query('ROLLBACK'); return res.status(400).json({ message: '\u8acb\u9078\u64c7\u53ef\u7528\u8eca\u8f1b\u3002' }); }
    if (current.requested_vehicle_type && current.requested_vehicle_type !== vehicle.rows[0].vehicle_type) { await client.query('ROLLBACK'); return res.status(400).json({ message: '\u8eca\u7a2e\u4e0d\u7b26\u5408\u6d3e\u8eca\u9700\u6c42\u3002' }); }
    if (selectedDriverId) {
      const driver = await client.query("SELECT id FROM persons WHERE id=$1 AND status='active'", [selectedDriverId]);
      if (!driver.rows[0]) { await client.query('ROLLBACK'); return res.status(400).json({ message: '請選擇有效的在職人員作為駕駛。' }); }
    }

    const dispatchLegIds = (await client.query('SELECT id FROM dispatch_legs WHERE dispatch_id=$1 FOR UPDATE', [Number(req.params.id)])).rows.map((row) => Number(row.id));
    const linkedLegs = await client.query(`SELECT el.id AS execution_leg_id,el.execution_id,e.status AS execution_status
      FROM execution_leg_dispatches eld JOIN execution_legs el ON el.id=eld.execution_leg_id JOIN executions e ON e.id=el.execution_id
      JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id
      WHERE dl.dispatch_id=$1 AND eld.active=TRUE FOR UPDATE OF el,e`, [Number(req.params.id)]);
    if (linkedLegs.rows.some((row) => ['completed', 'cancelled'].includes(row.execution_status))) {
      await client.query('ROLLBACK'); return res.status(409).json({ message: '\u5df2\u5b8c\u6210\u6216\u53d6\u6d88\u7684\u57f7\u884c\u55ae\u7121\u6cd5\u91cd\u6392\u3002' });
    }
    let executionLegIds = [...new Set(linkedLegs.rows.map((row) => Number(row.execution_leg_id)))];
    const executionIds = [...new Set(linkedLegs.rows.map((row) => Number(row.execution_id)))];
    if (executionLegIds.length) {
      const shared = await client.query(`SELECT execution_leg_id,shared_execution_leg_id FROM execution_leg_shares
        WHERE execution_leg_id=ANY($1::int[]) OR shared_execution_leg_id=ANY($1::int[]) FOR UPDATE`, [executionLegIds]);
      executionLegIds = [...new Set([...executionLegIds, ...shared.rows.flatMap((row) => [Number(row.execution_leg_id), Number(row.shared_execution_leg_id)])])];
      const sharedExecutionIds = (await client.query('SELECT DISTINCT execution_id FROM execution_legs WHERE id=ANY($1::int[])', [executionLegIds])).rows.map((row) => Number(row.execution_id));
      executionIds.push(...sharedExecutionIds.filter((id) => !executionIds.includes(id)));
      const relatedDispatches = await client.query(`SELECT DISTINCT dl.dispatch_id FROM execution_leg_dispatches eld
        JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id WHERE eld.execution_leg_id=ANY($1::int[]) AND eld.active=TRUE`, [executionLegIds]);
      const affectedDispatchIds = [...new Set([Number(req.params.id), ...relatedDispatches.rows.map((row) => Number(row.dispatch_id))])];
      await client.query(`UPDATE execution_legs SET vehicle_id=$1,driver_person_id=$2,assigned_driver_name=CASE WHEN $2::int IS NULL THEN $3 ELSE NULL END,
        scheduled_start_time=$4,scheduled_end_time=$5,updated_at=NOW() WHERE id=ANY($6::int[])`, [Number(vehicleId), selectedDriverId, selectedDriverId ? null : current.self_drive_driver_name, scheduledStartTime, scheduledEndTime, executionLegIds]);
      await client.query(`UPDATE dispatches d SET vehicle_id=$1,driver_person_id=$2,
        assigned_driver_name=CASE WHEN $2::int IS NOT NULL THEN NULL ELSE COALESCE((SELECT r.self_drive_driver_name FROM travel_requests r WHERE r.id=d.request_id),d.assigned_driver_name) END,
        scheduled_start_time=$3,scheduled_end_time=$4,
        dispatch_status=CASE WHEN d.id=$5 THEN 'assigned' ELSE d.dispatch_status END,
        trip_status=CASE WHEN d.id=$5 THEN 'assigned' ELSE d.trip_status END,updated_at=NOW()
        WHERE d.id=ANY($6::int[])`, [Number(vehicleId), selectedDriverId, scheduledStartTime, scheduledEndTime, Number(req.params.id), affectedDispatchIds]);
      await client.query('UPDATE dispatch_legs SET scheduled_start_time=$1,scheduled_end_time=$2,updated_at=NOW() WHERE dispatch_id=ANY($3::int[])', [scheduledStartTime, scheduledEndTime, affectedDispatchIds]);
      await client.query("UPDATE travel_requests SET actual_driver_person_id=$1,status=CASE WHEN status IN ('cancelled','rejected') THEN status ELSE 'approved' END,updated_at=NOW() WHERE id IN (SELECT request_id FROM dispatches WHERE id=ANY($2::int[]))", [selectedDriverId, affectedDispatchIds]);
    } else {
      await client.query(`UPDATE dispatches SET vehicle_id=$1,driver_person_id=$2,
        assigned_driver_name=CASE WHEN $2::int IS NULL THEN $7 ELSE NULL END,
        scheduled_start_time=$3,scheduled_end_time=$4,notes=$5,dispatch_status='assigned',trip_status='assigned',updated_at=NOW() WHERE id=$6`,
        [Number(vehicleId), selectedDriverId, scheduledStartTime, scheduledEndTime, notes || '', Number(req.params.id), current.self_drive_driver_name]);
      await client.query('UPDATE dispatch_legs SET scheduled_start_time=$1,scheduled_end_time=$2,updated_at=NOW() WHERE dispatch_id=$3', [scheduledStartTime, scheduledEndTime, Number(req.params.id)]);
      await client.query("UPDATE travel_requests SET actual_driver_person_id=$1,status='approved',updated_at=NOW() WHERE id=$2", [selectedDriverId, current.request_id]);
    }
    await client.query(`UPDATE dispatches SET notes=$1,updated_at=NOW() WHERE id=$2`, [notes || '', Number(req.params.id)]);
    await client.query(`INSERT INTO audit_logs (entity_type,entity_id,action,actor,details,notes) VALUES ('dispatch',$1,'reassign',$2,$3,$4)`,
      [Number(req.params.id), req.authUser.username, JSON.stringify({ vehicleId:Number(vehicleId), driverPersonId:selectedDriverId, scheduledStartTime, scheduledEndTime, synchronizedExecutionIds:executionIds }), notes || '']);
    await client.query('COMMIT');
    const updated = await query(`SELECT d.*,r.request_no,v.plate_no,COALESCE(d.assigned_driver_name,p.name) AS driver_name FROM dispatches d
      LEFT JOIN travel_requests r ON r.id=d.request_id LEFT JOIN vehicles v ON v.id=d.vehicle_id LEFT JOIN persons p ON p.id=d.driver_person_id WHERE d.id=$1`, [Number(req.params.id)]);
    res.json(normalizeDispatch(updated.rows[0]));
  } catch (error) {
    await client.query('ROLLBACK'); res.status(500).json({ message:error.message });
  } finally { client.release(); }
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
         COUNT(*) FILTER (WHERE v.status='available' AND NOT EXISTS (
           SELECT 1 FROM dispatches d WHERE d.vehicle_id=v.id AND d.dispatch_status IN ('assigned','in_progress')
             AND d.scheduled_start_time::date=(NOW() AT TIME ZONE 'Asia/Taipei')::date
         ))::int AS available,
         (SELECT COUNT(DISTINCT d.vehicle_id)::int FROM dispatches d
          WHERE d.dispatch_status IN ('assigned','in_progress')
            AND d.scheduled_start_time::date=(NOW() AT TIME ZONE 'Asia/Taipei')::date) AS in_use,
         COUNT(*) FILTER (WHERE v.status='maintenance')::int AS maintenance,
         COUNT(*) FILTER (WHERE v.status='disabled')::int AS disabled
       FROM vehicles v`,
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
      inUseVehicles: Number(vehicleResult.rows[0]?.in_use || 0),
      maintenanceVehicles: Number(vehicleResult.rows[0]?.maintenance || 0),
      disabledVehicles: Number(vehicleResult.rows[0]?.disabled || 0),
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
      const server = app.listen(PORT, () => {
        console.log(`API listening on http://localhost:${PORT}`);
      });
      server.requestTimeout = 30 * 60 * 1000;
    })
    .catch((error) => {
      console.error('Failed to initialize database:', error);
      process.exit(1);
    });
}

export async function startServer() {
  if (process.env.DB_INIT_ON_START !== 'false') await initDb();
  const server = app.listen(PORT, () => {
    console.log(`API listening on http://localhost:${PORT}`);
  });
  server.requestTimeout = 30 * 60 * 1000;
  return server;
}

export async function stopServer(server) {
  if (server) {
    server.close();
  }
  await closePool();
}

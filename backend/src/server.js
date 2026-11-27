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
    startTime: record.start_time ?? record.startTime,
    endTime: record.end_time ?? record.endTime,
    departureLocation: record.departure_location ?? record.departureLocation,
    passengerCount: record.passenger_count ?? record.passengerCount,
    contactPhone: record.contact_phone ?? record.contactPhone,
    paperStatus: record.paper_status ?? record.paperStatus,
    correctionReason: record.correction_reason ?? record.correctionReason,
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

function generateRequestNo() {
  const now = new Date();
  const date = now.toISOString().slice(0, 10).replace(/-/g, '');
  const suffix = String(Date.now()).slice(-6);
  return `TR-${date}-${suffix}`;
}

function validateRequestLegs(legs, fallback) {
  const source = Array.isArray(legs) && legs.length ? legs : [fallback];
  const seen = new Set();
  if (source.length > 2) throw new Error('a request can contain only outbound and return legs');
  const normalized = source.map((leg) => {
    const legType = leg?.legType || leg?.leg_type;
    const startTime = leg?.startTime || leg?.start_time;
    const endTime = leg?.endTime || leg?.end_time;
    const departureLocation = String(leg?.departureLocation || leg?.departure_location || '').trim();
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
    const requestNo = generateRequestNo();
    const created = await client.query(
      `INSERT INTO travel_requests (
        request_no, created_by_person_id, requester_name, actual_driver_person_id, unit_id, booking_type, purpose,
        start_time, end_time, departure_location, destination, passenger_count, contact_phone, notes, paper_status, status,
        request_category, trip_type, has_infectious_disease, self_drive_driver_name, requested_vehicle_type,
        resident_name, medical_institution_id, medical_institution_name, payment_type
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'not_submitted','submitted',$15,$16,$17,$18,$19,$20,$21,$22,$23) RETURNING *`,
      [requestNo, requestFields.createdByPersonId || null, requestFields.requesterName, requestFields.actualDriverPersonId || null, requestFields.unitId,
        requestFields.bookingType || 'dispatch', requestFields.purpose, legs[0].startTime, legs[0].endTime,
        legs[0].departureLocation, legs[0].destination, legs[0].passengerCount,
        requestFields.contactPhone || null, requestFields.notes || '', requestFields.requestCategory || null,
        requestFields.tripType || 'single', Boolean(requestFields.hasInfectiousDisease), requestFields.selfDriveDriverName || null,
        requestFields.requestedVehicleType || null, requestFields.residentName || null,
        requestFields.medicalInstitutionId || null, requestFields.medicalInstitutionName || null, requestFields.paymentType || null],
    );
    for (const leg of legs) {
      await client.query(
        `INSERT INTO travel_request_legs (request_id, leg_type, start_time, end_time, departure_location, destination, passenger_count)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [created.rows[0].id, leg.legType, leg.startTime, leg.endTime, leg.departureLocation, leg.destination, leg.passengerCount],
      );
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
    res.json({ units: units.rows, medicalInstitutions: medicalInstitutions.rows, vehicleTypes: vehicleTypeOptions });
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.post('/api/public/requests', publicRequestLimiter, async (req, res) => {
  try {
    const {
      unitId, requesterName, bookingType = 'dispatch', selfDriveDriverName, hasInfectiousDisease = false,
      requestedVehicleType, tripType = 'single', requestCategory, residentName, medicalInstitutionId,
      paymentType, useDate, startTime, endTime, destination, passengerCount, notes,
    } = req.body || {};
    if (!unitId || !String(requesterName || '').trim() || !useDate || !startTime || !endTime || !requestedVehicleType || !requestCategory || !passengerCount) {
      return res.status(400).json({ message: 'unit, requester, date/time, vehicle type, category and passenger count are required' });
    }
    if (!['dispatch', 'self_drive'].includes(bookingType)) return res.status(400).json({ message: 'booking type is invalid' });
    if (bookingType === 'self_drive' && !String(selfDriveDriverName || '').trim()) return res.status(400).json({ message: 'self-drive driver name is required' });
    if (!vehicleTypeOptions.includes(requestedVehicleType)) return res.status(400).json({ message: 'vehicle type is invalid' });
    if (!['single', 'round_trip'].includes(tripType)) return res.status(400).json({ message: 'trip type is invalid' });
    if (!bookingCategoryLabels.has(requestCategory)) return res.status(400).json({ message: 'request category is invalid' });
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
      institutionName = institution.rows[0].name;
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
      medicalInstitutionName: institutionName, paymentType: normalizedPaymentType, notes,
    }, legs);
    res.status(201).json(normalizeRequest(created));
  } catch (error) { res.status(400).json({ message: error.message }); }
});

app.use('/api', requireAuthentication);

const canManageDriverRecords = (req) => hasRole(req.authUser, 'admin', 'administrative_admin', 'dispatcher');
const driverRecordScope = (req) => canManageDriverRecords(req) ? { clause: '', params: [] } : { clause: 'driver_person_id = $1', params: [req.authUser.personId] };

app.get('/api/driver-leaves', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  try {
    const scope = driverRecordScope(req);
    const rows = await query(`SELECT l.*, p.name AS driver_name FROM driver_leave_requests l JOIN persons p ON p.id=l.driver_person_id ${scope.clause ? `WHERE ${scope.clause}` : ''} ORDER BY l.start_date DESC, l.id DESC`, scope.params);
    res.json(rows.rows);
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.post('/api/driver-leaves', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  const manager = canManageDriverRecords(req);
  const driverId = manager ? req.body?.driverPersonId : req.authUser.personId;
  const { startDate, endDate, reason } = req.body || {};
  if (!driverId || !startDate || !endDate || !reason?.trim()) return res.status(400).json({ message: 'driver, date range and reason are required' });
  if (endDate < startDate) return res.status(400).json({ message: 'endDate must be on or after startDate' });
  try {
    const driver = await query("SELECT id FROM persons WHERE id=$1 AND status='active'", [driverId]);
    if (!driver.rows[0]) return res.status(400).json({ message: 'an active person is required' });
    const created = await query(`INSERT INTO driver_leave_requests (driver_person_id,start_date,end_date,reason,created_by_account_id) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [driverId,startDate,endDate,reason.trim(),req.authUser.id]);
    res.status(201).json(created.rows[0]);
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.patch('/api/driver-leaves/:id/review', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
  const { status, reviewReason = '' } = req.body || {};
  if (!['approved', 'rejected'].includes(status)) return res.status(400).json({ message: 'status must be approved or rejected' });
  try {
    const result = await query(`UPDATE driver_leave_requests SET status=$1, reviewed_by_account_id=$2, reviewed_at=NOW(), review_reason=$3, updated_at=NOW() WHERE id=$4 AND status='pending' RETURNING *`, [status,req.authUser.id,String(reviewReason).trim(),req.params.id]);
    if (!result.rows[0]) return res.status(404).json({ message: 'pending leave request not found' });
    res.json(result.rows[0]);
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.get('/api/driver-overtime', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  try {
    const scope = driverRecordScope(req);
    const result = await query(`SELECT o.*, p.name AS driver_name FROM driver_overtime_records o JOIN persons p ON p.id=o.driver_person_id ${scope.clause ? `WHERE ${scope.clause}` : ''} ORDER BY work_date DESC, o.id DESC`, scope.params);
    res.json(result.rows);
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.get('/api/driver-overtime/summary', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
  try {
    const { startDate, endDate, driverPersonId } = req.query;
    const result = await query(`SELECT o.driver_person_id,p.name AS driver_name,COUNT(*)::int AS record_count,SUM(o.hours)::numeric(8,2) AS total_hours FROM driver_overtime_records o JOIN persons p ON p.id=o.driver_person_id WHERE o.status='approved' AND ($1::date IS NULL OR o.work_date >= $1::date) AND ($2::date IS NULL OR o.work_date <= $2::date) AND ($3::int IS NULL OR o.driver_person_id=$3::int) GROUP BY o.driver_person_id,p.name ORDER BY p.name`, [startDate || null,endDate || null,driverPersonId || null]);
    res.json(result.rows);
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.post('/api/driver-overtime', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  const manager = canManageDriverRecords(req);
  const driverId = manager ? req.body?.driverPersonId : req.authUser.personId;
  const { workDate, startTime, endTime, hours, reason, dispatchId = null } = req.body || {};
  if (!driverId || !workDate || !startTime || !endTime || !hours || !reason?.trim()) return res.status(400).json({ message: 'driver, work date, start/end, hours and reason are required' });
  if (new Date(endTime) <= new Date(startTime)) return res.status(400).json({ message: 'endTime must be after startTime' });
  try {
    const person = await query("SELECT id FROM persons WHERE id=$1 AND status='active'", [driverId]);
    if (!person.rows[0]) return res.status(400).json({ message: 'an active driver is required' });
    const created = await query(`INSERT INTO driver_overtime_records (driver_person_id,dispatch_id,work_date,start_time,end_time,hours,reason,created_by_account_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [driverId,dispatchId,workDate,startTime,endTime,Number(hours),reason.trim(),req.authUser.id]);
    res.status(201).json(created.rows[0]);
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.patch('/api/driver-overtime/:id/review', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
  const { status, reviewReason = '' } = req.body || {};
  if (!['approved', 'rejected'].includes(status)) return res.status(400).json({ message: 'status must be approved or rejected' });
  try {
    const result = await query(`UPDATE driver_overtime_records SET status=$1, reviewed_by_account_id=$2, reviewed_at=NOW(), review_reason=$3, updated_at=NOW() WHERE id=$4 AND status='pending' RETURNING *`, [status,req.authUser.id,String(reviewReason).trim(),req.params.id]);
    if (!result.rows[0]) return res.status(404).json({ message: 'pending overtime record not found' });
    res.json(result.rows[0]);
  } catch (error) { res.status(500).json({ message: error.message }); }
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
  const updates = getProvidedFields(req.body || {}, { name: ['name', (value) => String(value).trim()], status: ['status'] });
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
    const ownOnly = hasRole(req.authUser, 'driver') && !hasRole(req.authUser, 'admin', 'administrative_admin', 'dispatcher');
    const result = await query(`SELECT id, name, status, created_at, updated_at FROM persons ${ownOnly ? 'WHERE id=$1' : ''} ORDER BY id ASC`, ownOnly ? [req.authUser.personId] : []);
    res.json(result.rows);
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.post('/api/persons', requireRoles('admin', 'administrative_admin'), async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ message: 'name is required' });
  try {
    const result = await query(`INSERT INTO persons (name,unit_id,phone,email,is_driver,self_driving_eligible,status)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [name,req.body?.unitId || null,req.body?.phone || null,req.body?.email || null,Boolean(req.body?.isDriver),Boolean(req.body?.selfDrivingEligible),req.body?.status || 'active']);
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
  if (!username || !email || !password || !normalizedRoleIds.length || password.length < 12 || password.length > 128) return res.status(400).json({ message: 'username, email, roles and a 12-128 character password are required' });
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
  if (password !== undefined && (typeof password !== 'string' || password.length < 12 || password.length > 128)) return res.status(400).json({ message: 'password must be 12-128 characters' });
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
    const whereClause = hasRole(req.authUser, 'admin', 'administrative_admin', 'dispatcher') ? '' : "WHERE v.status = 'available'";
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
  if (hasRole(req.authUser, 'admin', 'administrative_admin', 'dispatcher')) return { clause: '', params: [] };
  if (hasRole(req.authUser, 'driver') && req.authUser.personId) {
    const parameter = `$${1 + parameterOffset}`;
    return { clause: `EXISTS (SELECT 1 FROM dispatches scope_d WHERE scope_d.request_id=${alias}.id AND scope_d.driver_person_id=${parameter})`, params: [req.authUser.personId] };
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

app.post('/api/requests', requireRoles('admin','administrative_admin','dispatcher'), async (req,res) => {
  const { requesterName, createdByPersonId, actualDriverPersonId, unitId, bookingType='dispatch', purpose, contactPhone, notes, legs: requestLegs, startTime, endTime, departureLocation, destination, passengerCount } = req.body || {};
  if ((!String(requesterName || '').trim() && !createdByPersonId) || !unitId || !purpose?.trim() || !contactPhone?.trim()) return res.status(400).json({ message: 'requester name, unitId, purpose and contactPhone are required' });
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
    const created = await createTravelRequestRecord({ requesterName:requester, createdByPersonId:requesterId, actualDriverPersonId:driverId, unitId:Number(unitId), bookingType, purpose:purpose.trim(), contactPhone:contactPhone.trim(), notes }, legs);
    res.status(201).json(normalizeRequest(created));
  } catch (error) { res.status(400).json({ message:error.message }); }
});

app.patch('/api/requests/:id/status', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
  const { status, correctionReason } = req.body || {};
  const reason = typeof correctionReason === 'string' ? correctionReason.trim() : '';
  if (status !== 'pending_correction') return res.status(400).json({ message: 'only pending_correction is supported by this action' });
  if (!reason) return res.status(400).json({ message: 'correctionReason is required' });

  try {
    const currentResult = await query('SELECT * FROM travel_requests WHERE id = $1', [req.params.id]);
    const current = currentResult.rows[0];
    if (!current) return res.status(404).json({ message: 'request not found' });
    if (!['submitted', 'pending'].includes(current.status)) return res.status(409).json({ message: 'request cannot be returned from its current state' });
    const assigned = await query("SELECT 1 FROM dispatches WHERE request_id = $1 AND dispatch_status NOT IN ('cancelled', 'rejected') LIMIT 1", [req.params.id]);
    if (assigned.rows.length) return res.status(409).json({ message: 'dispatched requests cannot be returned for correction' });
    const result = await query("UPDATE travel_requests SET status = 'pending_correction', correction_reason = $1, updated_at = NOW() WHERE id = $2 RETURNING *", [reason, req.params.id]);
    await query(`INSERT INTO audit_logs (entity_type, entity_id, action, actor, details, notes) VALUES ('request', $1, 'return_for_correction', $2, $3, $4)`, [Number(req.params.id), req.authUser.username, JSON.stringify({ fromStatus: current.status, toStatus: 'pending_correction', reason }), reason]);
    res.json(normalizeRequest(result.rows[0]));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.put('/api/requests/:id', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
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
    const assigned = await query("SELECT 1 FROM dispatches WHERE request_id = $1 AND dispatch_status NOT IN ('cancelled', 'rejected') LIMIT 1", [req.params.id]);
    if (assigned.rows.length) return res.status(409).json({ message: 'dispatched requests cannot be edited' });
    const updated = await query(`UPDATE travel_requests SET purpose=$1, start_time=$2, end_time=$3, departure_location=$4, destination=$5, passenger_count=$6, contact_phone=$7, notes=$8, status='submitted', correction_reason=NULL, updated_at=NOW() WHERE id=$9 RETURNING *`, [...values.slice(0, 7), values[7] || '', req.params.id]);
    await query(`INSERT INTO audit_logs (entity_type, entity_id, action, actor, details, notes) VALUES ('request', $1, 'resubmit', $2, $3, $4)`, [Number(req.params.id), req.authUser.username, JSON.stringify({ fromStatus: current.status, toStatus: 'submitted', before: current, after: updated.rows[0] }), 'request corrected and resubmitted']);
    res.json(normalizeRequest(updated.rows[0]));
  } catch (error) { res.status(500).json({ message: error.message }); }
});

app.post('/api/requests/:id/cancel', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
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

app.post('/api/requests/:id/cancellation-review', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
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

app.get('/api/dispatches', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  try {
    let whereClause = '';
    let params = [];
    if (hasRole(req.authUser, 'driver') && !hasRole(req.authUser, 'admin', 'administrative_admin', 'dispatcher')) {
      whereClause = 'WHERE d.driver_person_id = $1';
      params = [req.authUser.personId];
    }
    const result = await query(
      `SELECT d.*, r.request_no, v.plate_no, COALESCE(d.assigned_driver_name,p.name) AS driver_name,
        COALESCE((SELECT json_agg(json_build_object('id',dl.id,'legType',dl.leg_type,'scheduledStartTime',dl.scheduled_start_time,'scheduledEndTime',dl.scheduled_end_time,'departureLocation',dl.departure_location,'destination',dl.destination,'requests',(SELECT json_agg(json_build_object('id',tr.id,'requestNo',tr.request_no,'passengerCount',trl.passenger_count,'createdByName',COALESCE(tr.requester_name,person.name))) FROM dispatch_leg_requests x JOIN travel_request_legs trl ON trl.id=x.travel_request_leg_id JOIN travel_requests tr ON tr.id=trl.request_id LEFT JOIN persons person ON person.id=tr.created_by_person_id WHERE x.dispatch_leg_id=dl.id)) ORDER BY CASE dl.leg_type WHEN 'outbound' THEN 1 ELSE 2 END) FROM dispatch_legs dl WHERE dl.dispatch_id=d.id), '[]'::json) AS legs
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

app.post('/api/executions', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
  const { vehicleId, driverPersonId, notes = '', legs } = req.body || {};
  if (!vehicleId || !driverPersonId || !Array.isArray(legs) || legs.length !== 2) return res.status(400).json({ message: 'vehicle, driver and outbound/return legs are required' });
  const byType = new Map(legs.map((leg) => [leg.legType, leg]));
  if (!byType.has('outbound') || !byType.has('return') || legs.some((leg) => !Array.isArray(leg.requestLegIds) || !leg.requestLegIds.length || !leg.scheduledStartTime || !leg.scheduledEndTime)) return res.status(400).json({ message: 'each direction needs a schedule and at least one linked request leg' });
  if (legs.some((leg) => new Date(leg.scheduledEndTime) <= new Date(leg.scheduledStartTime)) || new Date(byType.get('return').scheduledStartTime) < new Date(byType.get('outbound').scheduledStartTime)) return res.status(400).json({ message: 'execution schedule must be valid and return cannot start before outbound' });
  const allIds = legs.flatMap((leg) => leg.requestLegIds.map(Number));
  if (new Set(allIds).size !== allIds.length) return res.status(400).json({ message: 'a request leg cannot be linked twice' });
  const firstStart = legs.map((leg) => leg.scheduledStartTime).sort()[0];
  const lastEnd = legs.map((leg) => leg.scheduledEndTime).sort().at(-1);
  const conflict = await findDispatchConflict({ vehicleId, driverPersonId, scheduledStartTime: firstStart, scheduledEndTime: lastEnd });
  if (conflict) return res.status(409).json({ message: 'vehicle or driver is already assigned during this time' });
  const leave = await query("SELECT 1 FROM driver_leave_requests WHERE driver_person_id=$1 AND status='approved' AND start_date <= $3::date AND end_date >= $2::date LIMIT 1", [driverPersonId, firstStart, lastEnd]);
  if (leave.rows.length) return res.status(409).json({ message: 'driver has approved leave during this execution' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const requestRows = await client.query(`SELECT l.id,l.request_id,l.leg_type,l.passenger_count,r.status FROM travel_request_legs l JOIN travel_requests r ON r.id=l.request_id WHERE l.id=ANY($1::int[]) FOR UPDATE`, [allIds]);
    if (requestRows.rows.length !== allIds.length || requestRows.rows.some((row) => !['submitted','pending','approved'].includes(row.status))) throw new Error('one or more linked requests are missing or unavailable');
    const selectedVehicle = await client.query('SELECT seats FROM vehicles WHERE id=$1 AND status=\'available\'', [vehicleId]);
    if (!selectedVehicle.rows[0]) throw new Error('selected vehicle is not available');
    for (const leg of legs) {
      const linked = requestRows.rows.filter((row) => leg.requestLegIds.map(Number).includes(Number(row.id)));
      if (linked.some((row) => row.leg_type !== leg.legType)) throw new Error('request direction must match execution direction');
      if (linked.reduce((sum, row) => sum + Number(row.passenger_count), 0) > Number(selectedVehicle.rows[0].seats)) throw new Error(`passengers exceed vehicle capacity for ${leg.legType}`);
      const busy = await client.query('SELECT 1 FROM dispatch_leg_requests WHERE travel_request_leg_id=ANY($1::int[]) LIMIT 1', [leg.requestLegIds]);
      if (busy.rows.length) throw new Error('a request direction is already assigned');
    }
    const firstRequestId = requestRows.rows[0].request_id;
    const dispatch = await client.query(`INSERT INTO dispatches (request_id,vehicle_id,driver_person_id,dispatch_status,scheduled_start_time,scheduled_end_time,notes) VALUES ($1,$2,$3,'assigned',$4,$5,$6) RETURNING *`, [firstRequestId,vehicleId,driverPersonId,firstStart,lastEnd,notes]);
    for (const leg of legs) {
      const requestDetails = requestRows.rows.filter((row) => leg.requestLegIds.map(Number).includes(Number(row.id)));
      const requestLeg = await client.query(`SELECT departure_location,destination FROM travel_request_legs WHERE id=$1`, [leg.requestLegIds[0]]);
      const dispatchLeg = await client.query(`INSERT INTO dispatch_legs (dispatch_id,leg_type,scheduled_start_time,scheduled_end_time,departure_location,destination) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [dispatch.rows[0].id,leg.legType,leg.scheduledStartTime,leg.scheduledEndTime,requestLeg.rows[0].departure_location,requestLeg.rows[0].destination]);
      for (const requestLegId of leg.requestLegIds) await client.query(`INSERT INTO dispatch_leg_requests (dispatch_leg_id,travel_request_leg_id) VALUES ($1,$2)`, [dispatchLeg.rows[0].id,requestLegId]);
      await client.query(`UPDATE travel_requests SET status='approved',actual_driver_person_id=$1,updated_at=NOW() WHERE id=ANY($2::int[])`, [driverPersonId,requestDetails.map((row) => row.request_id)]);
    }
    await client.query('COMMIT');
    res.status(201).json(normalizeDispatch(dispatch.rows[0]));
  } catch (error) { await client.query('ROLLBACK'); res.status(400).json({ message: error.message }); }
  finally { client.release(); }
});

app.get('/api/notifications', requireRoles('admin', 'administrative_admin', 'dispatcher', 'driver'), async (req, res) => {
  try {
    let whereClause = '';
    let params = [];
    if (hasRole(req.authUser, 'driver') && !hasRole(req.authUser, 'admin', 'administrative_admin', 'dispatcher')) {
      whereClause = 'WHERE EXISTS (SELECT 1 FROM dispatches d WHERE d.id = notifications.dispatch_id AND d.driver_person_id = $1)';
      params = [req.authUser.personId];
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

app.get('/api/audit-logs', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (_req, res) => {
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

app.post('/api/requests/:id/dispatch', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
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

app.post('/api/dispatches/:id/cancel', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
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

app.patch('/api/dispatches/:id/reassign', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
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

app.patch('/api/dispatches/:id/status', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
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
    if (hasRole(req.authUser, 'driver') && !hasRole(req.authUser, 'admin', 'administrative_admin', 'dispatcher') && Number(current.driver_person_id) !== Number(req.authUser.personId)) {
      return res.status(403).json({ message: 'dispatch is not assigned to this driver' });
    }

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

app.patch('/api/requests/:id/paper-status', requireRoles('admin', 'administrative_admin', 'dispatcher'), async (req, res) => {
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

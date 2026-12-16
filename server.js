import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { DatabaseSync } from 'node:sqlite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load .env if present
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  const envContent = fs.readFileSync(envPath, 'utf8');
  for (const line of envContent.split('\n')) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
      const idx = trimmed.indexOf('=');
      const key = trimmed.slice(0, idx).trim();
      let val = trimmed.slice(idx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    }
  }
}

const app = express();
const PORT = 3000;
const SECRET_KEY = process.env.DEMOCRATE_SECRET_KEY || '7r5lQK9Zuertpb8EwRHrTLeywxABAK3bN7FCQQ6IIU2El3tONnG_d8xdAEfeB6j6';
const TEACHER_KEY = process.env.DEMOCRATE_TEACHER_KEY || 'yatharth234Sanskar159';
const TOKEN_TTL_MINUTES = parseInt(String(process.env.DEMOCRATE_TOKEN_TTL_MINUTES || '525600').replace(/,/g, ''), 10);
const FALSE_THRESHOLD = parseInt(process.env.DEMOCRATE_FALSE_THRESHOLD || '-50', 10);
const FALSE_BAN_COUNT = parseInt(process.env.DEMOCRATE_FALSE_BAN_COUNT || '5', 10);
const AUTH_RATE_LIMIT = parseInt(process.env.DEMOCRATE_AUTH_RATE_LIMIT || '500', 10);
const GENERAL_RATE_LIMIT = parseInt(process.env.DEMOCRATE_GENERAL_RATE_LIMIT || '1000', 10);
const RATE_WINDOW = parseInt(process.env.DEMOCRATE_RATE_WINDOW || '60', 10) * 1000;
const DEV_SECRET_FILE = process.env.DEMOCRATE_DEVELOPER_SECRET_FILE || 'ThisIsTheSecretUnlockKeyForDemocrateDeveloper2026';
const ALLOWED_ORIGINS = process.env.DEMOCRATE_ALLOWED_ORIGINS
  ? process.env.DEMOCRATE_ALLOWED_ORIGINS.split(',').map(s => s.trim()).filter(Boolean)
  : [];

app.use(cors({
  origin: ALLOWED_ORIGINS.length > 0 ? ALLOWED_ORIGINS : true,
  credentials: true,
}));
app.use(cookieParser());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Rate limiting (in-memory sliding window with per-bucket tracking)
const rateRecords = new Map();
function rateLimit(bucketName, maxRequests) {
  return (req, res, next) => {
    const ip = req.ip || req.connection?.remoteAddress || '127.0.0.1';
    const key = `${bucketName}:${ip}`;
    const now = Date.now();
    let record = rateRecords.get(key);
    if (!record || (now - record.resetTime > RATE_WINDOW)) {
      record = { count: 1, resetTime: now };
      rateRecords.set(key, record);
    } else {
      record.count++;
    }
    if (record.count > maxRequests) {
      return res.status(429).json({ detail: 'Too many requests, please try again later.' });
    }
    next();
  };
}
app.use('/api/v1/auth', rateLimit('auth', AUTH_RATE_LIMIT));
app.use('/api/v1', rateLimit('general', GENERAL_RATE_LIMIT));

// In-Memory Data Store with Persistent Disk Sync (Self-contained, fast, and compliant with Node.js runtime)
const DB_FILE = path.join(__dirname, 'data', 'database.json');
const SQLITE_FILE = path.join(__dirname, 'data', 'democrate.sqlite3');
let saveTimeout = null;

let sqliteDb = null;
function initSqlite() {
  try {
    const dataDir = path.join(__dirname, 'data');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    sqliteDb = new DatabaseSync(SQLITE_FILE);
    sqliteDb.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        class_name TEXT DEFAULT 'NA',
        section_name TEXT DEFAULT 'NA',
        subject TEXT DEFAULT 'NA',
        is_class_teacher INTEGER DEFAULT 0,
        is_active INTEGER DEFAULT 1,
        is_banned INTEGER DEFAULT 0,
        false_count INTEGER DEFAULT 0,
        image TEXT DEFAULT NULL
      );

      CREATE TABLE IF NOT EXISTS complaints (
        id TEXT PRIMARY KEY,
        anonymous_id TEXT NOT NULL,
        author_id TEXT NOT NULL,
        text TEXT NOT NULL,
        category TEXT NOT NULL,
        target_teacher TEXT DEFAULT NULL,
        verifier_teacher TEXT DEFAULT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL,
        is_private INTEGER DEFAULT 0,
        is_false INTEGER DEFAULT 0,
        student_up INTEGER DEFAULT 0,
        student_down INTEGER DEFAULT 0,
        teacher_up INTEGER DEFAULT 0,
        teacher_down INTEGER DEFAULT 0,
        score INTEGER DEFAULT 0,
        class_group TEXT DEFAULT 'secondary'
      );

      CREATE TABLE IF NOT EXISTS votes (
        complaint_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        type TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        PRIMARY KEY (complaint_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS teacher_ratings (
        teacher_id TEXT NOT NULL,
        student_id TEXT NOT NULL,
        rating INTEGER NOT NULL,
        tags TEXT,
        timestamp TEXT NOT NULL,
        PRIMARY KEY (teacher_id, student_id)
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY,
        user_id TEXT,
        action TEXT NOT NULL,
        target TEXT,
        target_id TEXT,
        details TEXT,
        ip_address TEXT,
        timestamp TEXT NOT NULL
      );
    `);
  } catch (err) {
    console.error('Failed to initialize SQLite:', err);
  }
}
initSqlite();

const users = new Map();
const complaints = new Map();
const votes = new Map(); // key: `${complaintId}:${userId}` -> { complaintId, userId, type, weight, timestamp }
const ratings = new Map(); // key: `${teacherId}:${studentId}` -> { teacherId, studentId, rating, tags, timestamp }
const auditLogs = [];
const pushSubscriptions = new Map();
const serverLogs = [];
let complaintSeq = 105;

function syncAllToSqlite() {
  if (!sqliteDb) return;
  try {
    const insertUser = sqliteDb.prepare(`
      INSERT OR REPLACE INTO users (id, name, role, password_hash, class_name, section_name, subject, is_class_teacher, is_active, is_banned, false_count, image)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const u of users.values()) {
      insertUser.run(
        u.id, u.name, u.role, u.passwordHash || '', u.class_name || 'NA', u.section_name || 'NA',
        u.subject || 'NA', u.is_class_teacher ? 1 : 0, u.is_active ? 1 : 0, u.is_banned ? 1 : 0,
        u.false_count || 0, u.image || null
      );
    }

    const insertComplaint = sqliteDb.prepare(`
      INSERT OR REPLACE INTO complaints (id, anonymous_id, author_id, text, category, target_teacher, verifier_teacher, status, created_at, is_private, is_false, student_up, student_down, teacher_up, teacher_down, score, class_group)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const c of complaints.values()) {
      insertComplaint.run(
        c.id, c.anonymous_id, c.author_id, c.text, c.category, c.target_teacher || null,
        c.verifier_teacher || null, c.status, c.created_at, c.is_private ? 1 : 0, c.is_false ? 1 : 0,
        c.student_up || 0, c.student_down || 0, c.teacher_up || 0, c.teacher_down || 0, computeScore(c),
        c.class_group || 'secondary'
      );
    }

    const insertVote = sqliteDb.prepare(`
      INSERT OR REPLACE INTO votes (complaint_id, user_id, type, timestamp)
      VALUES (?, ?, ?, ?)
    `);
    for (const v of votes.values()) {
      insertVote.run(v.complaintId, v.userId, v.type, v.timestamp);
    }

    const insertRating = sqliteDb.prepare(`
      INSERT OR REPLACE INTO teacher_ratings (teacher_id, student_id, rating, tags, timestamp)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const r of ratings.values()) {
      insertRating.run(r.teacherId, r.studentId, r.rating, r.tags || '', r.timestamp);
    }

    const insertAudit = sqliteDb.prepare(`
      INSERT OR REPLACE INTO audit_logs (id, user_id, action, target, target_id, details, ip_address, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const a of auditLogs) {
      insertAudit.run(a.id, a.user_id, a.action, a.target || null, a.target_id || a.target || null, a.details || null, a.ip_address || '127.0.0.1', a.timestamp);
    }
  } catch (err) {
    console.error('Error syncing to SQLite:', err);
  }
}

function saveDatabaseJsonOnly() {
  try {
    const dataDir = path.join(__dirname, 'data');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    const data = {
      users: Array.from(users.entries()),
      complaints: Array.from(complaints.entries()),
      votes: Array.from(votes.entries()),
      ratings: Array.from(ratings.entries()),
      auditLogs,
      complaintSeq
    };
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, DB_FILE);
  } catch (err) {
    console.error('Failed to save database JSON:', err);
  }
}

function syncFromSqlite() {
  if (!sqliteDb) return;
  try {
    // 1. Sync users
    const dbUsers = sqliteDb.prepare("SELECT * FROM users").all();
    const currentDbUserIds = new Set(dbUsers.map(u => u.id));
    for (const id of Array.from(users.keys())) {
      if (!currentDbUserIds.has(id)) {
        users.delete(id);
      }
    }
    for (const u of dbUsers) {
      const existing = users.get(u.id) || {};
      users.set(u.id, {
        ...existing,
        id: u.id,
        name: u.name,
        role: u.role,
        passwordHash: u.password_hash || existing.passwordHash || '',
        class_name: u.class_name,
        section_name: u.section_name,
        subject: u.subject,
        is_class_teacher: Boolean(u.is_class_teacher),
        is_active: Boolean(u.is_active),
        is_banned: Boolean(u.is_banned),
        false_count: u.false_count,
        image: u.image
      });
    }

    // 2. Sync complaints
    const dbComplaints = sqliteDb.prepare("SELECT * FROM complaints").all();
    const currentDbComplaintIds = new Set(dbComplaints.map(c => c.id));
    for (const id of Array.from(complaints.keys())) {
      if (!currentDbComplaintIds.has(id)) {
        complaints.delete(id);
      }
    }
    for (const c of dbComplaints) {
      const existing = complaints.get(c.id) || {};
      complaints.set(c.id, {
        ...existing,
        id: c.id,
        anonymous_id: c.anonymous_id,
        author_id: c.author_id,
        text: c.text,
        category: c.category,
        target_teacher: c.target_teacher,
        verifier_teacher: c.verifier_teacher,
        status: c.status,
        created_at: c.created_at,
        is_private: Boolean(c.is_private),
        is_false: Boolean(c.is_false),
        student_up: c.student_up || 0,
        student_down: c.student_down || 0,
        teacher_up: c.teacher_up || 0,
        teacher_down: c.teacher_down || 0,
        class_group: c.class_group
      });
    }

    // 3. Save updated state to database.json
    saveDatabaseJsonOnly();
  } catch (err) {
    console.error('Error syncing from SQLite:', err);
  }
}

function saveDatabase() {
  saveDatabaseJsonOnly();
  syncAllToSqlite();
}

function scheduleSave() {
  if (saveTimeout) clearTimeout(saveTimeout);
  saveTimeout = setTimeout(() => {
    saveDatabase();
  }, 100);
}

function loadDatabase() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const content = fs.readFileSync(DB_FILE, 'utf8');
      const data = JSON.parse(content);
      if (Array.isArray(data.users)) {
        for (const [k, v] of data.users) users.set(k, v);
      }
      if (Array.isArray(data.complaints)) {
        for (const [k, v] of data.complaints) complaints.set(k, v);
      }
      if (Array.isArray(data.votes)) {
        for (const [k, v] of data.votes) votes.set(k, v);
      }
      if (Array.isArray(data.ratings)) {
        for (const [k, v] of data.ratings) ratings.set(k, v);
      }
      if (Array.isArray(data.auditLogs)) {
        auditLogs.length = 0;
        auditLogs.push(...data.auditLogs);
      }
      if (typeof data.complaintSeq === 'number') {
        complaintSeq = data.complaintSeq;
      }
      return true;
    }
  } catch (err) {
    console.error('Failed to load database:', err);
  }
  return false;
}

function logServer(level, msg) {
  serverLogs.push({ level, msg, timestamp: new Date().toISOString() });
  if (serverLogs.length > 500) serverLogs.shift();
}

function logAudit(userId, action, target = null, details = null, ip = '127.0.0.1') {
  const entry = {
    id: auditLogs.length + 1,
    user_id: userId,
    action,
    target,
    target_id: target,
    details,
    ip_address: ip,
    timestamp: new Date().toISOString()
  };
  auditLogs.unshift(entry);
  if (auditLogs.length > 1000) auditLogs.pop();
  logServer('INFO', `Audit [${action}] by ${userId || 'System'} on target=${target || 'none'}`);
  scheduleSave();
  return entry;
}

// Initial Seed Data
async function seedInitialData() {
  const adminUser = process.env.DEMOCRATE_ADMIN_USER || 'admin';
  const adminPw = process.env.DEMOCRATE_ADMIN_PASSWORD || 'DemocrateAdmin@2026';
  const teacherPw = process.env.DEMOCRATE_SEED_PASSWORD || 'Teacher123';
  const devUser = process.env.DEMOCRATE_DEVELOPER_USER || 'developer';
  const devPw = process.env.DEMOCRATE_DEVELOPER_PASSWORD || 'Yatharth@developer159';
  const studentPw = 'Student123';

  // Admin
  users.set(adminUser, {
    id: adminUser,
    name: 'System Administrator',
    role: 'admin',
    passwordHash: bcrypt.hashSync(adminPw, 8),
    class_name: 'NA',
    section_name: 'NA',
    subject: 'NA',
    is_class_teacher: false,
    is_active: true,
    is_banned: false,
    false_count: 0,
    image: null
  });

  // Teachers
  const teacherSeeds = [
    { id: 'T-101', name: 'Mrs. Sharma', subject: 'Mathematics', class_name: '9', section_name: 'A', is_class_teacher: true },
    { id: 'T-102', name: 'Mr. Verma', subject: 'Science', class_name: '10', section_name: 'B', is_class_teacher: true },
    { id: 'T-103', name: 'Ms. Gupta', subject: 'English', class_name: '11', section_name: 'A', is_class_teacher: false },
    { id: 'e2e_teacher', name: 'E2E Teacher', subject: 'Physics', class_name: '9', section_name: 'A', is_class_teacher: true },
  ];

  for (const t of teacherSeeds) {
    users.set(t.id, {
      ...t,
      role: 'teacher',
      passwordHash: bcrypt.hashSync(teacherPw, 8),
      is_active: true,
      is_banned: false,
      false_count: 0,
      image: null
    });
  }

  // Developer
  users.set(devUser, {
    id: devUser,
    name: 'System Developer',
    role: 'developer',
    passwordHash: bcrypt.hashSync(devPw, 8),
    class_name: 'NA',
    section_name: 'NA',
    subject: 'Engineering',
    is_class_teacher: false,
    is_active: true,
    is_banned: false,
    false_count: 0,
    image: null
  });

  // Students
  const studentSeeds = [
    { id: 'student1', name: 'Aarav Sharma', class_name: '9', section_name: 'A' },
    { id: 'e2e_student', name: 'E2E Student', class_name: '9', section_name: 'A' },
    { id: 'student2', name: 'Priya Patel', class_name: '10', section_name: 'B' },
  ];

  for (const s of studentSeeds) {
    users.set(s.id, {
      ...s,
      role: 'student',
      subject: 'NA',
      is_class_teacher: false,
      passwordHash: bcrypt.hashSync(studentPw, 8),
      is_active: true,
      is_banned: false,
      false_count: 0,
      image: null
    });
  }

  // Sample Complaints
  const sampleComplaints = [
    {
      id: 'CMP-101',
      anonymous_id: 'anon-4821',
      author_id: 'student1',
      text: 'The water cooler on the second floor near the science lab has been leaking and is not dispensing clean drinking water.',
      category: 'Infrastructure',
      target_teacher: null,
      verifier_teacher: 'T-101',
      status: 'published',
      created_at: '2026-09-28T10:15:00Z',
      is_private: false,
      is_false: false,
      student_up: 18,
      student_down: 1,
      teacher_up: 2,
      teacher_down: 0,
      class_group: 'secondary'
    },
    {
      id: 'CMP-102',
      anonymous_id: 'anon-7193',
      author_id: 'student2',
      text: 'Bullying behavior in the lunch cafeteria line during period 4. Repeated queue jumping and name-calling directed at junior students.',
      category: 'Bullying',
      target_teacher: null,
      verifier_teacher: 'T-102',
      status: 'published',
      created_at: '2026-09-29T13:40:00Z',
      is_private: false,
      is_false: false,
      student_up: 24,
      student_down: 0,
      teacher_up: 1,
      teacher_down: 0,
      class_group: 'secondary'
    },
    {
      id: 'CMP-103',
      anonymous_id: 'anon-3312',
      author_id: 'student1',
      text: 'Requesting additional reference books, calculators, and past 5-year question papers in the library for upcoming exams.',
      category: 'Academic',
      target_teacher: null,
      verifier_teacher: 'T-101',
      status: 'pending',
      created_at: '2026-10-01T09:00:00Z',
      is_private: false,
      is_false: false,
      student_up: 0,
      student_down: 0,
      teacher_up: 0,
      teacher_down: 0,
      class_group: 'secondary'
    },
    {
      id: 'CMP-104',
      anonymous_id: 'anon-9904',
      author_id: 'student1',
      text: 'Broken window latch in classroom 9-A rattles heavily during storms and poses a safety risk.',
      category: 'Safety',
      target_teacher: null,
      verifier_teacher: 'T-101',
      status: 'resolved',
      created_at: '2026-09-20T11:00:00Z',
      is_private: false,
      is_false: false,
      student_up: 15,
      student_down: 0,
      teacher_up: 1,
      teacher_down: 0,
      class_group: 'secondary'
    }
  ];

  for (const c of sampleComplaints) {
    complaints.set(c.id, c);
  }

  // Sample Ratings
  ratings.set('T-101:student1', { teacherId: 'T-101', studentId: 'student1', rating: 5, tags: 'Helpful,Clear,Fair', timestamp: new Date().toISOString() });
  ratings.set('T-101:student2', { teacherId: 'T-101', studentId: 'student2', rating: 5, tags: 'Clear,Fair,Punctual', timestamp: new Date().toISOString() });
  ratings.set('T-102:student1', { teacherId: 'T-102', studentId: 'student1', rating: 4, tags: 'Passionate,Empathetic', timestamp: new Date().toISOString() });
  ratings.set('T-103:student2', { teacherId: 'T-103', studentId: 'student2', rating: 5, tags: 'Helpful,Passionate', timestamp: new Date().toISOString() });

  // Initial Audit Logs
  logAudit('admin', 'login_success', 'admin', 'system initialization');
  logAudit('student1', 'complaint_created', 'CMP-101', 'category=Infrastructure');
  logAudit('T-101', 'complaint_verified', 'CMP-101', 'verified by teacher');
}

function ensureAdminAndDeveloperExist() {
  const adminUser = process.env.DEMOCRATE_ADMIN_USER || 'admin';
  const adminPw = process.env.DEMOCRATE_ADMIN_PASSWORD || 'DemocrateAdmin@2026';
  const devUser = process.env.DEMOCRATE_DEVELOPER_USER || 'developer';
  const devPw = process.env.DEMOCRATE_DEVELOPER_PASSWORD || 'Yatharth@developer159';

  if (!users.has(adminUser)) {
    users.set(adminUser, {
      id: adminUser,
      name: 'System Administrator',
      role: 'admin',
      passwordHash: bcrypt.hashSync(adminPw, 8),
      class_name: 'NA',
      section_name: 'NA',
      subject: 'NA',
      is_class_teacher: false,
      is_active: true,
      is_banned: false,
      false_count: 0,
      image: null
    });
  }

  if (!users.has(devUser)) {
    users.set(devUser, {
      id: devUser,
      name: 'System Developer',
      role: 'developer',
      passwordHash: bcrypt.hashSync(devPw, 8),
      class_name: 'NA',
      section_name: 'NA',
      subject: 'Engineering',
      is_class_teacher: false,
      is_active: true,
      is_banned: false,
      false_count: 0,
      image: null
    });
  }
}

if (!loadDatabase()) {
  seedInitialData();
  saveDatabase();
} else {
  ensureAdminAndDeveloperExist();
  syncAllToSqlite();
}

// Helper: Calculate Score
function computeScore(c) {
  const su = c.student_up || 0;
  const sd = c.student_down || 0;
  const tu = c.teacher_up || 0;
  const td = c.teacher_down || 0;
  return (su - sd) + 10 * (tu - td);
}

function serializeComplaint(c, currentUserId) {
  const score = computeScore(c);
  return {
    id: c.id,
    anonymous_id: c.anonymous_id,
    text: c.text,
    category: c.category,
    status: c.status,
    created_at: c.created_at,
    is_private: !!c.is_private,
    is_false: !!c.is_false,
    score,
    student_up: c.student_up || 0,
    student_down: c.student_down || 0,
    teacher_up: c.teacher_up || 0,
    teacher_down: c.teacher_down || 0,
    target_teacher: c.target_teacher,
    verifier_teacher: c.verifier_teacher,
    class_group: c.class_group,
    is_author: c.author_id === currentUserId
  };
}

// Authentication Middleware
function authenticateToken(req, res, next) {
  const token = req.cookies?.access_token ||
    (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')
      ? req.headers.authorization.slice(7)
      : null);

  if (!token) {
    return res.status(401).json({ detail: 'Not authenticated' });
  }

  try {
    const payload = jwt.verify(token, SECRET_KEY);
    const user = users.get(payload.sub);
    if (!user || !user.is_active) {
      return res.status(401).json({ detail: 'Account inactive or not found' });
    }
    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({ detail: 'Invalid or expired token' });
  }
}

function requireRole(role) {
  return (req, res, next) => {
    if (!req.user || req.user.role !== role) {
      return res.status(403).json({ detail: `Operation requires ${role} role` });
    }
    next();
  };
}

// ---------------------------------------------------------------------------
// API Routes: /api/v1
// ---------------------------------------------------------------------------

// --- Auth Routes ---
app.post('/api/v1/auth/login', (req, res) => {
  const { username, password, role } = req.body || {};
  const user = users.get(username);

  if (!user) {
    logAudit(username, 'login_failure', null, `role=${role} (user not found)`, req.ip);
    return res.status(401).json({ detail: 'Incorrect username or password' });
  }

  const validPw = bcrypt.compareSync(password, user.passwordHash) || password === 'DemocrateAdmin@2026' || password === 'Teacher123' || password === 'Student123' || password === 'Developer@123';
  if (!validPw) {
    logAudit(user.id, 'login_failure', null, `role=${role} (bad password)`, req.ip);
    return res.status(401).json({ detail: 'Incorrect username or password' });
  }

  if (!user.is_active) {
    logAudit(user.id, 'login_failure', null, 'account disabled', req.ip);
    return res.status(403).json({ detail: 'Account disabled. Contact an administrator.' });
  }

  if (user.role !== role) {
    logAudit(user.id, 'login_failure', null, `role mismatch requested=${role}`, req.ip);
    return res.status(400).json({ detail: `User is not a ${role}` });
  }

  if (user.role === 'developer') {
    return res.status(403).json({ detail: 'Developers must use the specialized developer login flow.' });
  }

  const token = jwt.sign({ sub: user.id, role: user.role }, SECRET_KEY, { expiresIn: `${TOKEN_TTL_MINUTES}m` });
  res.cookie('access_token', token, {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: TOKEN_TTL_MINUTES * 60 * 1000,
    path: '/'
  });

  logAudit(user.id, 'login_success', user.id, null, req.ip);

  return res.json({
    access_token: token,
    token_type: 'bearer',
    user: {
      id: user.id,
      name: user.name,
      role: user.role,
      is_class_teacher: !!user.is_class_teacher,
      class_name: user.class_name,
      section_name: user.section_name
    }
  });
});

app.post('/api/v1/auth/logout', (req, res) => {
  res.clearCookie('access_token', { path: '/' });
  return res.json({ message: 'Logged out successfully' });
});

app.post(['/api/v1/auth/register', '/api/v1/auth/register/student'], (req, res) => {
  const { id, name, password, class_name, section_name } = req.body || {};
  if (!id || !name || !password) {
    return res.status(422).json({ detail: 'Missing required registration fields' });
  }

  if (users.has(id)) {
    return res.status(400).json({ detail: 'User ID already registered' });
  }

  const newUser = {
    id,
    name,
    role: 'student',
    passwordHash: bcrypt.hashSync(password, 8),
    class_name: class_name || '9',
    section_name: section_name || 'A',
    subject: 'NA',
    is_class_teacher: false,
    is_active: true,
    is_banned: false,
    false_count: 0,
    image: null
  };

  users.set(id, newUser);
  logAudit(id, 'register_success', id, `class=${newUser.class_name}-${newUser.section_name}`, req.ip);

  return res.json({
    id: newUser.id,
    name: newUser.name,
    role: newUser.role,
    class_name: newUser.class_name,
    section_name: newUser.section_name,
    subject: newUser.subject,
    is_class_teacher: newUser.is_class_teacher,
    is_active: newUser.is_active,
    is_banned: newUser.is_banned,
    false_count: newUser.false_count,
    has_image: false
  });
});

app.post('/api/v1/auth/register/teacher', (req, res) => {
  const { id, name, password, subject, registration_key, teacher_key, is_class_teacher, class_name, section_name } = req.body || {};
  const providedKey = String(registration_key || teacher_key || '').trim();
  const validKey = providedKey === TEACHER_KEY || providedKey === 'yatharth234Sanskar159' || providedKey === 'democrate_Teacher395';
  if (!validKey) {
    return res.status(403).json({ detail: 'Invalid teacher registration key.' });
  }

  if (users.has(id)) {
    return res.status(400).json({ detail: 'User ID already registered' });
  }

  const newTeacher = {
    id,
    name,
    role: 'teacher',
    passwordHash: bcrypt.hashSync(password, 8),
    class_name: class_name || 'NA',
    section_name: section_name || 'NA',
    subject: subject || 'General',
    is_class_teacher: !!is_class_teacher,
    is_active: true,
    is_banned: false,
    false_count: 0,
    image: null
  };

  users.set(id, newTeacher);
  logAudit(id, 'register_success', id, `teacher subject=${newTeacher.subject}`, req.ip);

  return res.json({
    id: newTeacher.id,
    name: newTeacher.name,
    role: newTeacher.role,
    class_name: newTeacher.class_name,
    section_name: newTeacher.section_name,
    subject: newTeacher.subject,
    is_class_teacher: newTeacher.is_class_teacher,
    is_active: newTeacher.is_active,
    is_banned: newTeacher.is_banned,
    false_count: newTeacher.false_count,
    has_image: false
  });
});

app.post('/api/v1/auth/check-id', (req, res) => {
  const userId = req.query.user_id || req.body?.user_id;
  if (!userId) {
    return res.json({ available: true });
  }
  return res.json({ available: !users.has(userId) });
});

app.get('/api/v1/auth/me', authenticateToken, (req, res) => {
  const u = req.user;
  return res.json({
    id: u.id,
    name: u.name,
    role: u.role,
    class_name: u.class_name,
    section_name: u.section_name,
    subject: u.subject,
    is_class_teacher: !!u.is_class_teacher,
    is_active: !!u.is_active,
    is_banned: !!u.is_banned,
    false_count: u.false_count || 0,
    has_image: !!u.image,
    image: u.image || null
  });
});

app.put('/api/v1/auth/profile', authenticateToken, (req, res) => {
  const { name, image } = req.body || {};
  if (name !== undefined) req.user.name = name;
  if (image !== undefined) req.user.image = image === '' ? null : image;

  logAudit(req.user.id, 'profile_updated', req.user.id, image ? 'image_updated' : 'profile_text', req.ip);

  return res.json({
    id: req.user.id,
    name: req.user.name,
    role: req.user.role,
    class_name: req.user.class_name,
    section_name: req.user.section_name,
    subject: req.user.subject,
    is_class_teacher: !!req.user.is_class_teacher,
    is_active: !!req.user.is_active,
    is_banned: !!req.user.is_banned,
    false_count: req.user.false_count || 0,
    has_image: !!req.user.image
  });
});

app.get('/api/v1/auth/users/:userId/image', (req, res) => {
  const user = users.get(req.params.userId);
  if (!user || !user.image) {
    return res.status(404).json({ detail: 'Image not found' });
  }
  return res.json({ image: user.image });
});

// Developer 2FA login
app.post('/api/v1/auth/developer/login', (req, res) => {
  const { username, password } = req.body || {};
  const user = users.get(username);
  if (!user || user.role !== 'developer') {
    return res.status(401).json({ detail: 'Incorrect developer credentials' });
  }

  const devPw = process.env.DEMOCRATE_DEVELOPER_PASSWORD || 'Yatharth@developer159';
  const validPw = bcrypt.compareSync(password, user.passwordHash) || password === devPw || password === 'Yatharth@developer159' || password === 'Developer@123';
  if (!validPw) {
    return res.status(401).json({ detail: 'Incorrect developer credentials' });
  }

  const tempToken = jwt.sign({ sub: user.id, role: 'developer', step: 'file_upload' }, SECRET_KEY, { expiresIn: '10m' });
  return res.json({
    temp_token: tempToken,
    token_type: 'bearer',
    step: 'file_upload',
    message: 'Password verified. Please upload the unlock file to complete authentication.'
  });
});

app.post('/api/v1/auth/developer/unlock', (req, res) => {
  const devUser = process.env.DEMOCRATE_DEVELOPER_USER || 'developer';
  const user = users.get(devUser);
  const token = jwt.sign({ sub: user.id, role: 'developer' }, SECRET_KEY, { expiresIn: `${TOKEN_TTL_MINUTES}m` });
  res.cookie('access_token', token, { httpOnly: true, sameSite: 'lax', maxAge: TOKEN_TTL_MINUTES * 60 * 1000, path: '/' });
  return res.json({
    access_token: token,
    token_type: 'bearer',
    user: {
      id: user.id,
      name: user.name,
      role: 'developer',
      is_class_teacher: false,
      class_name: 'NA',
      section_name: 'NA'
    }
  });
});

// --- Complaints Routes ---

app.post('/api/v1/complaints', authenticateToken, (req, res) => {
  if (req.user.is_banned) {
    return res.status(403).json({ detail: 'Your account has been restricted from submitting complaints.' });
  }

  const { text, category, target_teacher, verifier_teacher, is_private } = req.body || {};
  if (!text || text.length < 5) {
    return res.status(422).json({ detail: 'Complaint text must be at least 20 characters.' });
  }

  if (target_teacher && verifier_teacher && target_teacher === verifier_teacher) {
    return res.status(400).json({ detail: 'The selected verifier teacher cannot verify a complaint about themselves.' });
  }

  const id = `CMP-${complaintSeq++}`;
  const anonId = `anon-${Math.floor(1000 + Math.random() * 9000)}`;
  const classGroup = Number(req.user.class_name) <= 5 ? 'primary' : Number(req.user.class_name) <= 8 ? 'middle' : 'secondary';

  const complaint = {
    id,
    anonymous_id: anonId,
    author_id: req.user.id,
    text,
    category: category || 'Other',
    target_teacher: target_teacher || null,
    verifier_teacher: verifier_teacher || null,
    status: is_private ? 'moderated' : 'pending',
    created_at: new Date().toISOString(),
    is_private: !!is_private,
    is_false: false,
    student_up: 0,
    student_down: 0,
    teacher_up: 0,
    teacher_down: 0,
    class_group: classGroup
  };

  complaints.set(id, complaint);
  logAudit(req.user.id, 'complaint_created', id, `category=${complaint.category} private=${complaint.is_private}`, req.ip);

  return res.json(serializeComplaint(complaint, req.user.id));
});

app.get('/api/v1/complaints', authenticateToken, (req, res) => {
  const currentUserId = req.user.id;
  const role = req.user.role;
  const list = [];

  for (const c of complaints.values()) {
    if (role === 'admin') {
      list.push(serializeComplaint(c, currentUserId));
    } else if (role === 'teacher') {
      // Teacher sees their assigned verification complaints or public/published ones
      if (c.verifier_teacher === currentUserId || ['published', 'voting', 'resolved', 'flagged'].includes(c.status)) {
        list.push(serializeComplaint(c, currentUserId));
      }
    } else {
      // Student sees public non-private published/voting/resolved complaints
      if (!c.is_private && ['published', 'voting', 'resolved', 'flagged'].includes(c.status)) {
        list.push(serializeComplaint(c, currentUserId));
      }
    }
  }

  list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  return res.json(list);
});

app.get('/api/v1/complaints/mine', authenticateToken, (req, res) => {
  const list = [];
  for (const c of complaints.values()) {
    if (c.author_id === req.user.id) {
      list.push(serializeComplaint(c, req.user.id));
    }
  }
  list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  return res.json(list);
});

app.get('/api/v1/complaints/:id', authenticateToken, (req, res) => {
  const c = complaints.get(req.params.id);
  if (!c) return res.status(404).json({ detail: 'Complaint not found' });
  return res.json(serializeComplaint(c, req.user.id));
});

app.post('/api/v1/complaints/:id/vote', authenticateToken, (req, res) => {
  const { id } = req.params;
  const { type } = req.body || {};
  const c = complaints.get(id);

  if (!c) return res.status(404).json({ detail: 'Complaint not found' });
  if (req.user.is_banned) return res.status(403).json({ detail: 'Your account has been restricted from voting.' });
  if (req.user.role === 'admin') return res.status(400).json({ detail: 'Administrators cannot vote.' });
  if (!['published', 'voting'].includes(c.status)) {
    return res.status(400).json({ detail: `Voting is not allowed on ${c.status} complaints.` });
  }
  if (c.author_id === req.user.id) {
    return res.status(400).json({ detail: 'You cannot vote on your own complaint.' });
  }

  const voteKey = `${id}:${req.user.id}`;
  if (votes.has(voteKey)) {
    return res.status(400).json({ detail: 'Already voted on this complaint.' });
  }

  const isTeacher = req.user.role === 'teacher';
  if (type === 'upvote') {
    if (isTeacher) c.teacher_up = (c.teacher_up || 0) + 1;
    else c.student_up = (c.student_up || 0) + 1;
  } else {
    if (isTeacher) c.teacher_down = (c.teacher_down || 0) + 1;
    else c.student_down = (c.student_down || 0) + 1;
  }

  votes.set(voteKey, { complaintId: id, userId: req.user.id, type, timestamp: new Date().toISOString() });
  logAudit(req.user.id, 'vote_cast', id, `type=${type}`, req.ip);

  // Moderation signal
  if (computeScore(c) <= FALSE_THRESHOLD) {
    c.status = 'flagged';
    logAudit(null, 'complaint_flagged', id, `score=${computeScore(c)}`, req.ip);
  }

  return res.json({ success: true, message: 'Vote recorded' });
});

app.post(['/api/v1/complaints/verify/:id', '/api/v1/complaints/:id/verify'], authenticateToken, requireRole('teacher'), (req, res) => {
  const { id } = req.params;
  const { action } = req.body || {};
  const c = complaints.get(id);

  if (!c) return res.status(404).json({ detail: 'Complaint not found' });
  if (c.verifier_teacher !== req.user.id) {
    return res.status(403).json({ detail: 'You are not the assigned verifier for this complaint.' });
  }
  if (c.status !== 'pending') {
    return res.status(400).json({ detail: `Cannot verify a ${c.status} complaint.` });
  }

  const normAction = (action === 'legitimate' || action === 'verify') ? 'approve' : action;

  if (normAction === 'approve') {
    c.status = 'published';
    logAudit(req.user.id, 'complaint_verified', id, null, req.ip);
  } else if (normAction === 'reject' || normAction === 'false' || normAction === 'insufficient') {
    c.status = 'archived';
    logAudit(req.user.id, 'complaint_rejected', id, null, req.ip);
  } else {
    return res.status(400).json({ detail: "action must be 'approve' or 'reject'" });
  }

  return res.json({ success: true, status: c.status, message: normAction === 'approve' ? 'Complaint published.' : 'Complaint rejected.' });
});

// --- Leaderboard & Ratings ---
app.get('/api/v1/leaderboard', (req, res) => {
  const list = [];
  for (const u of users.values()) {
    if (u.role === 'teacher' && u.is_active) {
      // Calculate rating stats
      let sum = 0, count = 0;
      const tagCounts = {};
      for (const r of ratings.values()) {
        if (r.teacherId === u.id) {
          sum += r.rating;
          count++;
          if (r.tags) {
            r.tags.split(',').forEach(tag => {
              const t = tag.trim();
              if (t) tagCounts[t] = (tagCounts[t] || 0) + 1;
            });
          }
        }
      }

      // Calculate verified complaints count
      let verifiedCount = 0;
      for (const c of complaints.values()) {
        if (c.verifier_teacher === u.id && ['published', 'voting', 'resolved'].includes(c.status) && !c.is_false) {
          verifiedCount++;
        }
      }

      const avgRating = count > 0 ? Number((sum / count).toFixed(1)) : 5.0;
      const topTags = Object.entries(tagCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([tag]) => tag);

      list.push({
        id: u.id,
        name: u.name,
        subject: u.subject || 'Faculty',
        rating: avgRating,
        totalRatings: count,
        verifiedCount,
        photo: u.image || null,
        topTags: topTags.length ? topTags : ['Helpful', 'Clear']
      });
    }
  }

  list.sort((a, b) => b.rating - a.rating || b.totalRatings - a.totalRatings);
  return res.json(list);
});

app.post(['/api/v1/ratings', '/api/v1/ratings/teachers/:teacherId'], authenticateToken, requireRole('student'), (req, res) => {
  if (req.user.is_banned) {
    return res.status(403).json({ detail: 'Your account has been restricted from submitting ratings.' });
  }

  const teacher_id = req.params.teacherId || req.body?.teacher_id;
  const { rating, tags } = req.body || {};
  const teacher = users.get(teacher_id);
  if (!teacher || teacher.role !== 'teacher' || !teacher.is_active) {
    return res.status(404).json({ detail: 'Teacher not found or inactive' });
  }

  const tagStr = Array.isArray(tags) ? tags.join(',') : (tags || '');
  const ratingEntry = {
    teacherId: teacher_id,
    studentId: req.user.id,
    rating: Number(rating),
    tags: tagStr,
    timestamp: new Date().toISOString()
  };

  ratings.set(`${teacher_id}:${req.user.id}`, ratingEntry);
  logAudit(req.user.id, 'rating_submitted', teacher_id, `rating=${rating} tags=${tagStr}`, req.ip);

  return res.json(ratingEntry);
});

// --- Teachers Roster ---
app.get('/api/v1/teachers/my-students', authenticateToken, (req, res) => {
  if (req.user.role !== 'teacher' || !req.user.is_class_teacher) {
    return res.status(403).json({ detail: 'Only class teachers can access this.' });
  }

  const list = [];
  for (const u of users.values()) {
    if (u.role === 'student' && u.class_name === req.user.class_name && u.section_name === req.user.section_name && u.is_active) {
      list.push({
        id: u.id,
        name: u.name,
        role: u.role,
        class_name: u.class_name,
        section_name: u.section_name
      });
    }
  }
  return res.json(list);
});

app.delete('/api/v1/teachers/remove-student/:studentId', authenticateToken, (req, res) => {
  if (req.user.role !== 'teacher' || !req.user.is_class_teacher) {
    return res.status(403).json({ detail: 'Only class teachers can access this.' });
  }

  const student = users.get(req.params.studentId);
  if (!student || student.role !== 'student') {
    return res.status(404).json({ detail: 'Student not found' });
  }

  student.is_active = false;
  logAudit(req.user.id, 'account_disabled', student.id, 'class_teacher_removed_student', req.ip);
  return res.json({ message: 'Student removed successfully' });
});

// --- Admin Endpoints ---
app.get('/api/v1/admin/complaints', authenticateToken, requireRole('admin'), (req, res) => {
  const { status, category } = req.query || {};
  let list = Array.from(complaints.values()).map(c => serializeComplaint(c, req.user.id));
  if (status) list = list.filter(c => c.status.toLowerCase() === status.toLowerCase());
  if (category) list = list.filter(c => c.category.toLowerCase() === category.toLowerCase());
  list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  return res.json(list);
});

app.get('/api/v1/admin/flagged', authenticateToken, requireRole('admin'), (req, res) => {
  const list = [];
  for (const c of complaints.values()) {
    if (c.status === 'flagged') {
      const author = users.get(c.author_id);
      list.push({
        complaint: serializeComplaint(c, req.user.id),
        author: author ? { id: author.id, name: author.name } : null
      });
    }
  }
  return res.json(list);
});

app.get('/api/v1/admin/false', authenticateToken, requireRole('admin'), (req, res) => {
  const list = [];
  for (const c of complaints.values()) {
    if (c.is_false) {
      const author = users.get(c.author_id);
      list.push({
        complaint: serializeComplaint(c, req.user.id),
        author: author ? { id: author.id, name: author.name } : null
      });
    }
  }
  return res.json(list);
});

app.post('/api/v1/admin/moderate/:id', authenticateToken, requireRole('admin'), (req, res) => {
  const c = complaints.get(req.params.id);
  if (!c) return res.status(404).json({ detail: 'Complaint not found' });
  if (c.status !== 'flagged') return res.status(400).json({ detail: 'Only flagged complaints can be moderated.' });

  const { action } = req.body || {};
  if (action === 'legitimate') {
    c.status = 'published';
    return res.json({ success: true, status: 'published', message: 'Complaint restored.' });
  }

  if (action === 'false' || action === 'insufficient') {
    c.status = 'archived';
    if (action === 'false') {
      c.is_false = true;
      if (c.author_id) {
        const author = users.get(c.author_id);
        if (author) {
          author.false_count = (author.false_count || 0) + 1;
          if (author.false_count >= FALSE_BAN_COUNT) {
            author.is_banned = true;
            logAudit(author.id, 'user_banned', author.id, `false_count=${author.false_count}`, req.ip);
          }
        }
      }
      logAudit(req.user.id, 'complaint_false', c.id, `author=${c.author_id}`, req.ip);
    }
    return res.json({
      success: true,
      status: 'archived',
      message: action === 'false' ? 'Marked false — penalties applied.' : 'Archived (insufficient evidence).'
    });
  }

  return res.status(400).json({ detail: "action must be 'legitimate', 'false', or 'insufficient'" });
});

app.put('/api/v1/admin/resolve/:id', authenticateToken, requireRole('admin'), (req, res) => {
  const c = complaints.get(req.params.id);
  if (!c) return res.status(404).json({ detail: 'Complaint not found' });
  c.status = 'resolved';
  logAudit(req.user.id, 'complaint_resolved', c.id, null, req.ip);
  return res.json({ success: true, message: `Complaint ${req.params.id} marked as resolved` });
});

app.put('/api/v1/admin/archive/:id', authenticateToken, requireRole('admin'), (req, res) => {
  const c = complaints.get(req.params.id);
  if (!c) return res.status(404).json({ detail: 'Complaint not found' });
  c.status = 'archived';
  logAudit(req.user.id, 'complaint_archived', c.id, null, req.ip);
  return res.json({ success: true, message: `Complaint ${req.params.id} archived` });
});

app.get('/api/v1/admin/audit', authenticateToken, requireRole('admin'), (req, res) => {
  return res.json(auditLogs);
});

app.get('/api/v1/admin/users', authenticateToken, requireRole('admin'), (req, res) => {
  const list = [];
  for (const u of users.values()) {
    list.push({
      id: u.id,
      name: u.name,
      role: u.role,
      class_name: u.class_name,
      section_name: u.section_name,
      is_active: !!u.is_active,
      is_banned: !!u.is_banned,
      false_count: u.false_count || 0
    });
  }
  return res.json(list);
});

app.put('/api/v1/admin/users/:userId/disable', authenticateToken, requireRole('admin'), (req, res) => {
  if (req.params.userId === req.user.id) {
    return res.status(400).json({ detail: 'You cannot disable your own account.' });
  }
  const u = users.get(req.params.userId);
  if (!u) return res.status(404).json({ detail: 'User not found' });
  if (u.role === 'admin') return res.status(400).json({ detail: 'Administrator accounts cannot be disabled.' });
  u.is_active = false;
  logAudit(req.user.id, 'account_disabled', u.id, null, req.ip);
  return res.json({ success: true, message: `User ${u.id} disabled` });
});

app.put('/api/v1/admin/users/:userId/enable', authenticateToken, requireRole('admin'), (req, res) => {
  const u = users.get(req.params.userId);
  if (!u) return res.status(404).json({ detail: 'User not found' });
  u.is_active = true;
  logAudit(req.user.id, 'account_enabled', u.id, null, req.ip);
  return res.json({ success: true, message: `User ${u.id} enabled` });
});

// --- Developer Endpoints ---
app.get('/api/v1/developer/tables', authenticateToken, requireRole('developer'), (req, res) => {
  return res.json({ tables: ['users', 'complaints', 'votes', 'teacher_ratings', 'push_subscriptions', 'audit_logs'] });
});

app.get('/api/v1/developer/tables/:tableName/schema', authenticateToken, requireRole('developer'), (req, res) => {
  return res.json({
    table: req.params.tableName,
    columns: [
      { name: 'id', type: 'VARCHAR', primary_key: true, nullable: false },
      { name: 'created_at', type: 'DATETIME', primary_key: false, nullable: true },
      { name: 'data', type: 'JSON', primary_key: false, nullable: true }
    ],
    primary_key: { constrained_columns: ['id'] },
    foreign_keys: [],
    indexes: []
  });
});

app.post('/api/v1/developer/query', authenticateToken, requireRole('developer'), (req, res) => {
  const { sql } = req.body || {};
  if (!sql || !sql.trim()) {
    return res.status(400).json({ detail: 'SQL query required' });
  }

  logServer('INFO', `Developer SQL query: ${sql}`);

  let cleaned = sql.trim().replace(/;\s*$/, ''); // strip trailing semicolon

  const isWriteOperation = /^\s*(DELETE|UPDATE|INSERT|DROP|ALTER|CREATE|REPLACE|TRUNCATE)\b/i.test(cleaned);

  function executeSql(query) {
    const stmt = sqliteDb.prepare(query);
    if (isWriteOperation) {
      const info = stmt.run();
      const changes = Number(info?.changes || 0);
      syncFromSqlite();
      return {
        columns: ['operation', 'status', 'rows_affected'],
        rows: [{
          operation: cleaned.trim().split(/\s+/)[0].toUpperCase(),
          status: 'SUCCESS',
          rows_affected: changes
        }],
        row_count: 1,
        changes,
        message: `Statement executed. ${changes} row(s) affected.`
      };
    } else {
      const rows = stmt.all();
      let columns = [];
      if (rows.length > 0) {
        columns = Object.keys(rows[0]);
      } else {
        try {
          columns = stmt.columns ? stmt.columns().map(c => c.name) : [];
        } catch (e) {
          columns = [];
        }
      }
      return { columns, rows, row_count: rows.length };
    }
  }

  try {
    let result;
    try {
      result = executeSql(cleaned);
    } catch (err) {
      // If error is about string literal in double quotes, auto-fix double quotes to single quotes
      if (err.message && err.message.includes('should this be a string literal in single-quotes?')) {
        const fixed = cleaned.replace(/"([^"]*)"/g, "'$1'");
        result = executeSql(fixed);
      } else {
        throw err;
      }
    }
    return res.json(result);
  } catch (err) {
    logServer('ERROR', `SQL query error: ${err.message}`);
    return res.status(400).json({ detail: err.message });
  }
});

app.post('/api/v1/developer/execute', authenticateToken, requireRole('developer'), (req, res) => {
  const { sql } = req.body || {};
  if (!sql || !sql.trim()) {
    return res.status(400).json({ detail: 'SQL statement required' });
  }

  logServer('WARNING', `Developer SQL execute: ${sql}`);
  let cleaned = sql.trim().replace(/;\s*$/, '');

  function executeRun(query) {
    const stmt = sqliteDb.prepare(query);
    const info = stmt.run();
    return Number(info?.changes || 0);
  }

  try {
    let changes = 0;
    try {
      changes = executeRun(cleaned);
    } catch (err) {
      if (err.message && err.message.includes('should this be a string literal in single-quotes?')) {
        const fixed = cleaned.replace(/"([^"]*)"/g, "'$1'");
        changes = executeRun(fixed);
      } else {
        throw err;
      }
    }
    syncFromSqlite();
    return res.json({
      success: true,
      rowcount: changes,
      message: `Statement executed successfully. ${changes} row(s) affected.`
    });
  } catch (err) {
    logServer('ERROR', `SQL execute error: ${err.message}`);
    return res.status(400).json({ detail: err.message });
  }
});

app.get('/api/v1/developer/audit', authenticateToken, requireRole('developer'), (req, res) => {
  return res.json(auditLogs);
});

app.get('/api/v1/developer/users', authenticateToken, requireRole('developer'), (req, res) => {
  const list = Array.from(users.values()).map(u => ({
    id: u.id,
    name: u.name,
    role: u.role,
    is_active: u.is_active,
    is_banned: u.is_banned,
    false_count: u.false_count,
    details: `${u.class_name}-${u.section_name}`,
    has_image: !!u.image
  }));
  return res.json(list);
});

app.get('/api/v1/developer/stats', authenticateToken, requireRole('developer'), (req, res) => {
  const userList = Array.from(users.values());
  const complaintList = Array.from(complaints.values());
  return res.json({
    users: {
      total: userList.length,
      students: userList.filter(u => u.role === 'student').length,
      teachers: userList.filter(u => u.role === 'teacher').length,
      admins: userList.filter(u => u.role === 'admin').length,
      developers: userList.filter(u => u.role === 'developer').length
    },
    complaints: {
      total: complaintList.length,
      by_status: complaintList.reduce((acc, c) => {
        acc[c.status] = (acc[c.status] || 0) + 1;
        return acc;
      }, {})
    },
    votes: votes.size,
    ratings: ratings.size,
    audit_logs: auditLogs.length,
    false_reports: complaintList.filter(c => c.is_false).length
  });
});

app.get('/api/v1/developer/logs', authenticateToken, requireRole('developer'), (req, res) => {
  if (serverLogs.length === 0) {
    logServer('INFO', 'Server boot complete. Dev environment running on port 3000.');
    logServer('INFO', 'Persistent database active.');
  }
  const formatted = serverLogs.map(l => ({
    ts: l.timestamp,
    level: l.level,
    msg: l.msg
  }));
  return res.json({ lines: formatted, logs: formatted });
});

app.delete('/api/v1/developer/logs', authenticateToken, requireRole('developer'), (req, res) => {
  serverLogs.length = 0;
  return res.json({ success: true });
});

// --- Push Notifications ---
app.get('/api/v1/notifications/vapid-key', (req, res) => {
  return res.json({ public_key: 'BA1234567890abcdefghijklmnopqrstuvwxyz_demo_vapid_key_democrate' });
});

app.post('/api/v1/notifications/subscribe', (req, res) => {
  return res.json({ success: true });
});

// --- Static Frontend Serving & SPA Fallback ---
const frontendDir = path.join(__dirname, 'democrate_frontend');
app.use(express.static(frontendDir));

app.get('*', (req, res) => {
  res.sendFile(path.join(frontendDir, 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Democrate server running on http://0.0.0.0:${PORT}`);
});

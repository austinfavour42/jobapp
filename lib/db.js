const DEFAULT_JOBSITES = [
  'https://remotive.com/remote-jobs',
  'https://www.arbeitnow.com/jobs',
  'https://boards.greenhouse.io/stripe',
  'https://boards.greenhouse.io/airbnb',
  'https://boards.greenhouse.io/cloudflare'
];

const DEFAULT_SECTORS = {
  hlp: true,
  btc: true,
  cps: true,
  fsi: true,
  mrc: true,
  tdi: true
};

const DEFAULT_SAMPLE_RESUME = `YOUR NAME
City, State | you@example.com | linkedin.com/in/yourprofile

PROFESSIONAL SUMMARY
Results-driven software and cloud professional with hands-on experience designing scalable applications, automating workflows, and delivering measurable business impact in remote teams.

TECHNICAL SKILLS
- Cloud Platforms: AWS, Microsoft Azure, Google Cloud (GCP)
- Containers & Orchestration: Kubernetes, Docker, Helm
- Infrastructure as Code: Terraform, Ansible
- Programming & Scripting: Python, TypeScript, JavaScript, Go, SQL
- CI/CD & Security: GitHub Actions, Jenkins, Monitoring

PROFESSIONAL EXPERIENCE
Senior Solutions Architect | CloudCorp Inc. | 2023 - Present
- Led the migration of legacy applications to AWS, reducing server overhead costs by 35%.
- Architected Kubernetes microservices clusters handling 15,000 requests per minute.
- Standardized infrastructure deployments across teams using reusable Terraform modules.

Cloud Infrastructure Engineer | TechLink Services | 2020 - 2023
- Designed and maintained CI/CD pipelines, increasing software delivery speed by 40%.
- Configured real-time system monitoring and alert triggers using Prometheus and Grafana.`;

let pool = null;
let mode = 'memory';

// In-memory fallback for local development without DATABASE_URL
const mem = {
  users: new Map(), // id -> user
  usersByEmail: new Map(), // emailLower -> id
  verifications: new Map(), // emailLower -> record
  sessions: new Map(), // tokenHash -> { userId, expiresAt }
  tailoredCache: new Map(), // userId -> array
  applications: new Map() // userId -> array
};

function createPgPool() {
  const { Pool } = require('pg');
  const connStr = process.env.DATABASE_URL;
  const isLocal = /localhost|127\.0\.0\.1/.test(connStr || '');
  const isRailwayInternal = /\.railway\.internal/.test(connStr || '');
  const sslConfig = isLocal || isRailwayInternal ? false : { rejectUnauthorized: false };
  return new Pool({
    connectionString: connStr,
    ssl: sslConfig,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  });
}

async function initDatabase() {
  if (!process.env.DATABASE_URL) {
    mode = 'memory';
    console.warn('[DB]: DATABASE_URL not set — running with in-memory fallback (data will not persist across restarts).');
    return { mode };
  }

  pool = createPgPool();
  await pool.query('SELECT 1');
  mode = 'postgres';

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      phone TEXT NOT NULL,
      full_name TEXT NOT NULL DEFAULT '',
      target_titles TEXT NOT NULL DEFAULT 'Senior Cloud Solutions Architect, Software Engineer',
      base_resume TEXT NOT NULL DEFAULT '',
      notification_email TEXT NOT NULL DEFAULT '',
      poll_speed INTEGER NOT NULL DEFAULT 30,
      jobsites JSONB NOT NULL DEFAULT '[]'::jsonb,
      auto_apply_sectors JSONB NOT NULL DEFAULT '{}'::jsonb,
      theme TEXT NOT NULL DEFAULT 'dark',
      metrics JSONB NOT NULL DEFAULT '{"scanned":0,"tailored":0,"applied":0}'::jsonb,
      last_clear_at BIGINT NOT NULL DEFAULT 0,
      verified BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS verification_codes (
      email TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL,
      payload JSONB NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at BIGINT NOT NULL,
      sent_at BIGINT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at BIGINT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS tailored_cache (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      job_id TEXT NOT NULL,
      company TEXT NOT NULL,
      title TEXT NOT NULL,
      tailored_text TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      UNIQUE(user_id, job_id)
    );

    CREATE TABLE IF NOT EXISTS applications (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      job_id TEXT NOT NULL,
      company TEXT NOT NULL,
      title TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT 'Remote',
      salary TEXT NOT NULL DEFAULT '',
      apply_url TEXT NOT NULL DEFAULT '',
      tailored_text TEXT NOT NULL DEFAULT '',
      applied_at BIGINT NOT NULL,
      UNIQUE(user_id, job_id)
    );
  `);

  console.log('[DB]: Connected to PostgreSQL and verified schema.');
  return { mode };
}

function getDbMode() {
  return mode;
}

function formatUserRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    phone: row.phone,
    fullName: row.full_name,
    targetTitles: row.target_titles,
    baseResume: row.base_resume,
    notificationEmail: row.notification_email || row.email,
    pollSpeed: Number(row.poll_speed) || 30,
    jobsites: Array.isArray(row.jobsites) ? row.jobsites : DEFAULT_JOBSITES,
    autoApplySectors: row.auto_apply_sectors && typeof row.auto_apply_sectors === 'object' ? row.auto_apply_sectors : DEFAULT_SECTORS,
    theme: row.theme === 'light' ? 'light' : 'dark',
    metrics: row.metrics && typeof row.metrics === 'object' ? row.metrics : { scanned: 0, tailored: 0, applied: 0 },
    lastClearAt: Number(row.last_clear_at) || Date.now(),
    verified: Boolean(row.verified)
  };
}

async function findUserByEmail(email) {
  const emailLower = email.trim().toLowerCase();
  if (mode === 'postgres') {
    const res = await pool.query('SELECT * FROM users WHERE LOWER(email) = $1 LIMIT 1', [emailLower]);
    if (!res.rows[0]) return null;
    return { ...formatUserRow(res.rows[0]), passwordHash: res.rows[0].password_hash };
  }
  const id = mem.usersByEmail.get(emailLower);
  if (!id) return null;
  const u = mem.users.get(id);
  return u ? { ...u } : null;
}

async function findUserById(userId) {
  if (mode === 'postgres') {
    const res = await pool.query('SELECT * FROM users WHERE id = $1 LIMIT 1', [userId]);
    return formatUserRow(res.rows[0]);
  }
  const u = mem.users.get(userId);
  if (!u) return null;
  const { passwordHash, ...safe } = u;
  return safe;
}

async function saveVerificationCode({ email, codeHash, payload, expiresAt, sentAt }) {
  const emailLower = email.trim().toLowerCase();
  if (mode === 'postgres') {
    await pool.query(
      `INSERT INTO verification_codes (email, code_hash, payload, attempts, expires_at, sent_at)
       VALUES ($1, $2, $3::jsonb, 0, $4, $5)
       ON CONFLICT (email) DO UPDATE
       SET code_hash = EXCLUDED.code_hash,
           payload = EXCLUDED.payload,
           attempts = 0,
           expires_at = EXCLUDED.expires_at,
           sent_at = EXCLUDED.sent_at`,
      [emailLower, codeHash, JSON.stringify(payload), expiresAt, sentAt]
    );
    return;
  }
  mem.verifications.set(emailLower, {
    email: emailLower,
    codeHash,
    payload,
    attempts: 0,
    expiresAt,
    sentAt
  });
}

async function getVerificationCode(email) {
  const emailLower = email.trim().toLowerCase();
  if (mode === 'postgres') {
    const res = await pool.query('SELECT * FROM verification_codes WHERE email = $1 LIMIT 1', [emailLower]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      email: r.email,
      codeHash: r.code_hash,
      payload: r.payload,
      attempts: Number(r.attempts) || 0,
      expiresAt: Number(r.expires_at) || 0,
      sentAt: Number(r.sent_at) || 0
    };
  }
  return mem.verifications.get(emailLower) || null;
}

async function incrementVerificationAttempts(email) {
  const emailLower = email.trim().toLowerCase();
  if (mode === 'postgres') {
    await pool.query('UPDATE verification_codes SET attempts = attempts + 1 WHERE email = $1', [emailLower]);
    return;
  }
  const rec = mem.verifications.get(emailLower);
  if (rec) rec.attempts += 1;
}

async function deleteVerificationCode(email) {
  const emailLower = email.trim().toLowerCase();
  if (mode === 'postgres') {
    await pool.query('DELETE FROM verification_codes WHERE email = $1', [emailLower]);
    return;
  }
  mem.verifications.delete(emailLower);
}

async function createUser({ id, email, passwordHash, phone, fullName }) {
  const emailLower = email.trim().toLowerCase();
  const now = Date.now();
  const cleanName = fullName || emailLower.split('@')[0].replace(/[^a-zA-Z]+/g, ' ').trim().replace(/^\w/, (c) => c.toUpperCase()) || 'Candidate';
  const defaultResume = DEFAULT_SAMPLE_RESUME.replace('YOUR NAME', cleanName.toUpperCase()).replace('you@example.com', emailLower);

  if (mode === 'postgres') {
    const res = await pool.query(
      `INSERT INTO users (
        id, email, password_hash, phone, full_name, target_titles, base_resume,
        notification_email, poll_speed, jobsites, auto_apply_sectors, theme, metrics, last_clear_at, verified
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13::jsonb,$14,true)
      RETURNING *`,
      [
        id,
        emailLower,
        passwordHash,
        phone,
        cleanName,
        'Software Engineer, Cloud Solutions Architect',
        defaultResume,
        emailLower,
        30,
        JSON.stringify(DEFAULT_JOBSITES),
        JSON.stringify(DEFAULT_SECTORS),
        'dark',
        JSON.stringify({ scanned: 0, tailored: 0, applied: 0 }),
        now
      ]
    );
    return formatUserRow(res.rows[0]);
  }

  const user = {
    id,
    email: emailLower,
    passwordHash,
    phone,
    fullName: cleanName,
    targetTitles: 'Software Engineer, Cloud Solutions Architect',
    baseResume: defaultResume,
    notificationEmail: emailLower,
    pollSpeed: 30,
    jobsites: [...DEFAULT_JOBSITES],
    autoApplySectors: { ...DEFAULT_SECTORS },
    theme: 'dark',
    metrics: { scanned: 0, tailored: 0, applied: 0 },
    lastClearAt: now,
    verified: true
  };
  mem.users.set(id, user);
  mem.usersByEmail.set(emailLower, id);
  const { passwordHash: _ph, ...safe } = user;
  return safe;
}

async function updateUser(userId, updates) {
  const existing = await findUserById(userId);
  if (!existing) return null;

  const merged = {
    fullName: updates.fullName !== undefined ? String(updates.fullName).slice(0, 120) : existing.fullName,
    targetTitles: updates.targetTitles !== undefined ? String(updates.targetTitles).slice(0, 300) : existing.targetTitles,
    baseResume: updates.baseResume !== undefined ? String(updates.baseResume).slice(0, 50000) : existing.baseResume,
    notificationEmail: updates.notificationEmail !== undefined ? String(updates.notificationEmail).trim().slice(0, 200) : existing.notificationEmail,
    pollSpeed: updates.pollSpeed !== undefined ? Math.max(15, Math.min(120, Number(updates.pollSpeed) || 30)) : existing.pollSpeed,
    jobsites: Array.isArray(updates.jobsites) ? updates.jobsites.slice(0, 50) : existing.jobsites,
    autoApplySectors: updates.autoApplySectors && typeof updates.autoApplySectors === 'object' ? updates.autoApplySectors : existing.autoApplySectors,
    theme: updates.theme === 'light' || updates.theme === 'dark' ? updates.theme : existing.theme,
    metrics: updates.metrics && typeof updates.metrics === 'object' ? updates.metrics : existing.metrics,
    lastClearAt: updates.lastClearAt !== undefined ? Number(updates.lastClearAt) || existing.lastClearAt : existing.lastClearAt
  };

  if (mode === 'postgres') {
    const res = await pool.query(
      `UPDATE users
       SET full_name = $2,
           target_titles = $3,
           base_resume = $4,
           notification_email = $5,
           poll_speed = $6,
           jobsites = $7::jsonb,
           auto_apply_sectors = $8::jsonb,
           theme = $9,
           metrics = $10::jsonb,
           last_clear_at = $11
       WHERE id = $1
       RETURNING *`,
      [
        userId,
        merged.fullName,
        merged.targetTitles,
        merged.baseResume,
        merged.notificationEmail,
        merged.pollSpeed,
        JSON.stringify(merged.jobsites),
        JSON.stringify(merged.autoApplySectors),
        merged.theme,
        JSON.stringify(merged.metrics),
        merged.lastClearAt
      ]
    );
    return formatUserRow(res.rows[0]);
  }

  const u = mem.users.get(userId);
  Object.assign(u, merged);
  const { passwordHash: _ph, ...safe } = u;
  return safe;
}

async function createSession(tokenHash, userId, expiresAt) {
  if (mode === 'postgres') {
    await pool.query(
      'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)',
      [tokenHash, userId, expiresAt]
    );
    return;
  }
  mem.sessions.set(tokenHash, { userId, expiresAt });
}

async function getSessionUser(tokenHash) {
  const now = Date.now();
  if (mode === 'postgres') {
    const res = await pool.query(
      `SELECT u.* FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > $2
       LIMIT 1`,
      [tokenHash, now]
    );
    return formatUserRow(res.rows[0]);
  }
  const sess = mem.sessions.get(tokenHash);
  if (!sess || sess.expiresAt <= now) return null;
  return findUserById(sess.userId);
}

async function deleteSession(tokenHash) {
  if (mode === 'postgres') {
    await pool.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
    return;
  }
  mem.sessions.delete(tokenHash);
}

async function getTailoredCache(userId) {
  if (mode === 'postgres') {
    const res = await pool.query(
      `SELECT job_id, company, title, tailored_text, created_at
       FROM tailored_cache
       WHERE user_id = $1
       ORDER BY created_at ASC`,
      [userId]
    );
    return res.rows.map((r) => ({
      jobId: r.job_id,
      company: r.company,
      title: r.title,
      tailoredText: r.tailored_text,
      timestamp: Number(r.created_at)
    }));
  }
  return [...(mem.tailoredCache.get(userId) || [])];
}

async function saveTailoredCacheItem(userId, { jobId, company, title, tailoredText }) {
  const now = Date.now();
  let evicted = null;

  if (mode === 'postgres') {
    await pool.query('DELETE FROM tailored_cache WHERE user_id = $1 AND job_id = $2', [userId, jobId]);
    const existing = await pool.query(
      'SELECT id, company, title FROM tailored_cache WHERE user_id = $1 ORDER BY created_at ASC',
      [userId]
    );
    if (existing.rows.length >= 5) {
      const oldest = existing.rows[0];
      evicted = { company: oldest.company, title: oldest.title };
      await pool.query('DELETE FROM tailored_cache WHERE id = $1', [oldest.id]);
    }
    await pool.query(
      `INSERT INTO tailored_cache (user_id, job_id, company, title, tailored_text, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [userId, jobId, company, title, tailoredText, now]
    );
    const cache = await getTailoredCache(userId);
    return { cache, evicted };
  }

  let list = (mem.tailoredCache.get(userId) || []).filter((c) => c.jobId !== jobId);
  if (list.length >= 5) {
    evicted = list.shift();
  }
  list.push({ jobId, company, title, tailoredText, timestamp: now });
  mem.tailoredCache.set(userId, list);
  return { cache: [...list], evicted };
}

async function removeTailoredCacheItem(userId, jobId) {
  if (mode === 'postgres') {
    await pool.query('DELETE FROM tailored_cache WHERE user_id = $1 AND job_id = $2', [userId, jobId]);
    return getTailoredCache(userId);
  }
  const list = (mem.tailoredCache.get(userId) || []).filter((c) => c.jobId !== jobId);
  mem.tailoredCache.set(userId, list);
  return [...list];
}

async function getApplications(userId) {
  if (mode === 'postgres') {
    const res = await pool.query(
      `SELECT job_id, company, title, category, location, salary, apply_url, applied_at
       FROM applications
       WHERE user_id = $1
       ORDER BY applied_at DESC`,
      [userId]
    );
    return res.rows.map((r) => ({
      jobId: r.job_id,
      company: r.company,
      title: r.title,
      category: r.category,
      location: r.location,
      salary: r.salary,
      applyUrl: r.apply_url,
      appliedAt: Number(r.applied_at)
    }));
  }
  return [...(mem.applications.get(userId) || [])];
}

async function recordApplication(userId, job, tailoredText) {
  const now = Date.now();
  let newlyApplied = false;

  if (mode === 'postgres') {
    const res = await pool.query(
      `INSERT INTO applications (user_id, job_id, company, title, category, location, salary, apply_url, tailored_text, applied_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (user_id, job_id) DO UPDATE
       SET tailored_text = EXCLUDED.tailored_text,
           applied_at = EXCLUDED.applied_at
       RETURNING (xmax = 0) AS inserted`,
      [
        userId,
        job.id,
        job.company || 'Company',
        job.title || 'Role',
        job.category || '',
        job.location || 'Remote',
        job.salary || '',
        job.applyUrl || '',
        tailoredText || '',
        now
      ]
    );
    newlyApplied = Boolean(res.rows[0]?.inserted);
  } else {
    const list = mem.applications.get(userId) || [];
    const idx = list.findIndex((a) => a.jobId === job.id);
    const rec = {
      jobId: job.id,
      company: job.company || 'Company',
      title: job.title || 'Role',
      category: job.category || '',
      location: job.location || 'Remote',
      salary: job.salary || '',
      applyUrl: job.applyUrl || '',
      appliedAt: now
    };
    if (idx === -1) {
      list.unshift(rec);
      newlyApplied = true;
    } else {
      list[idx] = rec;
    }
    mem.applications.set(userId, list);
  }

  const cache = await removeTailoredCacheItem(userId, job.id);
  const applications = await getApplications(userId);
  return { newlyApplied, cache, applications };
}

async function perform24HourReset(userId) {
  const now = Date.now();
  if (mode === 'postgres') {
    await pool.query('DELETE FROM tailored_cache WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM applications WHERE user_id = $1', [userId]);
  } else {
    mem.tailoredCache.set(userId, []);
    mem.applications.set(userId, []);
  }
  const user = await updateUser(userId, {
    metrics: { scanned: 0, tailored: 0, applied: 0 },
    lastClearAt: now
  });
  return { user, cache: [], applications: [] };
}

module.exports = {
  DEFAULT_JOBSITES,
  DEFAULT_SECTORS,
  initDatabase,
  getDbMode,
  findUserByEmail,
  findUserById,
  saveVerificationCode,
  getVerificationCode,
  incrementVerificationAttempts,
  deleteVerificationCode,
  createUser,
  updateUser,
  createSession,
  getSessionUser,
  deleteSession,
  getTailoredCache,
  saveTailoredCacheItem,
  removeTailoredCacheItem,
  getApplications,
  recordApplication,
  perform24HourReset
};

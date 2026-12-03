const http = require('http');
const fs = require('fs');
const path = require('path');

const db = require('./lib/db');
const auth = require('./lib/auth');
const emailService = require('./lib/email');
const geminiService = require('./lib/gemini');
const jobsService = require('./lib/jobs');

const PORT = Number(process.env.PORT) || 3000;
const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2MB

// Allowlist of public frontend assets so server source, git metadata, and config files are never exposed
const PUBLIC_FILES = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'application/javascript; charset=utf-8' }],
  ['/jobsData.js', { file: 'jobsData.js', type: 'application/javascript; charset=utf-8' }],
  ['/mammoth.browser.min.js', { file: 'mammoth.browser.min.js', type: 'application/javascript; charset=utf-8' }],
  ['/pdf.min.js', { file: 'pdf.min.js', type: 'application/javascript; charset=utf-8' }],
  ['/pdf.worker.min.js', { file: 'pdf.worker.min.js', type: 'application/javascript; charset=utf-8' }]
]);

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

async function getAuthenticatedUser(req) {
  const cookies = auth.parseCookies(req);
  const rawToken = cookies[auth.SESSION_COOKIE_NAME];
  if (!rawToken) return null;
  const tokenHash = auth.hashToken(rawToken);
  const user = await db.getSessionUser(tokenHash);
  return user ? { user, tokenHash } : null;
}

async function buildUserHydrationPayload(user) {
  const [tailoredCache, applications] = await Promise.all([
    db.getTailoredCache(user.id),
    db.getApplications(user.id)
  ]);
  return {
    user,
    tailoredCache,
    applications,
    appliedJobIds: applications.map((a) => a.jobId),
    capabilities: {
      database: db.getDbMode(),
      emailConfigured: emailService.isEmailConfigured(),
      aiConfigured: geminiService.isAiConfigured()
    }
  };
}

async function handleApiRequest(req, res, parsedUrl) {
  const pathname = parsedUrl.pathname;
  const method = req.method || 'GET';

  try {
    // Public health & status endpoints
    if (method === 'GET' && pathname === '/health') {
      return sendJson(res, 200, {
        status: 'ok',
        app: 'autoapply-ai',
        database: db.getDbMode(),
        emailConfigured: emailService.isEmailConfigured(),
        aiConfigured: geminiService.isAiConfigured()
      });
    }

    if (method === 'GET' && pathname === '/api/status') {
      return sendJson(res, 200, {
        database: db.getDbMode(),
        emailConfigured: emailService.isEmailConfigured(),
        aiConfigured: geminiService.isAiConfigured(),
        liveFeeds: ['Remotive', 'Arbeitnow', 'Greenhouse', 'Lever']
      });
    }

    // AUTH: Sign Up (step 1: hash password, generate CSPRNG OTP, send via transactional email)
    if (method === 'POST' && pathname === '/api/auth/signup') {
      const body = await readJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const phone = String(body.phone || '').trim();

      if (!email || !/\S+@\S+\.\S+/.test(email)) {
        return sendJson(res, 400, { error: 'Please enter a valid email address.' });
      }
      if (password.length < 6) {
        return sendJson(res, 400, { error: 'Password must be at least 6 characters.' });
      }
      if (!phone || phone.length < 7) {
        return sendJson(res, 400, { error: 'Please enter a valid phone number.' });
      }

      const existing = await db.findUserByEmail(email);
      if (existing) {
        return sendJson(res, 409, { error: 'This email address is already registered. Please Log In.' });
      }

      const passwordHash = await auth.hashPassword(password);
      const code = auth.generateOtpCode();
      const now = Date.now();

      await db.saveVerificationCode({
        email,
        codeHash: auth.hashToken(`${email}:${code}`),
        payload: { email, passwordHash, phone },
        expiresAt: now + auth.OTP_TTL_MS,
        sentAt: now
      });

      const emailResult = await emailService.sendVerificationCodeEmail(email, code);

      const responsePayload = {
        ok: true,
        email,
        emailDelivered: emailResult.delivered,
        provider: emailResult.provider
      };

      // Only provide setup preview code when no transactional email provider key is configured yet
      if (!emailResult.delivered && emailResult.provider === 'unconfigured') {
        responsePayload.setupNotice = 'RESEND_API_KEY is not configured on the server yet. Add RESEND_API_KEY in Railway Variables to send real inbox emails.';
        responsePayload.devPreviewCode = code;
      } else if (!emailResult.delivered) {
        responsePayload.setupNotice = `Email provider error (${emailResult.reason}). Check Railway logs and RESEND_API_KEY / EMAIL_FROM.`;
      }

      return sendJson(res, 200, responsePayload);
    }

    // AUTH: Resend OTP
    if (method === 'POST' && pathname === '/api/auth/resend') {
      const body = await readJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      if (!email) return sendJson(res, 400, { error: 'Email is required.' });

      const pending = await db.getVerificationCode(email);
      if (!pending) {
        return sendJson(res, 404, { error: 'No pending sign-up found for this email. Please start sign-up again.' });
      }

      const now = Date.now();
      if (now - pending.sentAt < 20000) {
        return sendJson(res, 429, { error: 'Please wait a few seconds before requesting another code.' });
      }

      const code = auth.generateOtpCode();
      await db.saveVerificationCode({
        email,
        codeHash: auth.hashToken(`${email}:${code}`),
        payload: pending.payload,
        expiresAt: now + auth.OTP_TTL_MS,
        sentAt: now
      });

      const emailResult = await emailService.sendVerificationCodeEmail(email, code);
      const responsePayload = {
        ok: true,
        email,
        emailDelivered: emailResult.delivered,
        provider: emailResult.provider
      };
      if (!emailResult.delivered && emailResult.provider === 'unconfigured') {
        responsePayload.setupNotice = 'RESEND_API_KEY is not configured on the server yet.';
        responsePayload.devPreviewCode = code;
      }
      return sendJson(res, 200, responsePayload);
    }

    // AUTH: Verify OTP & Create User + Session
    if (method === 'POST' && pathname === '/api/auth/verify') {
      const body = await readJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const code = String(body.code || '').trim();

      if (!email || !code) {
        return sendJson(res, 400, { error: 'Email and verification code are required.' });
      }

      const pending = await db.getVerificationCode(email);
      if (!pending) {
        return sendJson(res, 400, { error: 'Verification code expired or not found. Please sign up again.' });
      }
      if (Date.now() > pending.expiresAt) {
        await db.deleteVerificationCode(email);
        return sendJson(res, 400, { error: 'Verification code expired. Please request a new code.' });
      }
      if (pending.attempts >= 5) {
        await db.deleteVerificationCode(email);
        return sendJson(res, 429, { error: 'Too many invalid attempts. Please sign up again.' });
      }

      const expectedHash = auth.hashToken(`${email}:${code}`);
      if (expectedHash !== pending.codeHash) {
        await db.incrementVerificationAttempts(email);
        return sendJson(res, 400, { error: 'Invalid verification code. Please check and try again.' });
      }

      const existing = await db.findUserByEmail(email);
      if (existing) {
        await db.deleteVerificationCode(email);
        return sendJson(res, 409, { error: 'This email is already registered. Please Log In.' });
      }

      const user = await db.createUser({
        id: auth.generateUserId(),
        email: pending.payload.email,
        passwordHash: pending.payload.passwordHash,
        phone: pending.payload.phone
      });
      await db.deleteVerificationCode(email);

      const rawToken = auth.generateSessionToken();
      await db.createSession(auth.hashToken(rawToken), user.id, Date.now() + auth.SESSION_TTL_MS);

      const payload = await buildUserHydrationPayload(user);
      return sendJson(res, 201, payload, { 'Set-Cookie': auth.buildSessionCookie(rawToken, req) });
    }

    // AUTH: Login
    if (method === 'POST' && pathname === '/api/auth/login') {
      const body = await readJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');

      if (!email || !password) {
        return sendJson(res, 400, { error: 'Please enter both email and password.' });
      }

      const userWithHash = await db.findUserByEmail(email);
      if (!userWithHash) {
        return sendJson(res, 401, { error: 'Invalid email or password.' });
      }

      const valid = await auth.verifyPassword(password, userWithHash.passwordHash);
      if (!valid) {
        return sendJson(res, 401, { error: 'Invalid email or password.' });
      }

      const rawToken = auth.generateSessionToken();
      await db.createSession(auth.hashToken(rawToken), userWithHash.id, Date.now() + auth.SESSION_TTL_MS);

      const { passwordHash: _ph, ...safeUser } = userWithHash;
      const payload = await buildUserHydrationPayload(safeUser);
      return sendJson(res, 200, payload, { 'Set-Cookie': auth.buildSessionCookie(rawToken, req) });
    }

    // AUTH: Logout
    if (method === 'POST' && pathname === '/api/auth/logout') {
      const session = await getAuthenticatedUser(req);
      if (session) {
        await db.deleteSession(session.tokenHash);
      }
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': auth.buildClearSessionCookie(req) });
    }

    // Authenticated endpoints below
    const session = await getAuthenticatedUser(req);
    if (!session) {
      return sendJson(res, 401, { error: 'Authentication required.' });
    }
    const { user } = session;

    // GET current user state
    if (method === 'GET' && pathname === '/api/me') {
      const payload = await buildUserHydrationPayload(user);
      return sendJson(res, 200, payload);
    }

    // UPDATE user profile / settings / theme / metrics
    if (method === 'PUT' && pathname === '/api/me') {
      const body = await readJsonBody(req);
      const updated = await db.updateUser(user.id, body);
      return sendJson(res, 200, { user: updated });
    }

    // 24-hour reset cycle
    if (method === 'POST' && pathname === '/api/me/reset-24h') {
      const result = await db.perform24HourReset(user.id);
      return sendJson(res, 200, result);
    }

    // Live remote jobs aggregator
    if (method === 'GET' && pathname === '/api/jobs') {
      const forceRefresh = parsedUrl.searchParams.get('refresh') === 'true';
      const feed = await jobsService.fetchLiveJobs({
        jobsites: user.jobsites || [],
        forceRefresh
      });
      return sendJson(res, 200, feed);
    }

    // Server-side Gemini 2.5 Flash resume tailoring proxy + Postgres 5-item cache
    if (method === 'POST' && pathname === '/api/tailor') {
      const body = await readJsonBody(req);
      const job = body.job;
      const resumeText = String(body.resumeText || user.baseResume || '').trim();
      const userApiKey = String(body.userApiKey || '').trim();

      if (!job || !job.id || !job.title) {
        return sendJson(res, 400, { error: 'Valid job object is required.' });
      }
      if (!resumeText) {
        return sendJson(res, 400, { error: 'Please provide your base resume text first.' });
      }

      const result = await geminiService.tailorResumeWithGemini({
        resumeText,
        job,
        userApiKey
      });

      const { cache, evicted } = await db.saveTailoredCacheItem(user.id, {
        jobId: String(job.id),
        company: String(job.company || 'Company'),
        title: String(job.title || 'Role'),
        tailoredText: result.tailoredResume
      });

      const nextMetrics = {
        ...(user.metrics || { scanned: 0, tailored: 0, applied: 0 }),
        tailored: (user.metrics?.tailored || 0) + 1
      };
      await db.updateUser(user.id, { metrics: nextMetrics });

      return sendJson(res, 200, {
        tailoredResume: result.tailoredResume,
        changesMadeSummary: result.changesMadeSummary,
        engine: result.engine,
        tailoredCache: cache,
        evicted,
        metrics: nextMetrics
      });
    }

    // Record application packet + evict cache + send real transactional receipt email
    if (method === 'POST' && pathname === '/api/applications') {
      const body = await readJsonBody(req);
      const job = body.job;
      let tailoredText = String(body.tailoredText || '').trim();

      if (!job || !job.id) {
        return sendJson(res, 400, { error: 'Valid job object is required.' });
      }

      if (!tailoredText) {
        const cached = (await db.getTailoredCache(user.id)).find((c) => c.jobId === job.id);
        tailoredText = cached ? cached.tailoredText : geminiService.runHeuristicTailoring(user.baseResume || '', job).tailoredResume;
      }

      const { newlyApplied, cache, applications } = await db.recordApplication(user.id, job, tailoredText);

      const nextMetrics = {
        ...(user.metrics || { scanned: 0, tailored: 0, applied: 0 }),
        applied: (user.metrics?.applied || 0) + (newlyApplied ? 1 : 0)
      };
      await db.updateUser(user.id, { metrics: nextMetrics });

      const recipient = user.notificationEmail || user.email;
      const emailResult = recipient
        ? await emailService.sendApplicationReceiptEmail(recipient, job, tailoredText)
        : { delivered: false, provider: 'unconfigured' };

      return sendJson(res, 200, {
        ok: true,
        newlyApplied,
        tailoredCache: cache,
        applications,
        appliedJobIds: applications.map((a) => a.jobId),
        metrics: nextMetrics,
        emailResult,
        applyUrl: job.applyUrl || ''
      });
    }

    return sendJson(res, 404, { error: 'API endpoint not found.' });
  } catch (err) {
    if (err.message === 'PAYLOAD_TOO_LARGE') {
      return sendJson(res, 413, { error: 'Request payload is too large.' });
    }
    if (err.message === 'INVALID_JSON') {
      return sendJson(res, 400, { error: 'Invalid JSON request body.' });
    }
    console.error('[SERVER ERROR]:', err);
    return sendJson(res, 500, { error: 'Internal server error.' });
  }
}

function handleStaticRequest(req, res, pathname) {
  let entry = PUBLIC_FILES.get(pathname);
  if (!entry && !pathname.includes('.')) {
    entry = PUBLIC_FILES.get('/');
  }
  if (!entry) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not Found');
  }

  const filePath = path.join(__dirname, entry.file);
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Internal Server Error');
    }
    res.writeHead(200, {
      'Content-Type': entry.type,
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(data);
  });
}

function createServer() {
  return http.createServer((req, res) => {
    const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (parsedUrl.pathname === '/health' || parsedUrl.pathname.startsWith('/api/')) {
      return handleApiRequest(req, res, parsedUrl);
    }
    return handleStaticRequest(req, res, parsedUrl.pathname);
  });
}

async function start() {
  await db.initDatabase();
  const server = createServer();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`AutoApply AI Production Server running on http://0.0.0.0:${PORT} [db=${db.getDbMode()}, email=${emailService.isEmailConfigured()}, ai=${geminiService.isAiConfigured()}]`);
  });
  return server;
}

if (require.main === module) {
  start().catch((err) => {
    console.error('[FATAL]: Failed to start server:', err);
    process.exit(1);
  });
}

module.exports = { createServer, start };

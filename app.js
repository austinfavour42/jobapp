// AutoApply AI v2.0 — Production Frontend (PostgreSQL Auth, Live Job Feeds, Server-Side Gemini Proxy)

const THEME_STORAGE_KEY = 'autoapply_theme';

let state = {
  sessionApiKey: '', // Kept strictly in memory (never written to localStorage)
  pollSpeed: 30,
  jobsites: [
    'https://remotive.com/remote-jobs',
    'https://www.arbeitnow.com/jobs',
    'https://boards.greenhouse.io/stripe',
    'https://boards.greenhouse.io/airbnb',
    'https://boards.greenhouse.io/cloudflare'
  ],
  autoApplySectors: {
    hlp: true,
    btc: true,
    cps: true,
    fsi: true,
    mrc: true,
    tdi: true
  },
  profile: {
    name: '',
    email: '',
    title: 'Software Engineer, Cloud Solutions Architect',
    resume: ''
  },
  appliedJobs: [],
  applications: [],
  metrics: { scanned: 0, tailored: 0, applied: 0 },
  notificationEmail: '',
  monitorState: 'stopped',
  liveJobPool: [],
  activeJobs: [],
  selectedJobId: null,
  tailoredCache: [],
  lastClearTimestamp: Date.now(),
  theme: localStorage.getItem(THEME_STORAGE_KEY) || 'dark',
  currentUser: null,
  pendingSignupEmail: '',
  capabilities: {
    database: 'postgres',
    emailConfigured: false,
    aiConfigured: false
  }
};

let scraperTimer = null;
let saveDebounceTimer = null;
let notificationPermission = 'default';
let isAutoApplying = false;

// Unified JSON API client using HttpOnly same-origin session cookies
async function apiRequest(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

// Initialize App
document.addEventListener('DOMContentLoaded', async () => {
  applyTheme(state.theme);
  setupEventListeners();
  initNotificationPermission();

  writeLog('log-terminal', '[SYSTEM]: AutoApply AI v2.0 connecting to production backend...', 'info');

  await loadServerStatus();
  await hydrateUserSession();
});

async function loadServerStatus() {
  try {
    const status = await apiRequest('/api/status');
    state.capabilities = status;
    renderInfraBadges();
  } catch (err) {
    console.warn('Could not fetch /api/status:', err.message);
  }
}

function renderInfraBadges() {
  const container = document.getElementById('infra-status-badges');
  if (!container) return;
  const dbBadge = state.capabilities.database === 'postgres'
    ? '<span class="badge" style="background:rgba(34,197,94,0.15);color:#4ade80;border-color:rgba(34,197,94,0.3);">PostgreSQL Connected</span>'
    : '<span class="badge" style="background:rgba(234,179,8,0.15);color:#facc15;border-color:rgba(234,179,8,0.3);">Memory Fallback</span>';
  const emailBadge = state.capabilities.emailConfigured
    ? '<span class="badge" style="background:rgba(34,197,94,0.15);color:#4ade80;border-color:rgba(34,197,94,0.3);">Resend Email Active</span>'
    : '<span class="badge" style="background:rgba(234,179,8,0.15);color:#facc15;border-color:rgba(234,179,8,0.3);">Email Key Pending</span>';
  const aiBadge = state.capabilities.aiConfigured
    ? '<span class="badge" style="background:rgba(34,197,94,0.15);color:#4ade80;border-color:rgba(34,197,94,0.3);">Gemini 2.5 Flash Active</span>'
    : '<span class="badge" style="background:rgba(99,102,241,0.15);color:#a5b4fc;border-color:rgba(99,102,241,0.3);">Heuristic + Optional Key</span>';
  const feedBadge = '<span class="badge" style="background:rgba(56,189,248,0.15);color:#38bdf8;border-color:rgba(56,189,248,0.3);">Live Feeds: Remotive + Arbeitnow + ATS</span>';

  container.innerHTML = `${dbBadge}${emailBadge}${aiBadge}${feedBadge}`;
}

function applyTheme(theme) {
  state.theme = theme === 'light' ? 'light' : 'dark';
  localStorage.setItem(THEME_STORAGE_KEY, state.theme);
  const icon = document.getElementById('theme-toggle-icon');
  if (state.theme === 'light') {
    document.body.classList.add('light-theme');
    if (icon) icon.innerText = '🌙';
  } else {
    document.body.classList.remove('light-theme');
    if (icon) icon.innerText = '☀️';
  }
}

function applyHydratedData(payload) {
  const u = payload.user;
  state.currentUser = u;
  state.profile = {
    name: u.fullName || '',
    email: u.email || '',
    title: u.targetTitles || '',
    resume: u.baseResume || ''
  };
  state.notificationEmail = u.notificationEmail || u.email || '';
  state.pollSpeed = Number(u.pollSpeed) || 30;
  state.jobsites = Array.isArray(u.jobsites) ? u.jobsites : state.jobsites;
  state.autoApplySectors = u.autoApplySectors || state.autoApplySectors;
  state.metrics = u.metrics || { scanned: 0, tailored: 0, applied: 0 };
  state.lastClearTimestamp = Number(u.lastClearAt) || Date.now();
  state.tailoredCache = Array.isArray(payload.tailoredCache) ? payload.tailoredCache : [];
  state.applications = Array.isArray(payload.applications) ? payload.applications : [];
  state.appliedJobs = Array.isArray(payload.appliedJobIds) ? payload.appliedJobIds : [];
  if (payload.capabilities) {
    state.capabilities = payload.capabilities;
  }

  applyTheme(u.theme || state.theme);
  document.getElementById('auth-overlay').classList.add('hidden');
  initUIValues();
  renderJobsites();
  renderInfraBadges();
  checkAndPerform24HourReset();
}

async function hydrateUserSession() {
  try {
    const payload = await apiRequest('/api/me');
    applyHydratedData(payload);
    writeLog('log-terminal', `[AUTH]: Signed in as ${state.currentUser.email} (${state.capabilities.database}). Click Start (▶) to scan live remote feeds.`, 'success');
    state.jobsites.forEach((site) => {
      writeLog('log-terminal', `[FEED]: Configured source: ${site}`, 'bullet');
    });
  } catch {
    state.currentUser = null;
    document.getElementById('auth-overlay').classList.remove('hidden');
    switchAuthPane('pane-signup', 'Create your account to start tracking live remote roles');
    initUIValues();
  }
}

function scheduleServerSave() {
  if (!state.currentUser) return;
  if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
  saveDebounceTimer = setTimeout(() => {
    persistStateToServer();
  }, 500);
}

async function persistStateToServer() {
  if (!state.currentUser) return;
  try {
    await apiRequest('/api/me', {
      method: 'PUT',
      body: JSON.stringify({
        fullName: state.profile.name,
        targetTitles: state.profile.title,
        baseResume: state.profile.resume,
        notificationEmail: state.notificationEmail,
        pollSpeed: state.pollSpeed,
        jobsites: state.jobsites,
        autoApplySectors: state.autoApplySectors,
        theme: state.theme,
        metrics: state.metrics,
        lastClearAt: state.lastClearTimestamp
      })
    });
  } catch (err) {
    console.warn('State sync failed:', err.message);
  }
}

// UI Sync
function initUIValues() {
  document.getElementById('profile-name').value = state.profile.name;
  document.getElementById('profile-email').value = state.profile.email;
  document.getElementById('profile-title').value = state.profile.title;
  document.getElementById('base-resume-text').value = state.profile.resume;

  document.getElementById('settings-api-key').value = state.sessionApiKey;
  document.getElementById('settings-notification-email').value = state.notificationEmail;
  document.getElementById('settings-poll-speed').value = state.pollSpeed;
  document.getElementById('settings-poll-speed-val').innerText = `${state.pollSpeed}s`;

  document.getElementById('toggle-hlp').checked = Boolean(state.autoApplySectors.hlp);
  document.getElementById('toggle-btc').checked = Boolean(state.autoApplySectors.btc);
  document.getElementById('toggle-cps').checked = Boolean(state.autoApplySectors.cps);
  document.getElementById('toggle-fsi').checked = Boolean(state.autoApplySectors.fsi);
  document.getElementById('toggle-mrc').checked = Boolean(state.autoApplySectors.mrc);
  document.getElementById('toggle-tdi').checked = Boolean(state.autoApplySectors.tdi);

  updateMetricsUI();
  renderTailoredCache();
  syncMonitorButtonsUI();
}

function syncMonitorButtonsUI() {
  if (state.monitorState === 'listening') {
    document.getElementById('btn-start-monitor').setAttribute('disabled', 'true');
    document.getElementById('btn-pause-monitor').removeAttribute('disabled');
    document.getElementById('btn-stop-monitor').removeAttribute('disabled');
    document.getElementById('console-pulse-dot').className = 'pulse-dot pulsing';
    document.getElementById('console-status-lbl').innerText = 'LISTENING';
    document.getElementById('metric-status').innerText = 'ACTIVE';
    document.getElementById('metric-status').className = 'metric-value font-mono status-active';
  } else if (state.monitorState === 'paused') {
    document.getElementById('btn-start-monitor').removeAttribute('disabled');
    document.getElementById('btn-pause-monitor').setAttribute('disabled', 'true');
    document.getElementById('btn-stop-monitor').removeAttribute('disabled');
    document.getElementById('console-pulse-dot').className = 'pulse-dot warning';
    document.getElementById('console-status-lbl').innerText = 'PAUSED';
    document.getElementById('metric-status').innerText = 'PAUSED';
    document.getElementById('metric-status').className = 'metric-value font-mono status-paused';
  } else {
    document.getElementById('btn-start-monitor').removeAttribute('disabled');
    document.getElementById('btn-pause-monitor').setAttribute('disabled', 'true');
    document.getElementById('btn-stop-monitor').setAttribute('disabled', 'true');
    document.getElementById('console-pulse-dot').className = 'pulse-dot muted';
    document.getElementById('console-status-lbl').innerText = 'STOPPED';
    document.getElementById('metric-status').innerText = 'INACTIVE';
    document.getElementById('metric-status').className = 'metric-value font-mono status-inactive';
  }
}

function updateMetricsUI() {
  document.getElementById('metric-scanned').innerText = state.metrics.scanned || 0;
  document.getElementById('metric-tailored').innerText = state.metrics.tailored || 0;
  document.getElementById('metric-applied').innerText = state.metrics.applied || 0;
}

// 24-Hour Cache & History Reset Policy
async function checkAndPerform24HourReset() {
  if (!state.currentUser) return;
  const now = Date.now();
  const oneDayMs = 24 * 60 * 60 * 1000;
  if (now - state.lastClearTimestamp >= oneDayMs) {
    writeLog('log-terminal', '[SYSTEM]: 24-hour cycle completed. Resetting tailored cache, applied history, and metrics...', 'danger');
    try {
      const res = await apiRequest('/api/me/reset-24h', { method: 'POST' });
      state.tailoredCache = res.cache || [];
      state.applications = res.applications || [];
      state.appliedJobs = [];
      state.metrics = res.user?.metrics || { scanned: 0, tailored: 0, applied: 0 };
      state.lastClearTimestamp = res.user?.lastClearAt || now;
      state.activeJobs = [];
      renderTailoredCache();
      renderJobsFeedList();
      updateMetricsUI();
      playNotificationSound('notify');
    } catch (err) {
      console.warn('24h reset error:', err.message);
    }
  }
}

// Authentication Panes & Handlers
function switchAuthPane(paneId, subtitleText = '') {
  document.querySelectorAll('.auth-pane').forEach((p) => p.classList.remove('active'));
  document.getElementById(paneId).classList.add('active');
  if (subtitleText) {
    document.getElementById('auth-subtitle').innerText = subtitleText;
  }
}

async function handleSignUp() {
  const email = document.getElementById('signup-email').value.trim();
  const password = document.getElementById('signup-password').value;
  const phone = document.getElementById('signup-phone').value.trim();
  const btn = document.getElementById('btn-submit-signup');

  if (!email || !password || !phone) {
    alert('Please fill out all fields to register.');
    return;
  }
  if (!/\S+@\S+\.\S+/.test(email)) {
    alert('Please enter a valid email address.');
    return;
  }
  if (password.length < 6) {
    alert('Password must be at least 6 characters.');
    return;
  }

  btn.setAttribute('disabled', 'true');
  btn.innerText = 'Sending Verification Code...';

  try {
    const res = await apiRequest('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email, password, phone })
    });

    state.pendingSignupEmail = res.email;
    document.getElementById('verify-target-email').innerText = res.email;
    document.getElementById('verify-code').value = '';

    const helperEl = document.getElementById('verify-code-helper');
    if (res.emailDelivered) {
      helperEl.innerHTML = `<span style="color:#4ade80;">✓ Verification email sent via Resend. Check your inbox (and spam folder).</span>`;
    } else if (res.devPreviewCode) {
      helperEl.innerHTML = `<span style="color:#facc15;">Email API key not set yet. Setup preview code: <strong>${res.devPreviewCode}</strong></span>`;
    } else {
      helperEl.innerHTML = `<span style="color:#f87171;">${escapeHTML(res.setupNotice || 'Could not deliver email. Check server settings.')}</span>`;
    }

    switchAuthPane('pane-verify', 'Account Verification Required');
    playNotificationSound('notify');
  } catch (err) {
    alert(err.message);
  } finally {
    btn.removeAttribute('disabled');
    btn.innerText = 'Sign Up & Verify Email';
  }
}

async function handleResendCode(e) {
  e.preventDefault();
  if (!state.pendingSignupEmail) return;
  try {
    const res = await apiRequest('/api/auth/resend', {
      method: 'POST',
      body: JSON.stringify({ email: state.pendingSignupEmail })
    });
    const helperEl = document.getElementById('verify-code-helper');
    if (res.emailDelivered) {
      helperEl.innerHTML = `<span style="color:#4ade80;">✓ New verification code sent to ${escapeHTML(res.email)}.</span>`;
    } else if (res.devPreviewCode) {
      helperEl.innerHTML = `<span style="color:#facc15;">Email API key not set yet. New preview code: <strong>${res.devPreviewCode}</strong></span>`;
    }
    playNotificationSound('notify');
  } catch (err) {
    alert(err.message);
  }
}

async function handleVerification() {
  const code = document.getElementById('verify-code').value.trim();
  const btn = document.getElementById('btn-submit-verify');

  if (!code || !state.pendingSignupEmail) {
    alert('Please enter the 6-digit verification code sent to your email.');
    return;
  }

  btn.setAttribute('disabled', 'true');
  btn.innerText = 'Verifying...';

  try {
    const payload = await apiRequest('/api/auth/verify', {
      method: 'POST',
      body: JSON.stringify({ email: state.pendingSignupEmail, code })
    });
    state.pendingSignupEmail = '';
    applyHydratedData(payload);
    writeLog('log-terminal', `[AUTH]: Account verified and stored securely in ${state.capabilities.database}. Welcome, ${state.currentUser.email}!`, 'success');
    playNotificationSound('success');
  } catch (err) {
    alert(err.message);
  } finally {
    btn.removeAttribute('disabled');
    btn.innerText = 'Verify Code & Complete Sign Up';
  }
}

async function handleLogin() {
  const email = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-password').value;
  const btn = document.getElementById('btn-submit-login');

  if (!email || !password) {
    alert('Please enter both email and password.');
    return;
  }

  btn.setAttribute('disabled', 'true');
  btn.innerText = 'Signing In...';

  try {
    const payload = await apiRequest('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password })
    });
    applyHydratedData(payload);
    writeLog('log-terminal', `[AUTH]: Welcome back, ${state.currentUser.email}.`, 'success');
    playNotificationSound('success');
  } catch (err) {
    alert(err.message);
  } finally {
    btn.removeAttribute('disabled');
    btn.innerText = 'Log In';
  }
}

async function handleLogOut() {
  if (!confirm('Are you sure you want to log out of your AutoApply AI session?')) return;
  stopMonitor();
  try {
    await apiRequest('/api/auth/logout', { method: 'POST' });
  } catch {
    // ignore network errors on logout
  }
  state.currentUser = null;
  state.sessionApiKey = '';
  state.activeJobs = [];
  state.liveJobPool = [];
  state.tailoredCache = [];
  state.appliedJobs = [];
  document.getElementById('settings-modal').style.display = 'none';
  document.getElementById('auth-overlay').classList.remove('hidden');
  document.getElementById('signup-email').value = '';
  document.getElementById('signup-password').value = '';
  document.getElementById('signup-phone').value = '';
  document.getElementById('login-password').value = '';
  switchAuthPane('pane-login', 'Sign in to your AutoApply AI account');
  renderJobsFeedList();
  renderTailoredCache();
  playNotificationSound('notify');
}

// Sound Synthesizer
function playNotificationSound(type) {
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    const ctx = new AudioContext();

    if (type === 'notify') {
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const gain = ctx.createGain();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(587.33, ctx.currentTime);
      osc1.frequency.setValueAtTime(880.0, ctx.currentTime + 0.15);
      osc2.type = 'triangle';
      osc2.frequency.setValueAtTime(293.66, ctx.currentTime);
      osc2.frequency.setValueAtTime(440.0, ctx.currentTime + 0.15);
      gain.gain.setValueAtTime(0.1, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
      osc1.connect(gain);
      osc2.connect(gain);
      gain.connect(ctx.destination);
      osc1.start();
      osc2.start();
      osc1.stop(ctx.currentTime + 0.55);
      osc2.stop(ctx.currentTime + 0.55);
    } else if (type === 'success') {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, index) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = f;
        gain.gain.setValueAtTime(0.08, ctx.currentTime + index * 0.1);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + index * 0.1 + 0.25);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + index * 0.1);
        osc.stop(ctx.currentTime + index * 0.1 + 0.3);
      });
    } else if (type === 'work') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(1000, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(100, ctx.currentTime + 0.05);
      gain.gain.setValueAtTime(0.02, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.06);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.07);
    }
  } catch {
    // Ignore audio context autoplay restrictions
  }
}

// Browser Notifications
function initNotificationPermission() {
  const btn = document.getElementById('btn-notifications');
  if (!('Notification' in window)) {
    btn.style.display = 'none';
    return;
  }
  notificationPermission = Notification.permission;
  updateNotificationButton();
}

function updateNotificationButton() {
  const btn = document.getElementById('btn-notifications');
  if (notificationPermission === 'granted') {
    btn.className = 'btn btn-notify notification-enabled';
    document.getElementById('txt-notifications').innerText = 'Alerts Enabled';
  } else if (notificationPermission === 'denied') {
    btn.className = 'btn btn-notify notification-disabled';
    document.getElementById('txt-notifications').innerText = 'Alerts Blocked';
  } else {
    btn.className = 'btn btn-notify notification-disabled';
    document.getElementById('txt-notifications').innerText = 'Enable Alerts';
  }
}

function requestNotificationPermission() {
  if (!('Notification' in window)) return;
  Notification.requestPermission().then((permission) => {
    notificationPermission = permission;
    updateNotificationButton();
    if (permission === 'granted') {
      triggerBrowserNotification('AutoApply AI Enabled', 'You will receive alerts when matching live remote jobs are discovered.');
      playNotificationSound('success');
    }
  });
}

function triggerBrowserNotification(title, body, jobData = null) {
  if (notificationPermission === 'granted') {
    const notification = new Notification(title, {
      body,
      icon: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="45" fill="%236366f1"/><text x="32" y="65" font-size="45" fill="white" font-weight="bold">⚡</text></svg>'
    });
    notification.onclick = () => {
      window.focus();
      if (jobData) selectJob(jobData.id);
    };
  }
  playNotificationSound('notify');
}

// Jobsites List Management
function renderJobsites() {
  const container = document.getElementById('settings-jobsites-list');
  container.innerHTML = '';

  if (state.jobsites.length === 0) {
    container.innerHTML = `<div style="text-align:center; color:var(--text-muted); font-size:0.75rem; padding:0.5rem 0;">No custom jobsites configured</div>`;
    return;
  }

  state.jobsites.forEach((site, index) => {
    const div = document.createElement('div');
    div.className = 'jobsite-item';
    div.style = 'display: flex; justify-content: space-between; align-items: center; font-size: 0.8rem; color: var(--text-secondary); background: rgba(255,255,255,0.02); padding: 0.25rem 0.5rem; border-radius: 4px; border: 1px solid var(--border-color);';
    div.innerHTML = `
      <span class="jobsite-url font-mono" style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 340px;" title="${escapeHTML(site)}">${escapeHTML(site)}</span>
      <button class="btn-remove-jobsite" data-index="${index}" style="background: transparent; border: none; color: var(--danger); cursor: pointer; font-size: 1rem; font-weight:700;">&times;</button>
    `;
    container.appendChild(div);
  });

  container.querySelectorAll('.btn-remove-jobsite').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const idx = parseInt(e.currentTarget.getAttribute('data-index'), 10);
      const removedSite = state.jobsites[idx];
      state.jobsites.splice(idx, 1);
      renderJobsites();
      scheduleServerSave();
      writeLog('log-terminal', `[SYSTEM]: Removed feed source: ${removedSite}`, 'sys');
    });
  });
}

function addJobsite() {
  const input = document.getElementById('settings-jobsite-url');
  let url = input.value.trim();
  if (!url) return;
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;

  try {
    new URL(url);
  } catch {
    alert('Please enter a valid URL.');
    return;
  }

  if (state.jobsites.includes(url)) {
    alert('This jobsite link is already monitored.');
    return;
  }

  state.jobsites.push(url);
  input.value = '';
  renderJobsites();
  scheduleServerSave();
  writeLog('log-terminal', `[SYSTEM]: Added feed source: ${url}`, 'info');
  playNotificationSound('work');
}

// Tailored Resumes Cache UI (backed by Postgres)
function renderTailoredCache() {
  const countBadge = document.getElementById('tailored-cache-count');
  const cacheList = document.getElementById('tailored-cache-list');

  countBadge.innerText = `${state.tailoredCache.length} / 5 Stored`;
  cacheList.innerHTML = '';

  if (state.tailoredCache.length === 0) {
    cacheList.innerHTML = `<div style="text-align:center; color:var(--text-muted); font-size:0.75rem; padding:0.5rem 0;">No active tailored resumes cached</div>`;
    return;
  }

  [...state.tailoredCache].reverse().forEach((item) => {
    const div = document.createElement('div');
    div.className = 'cache-item';
    div.style = 'display:flex; justify-content:space-between; align-items:center; background:rgba(255,255,255,0.02); border:1px solid var(--border-color); border-radius:6px; padding:0.35rem 0.55rem; font-size:0.8rem; margin-bottom: 0.3rem;';
    div.innerHTML = `
      <div style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:200px; color:var(--text-secondary);" title="${escapeHTML(item.company)} - ${escapeHTML(item.title)}">
        <span style="font-weight:700; color:var(--secondary);">${escapeHTML(item.company)}</span>: ${escapeHTML(item.title)}
      </div>
      <div style="display:flex; gap:0.4rem;">
        <button class="btn btn-secondary btn-see-cache" data-id="${escapeHTML(item.jobId)}" style="padding:0.25rem 0.45rem; font-size:0.68rem; height:24px;">See</button>
        <button class="btn btn-secondary btn-download-cache" data-id="${escapeHTML(item.jobId)}" style="padding:0.25rem 0.45rem; font-size:0.68rem; height:24px;">PDF</button>
      </div>
    `;
    cacheList.appendChild(div);
  });

  cacheList.querySelectorAll('.btn-see-cache').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const jobId = e.currentTarget.getAttribute('data-id');
      let job = state.activeJobs.find((j) => j.id === jobId);
      if (!job) {
        const cachedItem = state.tailoredCache.find((c) => c.jobId === jobId);
        if (cachedItem) {
          job = {
            id: jobId,
            company: cachedItem.company,
            title: cachedItem.title,
            category: 'Saved Cache',
            location: 'Remote',
            salary: 'Listed on portal',
            description: 'Tailored resume loaded from your persistent cloud cache.',
            skills: ['ATS Optimized'],
            applyUrl: '',
            source: 'Cache',
            customQuestions: ['Standard Application Questions']
          };
          state.activeJobs.unshift(job);
          renderJobsFeedList();
        }
      }
      selectJob(jobId);
      document.querySelector('[data-tab="tab-tailor-diff"]').click();
      playNotificationSound('work');
    });
  });

  cacheList.querySelectorAll('.btn-download-cache').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const jobId = e.currentTarget.getAttribute('data-id');
      const cachedItem = state.tailoredCache.find((c) => c.jobId === jobId);
      if (!cachedItem) return;
      exportResumeAsPDF(cachedItem.tailoredText, cachedItem.company);
      playNotificationSound('work');
    });
  });
}

// Live Job Monitor Controls
function startMonitor() {
  if (!state.currentUser) return;
  state.monitorState = 'listening';
  syncMonitorButtonsUI();
  writeLog('log-terminal', '[SYSTEM]: Live remote job monitor started. Querying Remotive, Arbeitnow & ATS boards...', 'info');
  playNotificationSound('success');
  runScraperPulse(true);
  startScraperLoop();
}

function pauseMonitor() {
  state.monitorState = 'paused';
  syncMonitorButtonsUI();
  if (scraperTimer) {
    clearInterval(scraperTimer);
    scraperTimer = null;
  }
  writeLog('log-terminal', '[SYSTEM]: Job monitoring paused.', 'alert');
  playNotificationSound('work');
}

function stopMonitor() {
  state.monitorState = 'stopped';
  syncMonitorButtonsUI();
  if (scraperTimer) {
    clearInterval(scraperTimer);
    scraperTimer = null;
  }
  writeLog('log-terminal', '[SYSTEM]: Job monitoring stopped.', 'danger');
}

function startScraperLoop() {
  if (scraperTimer) clearInterval(scraperTimer);
  if (state.monitorState !== 'listening') return;
  scraperTimer = setInterval(() => {
    runScraperPulse(false);
  }, state.pollSpeed * 1000);
}

async function runScraperPulse(forceRefresh = false) {
  if (!state.currentUser || state.monitorState !== 'listening') return;
  await checkAndPerform24HourReset();

  try {
    writeLog('log-terminal', '[FEED]: Querying live remote job APIs...', 'sys');
    const data = await apiRequest(`/api/jobs${forceRefresh ? '?refresh=true' : ''}`);
    const liveJobs = Array.isArray(data.jobs) && data.jobs.length > 0 ? data.jobs : (window.mockJobs || []);
    const sourcesLabel = Array.isArray(data.sources) && data.sources.length > 0 ? data.sources.join(', ') : 'Backup Feed';

    state.liveJobPool = liveJobs;
    const seenIds = new Set(state.activeJobs.map((j) => j.id));
    const unseen = liveJobs.filter((j) => !seenIds.has(j.id));

    state.metrics.scanned += unseen.length > 0 ? Math.min(unseen.length, 12) : 0;
    updateMetricsUI();
    scheduleServerSave();

    writeLog('log-terminal', `[FEED]: Synced ${liveJobs.length} live remote openings from [${sourcesLabel}].`, 'info');

    // Evaluate up to 8 unseen live openings per pulse against exact + closely-related Target Job Titles
    const batch = unseen.slice(0, 8);
    let matchedCount = 0;
    let firstAutoApplyCandidate = null;

    for (const job of batch) {
      const matchesTitle = checkTitleMatch(job.title, state.profile.title);
      if (!matchesTitle) {
        job.skippedFilter = true;
        state.activeJobs.push(job);
        continue;
      }

      matchedCount++;
      job.skippedFilter = false;
      state.activeJobs.unshift(job);
      writeLog('log-terminal', `[MATCH]: [${job.source || 'Live'}] ${job.company} — ${job.title}`, 'success');

      if (!firstAutoApplyCandidate && !state.appliedJobs.includes(job.id) && isSectorAutoApplyEnabled(job.category)) {
        firstAutoApplyCandidate = job;
      }
    }

    if (batch.length > 0 && matchedCount === 0) {
      writeLog('log-terminal', `[FILTER]: Scanned ${batch.length} postings — none closely matched "${state.profile.title}".`, 'sys');
    }

    renderJobsFeedList();

    if (matchedCount > 0) {
      const topMatch = state.activeJobs.find((j) => !j.skippedFilter);
      if (topMatch) {
        triggerBrowserNotification(
          `${matchedCount} New Live Match${matchedCount > 1 ? 'es' : ''}`,
          `${topMatch.company}: ${topMatch.title} (${topMatch.location})`,
          topMatch
        );
      }
    }

    if (firstAutoApplyCandidate && !isAutoApplying) {
      writeLog('log-terminal', `[AUTO-APPLY]: Preparing tailored packet for ${firstAutoApplyCandidate.company} — ${firstAutoApplyCandidate.title}`, 'alert');
      executeAutoApplyWorkflow(firstAutoApplyCandidate);
    }
  } catch (err) {
    writeLog('log-terminal', `[FEED]: Error fetching live jobs (${err.message}).`, 'danger');
  }
}

function isSectorAutoApplyEnabled(category = '') {
  let key = 'btc';
  if (category.includes('Healthcare')) key = 'hlp';
  else if (category.includes('Big Tech')) key = 'btc';
  else if (category.includes('Consulting')) key = 'cps';
  else if (category.includes('Financial')) key = 'fsi';
  else if (category.includes('Manufacturing')) key = 'mrc';
  else if (category.includes('Data Centers')) key = 'tdi';
  return Boolean(state.autoApplySectors[key]);
}

// Exact & Semantic Closely-Related Title Matcher
function checkTitleMatch(jobTitle, targetTitlesString) {
  if (!targetTitlesString || targetTitlesString.trim() === '') return true;
  const targets = targetTitlesString.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (targets.length === 0) return true;

  const titleLower = String(jobTitle || '').toLowerCase();
  if (targets.some((target) => titleLower.includes(target))) return true;

  const stopwords = new Set([
    'and', 'or', 'to', 'for', 'with', 'in', 'of', 'at', 'on', 'a', 'an', 'the',
    'senior', 'junior', 'mid', 'lead', 'principal', 'associate', 'staff', 'role',
    'position', 'job', 'level', 'i', 'ii', 'iii', 'iv', 'remote', 'global', 'usa'
  ]);

  const getSignificantTokens = (text) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length > 2 && !stopwords.has(t));

  const jobTokens = getSignificantTokens(titleLower);
  if (jobTokens.length === 0) return false;

  const synonyms = {
    engineer: ['developer', 'programmer', 'architect', 'coder', 'specialist', 'technologist'],
    developer: ['engineer', 'programmer', 'architect', 'coder', 'specialist'],
    software: ['fullstack', 'full', 'backend', 'frontend', 'application', 'platform', 'systems'],
    devops: ['sre', 'sysadmin', 'infrastructure', 'cloud', 'operations', 'platform'],
    sre: ['devops', 'sysadmin', 'infrastructure', 'cloud', 'operations', 'reliability'],
    cloud: ['infrastructure', 'devops', 'sre', 'aws', 'gcp', 'azure', 'solutions'],
    solutions: ['cloud', 'architect', 'enterprise', 'systems', 'technical'],
    architect: ['engineer', 'developer', 'solutions', 'systems', 'cloud'],
    data: ['analytics', 'ml', 'ai', 'science', 'scientist', 'analyst', 'database'],
    manager: ['director', 'lead', 'head', 'vp', 'chief', 'supervisor'],
    frontend: ['web', 'ui', 'ux', 'javascript', 'react', 'typescript'],
    backend: ['server', 'api', 'systems', 'node', 'python', 'java', 'golang']
  };

  const expandedJobTokens = new Set(jobTokens);
  jobTokens.forEach((token) => {
    if (synonyms[token]) synonyms[token].forEach((syn) => expandedJobTokens.add(syn));
  });

  for (const target of targets) {
    const targetTokens = getSignificantTokens(target);
    if (targetTokens.length === 0) continue;

    let matches = 0;
    targetTokens.forEach((tToken) => {
      if (expandedJobTokens.has(tToken)) {
        matches++;
      } else {
        const targetSyns = synonyms[tToken] || [];
        if (targetSyns.some((syn) => expandedJobTokens.has(syn))) matches++;
      }
    });

    const ratio = matches / targetTokens.length;
    if (ratio >= 0.6 || (targetTokens.length === 1 && matches >= 1)) return true;
  }

  return false;
}

// Feed List & Selection
function renderJobsFeedList() {
  const container = document.getElementById('feed-list');
  const counter = document.getElementById('job-feed-count');
  const visibleJobs = state.activeJobs.filter((j) => !j.skippedFilter);

  if (visibleJobs.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon font-mono">∅</div>
        <p>No matched live jobs yet. Click Start (▶) to fetch remote openings.</p>
      </div>
    `;
    counter.innerText = '0 Jobs';
    return;
  }

  counter.innerText = `${visibleJobs.length} Jobs`;
  container.innerHTML = '';

  visibleJobs.forEach((job) => {
    const isApplied = state.appliedJobs.includes(job.id);
    const card = document.createElement('div');
    card.className = `job-card ${state.selectedJobId === job.id ? 'active' : ''}`;
    card.setAttribute('data-id', job.id);

    card.innerHTML = `
      <div class="job-card-header">
        <span class="company-lbl">${escapeHTML(job.company)}</span>
        <span class="salary-tag font-mono">${escapeHTML(job.source || 'Live')}</span>
      </div>
      <div class="job-title-lbl">${escapeHTML(job.title)}</div>
      <div class="job-meta-row">
        <span>📍 ${escapeHTML(job.location || 'Remote')}</span>
        <span class="sector-tag" title="${escapeHTML(job.category)}">${escapeHTML(job.category)}</span>
      </div>
      ${isApplied ? '<span class="applied-stamp">Applied</span>' : ''}
    `;

    card.addEventListener('click', () => selectJob(job.id));
    container.appendChild(card);
  });
}

function selectJob(jobId) {
  state.selectedJobId = jobId;
  renderJobsFeedList();

  const job = state.activeJobs.find((j) => j.id === jobId);
  if (!job) return;

  document.getElementById('tailor-job-title').innerText = `${job.company} - ${job.title}`;
  document.getElementById('btn-tailor-selected').removeAttribute('disabled');

  const portalLinkHtml = job.applyUrl
    ? `<div style="margin-bottom:0.8rem;"><a href="${escapeHTML(job.applyUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--secondary); font-size:0.8rem; font-weight:600; text-decoration:underline;">View Official Job Posting (${escapeHTML(job.source || 'Portal')}) ↗</a></div>`
    : '';

  document.getElementById('diff-original').innerHTML = `
    ${portalLinkHtml}
    <div style="font-weight:700; color:var(--text-primary); margin-bottom:0.5rem;">Job Description Context:</div>
    <div style="font-size:0.78rem; line-height:1.5; color:var(--text-secondary); background:rgba(255,255,255,0.01); padding:0.6rem; border-radius:6px; border:1px solid var(--border-color); margin-bottom:1rem; white-space:pre-wrap; max-height:220px; overflow-y:auto;">${escapeHTML(job.description || '')}</div>
    <div style="font-weight:700; color:var(--text-primary); margin-bottom:0.5rem;">Detected Skills:</div>
    <div style="display:flex; flex-wrap:wrap; gap:0.4rem; margin-bottom:1rem;">
      ${(job.skills || []).map((s) => `<span class="badge" style="background:var(--secondary-glow); color:var(--secondary); border-color:rgba(190,95,50,0.15);">${escapeHTML(s)}</span>`).join('')}
    </div>
    <hr style="border:0; border-top:1px solid var(--border-color); margin-bottom:1rem;">
    <div class="diff-placeholder">Ready to tailor your base resume for this role. Click "Tailor Resume" to run.</div>
  `;

  const cachedResume = state.tailoredCache.find((c) => c.jobId === jobId);
  if (cachedResume) {
    renderDiffVisuals(state.profile.resume, cachedResume.tailoredText);
    document.getElementById('btn-export-pdf').removeAttribute('disabled');
    document.getElementById('btn-apply-now').removeAttribute('disabled');
  } else {
    document.getElementById('diff-tailored').innerHTML = `
      <div class="diff-placeholder">Click "Tailor Resume" to run AI optimization for ${escapeHTML(job.company)}.</div>
    `;
    document.getElementById('btn-export-pdf').setAttribute('disabled', 'true');
    document.getElementById('btn-apply-now').setAttribute('disabled', 'true');
  }
}

// Event Listeners
function setupEventListeners() {
  // Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const tabId = e.currentTarget.getAttribute('data-tab');
      const panel = e.currentTarget.closest('.panel-card');
      panel.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      panel.querySelectorAll('.tab-content').forEach((c) => c.classList.remove('active'));
      e.currentTarget.classList.add('active');
      document.getElementById(tabId).classList.add('active');
    });
  });

  // Theme Toggle
  document.getElementById('btn-theme-toggle').addEventListener('click', () => {
    applyTheme(state.theme === 'light' ? 'dark' : 'light');
    scheduleServerSave();
    playNotificationSound('work');
  });

  // Settings Modal
  document.getElementById('btn-settings').addEventListener('click', () => {
    loadServerStatus();
    document.getElementById('settings-modal').style.display = 'flex';
  });
  document.getElementById('btn-close-settings').addEventListener('click', () => {
    document.getElementById('settings-modal').style.display = 'none';
  });
  document.getElementById('btn-save-settings').addEventListener('click', saveSettings);
  document.getElementById('btn-add-jobsite').addEventListener('click', addJobsite);
  document.getElementById('btn-logout').addEventListener('click', handleLogOut);
  document.getElementById('settings-poll-speed').addEventListener('input', (e) => {
    document.getElementById('settings-poll-speed-val').innerText = `${e.target.value}s`;
  });

  // Auth Listeners
  document.getElementById('btn-submit-signup').addEventListener('click', handleSignUp);
  document.getElementById('btn-submit-verify').addEventListener('click', handleVerification);
  document.getElementById('btn-submit-login').addEventListener('click', handleLogin);
  document.getElementById('link-goto-login').addEventListener('click', (e) => {
    e.preventDefault();
    switchAuthPane('pane-login', 'Welcome back! Log in to your account');
  });
  document.getElementById('link-goto-signup').addEventListener('click', (e) => {
    e.preventDefault();
    switchAuthPane('pane-signup', 'Create your account to start tracking live remote roles');
  });
  document.getElementById('link-verify-back').addEventListener('click', (e) => {
    e.preventDefault();
    switchAuthPane('pane-signup', 'Create your account to start tracking live remote roles');
  });
  document.getElementById('link-resend-code').addEventListener('click', handleResendCode);

  // Profile Inputs (synced to Postgres with debounce)
  document.getElementById('profile-name').addEventListener('input', (e) => {
    state.profile.name = e.target.value;
    scheduleServerSave();
  });
  document.getElementById('profile-title').addEventListener('input', (e) => {
    state.profile.title = e.target.value;
    scheduleServerSave();
  });
  document.getElementById('base-resume-text').addEventListener('input', (e) => {
    state.profile.resume = e.target.value;
    scheduleServerSave();
  });

  // File Dropzones
  setupFileDropzone('resume-dropzone', 'upload-resume-file', 'resume-file-info', (text, name) => {
    state.profile.resume = text;
    document.getElementById('base-resume-text').value = text;
    document.getElementById('resume-file-info').innerHTML = `✅ Parsed file: <strong>${escapeHTML(name)}</strong>`;
    scheduleServerSave();
    writeLog('log-terminal', `[SYSTEM]: Parsed custom resume file: ${name}`, 'sys');
    playNotificationSound('success');
  });

  setupFileDropzone('jd-dropzone', 'upload-jd-file', 'jd-file-info', (text, name) => {
    document.getElementById('manual-jd-text').value = text;
    document.getElementById('jd-file-info').innerHTML = `✅ Parsed file: <strong>${escapeHTML(name)}</strong>`;
    writeLog('log-terminal', `[SYSTEM]: Parsed custom Job Description: ${name}`, 'sys');
    playNotificationSound('success');
  });

  // Action Buttons
  document.getElementById('btn-notifications').addEventListener('click', requestNotificationPermission);
  document.getElementById('btn-test-notification').addEventListener('click', () => {
    triggerBrowserNotification('AutoApply Test', 'Desktop notifications are working properly.');
  });
  document.getElementById('btn-tailor-selected').addEventListener('click', () => {
    const job = state.activeJobs.find((j) => j.id === state.selectedJobId);
    if (job) runResumeTailoring(job);
  });
  document.getElementById('btn-tailor-manual').addEventListener('click', runManualJobTailoring);
  document.getElementById('btn-apply-now').addEventListener('click', () => {
    const job = state.activeJobs.find((j) => j.id === state.selectedJobId);
    if (job) executeAutoApplyWorkflow(job);
  });
  document.getElementById('btn-export-pdf').addEventListener('click', downloadTailoredPDF);

  // Monitor Controls
  document.getElementById('btn-start-monitor').addEventListener('click', startMonitor);
  document.getElementById('btn-pause-monitor').addEventListener('click', pauseMonitor);
  document.getElementById('btn-stop-monitor').addEventListener('click', stopMonitor);
}

// File Upload & Parsing
function setupFileDropzone(dropzoneId, inputId, infoId, callback) {
  const dropzone = document.getElementById(dropzoneId);
  const input = document.getElementById(inputId);

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.style.borderColor = 'var(--secondary)';
  });
  dropzone.addEventListener('dragleave', () => {
    dropzone.style.borderColor = 'var(--border-color)';
  });
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.style.borderColor = 'var(--border-color)';
    if (e.dataTransfer.files.length > 0) handleUploadedFile(e.dataTransfer.files[0], infoId, callback);
  });
  input.addEventListener('change', (e) => {
    if (e.target.files.length > 0) handleUploadedFile(e.target.files[0], infoId, callback);
  });
}

function handleUploadedFile(file, infoId, callback) {
  const info = document.getElementById(infoId);
  info.innerText = `Reading file ${file.name}...`;
  const extension = file.name.split('.').pop().toLowerCase();

  if (extension === 'txt') {
    const reader = new FileReader();
    reader.onload = (e) => callback(e.target.result, file.name);
    reader.readAsText(file);
  } else if (extension === 'docx') {
    const reader = new FileReader();
    reader.onload = (e) => {
      mammoth.extractRawText({ arrayBuffer: e.target.result })
        .then((result) => callback(result.value, file.name))
        .catch(() => {
          info.innerText = 'Error parsing docx file.';
        });
    };
    reader.readAsArrayBuffer(file);
  } else if (extension === 'pdf') {
    const reader = new FileReader();
    reader.onload = (e) => {
      const typedarray = new Uint8Array(e.target.result);
      pdfjsLib.getDocument(typedarray).promise.then((pdf) => {
        const countPromises = [];
        for (let j = 1; j <= pdf.numPages; j++) {
          countPromises.push(
            pdf.getPage(j).then((p) =>
              p.getTextContent().then((textContent) => textContent.items.map((s) => s.str).join(' '))
            )
          );
        }
        Promise.all(countPromises).then((texts) => callback(texts.join('\n'), file.name));
      }).catch(() => {
        info.innerText = 'Error parsing pdf file.';
      });
    };
    reader.readAsArrayBuffer(file);
  } else {
    info.innerText = 'Unsupported file format. Please upload .txt, .docx, or .pdf';
  }
}

// Settings Save
async function saveSettings() {
  state.sessionApiKey = document.getElementById('settings-api-key').value.trim();
  state.notificationEmail = document.getElementById('settings-notification-email').value.trim() || (state.currentUser ? state.currentUser.email : '');
  state.pollSpeed = parseInt(document.getElementById('settings-poll-speed').value, 10) || 30;
  state.autoApplySectors = {
    hlp: document.getElementById('toggle-hlp').checked,
    btc: document.getElementById('toggle-btc').checked,
    cps: document.getElementById('toggle-cps').checked,
    fsi: document.getElementById('toggle-fsi').checked,
    mrc: document.getElementById('toggle-mrc').checked,
    tdi: document.getElementById('toggle-tdi').checked
  };

  await persistStateToServer();
  startScraperLoop();
  document.getElementById('settings-modal').style.display = 'none';
  writeLog('log-terminal', `[SYSTEM]: Settings saved to cloud database. Poll interval: ${state.pollSpeed}s.`, 'sys');
  playNotificationSound('success');
}

// Server-Side Resume Tailoring Engine
async function runResumeTailoring(job) {
  if (!state.profile.resume.trim()) {
    alert('Please upload or paste your base resume in the Resume Manager first.');
    return null;
  }

  writeLog('log-terminal', `[AI ENGINE]: Tailoring resume server-side for ${job.title} at ${job.company}...`, 'alert');
  document.getElementById('diff-tailored').innerHTML = `
    <div class="diff-placeholder">
      <div style="font-size:2rem; animation: state-flash 1s infinite alternate; margin-bottom:1rem;">🤖</div>
      Running Server-Side AI Tailoring Engine...
    </div>
  `;

  try {
    const result = await apiRequest('/api/tailor', {
      method: 'POST',
      body: JSON.stringify({
        job,
        resumeText: state.profile.resume,
        userApiKey: state.sessionApiKey || undefined
      })
    });

    state.tailoredCache = result.tailoredCache || state.tailoredCache;
    state.metrics = result.metrics || state.metrics;
    updateMetricsUI();
    renderTailoredCache();

    if (result.evicted) {
      writeLog('log-terminal', `[CACHE]: Full (5). Evicted oldest resume: ${result.evicted.company} - ${result.evicted.title}`, 'alert');
    }

    renderDiffVisuals(state.profile.resume, result.tailoredResume);
    document.getElementById('btn-export-pdf').removeAttribute('disabled');
    document.getElementById('btn-apply-now').removeAttribute('disabled');
    writeLog('log-terminal', `[AI ENGINE]: Completed (${result.engine}). ${result.changesMadeSummary}`, 'success');
    playNotificationSound('success');
    return result.tailoredResume;
  } catch (err) {
    document.getElementById('diff-tailored').innerHTML = `<div class="diff-placeholder">Tailoring error: ${escapeHTML(err.message)}</div>`;
    writeLog('log-terminal', `[AI ENGINE]: Error — ${err.message}`, 'danger');
    return null;
  }
}

// Manual Job Upload Tailoring
function runManualJobTailoring() {
  const company = document.getElementById('manual-company').value.trim() || 'Custom Company';
  const role = document.getElementById('manual-role').value.trim() || 'Custom Remote Role';
  const category = document.getElementById('manual-category').value;
  const jdText = document.getElementById('manual-jd-text').value.trim();

  if (!jdText) {
    alert('Please enter or upload a Job Description to tailor.');
    return;
  }

  const manualJob = {
    id: `manual-${Date.now()}`,
    company,
    title: role,
    category,
    location: 'Remote',
    salary: 'Contract / Full-time',
    description: jdText,
    skills: extractKeywordsFromText(jdText),
    applyUrl: '',
    source: 'Manual',
    customQuestions: [
      `Why do you want to work at ${company}?`,
      'Explain your experience related to the job requirements.'
    ]
  };

  state.activeJobs.unshift(manualJob);
  renderJobsFeedList();
  document.querySelector('[data-tab="tab-tailor-diff"]').click();
  selectJob(manualJob.id);
  runResumeTailoring(manualJob);
}

function extractKeywordsFromText(text) {
  const commonTech = ['React', 'TypeScript', 'Node.js', 'Python', 'AWS', 'GCP', 'Azure', 'Kubernetes', 'Docker', 'Go', 'Terraform', 'SQL', 'PostgreSQL', 'Fintech', 'HIPAA', 'Consulting'];
  const matched = commonTech.filter((tech) => new RegExp(`\\b${tech.replace('.', '\\.')}\\b`, 'i').test(text));
  return matched.length > 0 ? matched : ['Software Delivery', 'Systems Design'];
}

// Side-by-Side Diff Visualizer
function renderDiffVisuals(originalText, tailoredText) {
  const origPane = document.getElementById('diff-original');
  const tailPane = document.getElementById('diff-tailored');
  const origLines = String(originalText || '').split('\n');
  const tailLines = String(tailoredText || '').split('\n');

  origPane.innerHTML = '';
  tailPane.innerHTML = '';

  origLines.forEach((line) => {
    const div = document.createElement('div');
    div.style.minHeight = '1.3rem';
    const lineClean = line.trim();
    const wasModified = lineClean && !tailLines.some((l) => l.trim() === lineClean);
    if (wasModified && lineClean.startsWith('-')) {
      div.innerHTML = `<span class="diff-del">${escapeHTML(line)}</span>`;
    } else {
      div.innerText = line;
    }
    origPane.appendChild(div);
  });

  tailLines.forEach((line) => {
    const div = document.createElement('div');
    div.style.minHeight = '1.3rem';
    const lineClean = line.trim();
    const isNew = lineClean && !origLines.some((l) => l.trim() === lineClean);
    if (isNew && lineClean.startsWith('-')) {
      div.innerHTML = `<span class="diff-add">${escapeHTML(line)}</span>`;
    } else {
      div.innerText = line;
    }
    tailPane.appendChild(div);
  });
}

function escapeHTML(str) {
  return String(str || '').replace(/[&<>'"]/g, (tag) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;'
  }[tag] || tag));
}

// Pure JS standards-compliant PDF 1.4 generator
function buildResumePDFBlob(text) {
  const sanitizePdfText = (str) =>
    str
      .replace(/[^\x20-\x7E]/g, (ch) => {
        const map = { '\u2013': '-', '\u2014': '-', '\u2018': "'", '\u2019': "'", '\u201C': '"', '\u201D': '"', '\u2022': '-' };
        return map[ch] || ' ';
      })
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');

  const wrapLine = (line, maxChars = 88) => {
    if (!line) return [''];
    if (line.length <= maxChars) return [line];
    const words = line.split(/\s+/);
    const wrapped = [];
    let current = '';
    for (const word of words) {
      if (!current) current = word;
      else if (current.length + 1 + word.length <= maxChars) current += ' ' + word;
      else {
        wrapped.push(current);
        current = word;
      }
    }
    if (current) wrapped.push(current);
    return wrapped;
  };

  const wrappedLines = [];
  String(text || '').split(/\r?\n/).forEach((rawLine) => {
    const isHeading = rawLine.trim().length > 0 && rawLine.trim() === rawLine.trim().toUpperCase() && /[A-Z]{3,}/.test(rawLine);
    wrapLine(rawLine, isHeading ? 76 : 88).forEach((l) => wrappedLines.push({ text: l, isHeading }));
  });

  const linesPerPage = 48;
  const pages = [];
  for (let i = 0; i < wrappedLines.length; i += linesPerPage) {
    pages.push(wrappedLines.slice(i, i + linesPerPage));
  }
  if (pages.length === 0) pages.push([{ text: '', isHeading: false }]);

  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };

  addObj('');
  addObj('');
  const fontRegularId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');

  const pageIds = [];
  pages.forEach((pageLines) => {
    const streamCmds = ['BT', '50 742 Td'];
    pageLines.forEach((entry, idx) => {
      const fontKey = entry.isHeading ? '/F2' : '/F1';
      const fontSize = entry.isHeading ? 11 : 10;
      if (idx > 0) streamCmds.push('0 -14.5 Td');
      streamCmds.push(`${fontKey} ${fontSize} Tf (${sanitizePdfText(entry.text)}) Tj`);
    });
    streamCmds.push('ET');
    const streamStr = streamCmds.join('\n');
    const contentId = addObj(`<< /Length ${streamStr.length} >>\nstream\n${streamStr}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  });

  objects[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((objBody, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${objBody}\nendobj\n`;
  });

  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;
  return new Blob([pdf], { type: 'application/pdf' });
}

function exportResumeAsPDF(text, company) {
  const safeName = (state.profile.name || 'Candidate').replace(/[^a-zA-Z0-9_-]+/g, '_');
  const safeCompany = (company || 'Company').replace(/[^a-zA-Z0-9_-]+/g, '_');
  const fileName = `${safeName}_Resume_${safeCompany}.pdf`;
  const blob = buildResumePDFBlob(text);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  writeLog('log-terminal', `[SYSTEM]: Exported tailored PDF resume: ${fileName}`, 'sys');
}

function downloadTailoredPDF() {
  const job = state.activeJobs.find((j) => j.id === state.selectedJobId);
  if (!job) return;
  const cachedItem = state.tailoredCache.find((c) => c.jobId === job.id);
  if (!cachedItem) return;
  exportResumeAsPDF(cachedItem.tailoredText, job.company);
}

// Application Packet Preparation, Cloud Persistence & Official Portal Launch
async function executeAutoApplyWorkflow(job) {
  if (isAutoApplying) return;
  isAutoApplying = true;

  try {
    document.querySelector('[data-tab="tab-apply-agent"]').click();
    const terminal = document.getElementById('apply-terminal');
    terminal.innerHTML = '';

    const agentStateDot = document.getElementById('agent-state-dot');
    const agentStateText = document.getElementById('agent-state-text');
    agentStateDot.className = 'state-dot state-working';
    agentStateText.innerText = 'PREPARING PACKET';

    writeLog('apply-terminal', `[AGENT]: Preparing application packet for ${job.company} — ${job.title}...`, 'info');
    playNotificationSound('work');

    let cachedItem = state.tailoredCache.find((c) => c.jobId === job.id);
    let tailoredText = cachedItem ? cachedItem.tailoredText : null;

    if (!tailoredText) {
      writeLog('apply-terminal', '[AGENT]: Running server-side resume tailoring first...', 'sys');
      tailoredText = await runResumeTailoring(job);
      if (!tailoredText) {
        agentStateDot.className = 'state-dot state-idle';
        agentStateText.innerText = 'STANDBY';
        return;
      }
    }

    // Calculate real skill overlap ratio
    const skills = Array.isArray(job.skills) ? job.skills : [];
    const matchedSkills = skills.filter((s) => tailoredText.toLowerCase().includes(String(s).toLowerCase()));
    const ratio = skills.length > 0 ? Math.min(99, Math.round((matchedSkills.length / skills.length) * 100)) : 85;
    document.getElementById('agent-skills-ratio').innerText = `${ratio}%`;
    writeLog('apply-terminal', `[AGENT]: Verified ATS skill alignment: ${ratio}% (${matchedSkills.length}/${skills.length} skills matched).`, 'info');

    writeLog('apply-terminal', '[AGENT]: Persisting application record to PostgreSQL & dispatching receipt email...', 'sys');
    const res = await apiRequest('/api/applications', {
      method: 'POST',
      body: JSON.stringify({ job, tailoredText })
    });

    state.tailoredCache = res.tailoredCache || [];
    state.applications = res.applications || [];
    state.appliedJobs = res.appliedJobIds || [];
    state.metrics = res.metrics || state.metrics;

    updateMetricsUI();
    renderJobsFeedList();
    renderTailoredCache();

    agentStateDot.className = 'state-dot state-success';
    agentStateText.innerText = 'PACKET READY';

    if (res.emailResult?.delivered) {
      writeLog('apply-terminal', `[AGENT]: Transactional receipt email delivered via ${res.emailResult.provider}.`, 'success');
    } else {
      writeLog('apply-terminal', `[AGENT]: Application saved in cloud database. (Add RESEND_API_KEY in Railway to enable automatic receipt emails.)`, 'info');
    }

    if (job.applyUrl) {
      writeLog('apply-terminal', `[AGENT]: Official portal ready: ${job.applyUrl}`, 'success');
    }

    // Update Submission Details card
    document.getElementById('apply-submission-card').style.display = 'block';
    document.getElementById('sub-val-company').innerText = job.company;
    document.getElementById('sub-val-role').innerText = job.title;
    document.getElementById('sub-val-time').innerText = new Date().toLocaleTimeString();
    document.getElementById('sub-val-questions').innerText = (job.customQuestions || []).length;

    const portalBtn = document.getElementById('btn-open-portal');
    if (job.applyUrl) {
      portalBtn.href = job.applyUrl;
      portalBtn.style.display = 'inline-block';
    } else {
      portalBtn.style.display = 'none';
    }

    const receiptRecipient = state.notificationEmail || (state.currentUser ? state.currentUser.email : '');
    const subject = encodeURIComponent(`AutoApply AI Receipt: ${job.title} at ${job.company}`);
    const body = encodeURIComponent(`Company: ${job.company}\nRole: ${job.title}\nPortal: ${job.applyUrl || 'N/A'}\n\nTailored Resume:\n${tailoredText}`);
    document.getElementById('btn-compose-email').onclick = () => {
      if (!receiptRecipient) {
        alert('Please set a Receipt Notification Email in Settings first.');
        return;
      }
      window.location.href = `mailto:${receiptRecipient}?subject=${subject}&body=${body}`;
    };

    writeLog('log-terminal', `[APPLIED]: Recorded ${job.title} at ${job.company} & evicted from active 5-resume cache.`, 'success');
    playNotificationSound('success');
  } catch (err) {
    writeLog('apply-terminal', `[AGENT]: Error — ${err.message}`, 'danger');
  } finally {
    isAutoApplying = false;
  }
}

// Terminal Log Helper
function writeLog(terminalId, message, type = 'sys') {
  const terminal = document.getElementById(terminalId);
  if (!terminal) return;
  const row = document.createElement('div');
  row.className = `log-row ${type}`;
  const time = new Date().toLocaleTimeString([], { hour12: false });
  row.innerText = `[${time}] ${message}`;
  terminal.appendChild(row);
  terminal.scrollTop = terminal.scrollHeight;
  while (terminal.children.length > 200) {
    terminal.removeChild(terminal.firstChild);
  }
}

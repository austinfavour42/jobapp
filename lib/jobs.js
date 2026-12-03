const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const sourceCache = new Map(); // cacheKey -> { expiresAt, jobs }

const COMMON_SKILLS = [
  'JavaScript', 'TypeScript', 'React', 'Node.js', 'Python', 'Go', 'Java', 'SQL', 'PostgreSQL',
  'AWS', 'GCP', 'Azure', 'Kubernetes', 'Docker', 'Terraform', 'GraphQL', 'REST', 'CI/CD',
  'Machine Learning', 'AI', 'Data Engineering', 'Cybersecurity', 'HIPAA', 'Fintech', 'Salesforce',
  'Product Management', 'DevOps', 'SRE', 'Linux', 'Figma', 'Next.js', 'Rust', 'C++'
];

function stripHtml(html) {
  if (!html) return '';
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function classifySector(title, company, rawCategory, description) {
  const text = `${title} ${company} ${rawCategory} ${description.slice(0, 400)}`.toLowerCase();
  if (/\b(health|medical|clinical|pharma|bio|hipaa|hospital|patient|life science|public sector|gov)\b/.test(text)) {
    return 'Healthcare, Life Sciences & Public Sector';
  }
  if (/\b(bank|fintech|finance|financial|insurance|payments|trading|credit|wealth|crypto|accounting)\b/.test(text)) {
    return 'Financial Services & Insurance';
  }
  if (/\b(consult|advisory|agency|professional services|transformation|strategy|audit|legal)\b/.test(text)) {
    return 'Consulting & Professional Services';
  }
  if (/\b(retail|ecommerce|e-commerce|supply chain|manufactur|consumer|logistics|commerce)\b/.test(text)) {
    return 'Manufacturing, Retail & Consumer';
  }
  if (/\b(data center|infrastructure|devops|sre|network|security|telecom|hardware|embedded|systems)\b/.test(text)) {
    return 'Technology, Data Centers & Infrastructure';
  }
  return 'Big Tech, Cloud & Enterprise Platforms';
}

function extractSkills(rawTags, title, description) {
  const found = new Set();
  if (Array.isArray(rawTags)) {
    rawTags.forEach((t) => {
      const clean = String(t || '').trim();
      if (clean && clean.length <= 28) found.add(clean);
    });
  }
  const haystack = `${title} ${description.slice(0, 2000)}`;
  for (const skill of COMMON_SKILLS) {
    if (found.size >= 8) break;
    const escaped = skill.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(haystack)) {
      found.add(skill);
    }
  }
  if (found.size === 0) found.add('Remote Collaboration');
  return Array.from(found).slice(0, 8);
}

async function fetchJsonWithTimeout(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'AutoApply-AI/2.0 (Remote Job Aggregator)',
        Accept: 'application/json'
      }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function cachedFetch(key, fetcher, forceRefresh = false) {
  const now = Date.now();
  const hit = sourceCache.get(key);
  if (!forceRefresh && hit && hit.expiresAt > now) {
    return hit.jobs;
  }
  try {
    const jobs = await fetcher();
    sourceCache.set(key, { expiresAt: now + CACHE_TTL_MS, jobs });
    return jobs;
  } catch (err) {
    console.warn(`[JOBS]: Upstream feed ${key} failed (${err.message})`);
    return hit ? hit.jobs : [];
  }
}

async function fetchRemotiveJobs(forceRefresh) {
  return cachedFetch(
    'remotive',
    async () => {
      const data = await fetchJsonWithTimeout('https://remotive.com/api/remote-jobs?limit=50');
      const rawJobs = Array.isArray(data.jobs) ? data.jobs : [];
      return rawJobs.map((j) => {
        const desc = stripHtml(j.description).slice(0, 2500);
        return {
          id: `remotive-${j.id}`,
          company: j.company_name || 'Remote Company',
          title: j.title || 'Remote Role',
          category: classifySector(j.title || '', j.company_name || '', j.category || '', desc),
          location: j.candidate_required_location || 'Remote',
          salary: j.salary && String(j.salary).trim() ? String(j.salary).trim() : 'Salary listed on portal',
          description: desc || 'See official job posting for full details.',
          skills: extractSkills(j.tags, j.title || '', desc),
          applyUrl: j.url || '',
          source: 'Remotive',
          publishedAt: j.publication_date || '',
          customQuestions: [
            `Why are you interested in the ${j.title || 'role'} position at ${j.company_name || 'this company'}?`,
            'Share a relevant project that demonstrates your fit for the core requirements.'
          ]
        };
      });
    },
    forceRefresh
  );
}

async function fetchArbeitnowJobs(forceRefresh) {
  return cachedFetch(
    'arbeitnow',
    async () => {
      const data = await fetchJsonWithTimeout('https://www.arbeitnow.com/api/job-board-api');
      const rawJobs = Array.isArray(data.data) ? data.data : [];
      return rawJobs
        .filter((j) => j.remote || /remote/i.test(String(j.location || '')))
        .slice(0, 35)
        .map((j) => {
          const desc = stripHtml(j.description).slice(0, 2500);
          return {
            id: `arbeitnow-${j.slug}`,
            company: j.company_name || 'Remote Company',
            title: j.title || 'Remote Role',
            category: classifySector(j.title || '', j.company_name || '', (j.tags || []).join(' '), desc),
            location: j.location || 'Remote',
            salary: 'Competitive / Listed on portal',
            description: desc || 'See official job posting for full details.',
            skills: extractSkills(j.tags, j.title || '', desc),
            applyUrl: j.url || '',
            source: 'Arbeitnow',
            publishedAt: j.created_at ? new Date(j.created_at * 1000).toISOString() : '',
            customQuestions: [
              `What draws you to ${j.company_name || 'this organization'}?`,
              'Outline your experience working effectively in a remote engineering or operations team.'
            ]
          };
        });
    },
    forceRefresh
  );
}

async function fetchGreenhouseBoard(slug, forceRefresh) {
  return cachedFetch(
    `greenhouse:${slug}`,
    async () => {
      const data = await fetchJsonWithTimeout(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`);
      const rawJobs = Array.isArray(data.jobs) ? data.jobs : [];
      const companyDisplay = slug.charAt(0).toUpperCase() + slug.slice(1);
      return rawJobs
        .filter((j) => /remote/i.test(`${j.location?.name || ''} ${j.title || ''}`))
        .slice(0, 15)
        .map((j) => {
          const desc = stripHtml(j.content).slice(0, 2500);
          return {
            id: `gh-${slug}-${j.id}`,
            company: companyDisplay,
            title: j.title || 'Remote Role',
            category: classifySector(j.title || '', companyDisplay, '', desc),
            location: j.location?.name || 'Remote',
            salary: 'Listed on Greenhouse portal',
            description: desc || 'See Greenhouse posting for full requirements.',
            skills: extractSkills([], j.title || '', desc),
            applyUrl: j.absolute_url || '',
            source: `Greenhouse (${companyDisplay})`,
            publishedAt: j.updated_at || '',
            customQuestions: [
              `Why do you want to join ${companyDisplay}?`,
              'Highlight measurable outcomes from your recent experience matching this role.'
            ]
          };
        });
    },
    forceRefresh
  );
}

async function fetchLeverBoard(slug, forceRefresh) {
  return cachedFetch(
    `lever:${slug}`,
    async () => {
      const rawJobs = await fetchJsonWithTimeout(`https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`);
      if (!Array.isArray(rawJobs)) return [];
      const companyDisplay = slug.charAt(0).toUpperCase() + slug.slice(1);
      return rawJobs
        .filter((j) => /remote/i.test(`${j.categories?.location || ''} ${j.workplaceType || ''} ${j.text || ''}`))
        .slice(0, 15)
        .map((j) => {
          const desc = stripHtml(j.descriptionPlain || j.description || '').slice(0, 2500);
          return {
            id: `lever-${slug}-${j.id}`,
            company: companyDisplay,
            title: j.text || 'Remote Role',
            category: classifySector(j.text || '', companyDisplay, j.categories?.team || '', desc),
            location: j.categories?.location || 'Remote',
            salary: 'Listed on Lever portal',
            description: desc || 'See Lever posting for full requirements.',
            skills: extractSkills([], j.text || '', desc),
            applyUrl: j.hostedUrl || j.applyUrl || '',
            source: `Lever (${companyDisplay})`,
            publishedAt: j.createdAt ? new Date(j.createdAt).toISOString() : '',
            customQuestions: [
              `Why are you excited about ${companyDisplay}?`,
              'Describe how your skills align with this team.'
            ]
          };
        });
    },
    forceRefresh
  );
}

function parseCustomBoards(jobsites = []) {
  const greenhouseSlugs = [];
  const leverSlugs = [];
  for (const site of jobsites) {
    const str = String(site || '').trim();
    const ghMatch = str.match(/boards\.greenhouse\.io\/([a-zA-Z0-9_-]+)/i);
    if (ghMatch && !greenhouseSlugs.includes(ghMatch[1].toLowerCase())) {
      greenhouseSlugs.push(ghMatch[1].toLowerCase());
    }
    const leverMatch = str.match(/jobs\.lever\.co\/([a-zA-Z0-9_-]+)/i);
    if (leverMatch && !leverSlugs.includes(leverMatch[1].toLowerCase())) {
      leverSlugs.push(leverMatch[1].toLowerCase());
    }
  }
  return {
    greenhouseSlugs: greenhouseSlugs.slice(0, 4),
    leverSlugs: leverSlugs.slice(0, 4)
  };
}

async function fetchLiveJobs({ jobsites = [], forceRefresh = false } = {}) {
  const { greenhouseSlugs, leverSlugs } = parseCustomBoards(jobsites);

  const tasks = [
    fetchRemotiveJobs(forceRefresh),
    fetchArbeitnowJobs(forceRefresh),
    ...greenhouseSlugs.map((slug) => fetchGreenhouseBoard(slug, forceRefresh)),
    ...leverSlugs.map((slug) => fetchLeverBoard(slug, forceRefresh))
  ];

  const settled = await Promise.all(tasks);
  const dedup = new Map();
  const sources = new Set();

  for (const batch of settled) {
    for (const job of batch) {
      if (!dedup.has(job.id)) {
        dedup.set(job.id, job);
        sources.add(job.source);
      }
    }
  }

  const jobs = Array.from(dedup.values());
  return {
    jobs,
    sources: Array.from(sources),
    fetchedAt: new Date().toISOString()
  };
}

module.exports = {
  fetchLiveJobs,
  classifySector,
  extractSkills
};

function isAiConfigured() {
  return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim());
}

function runHeuristicTailoring(resumeText, job) {
  const safeResume = String(resumeText || '').trim();
  const lines = safeResume.split('\n');
  const jobTitle = String(job.title || 'Target Role').replace(/\(remote\)/i, '').trim();
  const skills = Array.isArray(job.skills) ? job.skills : [];
  const targetSkills = skills.slice(0, 5);

  const newLines = lines.map((line) => {
    if (line.startsWith('Dynamic and results-driven') || line.startsWith('Results-driven software')) {
      return `Results-driven ${jobTitle} with hands-on experience designing scalable remote systems and aligning delivery with ${targetSkills.join(', ') || 'enterprise'} standards.`;
    }
    if (line.startsWith('- Cloud Platforms:') || line.startsWith('- Containers & Orchestration:') || line.startsWith('- Infrastructure as Code:')) {
      const matchingSkill = targetSkills.find((s) => line.toLowerCase().includes(s.toLowerCase()));
      if (matchingSkill) {
        return line.replace(':', `: ${matchingSkill},`);
      }
      return line;
    }
    return line;
  });

  const skillIndex = newLines.findIndex((l) => /\b(TECHNICAL\s+SKILLS|CORE\s+SKILLS|SKILLS)\b/i.test(l));
  const skillInjections = skills.filter((s) => !safeResume.toLowerCase().includes(String(s).toLowerCase()));

  if (skillIndex !== -1) {
    if (skillInjections.length > 0) {
      newLines.splice(skillIndex + 1, 0, `- Targeted Core Technologies (${job.company}): ${skillInjections.slice(0, 8).join(', ')}`);
    }
  } else {
    const targetBlock = [
      '',
      `TARGET ROLE ALIGNMENT — ${jobTitle} (${job.company})`,
      `- Core Competency Match: ${targetSkills.join(', ') || 'Remote Systems & Delivery'}`,
      ...(skillInjections.length > 0 ? [`- Additional ATS Keywords Highlighted: ${skillInjections.slice(0, 8).join(', ')}`] : [])
    ];
    newLines.splice(Math.min(3, newLines.length), 0, ...targetBlock);
  }

  return {
    tailoredResume: newLines.join('\n'),
    changesMadeSummary: 'Heuristic ATS keyword alignment applied (configure GEMINI_API_KEY for full AI rewriting).',
    engine: 'heuristic'
  };
}

async function tailorResumeWithGemini({ resumeText, job, userApiKey }) {
  const apiKey = (process.env.GEMINI_API_KEY || userApiKey || '').trim();
  if (!apiKey) {
    return runHeuristicTailoring(resumeText, job);
  }

  const prompt = `You are an expert ATS (Applicant Tracking System) resume optimizer. Tailor the following resume to match this Job Description.
Do not invent fake employment history, but rewrite the summary, reorganize skills, and refine bullet wording to highlight authentic matching competencies.

Return a JSON object containing:
{
  "tailoredResume": "Fully tailored resume text preserving clean plain-text formatting",
  "changesMadeSummary": "1-2 sentence summary of adjustments"
}

ORIGINAL RESUME:
${resumeText}

JOB DESCRIPTION:
Company: ${job.company}
Title: ${job.title}
Location: ${job.location || 'Remote'}
Details: ${String(job.description || '').slice(0, 4000)}
Key Skills: ${(job.skills || []).join(', ')}

Output valid JSON only.`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json' }
        })
      }
    );
    clearTimeout(timer);

    if (!response.ok) {
      throw new Error(`Gemini API HTTP ${response.status}`);
    }

    const data = await response.json();
    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
    const parsed = JSON.parse(cleaned);
    if (!parsed.tailoredResume) {
      throw new Error('Missing tailoredResume in Gemini response');
    }
    return {
      tailoredResume: String(parsed.tailoredResume),
      changesMadeSummary: String(parsed.changesMadeSummary || 'Tailored with Gemini 2.5 Flash.'),
      engine: 'gemini-2.5-flash'
    };
  } catch (err) {
    console.error('[GEMINI]: Falling back to heuristic engine:', err.message);
    const fallback = runHeuristicTailoring(resumeText, job);
    fallback.changesMadeSummary = `Gemini unavailable (${err.message}); used heuristic fallback.`;
    return fallback;
  }
}

module.exports = {
  isAiConfigured,
  runHeuristicTailoring,
  tailorResumeWithGemini
};

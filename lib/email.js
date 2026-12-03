function isEmailConfigured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.RESEND_API_KEY.trim());
}

async function sendEmail({ to, subject, text, html }) {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const from = (process.env.EMAIL_FROM || 'AutoApply AI <onboarding@resend.dev>').trim();

  if (!apiKey) {
    console.warn(`[EMAIL]: RESEND_API_KEY not configured. Skipped external send to ${to} (${subject}).`);
    return {
      delivered: false,
      provider: 'unconfigured',
      reason: 'RESEND_API_KEY is not set in server environment variables.'
    };
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from,
      to: [to],
      subject,
      text,
      html: html || `<pre style="font-family:sans-serif;white-space:pre-wrap;">${text}</pre>`
    })
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    console.error(`[EMAIL]: Resend API error (${response.status}): ${errText}`);
    return {
      delivered: false,
      provider: 'resend',
      reason: `Resend returned HTTP ${response.status}`
    };
  }

  const data = await response.json().catch(() => ({}));
  return {
    delivered: true,
    provider: 'resend',
    id: data.id || null
  };
}

async function sendVerificationCodeEmail(to, code) {
  const subject = 'Your AutoApply AI Verification Code';
  const text = `Hello,\n\nYour 6-digit AutoApply AI verification code is: ${code}\n\nThis code expires in 10 minutes. If you did not request this code, you can safely ignore this email.\n\n— AutoApply AI`;
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; background: #0f172a; color: #f8fafc; border-radius: 12px;">
      <h2 style="margin: 0 0 12px; color: #38bdf8;">⚡ AutoApply AI</h2>
      <p style="margin: 0 0 16px; color: #cbd5e1; line-height: 1.5;">Use the verification code below to complete your sign up. This code expires in <strong>10 minutes</strong>.</p>
      <div style="font-size: 32px; font-weight: 700; letter-spacing: 8px; text-align: center; padding: 16px; background: #1e293b; border-radius: 8px; color: #ffffff; margin-bottom: 16px;">${code}</div>
      <p style="margin: 0; font-size: 12px; color: #94a3b8;">If you didn't request this email, you can safely ignore it.</p>
    </div>
  `;
  return sendEmail({ to, subject, text, html });
}

async function sendApplicationReceiptEmail(to, job, tailoredResume) {
  const subject = `AutoApply AI Receipt: ${job.title} at ${job.company}`;
  const linkLine = job.applyUrl ? `\n- Application URL: ${job.applyUrl}` : '';
  const text = `Hello,\n\nAutoApply AI has prepared and recorded your application packet:\n- Company: ${job.company}\n- Role: ${job.title}\n- Sector: ${job.category || 'Remote'}\n- Salary: ${job.salary || 'Listed on portal'}${linkLine}\n- Timestamp: ${new Date().toISOString()}\n\nTailored Resume:\n====================\n${tailoredResume || '(See dashboard)'}\n\n— AutoApply AI`;
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; background: #0f172a; color: #f8fafc; border-radius: 12px;">
      <h2 style="margin: 0 0 12px; color: #38bdf8;">⚡ Application Packet Ready</h2>
      <p style="color: #cbd5e1;"><strong>${job.company}</strong> — ${job.title}</p>
      <p style="font-size: 13px; color: #94a3b8;">Sector: ${job.category || 'Remote'} | Location: ${job.location || 'Remote'}</p>
      ${job.applyUrl ? `<p><a href="${job.applyUrl}" style="display:inline-block;padding:10px 16px;background:#6366f1;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;">Open Official Application Portal →</a></p>` : ''}
      <hr style="border: 0; border-top: 1px solid #334155; margin: 16px 0;">
      <pre style="white-space: pre-wrap; font-size: 12px; color: #e2e8f0; background: #1e293b; padding: 14px; border-radius: 8px;">${(tailoredResume || '').replace(/</g, '&lt;')}</pre>
    </div>
  `;
  return sendEmail({ to, subject, text, html });
}

module.exports = {
  isEmailConfigured,
  sendEmail,
  sendVerificationCodeEmail,
  sendApplicationReceiptEmail
};

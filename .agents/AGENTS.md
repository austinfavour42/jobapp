# AutoApply AI — Workspace Rules & Architecture

## 1. Project Overview
AutoApply AI v2.0 is a production-ready full-stack web application hosted on Railway with PostgreSQL persistence, real live remote job feeds (Remotive, Arbeitnow, Greenhouse, Lever), server-side Gemini 2.5 Flash resume tailoring, real multi-page PDF export, and Resend transactional email delivery.

## 2. Core Functional Requirements
- **PostgreSQL Backend (`lib/db.js`, `server.js`)**: All user accounts, hashed sessions, profiles, settings, 5-resume cache, and application history persist in Railway PostgreSQL (`DATABASE_URL`), with automatic idempotent schema setup.
- **Secure Authentication (`lib/auth.js`)**: Uses Node `crypto.scrypt` password hashing, CSPRNG 6-digit OTPs hashed with SHA-256 (10-minute expiry, 5-attempt cap), and `HttpOnly` `SameSite=Lax` session cookies. No credentials or API keys are stored in `localStorage`.
- **Transactional Emails (`lib/email.js`)**: Sends real HTML + plain-text OTP verification codes and application receipts via Resend (`RESEND_API_KEY`, `EMAIL_FROM`).
- **Server-Side AI Tailoring (`lib/gemini.js`)**: Proxies `gemini-2.5-flash` via server-side `GEMINI_API_KEY` (with heuristic fallback), updating the user's 5-item FIFO cache in Postgres.
- **Live Remote Job Feeds (`lib/jobs.js`)**: Aggregates live remote postings from Remotive, Arbeitnow, and custom Greenhouse/Lever company boards configured in user settings.
- **Target Title Filter**: Matches both exact substrings and closely related titles using semantic token-synonym expansions.
- **Real PDF Export & 24-Hour Reset**: Generates standards-compliant multi-page PDF 1.4 resumes client-side (`buildResumePDFBlob`) and supports the 24-hour reset cycle via `/api/me/reset-24h`.

## 3. Tech Stack & Styling
- Frontend: Pure HTML, CSS (no TailwindCSS), Vanilla JavaScript, Obsidian dark/light glassmorphic UI.
- Backend: Node.js built-in `http` + `crypto` + `pg` (`PostgreSQL`).

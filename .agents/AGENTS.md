# AutoApply AI - Project Rules & Guidelines

This directory contains the rules and behavioral constraints for the **AutoApply AI** workspace. Any AI agent collaborating on this project should adhere to the following specifications:

## 1. Execution Environment
- **Local Dev Server**: Bypasses missing Node/Python environments by running a native PowerShell HTTP listener ([server.ps1](file:///C:/Users/HOME/.gemini/antigravity/scratch/job-tailor-applicator/server.ps1)) on port 3000. Bypasses execution restrictions using `-ExecutionPolicy Bypass`.
- **Client-Side Libraries**: Avoid npm dependencies. Use bundled or locally loaded assets like Mammoth.js and PDF.js for parsing files.

## 2. Core Functional Requirements
- **Scraper Playback Controls**: The background monitor starts in `stopped` status on load and requires manual activation. The header Play/Pause/Stop controllers toggle state and audio feedback.
- **Target Title Filter**: Matches must align with target titles in the Resume Manager. Matches both exact substrings and **closely related jobs** using semantic token-synonym expansions. Unmatched roles are skipped in logs.
- **Active Cache (Max 5)**: Store up to 5 tailored resumes. Evict the oldest on overflow, and delete the resume from the cache immediately upon application success.
- **Email Receipts**: Dispatch background receipt emails on application completion using the email in settings (defaulting to the signed-in user's email), with an opt-in button for manual mail composition.
- **24-Hour Reset Cycle**: Clear active cache, applied history, and metrics when 24 hours have elapsed.
- **User Authentication**: Restricts dashboard access using a glassmorphic Auth overlay. Users must register with Email, Password, and Phone. Verification is completed by generating a 6-digit code. To send the code directly to the signup email address securely in the background without popping up windows or tabs, the application submits a POST request to the FormSubmit API. Real-time local fail-safes (UI helper, console logs, browser notifications) are provided. Persist users and sessions in local storage. Include a Log Out function.

## 3. Tech Stack & Styling
- Pure HTML, CSS (no TailwindCSS), and Vanilla JavaScript.
- Maintain Obsidian-themed dark mode glassmorphic grids, custom scrollbars, and keyframed flickering pulse status indicators.
- **Theme Toggle Mode**: Supports toggling between Dark Mode and Light Mode using variable values defined in styles.css under `:root` and `body.light-theme` with custom radial gradients. Persist the selection dynamically in local storage.

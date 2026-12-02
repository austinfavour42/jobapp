const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;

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

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  if (urlPath === '/health') {
    const body = JSON.stringify({ status: 'ok', app: 'autoapply-ai' });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(body);
  }

  let entry = PUBLIC_FILES.get(urlPath);
  if (!entry && !urlPath.includes('.')) {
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
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`AutoApply AI Server is running on http://0.0.0.0:${PORT}`);
});

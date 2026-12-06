const express = require('express');
const { createProxyMiddleware } = require('http-proxy-middleware');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { createStaticResponder } = require('./lib/static-response.cjs');
const { buildRuntime } = require('./scripts/build-runtime.cjs');
const { shellFor } = require('./scripts/share-pages.cjs');

// Load .env manually (no extra dependencies)
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  fs.readFileSync(envPath, 'utf-8').split('\n').forEach(line => {
    const [key, ...rest] = line.trim().split('=');
    if (key && rest.length && process.env[key] === undefined) process.env[key] = rest.join('=');
  });
}

const app = express();
const PORT = process.env.PORT || 8080;
const API_BASE_URL = process.env.API_BASE_URL || 'http://127.0.0.1:4000';
const publicFiles = createStaticResponder(path.join(__dirname, 'public'));
const runtimeFiles = createStaticResponder(path.join(__dirname, 'runtime'));
let sourceStamp = '';
function ensureRuntime() {
  const stat = fs.statSync(path.join(__dirname, 'public', 'index.html'));
  const stamp = `${stat.size}:${stat.mtimeMs}`;
  if (stamp !== sourceStamp) { buildRuntime(); sourceStamp = stamp; }
}
ensureRuntime();
function runtimeShell(req, res, next) {
  try { ensureRuntime(); runtimeFiles.shell(req, res, next, shellFor(req.path)); } catch (error) { next(error); }
}

// Serve runtime config to the frontend
// Browser uses relative /api paths so requests go through this proxy — never expose the internal backend URL
app.get('/config.js', (req, res) => {
  res.setHeader('Content-Type', 'application/javascript');
  res.send(`window.__ENV__ = { API_BASE_URL: "" };`);
});

// Deploy marker — the running app polls this to detect a new build and force a refresh.
// In production nginx serves the copy baked into the image at build time (see Dockerfile);
// here in dev we derive it from index.html's mtime so editing the file bumps the version
// and the update dialog can be exercised locally without a Docker build.
app.get('/version.json', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  let build = 'dev';
  let builtAt = '';
  try {
    // Math.floor, not `| 0` — mtimeMs exceeds 32 bits and bitwise ops would wrap it negative.
    const ms = Math.floor(fs.statSync(path.join(__dirname, 'public', 'index.html')).mtimeMs);
    build = String(ms);
    builtAt = new Date(ms).toISOString();
  } catch (_) {}
  res.json({ version: `1.0.${build}`, build, builtAt, commit: '' });
});

// Revalidate on every visit: an unchanged shell returns 304 with no body, while
// a new release is fetched immediately. Compressed public files are reused in memory.
app.get(['/', '/index.html'], runtimeShell);

// Proxy /api requests to backend
const apiProxy = createProxyMiddleware({
  target: API_BASE_URL,
  changeOrigin: true,
  ws: true,
  onError: (err, req, res) => {
    console.error('Proxy error:', err.message);
    if (res && res.status) res.status(502).json({ error: 'Backend connection failed' });
  }
});
app.use('/api', apiProxy);

// Proxy Socket.IO to backend (HTTP polling + WebSocket upgrade)
const socketProxy = createProxyMiddleware({
  target: API_BASE_URL,
  changeOrigin: true,
  ws: true,
  onError: (err) => {
    console.error('Socket.IO proxy error:', err.message);
  }
});
app.use('/socket.io/', socketProxy);

// Account invitation link (Nov 28, 2026): a standalone page, never the app shell.
app.get('/join/:token', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.sendFile(path.join(__dirname, 'public', 'join.html'));
});

// Short customer-facing survey link — same domain, no query string, no page name exposed
app.get('/s/:slug', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'survey.html'));
});

// Serve static files.
// Assets are referenced by a fixed path (/soulia-logo.svg keeps its name when its contents
// change), so without an explicit header the browser applies heuristic caching and keeps
// serving the old file for weeks after a replacement ships. Mirrors the `no-cache` rule in
// nginx.conf — keep the two in agreement, or dev and production disagree about staleness.
// "no-cache" still caches; it just forces revalidation, so an unchanged asset costs a 304.
const REVALIDATE_ASSET = /\.(svg|png|jpg|jpeg|gif|ico|webp|woff2?|ttf|eot)$/i;
app.get(['/app-core.js', '/app-core.css', '/shopify-orders-route.js', '/invoice-views-route.js',
  '/followups-view-route.js', '/fragments/settings.html'], (req, res, next) => {
  try { ensureRuntime(); runtimeFiles.asset(req, res, next); } catch (error) { next(error); }
});
app.get(/\.(js|css|svg)$/i, publicFiles.asset);
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, filePath) => {
    if (REVALIDATE_ASSET.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
  },
}));

// Page addresses (/after-sales, /shopify-orders/deposits …) are paths: any unknown path is the app shell.
app.get('*', runtimeShell);

// Create HTTP server explicitly so we can attach WebSocket upgrade handler
const server = http.createServer(app);

// Forward WebSocket upgrades (for Socket.IO) to backend
server.on('upgrade', (req, socket, head) => {
  if (req.url && req.url.startsWith('/socket.io/')) {
    socketProxy.upgrade(req, socket, head);
  } else if (req.url && req.url.startsWith('/api/')) {
    apiProxy.upgrade(req, socket, head);
  }
});

server.listen(PORT, () => {
  console.log(`✅ Server running on http://localhost:${PORT}`);
  console.log(`🔗 Proxy: /api -> ${API_BASE_URL}`);
  console.log(`🔗 Socket.IO proxy: /socket.io -> ${API_BASE_URL}`);
});

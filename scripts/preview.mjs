import { createServer, request } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';

const root = resolve('dist');
const qaMode = process.argv.includes('--qa');
const port = Number(process.env.PORT) || (qaMode ? 4202 : 4200);
const host = (qaMode && process.env.QA_PREVIEW_HOST) || '127.0.0.1';
/** /api/* is forwarded to the Express API so the session cookie stays same-origin (also through ngrok). */
const api = qaMode ? (process.env.QA_API_URL ? new URL(process.env.QA_API_URL) : null)
  : new URL(process.env.API_URL || 'http://127.0.0.1:3401');
if (qaMode && (port === 4200 || (api && (api.protocol !== 'http:' || api.hostname !== '127.0.0.1' || !api.port || api.port === '3401')))) {
  throw new Error('El preview de QA requiere un puerto propio y una API de pruebas independiente en loopback.');
}
const qa = qaMode ? await import('./qa-state.ts') : null;
const types = { '.html':'text/html; charset=utf-8', '.js':'text/javascript', '.css':'text/css', '.json':'application/json', '.webmanifest':'application/manifest+json', '.svg':'image/svg+xml', '.png':'image/png', '.jpg':'image/jpeg', '.gif':'image/gif', '.webp':'image/webp', '.webm':'video/webm', '.woff2':'font/woff2' };

function proxy(req, res) {
  if (!api) {
    res.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'La API de QA no está conectada.' }));
    return;
  }
  const forwardedFor = [req.headers['x-forwarded-for'], req.socket.remoteAddress].filter(Boolean).join(', ');
  const upstream = request({
    host: api.hostname, port: api.port, method: req.method, path: req.url,
    headers: { ...req.headers, host: api.host, 'x-forwarded-for': forwardedFor },
  }, (response) => { res.writeHead(response.statusCode ?? 502, response.headers); response.pipe(res); });
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'El servidor de datos no está disponible. Tus datos siguen en este dispositivo.' }));
  });
  req.pipe(upstream);
}

function startQa(res, view) {
  const key = JSON.stringify(qa.STORAGE_KEY);
  const value = JSON.stringify(JSON.stringify(qa.createQaState())).replaceAll('<', '\\u003c');
  const destination = view === 'peso' ? '/#weight' : view === 'progreso' ? '/#progress' : '/#home';
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(`<!doctype html>
<html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>FitBox · QA</title><p id="status">Cargando el perfil ficticio de FitBox…</p>
<script>
  try {
    if (localStorage.getItem(${key}) === null) localStorage.setItem(${key}, ${value});
    location.replace(${JSON.stringify(destination)});
  } catch {
    document.getElementById('status').textContent = 'El navegador bloqueó el almacenamiento. Habilitalo para abrir los datos de QA.';
  }
</script><noscript>Activá JavaScript para cargar la muestra de QA.</noscript></html>`);
}

const server = createServer(async (req,res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    if (pathname === '/qa/iniciar.html') {
      if (qa && req.method === 'GET') startQa(res, url.searchParams.get('ver')); else res.writeHead(404).end('Not found');
      return;
    }
    if (pathname === '/api' || pathname.startsWith('/api/')) { proxy(req, res); return; }
    let file = resolve(root, '.' + pathname);
    if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    try { if ((await stat(file)).isDirectory()) file = resolve(file, 'index.html'); }
    catch { if (extname(file)) { res.writeHead(404).end('Not found'); return; } file = resolve(root, 'index.html'); }
    const body = await readFile(file);
    res.writeHead(200, {'Content-Type':types[extname(file)] || 'application/octet-stream', 'Cache-Control':'no-cache'}).end(body);
  } catch { res.writeHead(500).end('Preview error'); }
});
server.listen(port, host, () => console.log(`FitApp: http://${host === '127.0.0.1' ? 'localhost' : host}:${port}${qa ? '/qa/iniciar.html' : ''} (API: ${api?.origin ?? 'QA sin API'})`));

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3300);
const USERNAME = process.env.HUB_USERNAME || '';
const PASSWORD = process.env.HUB_PASSWORD || '';
const APPS_FILE = process.env.APPS_FILE || path.join(ROOT, 'config', 'apps.json');

// The hub shows every other app's password, so it never runs without its own.
if (!USERNAME || !PASSWORD) {
    console.error('[hetzner-hub] HUB_USERNAME and HUB_PASSWORD must be set.');
    process.exit(1);
}

const STATIC = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/style.css': ['style.css', 'text/css; charset=utf-8'],
    '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
};

// App icons live in public/icons and are named by "icon" in apps.json. The
// pattern allows no slashes, so a request can't leave that directory.
const ICON_PATH = /^\/icons\/([a-z0-9-]+\.(svg|png))$/;
const ICON_TYPES = { svg: 'image/svg+xml', png: 'image/png' };

const SECURITY_HEADERS = {
    'Cache-Control': 'no-store',
    'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'X-Robots-Tag': 'noindex, nofollow',
};

const digest = (value) => createHash('sha256').update(value).digest();

// Hashing first gives equal-length buffers, so the comparison leaks neither
// the length nor the position of the first wrong character.
const safeEqual = (a, b) => timingSafeEqual(digest(a), digest(b));

function isAuthorized(req) {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Basic ')) return false;
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const split = decoded.indexOf(':');
    if (split === -1) return false;
    const userOk = safeEqual(decoded.slice(0, split), USERNAME);
    const passOk = safeEqual(decoded.slice(split + 1), PASSWORD);
    return userOk && passOk;
}

function send(res, status, type, body, extra = {}) {
    res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type, ...extra });
    res.end(body);
}

// Read on every request: editing config/apps.json takes effect on reload.
async function loadApps() {
    const parsed = JSON.parse(await readFile(APPS_FILE, 'utf8'));
    if (!Array.isArray(parsed.apps)) throw new Error('"apps" must be an array');
    return parsed.apps;
}

const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');

    if (pathname === '/health') {
        return send(res, 200, 'application/json', '{"ok":true}');
    }
    if (!isAuthorized(req)) {
        return send(res, 401, 'text/plain; charset=utf-8', 'Authentication required.', {
            'WWW-Authenticate': 'Basic realm="Hetzner Hub", charset="UTF-8"',
        });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        return send(res, 405, 'text/plain; charset=utf-8', 'Method not allowed.', { Allow: 'GET, HEAD' });
    }

    if (pathname === '/api/apps') {
        try {
            return send(res, 200, 'application/json', JSON.stringify({ apps: await loadApps() }));
        } catch (err) {
            console.error(`[hetzner-hub] Cannot read ${APPS_FILE}: ${err.message}`);
            return send(res, 500, 'application/json', JSON.stringify({ error: `config/apps.json: ${err.message}` }));
        }
    }

    const iconMatch = ICON_PATH.exec(pathname);
    if (iconMatch) {
        try {
            const body = await readFile(path.join(ROOT, 'public', 'icons', iconMatch[1]));
            return send(res, 200, ICON_TYPES[iconMatch[2]], body);
        } catch {
            return send(res, 404, 'text/plain; charset=utf-8', 'Not found.');
        }
    }

    const entry = STATIC[pathname];
    if (!entry) return send(res, 404, 'text/plain; charset=utf-8', 'Not found.');
    const [file, type] = entry;
    return send(res, 200, type, await readFile(path.join(ROOT, 'public', file)));
});

server.listen(PORT, HOST, () => {
    console.log(`[hetzner-hub] Listening on http://${HOST}:${PORT}`);
});

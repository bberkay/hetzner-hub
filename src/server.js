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
// Stays on the server: the browser only gets the commits read with it.
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';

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
async function loadConfig() {
    const parsed = JSON.parse(await readFile(APPS_FILE, 'utf8'));
    if (!Array.isArray(parsed.apps)) throw new Error('"apps" must be an array');
    return { repo: parsed.repo, apps: parsed.apps };
}

const REPO_NAME = /^[\w-]+\/[\w.-]+$/;
const COMMIT_LIMIT = 30;
const CHANGES_TTL = 5 * 60_000;
const ERROR_TTL = 60_000;
const changesCache = new Map();

async function fetchCommits(repo) {
    if (!REPO_NAME.test(repo)) return { error: '"repo" must look like "owner/name"' };
    if (!GITHUB_TOKEN) return { error: 'GITHUB_TOKEN is not set' };
    try {
        const response = await fetch(`https://api.github.com/repos/${repo}/commits?per_page=${COMMIT_LIMIT}`, {
            headers: {
                Accept: 'application/vnd.github+json',
                Authorization: `Bearer ${GITHUB_TOKEN}`,
                'User-Agent': 'hub',
                'X-GitHub-Api-Version': '2022-11-28',
            },
            signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error(`GitHub answered HTTP ${response.status}`);
        const commits = (await response.json()).map(({ sha, html_url, commit, parents }) => ({
            sha,
            url: html_url,
            merge: parents.length > 1,
            message: commit.message.split('\n')[0],
            author: commit.author?.name || '',
            date: commit.committer?.date || commit.author?.date || '',
        }));
        return { commits, limit: COMMIT_LIMIT };
    } catch (err) {
        console.error(`[hetzner-hub] Cannot read commits of ${repo}: ${err.message}`);
        return { error: err.message };
    }
}

// The promise itself is cached, so page loads at the same time share a request.
function getCommits(repo) {
    const cached = changesCache.get(repo);
    if (cached && cached.expires > Date.now()) return cached.result;
    const entry = { expires: Date.now() + CHANGES_TTL, result: fetchCommits(repo) };
    changesCache.set(repo, entry);
    entry.result.then((result) => {
        if (result.error) entry.expires = Date.now() + ERROR_TTL;
    });
    return entry.result;
}

async function loadChanges() {
    const { repo, apps } = await loadConfig();
    const repos = [...new Set([repo, ...apps.map((app) => app.repo)])].filter((name) => typeof name === 'string' && name);
    return Object.fromEntries(await Promise.all(repos.map(async (name) => [name, await getCommits(name)])));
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

    if (pathname === '/api/apps' || pathname === '/api/changes') {
        try {
            const body = pathname === '/api/apps' ? await loadConfig() : { changes: await loadChanges() };
            return send(res, 200, 'application/json', JSON.stringify(body));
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

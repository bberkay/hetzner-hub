const grid = document.getElementById('apps');
const status = document.getElementById('status');
const summary = document.getElementById('summary');
const hub = document.getElementById('hub');

const REFRESH_MS = 5 * 60_000;
// How many commits the popup lists when none of them are new.
const RECENT_COUNT = 10;
const MASK = '••••••••';

// Icon shapes are constants from this file, never config data.
const ICONS = {
    copy: '<rect x="9" y="9" width="12" height="12" rx="2.5"/><path d="M5 15V5.5A2.5 2.5 0 0 1 7.5 3H15"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    cross: '<path d="M6 6l12 12M18 6 6 18"/>',
    eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M9.9 5.2A9.6 9.6 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3 3.9M6.3 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.2-1.5"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18"/>',
    branch: '<circle cx="6" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="7" r="2.5"/><path d="M6 7.5v9M18 9.5c0 4-4 5-12 5"/>',
    commit: '<circle cx="12" cy="12" r="4"/><path d="M12 2v6M12 16v6"/>',
    merge: '<circle cx="6" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="14" r="2.5"/><path d="M6 7.5v9M6 7.5c0 4 4 6.5 9.5 6.5"/>',
    arrow: '<path d="M7 17 17 7M8.5 7H17v8.5"/>',
};

function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [key, value] of Object.entries({
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '2',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': 'true',
    })) {
        svg.setAttribute(key, value);
    }
    svg.innerHTML = ICONS[name];
    return svg;
}

function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter((child) => child != null));
    return node;
}

// Links come from a config file; only ever navigate to http(s).
function safeUrl(value) {
    try {
        const url = new URL(value);
        return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
    } catch {
        return null;
    }
}

function externalLink(url, text, className, iconName) {
    return el(
        'a',
        { href: url.href, target: '_blank', rel: 'noopener noreferrer', className },
        text,
        iconName ? icon(iconName) : null,
    );
}

function copyButton(value, what) {
    const button = el('button', { type: 'button', className: 'icon-button', title: `Copy ${what}` }, icon('copy'));
    button.setAttribute('aria-label', `Copy ${what}`);
    const show = (iconName, state) => {
        button.replaceChildren(icon(iconName));
        button.classList.remove('done', 'failed');
        if (state) button.classList.add(state);
    };
    button.addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(value);
            show('check', 'done');
        } catch {
            show('cross', 'failed');
        }
        setTimeout(() => show('copy'), 1200);
    });
    return button;
}

function credentialLine(value, secret, what) {
    const text = el('span', {
        className: secret ? 'cred-value masked' : 'cred-value',
        textContent: secret ? MASK : value,
    });
    const line = el('div', { className: 'cred-line' }, text);

    if (secret) {
        const toggle = el('button', { type: 'button', className: 'icon-button', title: 'Show password' }, icon('eye'));
        toggle.setAttribute('aria-label', 'Show password');
        toggle.setAttribute('aria-pressed', 'false');
        toggle.addEventListener('click', () => {
            const shown = toggle.getAttribute('aria-pressed') === 'true';
            const label = shown ? 'Show password' : 'Hide password';
            toggle.setAttribute('aria-pressed', String(!shown));
            toggle.setAttribute('aria-label', label);
            toggle.title = label;
            toggle.replaceChildren(icon(shown ? 'eye' : 'eyeOff'));
            text.textContent = shown ? MASK : value;
            text.classList.toggle('masked', shown);
        });
        line.append(toggle);
    }
    line.append(copyButton(value, what));
    return line;
}

// Just the two values, username over password; nothing when none is saved.
function credentialBlock(credential) {
    if (!credential.username && !credential.password) return null;
    return el(
        'div',
        { className: 'cred' },
        credential.username ? credentialLine(credential.username, false, 'username') : null,
        credential.password ? credentialLine(credential.password, true, 'password') : null,
    );
}

// Decorative, since the name is right next to it; a missing file leaves no gap.
function appIcon(name) {
    if (!name) return null;
    const img = el('img', { className: 'app-icon', alt: '' });
    img.addEventListener('error', () => img.remove());
    img.src = `/icons/${encodeURIComponent(name)}`;
    return img;
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

function repoLink(repo) {
    const url = repo ? safeUrl(`https://github.com/${repo}`) : null;
    return url ? externalLink(url, 'GitHub', 'link') : null;
}

// The last commit seen in this browser, per repo.
const seenKey = (repo) => `seen:${repo}`;

function readSeen(repo) {
    try {
        return JSON.parse(localStorage.getItem(seenKey(repo)));
    } catch {
        return null;
    }
}

function writeSeen(repo, { sha, date }) {
    localStorage.setItem(seenKey(repo), JSON.stringify({ sha, date }));
}

function unseenCommits(repo, commits) {
    const seen = readSeen(repo);
    if (!seen) {
        // First visit: start from here instead of calling all history new.
        if (commits.length) writeSeen(repo, commits[0]);
        return [];
    }
    const index = commits.findIndex((commit) => commit.sha === seen.sha);
    if (index !== -1) return commits.slice(0, index);
    // Too far back, or removed by a force push: go by date.
    return commits.filter((commit) => Date.parse(commit.date) > Date.parse(seen.date));
}

function commitItem(commit) {
    const url = safeUrl(commit.url);
    const when = new Date(commit.date).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' });
    return el(
        'li',
        {},
        el('span', { className: 'commit-icon', title: commit.merge ? 'Merge' : 'Commit' }, icon(commit.merge ? 'merge' : 'commit')),
        el(
            'div',
            {},
            url ? externalLink(url, commit.message, 'commit-message') : commit.message,
            el(
                'span',
                { className: 'commit-meta' },
                el('code', { textContent: commit.sha.slice(0, 7) }),
                [commit.author, when].filter(Boolean).join(', '),
            ),
        ),
    );
}

const trackers = [];

// One popup for every repo, filled when it opens.
const popupTitle = el('h2', { id: 'popup-title' });
const popupList = el('ul', { className: 'commits' });
const popupClose = el('button', { type: 'button', className: 'popup-close', title: 'Close' }, icon('cross'));
const popup = el(
    'dialog',
    { className: 'popup' },
    el('div', { className: 'popup-body' }, el('div', { className: 'popup-top' }, popupTitle, popupClose), popupList),
);
popup.setAttribute('aria-labelledby', 'popup-title');
popupClose.setAttribute('aria-label', 'Close');
document.body.append(popup);

popupClose.addEventListener('click', () => popup.close());
// The body fills the dialog, so a click on the dialog itself is the backdrop.
popup.addEventListener('click', (event) => {
    if (event.target === popup) popup.close();
});

function openPopup(tracker) {
    const commits = tracker.unseen.length ? tracker.unseen : tracker.recent;
    popupTitle.replaceChildren(icon('branch'), tracker.name);
    popupList.replaceChildren(...commits.map(commitItem));
    popup.showModal();
    popupList.scrollTop = 0;
    // Opening the list is what marks it as seen; it stays filled until closed.
    writeSeen(tracker.repo, commits[0]);
    tracker.render();
    renderTitle();
}

// The button of one repo: "3 new", or "Last changes" when all are seen.
function changeTracker(repo, name) {
    const button = el('button', { type: 'button', className: 'changes-button', hidden: true });
    const error = el('span', { className: 'changes-error', textContent: "Couldn't check for changes", hidden: true });
    const updated = el('time', { className: 'updated', hidden: true });
    button.setAttribute('aria-haspopup', 'dialog');
    let commits = [];
    let limit = Infinity;

    const tracker = {
        repo,
        name,
        badge: el('div', { className: 'changes' }, button, error),
        updated,
        unseen: [],
        recent: [],
        render() {
            tracker.unseen = unseenCommits(repo, commits);
            tracker.recent = commits.slice(0, RECENT_COUNT);
            const count = tracker.unseen.length;
            const label = `${count}${count >= limit ? '+' : ''} new`;
            button.textContent = count ? label : 'Last changes';
            button.setAttribute('aria-label', count ? `${label} changes in ${name}` : `Last changes in ${name}`);
            button.classList.toggle('has-new', count > 0);
            button.hidden = commits.length === 0;
            updated.hidden = commits.length === 0;
            if (commits.length) {
                const date = new Date(commits[0].date);
                updated.dateTime = commits[0].date;
                updated.textContent = date.toLocaleDateString('en', { dateStyle: 'medium' });
                updated.title = `Last commit: ${date.toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })}`;
            }
        },
        update(result) {
            error.hidden = !result.error;
            error.title = result.error || '';
            // After a failed check, keep showing what was already found.
            if (result.error) return;
            ({ commits, limit } = result);
            tracker.render();
        },
    };

    button.addEventListener('click', () => openPopup(tracker));
    trackers.push(tracker);
    return tracker;
}

function renderTitle() {
    const count = trackers.filter((tracker) => tracker.unseen.length > 0).length;
    document.title = count ? `(${count}) Hub` : 'Hub';
}

async function loadChanges() {
    let changes = {};
    let failure = 'No answer for this repo';
    try {
        const response = await fetch(`${location.origin}/api/changes`);
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
        changes = body.changes;
    } catch (err) {
        failure = err.message;
    }
    for (const tracker of trackers) tracker.update(changes[tracker.repo] || { error: failure });
    renderTitle();
}

// Marked as seen in another tab.
window.addEventListener('storage', () => {
    for (const tracker of trackers) tracker.render();
    renderTitle();
});

function cell(app) {
    const tracker = app.repo ? changeTracker(app.repo, app.name || app.repo) : null;
    const url = safeUrl(app.url);
    const isPublic = app.visibility === 'public';

    const links = el('div', { className: 'links' });
    if (url) links.append(externalLink(url, 'Open', 'link', 'arrow'));
    for (const link of app.links || []) {
        const linkUrl = safeUrl(link.url);
        if (linkUrl) links.append(externalLink(linkUrl, link.label || linkUrl.host, 'link'));
    }
    const github = repoLink(app.repo);
    if (github) links.append(github);
    if (tracker) links.append(tracker.updated);

    return el(
        'article',
        { className: 'cell' },
        el(
            'div',
            { className: 'cell-top' },
            el('span', {
                className: `badge ${isPublic ? 'public' : 'private'}`,
                textContent: isPublic ? 'Public' : 'Private',
            }),
            tracker?.badge,
        ),
        el('div', { className: 'title' }, appIcon(app.icon), el('h2', { textContent: app.name || 'Unnamed app' })),
        app.description ? el('p', { className: 'desc', textContent: app.description }) : null,
        ...(app.credentials || []).map(credentialBlock),
        links,
    );
}

// Each cell tracks the pointer in its own coordinates, so the highlight in
// style.css can follow it, across cell edges too.
grid.addEventListener('pointermove', (event) => {
    for (const node of grid.children) {
        const box = node.getBoundingClientRect();
        node.style.setProperty('--x', `${event.clientX - box.left}px`);
        node.style.setProperty('--y', `${event.clientY - box.top}px`);
    }
});

async function load() {
    try {
        // location.origin drops any user:pass@ from the address bar; fetch
        // rejects URLs that carry credentials.
        const response = await fetch(`${location.origin}/api/apps`);
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);

        grid.replaceChildren(...body.apps.map((app) => cell(app)));
        const privateCount = body.apps.filter((app) => app.visibility !== 'public').length;
        summary.textContent = `${plural(body.apps.length, 'app')}, ${privateCount} private`;
        if (body.repo) {
            hub.append(repoLink(body.repo) || '', changeTracker(body.repo, 'Hub').badge);
        }
        status.hidden = true;
        // Separate from the cards, which work without GitHub.
        loadChanges();
        setInterval(loadChanges, REFRESH_MS);
    } catch (err) {
        status.textContent = `Could not load apps: ${err.message}`;
        status.classList.add('error');
    }
}

load();

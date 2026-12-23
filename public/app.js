const grid = document.getElementById('apps');
const status = document.getElementById('status');
const summary = document.getElementById('summary');

const MASK = '••••••••';

// Icon shapes are constants from this file, never config data.
const ICONS = {
    copy: '<rect x="9" y="9" width="12" height="12" rx="2.5"/><path d="M5 15V5.5A2.5 2.5 0 0 1 7.5 3H15"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    cross: '<path d="M6 6l12 12M18 6 6 18"/>',
    eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M9.9 5.2A9.6 9.6 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3 3.9M6.3 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.2-1.5"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18"/>',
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

function cell(app) {
    const url = safeUrl(app.url);
    const isPublic = app.visibility === 'public';

    const links = el('div', { className: 'links' });
    if (url) links.append(externalLink(url, 'Open', 'link', 'arrow'));
    for (const link of app.links || []) {
        const linkUrl = safeUrl(link.url);
        if (linkUrl) links.append(externalLink(linkUrl, link.label || linkUrl.host, 'link'));
    }

    return el(
        'article',
        { className: 'cell' },
        el('span', {
            className: `badge ${isPublic ? 'public' : 'private'}`,
            textContent: isPublic ? 'Public' : 'Private',
        }),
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
        summary.textContent = `${body.apps.length} apps, ${privateCount} private`;
        status.hidden = true;
    } catch (err) {
        status.textContent = `Could not load apps: ${err.message}`;
        status.classList.add('error');
    }
}

load();

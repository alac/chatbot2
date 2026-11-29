/**
 * Headless Chrome + CDP plumbing for agent screenshots.
 *
 * Dependency-free: uses Node's built-in http server and Node 22's global
 * WebSocket/fetch. Nothing here knows about the app; see scenarios.mjs.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
    '.wasm': 'application/wasm',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
};

export function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/** Locate a Chromium-family browser. CHROME_PATH always wins. */
export function findChrome() {
    const fromEnv = process.env.CHROME_PATH;
    if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;

    const candidates = {
        win32: [
            'C:/Program Files/Google/Chrome/Application/chrome.exe',
            'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
            path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
            'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
            'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        ],
        darwin: [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
        ],
        linux: [
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/microsoft-edge',
            '/snap/bin/chromium',
        ],
    }[process.platform] || [];

    const found = candidates.find(p => p && fs.existsSync(p));
    if (found) return found;

    throw new Error(
        'Could not find Chrome/Edge. Set CHROME_PATH to the browser executable.\n' +
        'Checked:\n  ' + candidates.join('\n  ')
    );
}

/**
 * Serve a directory over 127.0.0.1 on an ephemeral port.
 * Returns { url, port, close() }.
 */
export async function startStaticServer(rootDir) {
    const root = path.resolve(rootDir);

    const server = http.createServer((req, res) => {
        try {
            const requestUrl = new URL(req.url, 'http://127.0.0.1');
            let pathname = decodeURIComponent(requestUrl.pathname);
            if (pathname.endsWith('/')) pathname += 'index.html';

            const filePath = path.resolve(root, '.' + pathname);
            const insideRoot = filePath === root || filePath.startsWith(root + path.sep);
            if (!insideRoot) {
                res.writeHead(403).end('Forbidden');
                return;
            }

            const stat = fs.statSync(filePath);
            if (!stat.isFile()) {
                res.writeHead(404).end('Not found');
                return;
            }

            res.writeHead(200, {
                'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
                'Content-Length': stat.size,
                'Cache-Control': 'no-store',
            });
            fs.createReadStream(filePath).pipe(res);
        } catch {
            res.writeHead(404).end('Not found');
        }
    });

    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });

    const { port } = server.address();
    return {
        url: `http://127.0.0.1:${port}`,
        port,
        close: () => new Promise(resolve => server.close(resolve)),
    };
}

/**
 * Launch Chrome with a throwaway profile and a random DevTools port.
 * The caller owns lifecycle; call stopChrome() when done.
 */
export function launchChrome({ chromePath, profileDir, width, height, startUrl = 'about:blank' }) {
    fs.mkdirSync(profileDir, { recursive: true });

    const args = [
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-default-apps',
        '--disable-extensions',
        '--disable-sync',
        '--metrics-recording-only',
        '--mute-audio',
        '--remote-debugging-port=0',
        `--user-data-dir=${profileDir}`,
        `--window-size=${width},${height}`,
        startUrl,
    ];

    const child = spawn(chromePath, args, {
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
    });

    const stderr = [];
    child.stderr.on('data', chunk => {
        if (stderr.length < 200) stderr.push(chunk.toString());
    });
    child.on('error', err => stderr.push(String(err)));

    return { child, stderr };
}

export function stopChrome(child) {
    if (!child || child.exitCode !== null) return;

    if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
        });
        return;
    }

    try { child.kill('SIGTERM'); } catch { /* already gone */ }
}

/** Wait for Chrome to report its DevTools port in the profile directory. */
export async function waitForDevToolsPort(profileDir, child, { timeoutMs = 20000 } = {}) {
    const portFile = path.join(profileDir, 'DevToolsActivePort');
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
        if (child.exitCode !== null) {
            throw new Error(`Chrome exited early (code ${child.exitCode}).`);
        }
        if (fs.existsSync(portFile)) {
            const [portLine] = fs.readFileSync(portFile, 'utf8').split(/\r?\n/);
            const port = Number(portLine);
            if (Number.isInteger(port) && port > 0) return port;
        }
        await sleep(100);
    }

    throw new Error(`Timed out waiting for DevToolsActivePort in ${profileDir}`);
}

/** Pick the page target (prefers the local test server). */
export async function waitForPageTarget(port, { preferHost = '127.0.0.1', timeoutMs = 15000 } = {}) {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
        try {
            const response = await fetch(`http://127.0.0.1:${port}/json/list`);
            const targets = await response.json();
            const pages = targets.filter(t => t.type === 'page' && t.webSocketDebuggerUrl);
            if (pages.length) {
                return pages.find(t => t.url.includes(preferHost)) || pages[0];
            }
        } catch { /* browser not ready yet */ }
        await sleep(150);
    }

    throw new Error('Timed out waiting for a Chrome page target.');
}

/** Minimal CDP client over Node's built-in WebSocket. */
export async function connectToPage(webSocketUrl, { callTimeoutMs = 20000 } = {}) {
    const ws = new WebSocket(webSocketUrl);
    const pending = new Map();
    const listeners = new Map();
    let nextId = 0;
    let closed = false;

    const closedPromise = new Promise(resolve => {
        ws.onclose = () => {
            closed = true;
            for (const { reject, timer } of pending.values()) {
                clearTimeout(timer);
                reject(new Error('CDP connection closed.'));
            }
            pending.clear();
            resolve();
        };
    });

    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out opening CDP WebSocket.')), 10000);
        ws.onopen = () => { clearTimeout(timer); resolve(); };
        ws.onerror = () => { clearTimeout(timer); reject(new Error('Failed to open CDP WebSocket.')); };
    });

    ws.onmessage = event => {
        const message = JSON.parse(event.data);
        if (message.id && pending.has(message.id)) {
            const entry = pending.get(message.id);
            pending.delete(message.id);
            clearTimeout(entry.timer);
            if (message.error) entry.reject(new Error(`${entry.method}: ${message.error.message}`));
            else entry.resolve(message.result);
            return;
        }
        if (message.method) {
            for (const handler of listeners.get(message.method) || []) handler(message.params);
        }
    };

    function on(method, handler) {
        if (!listeners.has(method)) listeners.set(method, []);
        listeners.get(method).push(handler);
    }

    function call(method, params = {}) {
        if (closed) return Promise.reject(new Error(`CDP closed before ${method}.`));
        return new Promise((resolve, reject) => {
            const id = ++nextId;
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(new Error(`CDP call timed out: ${method}`));
            }, callTimeoutMs);
            pending.set(id, { resolve, reject, method, timer });
            ws.send(JSON.stringify({ id, method, params }));
        });
    }

    function once(method, { timeoutMs = callTimeoutMs } = {}) {
        return new Promise((resolve, reject) => {
            if (!listeners.has(method)) listeners.set(method, []);
            const handlers = listeners.get(method);

            const handler = params => {
                const index = handlers.indexOf(handler);
                if (index >= 0) handlers.splice(index, 1);
                clearTimeout(timer);
                resolve(params);
            };

            const timer = setTimeout(() => {
                const index = handlers.indexOf(handler);
                if (index >= 0) handlers.splice(index, 1);
                reject(new Error(`Timed out waiting for CDP event: ${method}`));
            }, timeoutMs);

            handlers.push(handler);
        });
    }

    async function evaluate(expression) {
        const result = await call('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true,
        });
        if (result.exceptionDetails) {
            const detail = result.exceptionDetails.exception?.description
                || result.exceptionDetails.text
                || 'Unknown evaluation error';
            throw new Error(detail);
        }
        return result.result?.value;
    }

    async function waitFor(expression, { timeoutMs = 20000, intervalMs = 150 } = {}) {
        const deadline = Date.now() + timeoutMs;
        let lastError = null;
        while (Date.now() < deadline) {
            try {
                if (await evaluate(expression)) return;
            } catch (err) {
                lastError = err;
            }
            await sleep(intervalMs);
        }
        throw new Error(`Timed out waiting for: ${expression}${lastError ? ` (${lastError.message})` : ''}`);
    }

    async function setViewport({ width, height, scale = 1, mobile = false }) {
        await call('Emulation.setDeviceMetricsOverride', {
            width,
            height,
            deviceScaleFactor: scale,
            mobile,
        });
    }

    async function navigate(url) {
        // Capture the current document identity so we can prove the next one is new.
        let previousTimeOrigin = null;
        try {
            previousTimeOrigin = await evaluate('performance.timeOrigin');
        } catch { /* no document yet */ }

        // A lingering load event from the previous document must not be mistaken
        // for the navigation's load event.
        await waitFor("document.readyState === 'complete'", { timeoutMs: 15000 }).catch(() => {});

        // Register before navigating so we cannot miss the new document's load.
        const loaded = once('Page.loadEventFired', { timeoutMs: callTimeoutMs });
        const result = await call('Page.navigate', { url });
        if (result?.errorText) throw new Error(`Navigation failed: ${result.errorText}`);
        await loaded;

        const expected = new URL(url).pathname + new URL(url).search;
        await waitFor(`document.readyState === 'complete' && (location.pathname + location.search) === ${JSON.stringify(expected)}`);

        // Runtime.evaluate can still target the old document between commit and
        // the new execution context. A fresh timeOrigin proves we are on the new one.
        if (previousTimeOrigin !== null) {
            await waitFor(`performance.timeOrigin !== ${JSON.stringify(previousTimeOrigin)}`);
        }
    }

    async function screenshot({ fullPage = false } = {}) {
        const params = {
            format: 'png',
            fromSurface: true,
            captureBeyondViewport: fullPage,
        };

        if (fullPage) {
            const metrics = await call('Page.getLayoutMetrics');
            const size = metrics.cssContentSize || metrics.contentSize;
            params.clip = {
                x: 0,
                y: 0,
                width: Math.ceil(size.width),
                height: Math.ceil(size.height),
                scale: 1,
            };
        }

        const result = await call('Page.captureScreenshot', params);
        return Buffer.from(result.data, 'base64');
    }

    async function close() {
        if (!closed) ws.close();
        await Promise.race([closedPromise, sleep(2000)]);
    }

    await call('Page.enable');
    await call('Runtime.enable');

    return { call, once, on, evaluate, waitFor, setViewport, navigate, screenshot, close, closed: closedPromise };
}

/** Best-effort recursive removal (Windows can hold profile locks briefly). */
export async function removeDir(dir, { attempts = 4, delayMs = 250 } = {}) {
    if (!dir) return true;

    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            fs.rmSync(dir, { recursive: true, force: true });
            return true;
        } catch {
            if (attempt === attempts) return false;
            await sleep(delayMs);
        }
    }
    return true;
}
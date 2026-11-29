#!/usr/bin/env node
/**
 * Agent screenshot helper.
 *
 * Serves the repo on an ephemeral port, drives headless Chrome over CDP,
 * seeds a named scenario, and writes a PNG under notes/tmp/ (gitignored).
 *
 * Usage:
 *   node notes/tools/screenshot.mjs --help
 *   node notes/tools/screenshot.mjs --scenario chat --theme nier-dark
 *   node notes/tools/screenshot.mjs --all --out notes/tmp/latest
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    findChrome,
    startStaticServer,
    launchChrome,
    stopChrome,
    waitForDevToolsPort,
    waitForPageTarget,
    connectToPage,
    removeDir,
    sleep,
} from './lib/browser.mjs';
import { SCENARIOS, DEFAULT_SCENARIOS } from './lib/scenarios.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const KNOWN_THEMES = ['kobold', 'nier-dark', 'black-white', 'white-black', 'paper', 'pastel'];

function usage() {
    const scenarios = Object.entries(SCENARIOS)
        .map(([name, s]) => `    ${name.padEnd(14)} ${s.description}`)
        .join('\n');

    return `Agent screenshot helper

Usage:
  node notes/tools/screenshot.mjs [options]

Options:
  -s, --scenario <name>[,name]   Scene(s) to capture (default: chat)
      --all                      Capture every default scene
  -t, --theme <name>             data-theme value (default: kobold)
                                 known: ${KNOWN_THEMES.join(', ')}
      --size <WxH>               Viewport (default: 1280x1000)
      --scale <n>                Device scale factor (default: 1)
      --mobile                   Use a 390x844 mobile viewport
      --full-page                Capture beyond the viewport
      --settle <ms>              Wait after setup before shooting (default: 700)
      --eval "<js>"              Extra JavaScript to evaluate after setup
  -o, --out <path>               Output directory, or a .png for one scene
                                 (default: notes/tmp/latest)
      --url <url>                Capture an existing URL instead of serving the repo
      --chrome <path>            Browser executable (or set CHROME_PATH)
      --keep                     Keep the throwaway Chrome profile
      --json                     Print a machine-readable result
      --timeout <ms>             App readiness timeout (default: 30000)
  -h, --help                     Show this help

Scenes:
${scenarios}

Output:
  PNGs land in notes/tmp/ by default; the directory is gitignored.
  Each run uses a fresh Chrome profile, which is removed afterwards.
`;
}

function parseArgs(argv) {
    const opts = {
        scenarios: [],
        theme: 'kobold',
        width: 1280,
        height: 1000,
        scale: 1,
        mobile: false,
        fullPage: false,
        settle: 700,
        out: null,
        eval: null,
        url: null,
        chrome: null,
        keep: false,
        json: false,
        help: false,
        timeout: 30000,
    };
    let sizeGiven = false;
    let scaleGiven = false;

    for (let i = 0; i < argv.length; i++) {
        const raw = argv[i];
        const [flag, inlineValue] = raw.includes('=') ? raw.split(/=(.*)/s, 2) : [raw, null];
        const value = () => {
            if (inlineValue !== null) return inlineValue;
            const next = argv[++i];
            if (next === undefined) throw new Error(`Missing value for ${flag}`);
            return next;
        };

        switch (flag) {
            case '-h':
            case '--help':
                opts.help = true;
                break;
            case '-s':
            case '--scenario':
                opts.scenarios.push(...String(value()).split(',').map(s => s.trim()).filter(Boolean));
                break;
            case '--all':
                opts.scenarios.push(...DEFAULT_SCENARIOS);
                break;
            case '-t':
            case '--theme':
                opts.theme = String(value());
                break;
            case '--size': {
                const match = String(value()).match(/^(\d+)\s*[x,]\s*(\d+)$/i);
                if (!match) throw new Error(`Invalid --size "${value()}"; expected WxH, e.g. 1280x1000.`);
                opts.width = Number(match[1]);
                opts.height = Number(match[2]);
                sizeGiven = true;
                break;
            }
            case '--scale':
                opts.scale = Number(value());
                if (!Number.isFinite(opts.scale) || opts.scale <= 0) throw new Error('Invalid --scale.');
                scaleGiven = true;
                break;
            case '--mobile':
                opts.mobile = true;
                break;
            case '--full-page':
                opts.fullPage = true;
                break;
            case '--settle':
                opts.settle = Number(value());
                if (!Number.isFinite(opts.settle) || opts.settle < 0) throw new Error('Invalid --settle.');
                break;
            case '-o':
            case '--out':
                opts.out = String(value());
                break;
            case '--eval':
                opts.eval = String(value());
                break;
            case '--url':
                opts.url = String(value());
                break;
            case '--chrome':
                opts.chrome = String(value());
                break;
            case '--keep':
                opts.keep = true;
                break;
            case '--json':
                opts.json = true;
                break;
            case '--timeout':
                opts.timeout = Number(value());
                if (!Number.isFinite(opts.timeout) || opts.timeout <= 0) throw new Error('Invalid --timeout.');
                break;
            default:
                throw new Error(`Unknown option: ${raw}`);
        }
    }

    if (opts.mobile && !sizeGiven) {
        opts.width = 390;
        opts.height = 844;
        if (!scaleGiven) opts.scale = 2;
    }

    if (!opts.scenarios.length) opts.scenarios = ['chat'];
    opts.scenarios = [...new Set(opts.scenarios)];

    for (const name of opts.scenarios) {
        if (!SCENARIOS[name]) {
            throw new Error(`Unknown scenario "${name}". Known: ${Object.keys(SCENARIOS).join(', ')}`);
        }
    }

    return opts;
}

function describeException(params) {
    const details = params.exceptionDetails || {};
    const description = details.exception?.description || details.text || 'Unknown exception';
    const where = details.url ? ` (${details.url}:${details.lineNumber ?? '?'})` : '';
    return `${description}${where}`;
}

function describeConsole(params) {
    const text = (params.args || [])
        .map(arg => arg.value ?? arg.description ?? arg.type ?? '')
        .join(' ');
    return text || '(empty console.error)';
}

function resolveOutputs(opts) {
    const outArg = opts.out || path.join(ROOT, 'notes', 'tmp', 'latest');
    const single = opts.scenarios.length === 1;

    if (single && path.extname(outArg).toLowerCase() === '.png') {
        const file = path.resolve(outArg);
        return { outDir: path.dirname(file), outFile: file };
    }

    if (!single && path.extname(outArg).toLowerCase() === '.png') {
        throw new Error('--out must be a directory when capturing multiple scenarios.');
    }

    return { outDir: path.resolve(outArg), outFile: null };
}

async function main() {
    let opts;
    try {
        opts = parseArgs(process.argv.slice(2));
    } catch (error) {
        console.error(`error: ${error.message}\n`);
        console.error(usage());
        process.exitCode = 2;
        return;
    }

    if (opts.help) {
        console.log(usage());
        return;
    }

    const { outDir, outFile } = resolveOutputs(opts);
    fs.mkdirSync(outDir, { recursive: true });

    const tmpDir = path.join(ROOT, 'notes', 'tmp');
    const profileDir = path.join(
        tmpDir,
        `.chrome-profile-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
    );

    let server = null;
    let chrome = null;
    let client = null;
    let cleaning = false;

    const cleanup = async () => {
        if (cleaning) return;
        cleaning = true;

        if (client) await client.close().catch(() => {});
        if (chrome) stopChrome(chrome.child);
        if (server) await server.close().catch(() => {});

        if (opts.keep) {
            console.log(`profile kept: ${path.relative(ROOT, profileDir)}`);
        } else {
            const removed = await removeDir(profileDir);
            if (!removed) {
                console.warn(`warning: could not remove ${path.relative(ROOT, profileDir)} (browser may still hold it)`);
            }
        }
    };

    const onSignal = async signal => {
        await cleanup();
        process.exit(signal === 'SIGINT' ? 130 : 143);
    };
    process.once('SIGINT', () => { onSignal('SIGINT'); });
    process.once('SIGTERM', () => { onSignal('SIGTERM'); });

    const results = [];
    const consoleErrors = [];

    try {
        const chromePath = opts.chrome || findChrome();

        let appUrl;
        if (opts.url) {
            appUrl = opts.url;
        } else {
            server = await startStaticServer(ROOT);
            appUrl = `${server.url}/index.html`;
        }

        chrome = launchChrome({
            chromePath,
            profileDir,
            width: opts.width,
            height: opts.height,
        });

        const devtoolsPort = await waitForDevToolsPort(profileDir, chrome.child);
        const target = await waitForPageTarget(devtoolsPort);
        client = await connectToPage(target.webSocketDebuggerUrl);

        client.on('Runtime.exceptionThrown', params => {
            consoleErrors.push(describeException(params));
        });
        client.on('Runtime.consoleAPICalled', params => {
            if (params.type === 'error') consoleErrors.push(describeConsole(params));
        });

        await client.setViewport({
            width: opts.width,
            height: opts.height,
            scale: opts.scale,
            mobile: opts.mobile,
        });

        // initApp() is async and ends by calling updateDocumentTitle(); the
        // initial title is "Modular AI Frontend", so a changed title (plus an
        // open IndexedDB connection) proves slot loading has finished.
        const appReady = "(() => { const app = window.settingsUI && window.settingsUI.uiManager; return Boolean(app && app.storage && app.storage.db && document.title && document.title !== 'Modular AI Frontend'); })()";
        const startedAt = Date.now();

        for (let index = 0; index < opts.scenarios.length; index++) {
            const scenario = opts.scenarios[index];
            const sceneUrl = opts.url
                ? opts.url
                : `${appUrl}?scene=${index + 1}`;

            await client.navigate(sceneUrl);
            await client.waitFor(appReady, { timeoutMs: opts.timeout });
            await client.waitFor("document.readyState === 'complete'", { timeoutMs: 10000 }).catch(() => {});

            await client.evaluate(
                `document.documentElement.setAttribute('data-theme', ${JSON.stringify(opts.theme)});`
            );

            await client.evaluate(SCENARIOS[scenario].setup());

            if (opts.eval) await client.evaluate(opts.eval);

            await sleep(opts.settle);

            const png = await client.screenshot({ fullPage: opts.fullPage });
            const file = outFile || path.join(outDir, `${scenario}-${opts.theme}-${opts.width}x${opts.height}.png`);
            fs.writeFileSync(file, png);

            results.push({ scenario, theme: opts.theme, file });
            if (!opts.json) {
                console.log(`✓ ${scenario.padEnd(14)} [${opts.theme}] ${path.relative(ROOT, file)}`);
            }
        }

        if (consoleErrors.length) {
            if (!opts.json) {
                console.log(`\nconsole errors (${consoleErrors.length}):`);
                for (const line of consoleErrors.slice(0, 20)) console.log(`  ! ${line}`);
                if (consoleErrors.length > 20) console.log(`  … ${consoleErrors.length - 20} more`);
            }
        }

        if (opts.json) {
            console.log(JSON.stringify({
                ok: true,
                theme: opts.theme,
                viewport: { width: opts.width, height: opts.height, scale: opts.scale, mobile: opts.mobile },
                durationMs: Date.now() - startedAt,
                screenshots: results,
                consoleErrors,
            }, null, 2));
        }
    } catch (error) {
        process.exitCode = 1;
        if (opts.json) {
            console.log(JSON.stringify({ ok: false, error: error.message, consoleErrors }, null, 2));
        } else {
            console.error(`\nerror: ${error.message}`);
            if (chrome?.stderr?.length) {
                const tail = chrome.stderr.join('').trim().split(/\r?\n/).slice(-6).join('\n');
                if (tail) console.error(`\nchrome stderr:\n${tail}`);
            }
        }
    } finally {
        await cleanup();
    }
}

main();
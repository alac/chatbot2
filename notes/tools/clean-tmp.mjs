#!/usr/bin/env node
/**
 * Recursively clean notes/tmp (screenshots, throwaway Chrome profiles, logs).
 *
 * Guardrails:
 *  - only ever touches <repo>/notes/tmp
 *  - refuses if notes/tmp is a symlink
 *  - refuses if the resolved path escapes the repo's notes/tmp
 *  - retries entries that a crashed browser still has locked
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP = path.join(ROOT, 'notes', 'tmp');

function usage() {
    return `Clean notes/tmp

Usage:
  node notes/tools/clean-tmp.mjs [options]

Options:
  --dry-run       List what would be removed, change nothing
  --keep-latest   Keep the notes/tmp/latest directory
  --json          Machine-readable result
  -h, --help      Show this help
`;
}

function parseArgs(argv) {
    const opts = { dryRun: false, keepLatest: false, json: false, help: false };
    for (const arg of argv) {
        switch (arg) {
            case '--dry-run': opts.dryRun = true; break;
            case '--keep-latest': opts.keepLatest = true; break;
            case '--json': opts.json = true; break;
            case '-h':
            case '--help': opts.help = true; break;
            default: throw new Error(`Unknown option: ${arg}`);
        }
    }
    return opts;
}

function samePath(a, b) {
    return process.platform === 'win32'
        ? a.toLowerCase() === b.toLowerCase()
        : a === b;
}

function describeSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function measure(target) {
    let entries = 0;
    let bytes = 0;

    let rootStat;
    try { rootStat = fs.lstatSync(target); } catch { return { entries, bytes }; }
    if (!rootStat.isDirectory()) {
        return { entries: 1, bytes: rootStat.isFile() ? rootStat.size : 0 };
    }

    const walk = current => {
        for (const name of fs.readdirSync(current)) {
            const full = path.join(current, name);
            let stat;
            try { stat = fs.lstatSync(full); } catch { continue; }
            entries++;
            // Never follow symlinks while measuring; rmSync removes the link itself.
            if (stat.isDirectory()) walk(full);
            else if (!stat.isSymbolicLink()) bytes += stat.size;
        }
    };

    walk(target);
    return { entries, bytes };
}

function removeWithRetry(target, attempts = 4) {
    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            fs.rmSync(target, { recursive: true, force: true });
            return true;
        } catch {
            if (attempt === attempts) return false;
            // Synchronous sleep: cleanup is a short-lived, single-purpose process.
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
        }
    }
    return true;
}

function main() {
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

    const result = {
        ok: true,
        tmpDir: TMP,
        dryRun: opts.dryRun,
        removed: [],
        kept: [],
        entries: 0,
        bytes: 0,
        errors: [],
    };

    if (!fs.existsSync(TMP)) {
        if (opts.json) console.log(JSON.stringify({ ...result, message: 'notes/tmp does not exist' }, null, 2));
        else console.log('notes/tmp does not exist; nothing to clean.');
        return;
    }

    // Symlinks could make a recursive delete escape the intended directory.
    const tmpStat = fs.lstatSync(TMP);
    if (tmpStat.isSymbolicLink()) {
        throw new Error('Refusing to clean: notes/tmp is a symlink.');
    }
    if (!tmpStat.isDirectory()) {
        throw new Error('Refusing to clean: notes/tmp is not a directory.');
    }

    const realRoot = fs.realpathSync(ROOT);
    const realTmp = fs.realpathSync(TMP);
    const expected = path.join(realRoot, 'notes', 'tmp');
    if (!samePath(realTmp, expected)) {
        throw new Error(`Refusing to clean: ${realTmp} is not ${expected}.`);
    }
    if (realTmp === path.parse(realTmp).root || samePath(realTmp, realRoot)) {
        throw new Error('Refusing to clean a root or repo directory.');
    }

    const names = fs.readdirSync(TMP).sort();
    const targets = names.filter(name => !(opts.keepLatest && name === 'latest'));

    for (const name of names) {
        if (!targets.includes(name)) result.kept.push(name);
    }

    for (const name of targets) {
        const full = path.join(TMP, name);
        const stats = measure(full);
        result.entries += stats.entries;
        result.bytes += stats.bytes;

        if (opts.dryRun) {
            result.removed.push(name);
            continue;
        }

        const stat = fs.lstatSync(full);
        const ok = removeWithRetry(full);
        if (ok) {
            result.removed.push(name);
        } else {
            result.errors.push(name);
            if (stat.isDirectory()) result.kept.push(`${name} (locked)`);
        }
    }

    if (!opts.dryRun && result.errors.length) {
        result.ok = false;
        process.exitCode = 1;
    }

    if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
    }

    if (opts.dryRun) {
        console.log(`notes/tmp: would remove ${result.entries} file(s), ${describeSize(result.bytes)}`);
        for (const name of result.removed.slice(0, 40)) console.log(`  - ${name}`);
        if (result.removed.length > 40) console.log(`  … ${result.removed.length - 40} more top-level entries`);
        if (result.kept.length) console.log(`kept: ${result.kept.join(', ')}`);
        return;
    }

    console.log(`cleaned notes/tmp: removed ${result.entries} file(s), ${describeSize(result.bytes)}`);
    if (result.kept.length) console.log(`kept: ${result.kept.join(', ')}`);
    if (result.errors.length) {
        console.error(`could not remove: ${result.errors.join(', ')}`);
        console.error('A browser may still hold the profile; close it and rerun.');
    }
}

try {
    main();
} catch (error) {
    console.error(`error: ${error.message}`);
    process.exitCode = 1;
}
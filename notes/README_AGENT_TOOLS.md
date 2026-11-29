# Agent Tooling

Utilities for agents working on this repo. Nothing here ships with the app:
`update_sw.py` only hashes `index.html`, `manifest.json`, `js/`, and `css/`, so
this directory is never added to the PWA cache.

Only `notes/tools/` and this README are tracked by git; the rest of `notes/`
(architecture notes, scratch files) and `notes/tmp/` stay ignored.

## Screenshots — `notes/tools/screenshot.mjs`

One command that:

1. serves the repo on an ephemeral `127.0.0.1` port,
2. launches headless Chrome/Edge with a throwaway profile under `notes/tmp/`,
3. connects over the DevTools protocol,
4. seeds a named in-memory scenario (no real IndexedDB data is touched),
5. writes PNGs under `notes/tmp/`,
6. shuts down the server/browser and deletes the profile.

No `package.json`, no installs — it uses Node's built-in HTTP server and
Node 22's global `WebSocket`/`fetch`.

### Quick start

```bash
node notes/tools/screenshot.mjs --help

node notes/tools/screenshot.mjs --scenario chat
node notes/tools/screenshot.mjs --scenario chat --theme nier-dark
node notes/tools/screenshot.mjs --all --theme kobold
node notes/tools/screenshot.mjs --scenario settings --size 1440x900 --full-page
```

On Windows you can use the wrapper instead:

```bat
notes\tools\screenshot.cmd --scenario chat --theme nier-dark
```

### Options

| Option | Default | Meaning |
| :--- | :--- | :--- |
| `-s, --scenario <name>[,name]` | `chat` | Scene(s) to capture. |
| `--all` | — | Capture `empty, chat, choices, settings`. |
| `-t, --theme <name>` | `kobold` | Sets `data-theme` before shooting. |
| `--size <WxH>` | `1280x1000` | Viewport in CSS pixels. |
| `--scale <n>` | `1` | Device scale factor (higher = larger PNG). |
| `--mobile` | — | `390x844` viewport at `2x`. |
| `--full-page` | — | Capture beyond the viewport. |
| `--settle <ms>` | `700` | Wait after setup before the shot. |
| `--eval "<js>"` | — | Extra JS evaluated after the scenario. |
| `-o, --out <path>` | `notes/tmp/latest` | Directory, or a `.png` for one scene. |
| `--url <url>` | — | Capture an existing URL instead of serving the repo. |
| `--chrome <path>` | auto | Browser executable (or set `CHROME_PATH`). |
| `--keep` | — | Keep the throwaway Chrome profile for debugging. |
| `--json` | — | Machine-readable result on stdout. |
| `--timeout <ms>` | `30000` | App-readiness timeout. |

Scenes live in `notes/tools/lib/scenarios.mjs`:

- `empty` — no turns, useful for theme/layout baselines.
- `chat` — multi-turn markdown with a blockquote and timeline markers.
- `choices` — chat plus a branching `<choice>` turn.
- `settings` — App settings modal over chat (UX/display tab).
- `chat-settings` — Chat settings modal over chat (Memory tab).

Output files are named `<scenario>-<theme>-<W>x<H>.png`, e.g.
`notes/tmp/latest/chat-nier-dark-1280x1000.png`.

## Cleaning `notes/tmp` — `notes/tools/clean-tmp.mjs`

Recursively removes screenshots, throwaway Chrome profiles, and any other
scratch files under `notes/tmp/`. Use this instead of `rm -rf` so destructive
shell commands do not need to be approved every time.

```bash
node notes/tools/clean-tmp.mjs --dry-run     # show what would go
node notes/tools/clean-tmp.mjs               # remove everything
node notes/tools/clean-tmp.mjs --keep-latest # keep notes/tmp/latest
```

Windows wrapper: `notes\tools\clean-tmp.cmd`.

Guardrails: it only touches `<repo>/notes/tmp`, refuses if that path is a
symlink or resolves somewhere else, never follows symlinks while measuring,
and retries locked profile directories a few times.

### Why this shape

- **Everything stays in the repo.** Screenshots, profiles, and any logs live
  under `notes/tmp/` (gitignored), so only one directory needs to be allowed.
- **One lifecycle owner.** The static server, browser, and CDP socket are
  created and destroyed by the same process, including on Ctrl-C.
- **No stale state.** Each run gets a fresh Chrome profile and each scenario
  gets a fresh page load, so service-worker caches and previous scenes do not
  leak into the next screenshot.
- **App coupling is isolated.** `lib/fixtures.mjs` holds content and
  `lib/scenarios.mjs` holds DOM/app hooks. Plumbing in `lib/browser.mjs` does
  not know anything about `StoryState`; app refactors only touch the scenario
  files.

### Adding a scenario

1. Add fixture content to `notes/tools/lib/fixtures.mjs`.
2. Add an entry to `SCENARIOS` in `notes/tools/lib/scenarios.mjs`; `setup()`
   must return a JavaScript source string that ends with a return value.
3. Run `node notes/tools/screenshot.mjs --scenario <name>`.

Because seeds go through the app's own public-ish surface
(`window.settingsUI.uiManager` and `StoryState` mutators), they render exactly
like real turns — but they exist only in memory for the duration of the shot.

### Troubleshooting

- **Browser not found** — set `CHROME_PATH`, e.g.
  `set CHROME_PATH=C:\Program Files\Google\Chrome\Application\chrome.exe`.
- **Blank/slow page** — the app loads `marked`/`DOMPurify` from CDNs; give it
  network access or raise `--timeout`.
- **Leftover profile** — `--keep` prints the path; remove it manually if a
  crashed run could not.
- **Need a DOM probe instead of a picture** — use `--eval` to return/print
  values, or copy `lib/browser.mjs`'s `evaluate()` helper into a small script.
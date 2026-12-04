# swoof — SWF-to-Browser Transpiler

**swoof** statically transpiles Adobe Flash `.swf` files into plain JavaScript that runs in modern browsers — no Flash plugin required.

It parses the binary SWF format, decodes tags (shapes, timelines, sounds, fonts), and transpiles embedded ActionScript bytecode (AVM1 and AVM2) to ES2020 class-based JavaScript with structured control flow (`while`, `if/else`).

---

## Install and run

Install Node.js 20 or later. Run the published CLI without installing it globally:

```bash
npx swf2js --help
npx swf2js -o out "path/to/game.swf"
```

To run from a source checkout, install the locked dependencies and check the CLI:

```bash
npm ci
npm start -- --help
```

Convert a demo SWF from the source checkout to try the full workflow:

```bash
npm start -- -o out demos/neon-grid.swf
```

### Swoof Studio

Swoof Studio, the browser-based animation editor, ships in the same package. Start it without installing anything (the `-p` option names the package that holds the `studio` command):

```bash
npx -p swf2js studio
```

From a source checkout, run `npm run studio`. Studio opens at `http://localhost:4810` and keeps projects in `studio-projects/` under the directory you start it from; pass `--projects <dir>` (or set `SWOOF_PROJECTS`) to keep them elsewhere, and `--port <n>` to change the port.

Open `out/neon-grid/index.html` in a browser. Click a square to make your move. The computer takes the next turn.

To convert your own movie from the source checkout, run `npm start -- -o out "path/to/game.swf"` and open `out/game/index.html`. If you omit `-o`, Swoof creates the output folder next to the source SWF.

To test over HTTP, serve the output directory with Python 3 and open `http://127.0.0.1:8000/neon-grid/`.

```bash
python3 -m http.server 8000 --bind 127.0.0.1 --directory out
```

## Test with the provided demos

The demo SWFs are included in the source checkout, but not in the published npm package. Run this command from the project directory to convert all seven demos.

```bash
npm start -- -o out/demos demos/*.swf
```

Open `out/demos/<folder>/index.html` for each demo. Click inside the game before using keyboard controls.

| Demo folder | What to try |
|---|---|
| `swoof-intro` | Watch the rocket launch, landing, and feature slides. Click **Replay with sound** in the lower-right corner to test the soundtrack. |
| `relic-match` | Flip two cards. Look for matching pairs to stay face up and for the move counter to update. Press **R** to shuffle. |
| `neon-grid` | Click an empty square to play tic-tac-toe against the computer. Check that it replies and that **R** starts a new round. |
| `vesper-patrol` | Click **Start Patrol**. Move with the arrow keys or **WASD**, fire with **Space**, and pause or resume with **P**. |
| `target-circuit` | Click **Start Run**, then click the colored rings. Check that a hit advances the target and increases the score. |
| `signal-sequence` | Click **Start Pattern**. Watch the sequence, then repeat it by clicking the pads or pressing **1** through **4**. |
| `lane-relay` | Click **Start Run**. Use **Left**, **Up**, and **Right** to switch to the left, center, and right lanes and pass through barrier openings. |

---

## License

**swoof** is available under a dual-licensing model:

* **Open Source:** Licensed under the [GNU General Public License v3.0](./LICENSE-GPL) (`GPL-3.0-only`).
* **Commercial License:** For proprietary use without GPL obligations, contact the project maintainer to discuss a commercial license.

## Usage

```bash
npx swf2js [options] <file.swf> [file.swf ...]
```

| Option | Description |
|---|---|
| `--inspect` | Pretty-print the parsed SWF structure (tags, frames, assets) |
| `--actionscript` | Print transpiled ActionScript as JavaScript to stdout |
| `--pack-timeline` | Pack timeline data even for small movies |
| `--plain-timeline` | Keep timeline data readable and usable without browser gzip support |
| `--output-dir, -o <path>` | Output directory for the generated bundle |
| `--verbose` | Print per-tag diagnostics |
| `--warn-unknown` | Warn on unrecognized tags or opcodes |
| `--version, -v` | Print version |
| `--help, -h` | Print help |

---

## How to Transpile

### 1. Inspect the SWF structure

See what's inside the file before transpiling:

```bash
node swf2js/cli.js game.swf --inspect
```

This prints a tree of parsed tags — frames, shapes, sounds, embedded scripts — without generating any output files.

### 2. View the transpiled JavaScript

Print the transpiled ActionScript (AVM1 + AVM2) to your terminal:

```bash
node swf2js/cli.js game.swf --actionscript
```

Redirect to a file for review:

```bash
node swf2js/cli.js game.swf --actionscript > game.js
```

The output is self-contained ES2020 — class definitions, method bodies, and runtime stubs — parsed and validated against `acorn`.

### 3. Convert multiple movies for the browser

```bash
node swf2js/cli.js -o out archive/Swf/*.swf
```

---

## Running the Output

Open the generated `index.html` in a browser and keep the movie folder's files together (and, after a batch conversion, next to the shared `swoof.js`). Use `--actionscript` when you want to inspect the compiled script.

```
out/
  swoof.js                 player, shared when one run converts several movies into out/
  <movie>/index.html
  <movie>/swoof.js         player, when the movie was converted on its own or with --standalone
  <movie>/movie-data.js
  <movie>/bundle.js
  <movie>/binary-data.js   only when the movie links ByteArray data
  <movie>/assets/
```

| File | Contents |
|---|---|
| `swoof.js` | The player: `__swoof_swflib.mountMovie(...)`, the `swoof.*` API, AVM1 and AVM2 helpers, Canvas rendering, effects, input, and audio. In the movie folder for a single movie; once in the output folder for a batch |
| `movie-data.js` | Movie descriptor (stage, assets, symbol classes) plus frames, scene labels, and symbols. Shape geometry is a compact binary path stream. Data from 512 KiB is gzip-packed when that saves at least a quarter |
| `binary-data.js` | Original linked ByteArray payloads, retained for ActionScript code that reads or changes them |
| `bundle.js` | Compiled ActionScript and the installer only. ActionScript bodies used more than once are emitted once |
| `assets/` | Images, sounds, fonts, and compiled embedded movies loaded on demand. Named children use paths such as `assets/preloader/preloader.js` |

**Shared or standalone player.** A movie converted on its own is self-contained: its folder holds its own `swoof.js`. When one run converts several movies into the same folder (`swf2js -o out a.swf b.swf`, or a glob), they all load one `../swoof.js`, so the copies cannot drift apart. `--standalone` gives each movie its own copy even in a batch. A later batch run into the folder rewrites the shared `swoof.js` with the current build. Each movie records the player build it was converted with, and logs a console warning if it loads a different one; reconvert it, or convert it on its own (or with `--standalone`) so it keeps its own copy.

**Generated code size.** Output JavaScript is minified with esbuild (names are kept, so stack traces stay readable). The sources in `swf2js/` and `swooflib/` are never changed. `--readable` writes unminified output for debugging.

**Audio.** MP3 sounds are copied as they are. ADPCM sounds stay compressed in `assets/sound_*.js` and are decoded to WAV in the browser while the movie loads (about 4× smaller than WAV). Nellymoser and Speex sounds are re-encoded as MP3 with FFmpeg. `--wav-audio` writes WAV files instead.

The player source is the ES modules in `swooflib/`, which Swoof Studio also serves. The default output bundles them into one `swoof.js` with no import statements, so a generated folder still opens from disk. `--swoof split` copies those modules into a `swoof/` folder and loads them from each movie's `boot.js`; that form needs a web server. Packed movie data opens directly from disk in browsers with `DecompressionStream` support. Use `--plain-timeline` for older browsers or to inspect the data as text.

The shared AVM2 runtime registers classes and methods, initializes activation slots, and caches ordered property keys from each compiled block's namespace table. Compiled AVM1 scripts use shared enumeration and string helpers.

The emitted linkage table routes an unmodified embedded ByteArray straight to its compiled child movie. The runtime decodes the original payload on the first byte read, write, or fallback comparison.

Use `--omit-embedded-swf-bytes` for movies that pass their linked child resources directly to `Loader.loadBytes`. This keeps the compiled children and removes their original SWF bytes from the output. Direct byte access to those resources requires the regular export. Non-SWF binary assets and SWFs that could not be precompiled keep their data.

Swoof automatically precompiles referenced SWFs beside the main SWF when their filenames appear as literals in ActionScript or as imported assets. The export loads the generated JavaScript on demand.

- Use `--companion-swf movies/intro.swf` for a package-relative subfolder or a filename computed at runtime.
- Use `--companion-swf intro.swf=../shared/opening.swf` to map the movie’s requested URL to a file elsewhere. The file path is relative to the CLI’s working directory unless absolute.
- Use `--blank-companion-swf 'http://ads.example.test/preroll.swf'` for a transparent placeholder. It loads as a compiled two-frame clip and stops on its second frame. It has no source SWF or custom application events.

These options are repeatable. Explicit mappings also accept complete HTTP(S) URLs backed by local files. A mapping to a local `.js` file packages a movie factory. The script assigns a function to `document.currentScript._swoofMovieFactory` that returns a detached DisplayObject.

A source SWF can carry its local mappings in a sibling `<movie>.companions.json` file. The JSON object maps requested SWF URLs to paths inside the source directory. Explicit CLI mappings take precedence. Raze 2 uses this manifest to preserve its offline companion on ordinary rebuilds.

```sh
node swf2js/cli.js archive/Swf/raze-2.swf
```

AS3 `Loader.load` and AVM1 clip loading use these compiled companions, including with `--omit-embedded-swf-bytes`.

An unregistered SWF URL completes with a transparent two-frame movie. Its loader reports zero source bytes and the clip stops on frame 2. Package a companion to provide the original movie and its application events.

### Allow networking in Studio and swf2js

**Allow networking** controls movie requests to other websites and defaults to **Disallow**. In Studio, choose **Properties → Document properties → Preview → Allow networking**. The Export dialog copies that choice into **Allow networking in exported HTML**, where you can change it for that download. In swf2js, set the mode with `--allow-networking`. The existing `--external-resources` flag is an alias.

```sh
node swf2js/cli.js game.swf --allow-networking prompt
```

| Mode | What happens when the movie plays |
| --- | --- |
| `disallow` (default) | Starts immediately. External loads finish locally. The developer console logs the resource type and destination origin. |
| `prompt` | **Prompt at startup** asks once before any movie script runs. **Play offline** or Escape uses Disallow. **Allow networking** uses Allow for this playback. |
| `allow` | Starts immediately with external HTTP(S) resource requests enabled. Browser rules such as CORS and mixed-content restrictions still apply. |

**Opening websites** has a separate permission in all three modes. The first external HTTP(S) link from AS2 `getURL`, AS3 `navigateToURL`, or linked text displays its destination. **Allow links** opens it in a new tab and authorizes later external links for this playback. **Block links** or Escape dismisses it and blocks later links. Calls made while the question is open are discarded. Reloading or restarting Preview clears the choice. Local links keep working, and external form submissions also require external resource access.

**Clipboard and saves.** The Flash clipboard API requires a browser-recognized user interaction to write text. Flash `SharedObject` reads, writes, clears, and disk-usage queries are scoped to the current game. A saved Studio project's HTML exports keep the same identity across edits. For swf2js the identity comes from the source SWF, and for an unsaved Studio export it comes from the project contents. Earlier unscoped entries stay in the browser and are excluded from the new save system. Studio Preview keeps saves in memory for the current playback.

All three modes can use embedded assets, packaged companion movies, and files served inside the movie’s directory. In a hosted export, other files on the same origin are local. A different scheme, host, or port is external. Studio isolates the running movie from the editor and limits its local file access to its own preview directory. In Disallow mode, data requests complete with empty data, images become transparent, unregistered SWFs complete with a blank clip, and blocked sounds complete silently. Games that require an actual server reply, such as a login token or level data, still need that service. Remote SWF code always needs a packaged companion and the browser JavaScript bridge is disabled in the generated player.

Studio Preview also disables camera, microphone, screen capture, location, clipboard reads, payments, and USB access through the browser's Permissions Policy. For a public archive, serve converted HTML on an origin dedicated to games, separate from accounts and editor APIs. Standalone exports run JavaScript with their hosting origin's privileges, and the ActionScript runtime can resolve browser globals. The movie settings govern the supported Flash APIs.

Re-export existing HTML to apply the setting. **Download SWF** produces a Flash file whose network permissions are controlled by its player.

---

## Running Tests

```bash
# Unit + property tests
npm test

# Studio project, import and export tests
node --test studio/*.test.js

# Studio editor interactions in Chromium
node studio/tests/timeline-browser.mjs

# SWF corpus integration tests
npm run test:integration
```

---

## Project Layout

```
swf2js/
  cli.js                    # Entry point
  parser/                   # Binary SWF parser (bit-reader, swf-parser)
  decoder/                  # Tag decoder (shapes, fonts, sounds, DoABC, DoAction)
  transpiler/
    avm1/                   # AVM1 ActionScript transpiler
    avm2/                   # AVM2 ActionScript 3 transpiler (abc-reader, avm2-transpiler)
    cfg-structurer.js       # Control-flow graph → structured JS (while/if/else)
    actionscript.js         # Coordinator: runs AVM1 + AVM2 transpilation
  util/                     # Diagnostics, bit utilities
archive/Swf/                # Test corpus (27 Flash games)
```

---

## Status

| Feature | Status |
|---|---|
| SWF parsing (all tag types) | ✅ |
| AVM1 ActionScript transpilation | ✅ |
| AVM2 ActionScript 3 transpilation | ✅ |
| CFG structured control flow | ✅ |
| Timeline / display-list codegen | ✅ |
| Shape → Canvas 2D rendering | ✅ |
| Audio / sound playback | ✅ |
| HTML bundle output | Available through the CLI |

**Capability matrix** (shapes, morphs, tweens, swflib)

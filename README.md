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
node src/cli.js game.swf --inspect
```

This prints a tree of parsed tags — frames, shapes, sounds, embedded scripts — without generating any output files.

### 2. View the transpiled JavaScript

Print the transpiled ActionScript (AVM1 + AVM2) to your terminal:

```bash
node src/cli.js game.swf --actionscript
```

Redirect to a file for review:

```bash
node src/cli.js game.swf --actionscript > game.js
```

The output is self-contained ES2020 — class definitions, method bodies, and runtime stubs — parsed and validated against `acorn`.

### 3. Convert multiple movies for the browser

```bash
node src/cli.js -o out archive/Swf/*.swf
```

---

## Running the Output

Open the generated `index.html` in a browser and keep its companion files and `assets/` directory together. Use `--actionscript` when you want to inspect the compiled script.

| File | Contents |
|---|---|
| `swoof.js` | Shared player with `__swoof_swflib.mountMovie(...)`, the `swoof.*` API, AVM1 and AVM2 helpers, Canvas rendering, effects, input, and audio. `--swoof split` writes the same modules into `swoof/` instead |
| `timeline-data.js` | Frames, scene labels, symbols, and geometry. CLI output packs timelines at 8 MiB when packing saves space. |
| `binary-data.js` | Original linked ByteArray payloads, retained for ActionScript code that reads or changes them |
| `bundle.js` | One shared-player call with movie metadata, compiled ActionScript, and compact class and namespace metadata |
| `assets/` | Images, sounds, and compiled embedded movies loaded on demand. Named children use paths such as `assets/preloader/preloader.js`. |

The player source is the ES modules in `src/runtime/swflib/`. The default output bundles them into one `swoof.js` with no import statements, so a generated folder still opens from disk. `--swoof split` copies those modules into a `swoof/` folder and loads them from `swoof/boot.js`; that form needs a web server. Every conversion using the same transpiler sources emits the same player. Each folder includes a copy for playback. A web server can use one shared copy for its generated pages. Packed timelines use gzip in a classic JavaScript sidecar and open directly from disk in browsers with `DecompressionStream` gzip support. Use `--plain-timeline` for older browsers or to inspect a large timeline as text.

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
node src/cli.js archive/Swf/raze-2.swf
```

AS3 `Loader.load` and AVM1 clip loading use these compiled companions, including with `--omit-embedded-swf-bytes`.

An unregistered SWF URL loads a small unavailable-movie animation from the shared runtime without a network request. The placeholder sends the normal load completion events, plays for one second, and then holds on frame 2. It exposes zero source bytes. Use an explicit mapping for the original movie or `--blank-companion-swf` for a transparent replacement.

---

## Running Tests

```bash
# Unit + property tests
npm test

# SWF corpus integration tests
npm run test:integration
```

---

## Project Layout

```
src/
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

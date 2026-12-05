// Token launch radar — entrypoint (Node 22, standard library only).
//
// Reads the sealed snapshot at /input/snapshot.json (override with
// --input <file|dir>), scores every rankable pre-token protocol with the
// peer-comps model in lib/model.ts (v2: winsorized geometric peer ratios
// with published quartiles, explicit token status per row, five farm
// capital tiers), then writes into /output:
//   board.json    the ranked board the gate checks
//   data.js       the same board as window.RADAR for the static page
//   dashboard/    this repo's page (index.html, app.css, app.js)
//   screenshots/  this repo's three captures of that page
//   dossier.json  buildDossier(...) over the two folders above, written
//                 last because the scorer rebuilds and byte-compares it
//
// Every output file is left mode 0644 and every folder 0755: the grader
// reads as a different user, and tighter modes fail the run.
//
// Local run:  mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json

import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardProblem, buildPayload, dataScript, parseSnap } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const repoDir = fileURLToPath(new URL('.', import.meta.url));

const TEXT_CAP = 65_536;
const SHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DASH_CAPS = { max_files: 400, max_bytes: 4_194_304 };
const PLAIN_FILE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function flagValue(name: string, fallback: string): string {
  const args = process.argv;
  const at = args.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < args.length) return args[at + 1]!;
  const glued = args.find((a) => a.startsWith(`--${name}=`));
  return glued === undefined ? fallback : glued.slice(name.length + 3);
}

function fail(message: string, code: number): never {
  process.stderr.write(`token radar: ${message}\n`);
  process.exit(code);
}

const inputArg = flagValue('input', '/input');
const inputPath = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputPath)) {
  fail(`no snapshot at ${inputPath} — pass --input <snapshot.json|directory> or mount the sealed /input`, 2);
}
const outDir = flagValue('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snap = parseSnap(readFileSync(inputPath, 'utf8'));
const { board, payload } = buildPayload(snap);
const problem = boardProblem(board, snap);
if (problem !== null) fail(`the model produced a board the gate refuses: ${problem}`, 1);

mkdirSync(outDir, { recursive: true, mode: 0o755 });

// Best-effort chmod: the grader mounts /output root-owned and runs as a
// different user, so chmod on a directory we do not own throws EPERM.
// Never let a mode fix crash the run; mkdir/write mode options below
// already give fresh files and folders the right modes.
function safeChmod(target: string, mode: number): void {
  try {
    chmodSync(target, mode);
  } catch {
    // Not our file to chmod (e.g. root-owned mount) — leave the mode.
  }
}

function writeOut(name: string, contents: string): void {
  const target = join(outDir, name);
  writeFileSync(target, contents, { mode: 0o644 });
  safeChmod(target, 0o644);
}

writeOut('board.json', `${JSON.stringify({ rows: board })}\n`);
writeOut('data.js', dataScript(payload));

function copyTree(fromDir: string, toDir: string): string[] {
  if (!existsSync(fromDir)) return [];
  mkdirSync(toDir, { recursive: true, mode: 0o755 });
  safeChmod(toDir, 0o755);
  const copied: string[] = [];
  for (const entry of readdirSync(fromDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const src = join(fromDir, entry.name);
    const dst = join(toDir, entry.name);
    if (entry.isDirectory()) {
      copied.push(...copyTree(src, dst));
    } else if (entry.isFile()) {
      copyFileSync(src, dst);
      // The repo is mounted read-only, so copies arrive mode 0444;
      // the copy is ours, so chmod works — but never crash on it.
      safeChmod(dst, 0o644);
      copied.push(entry.name);
    }
  }
  return copied;
}

const dashFiles = copyTree(join(repoDir, 'dashboard'), join(outDir, 'dashboard'));
if (!dashFiles.includes('index.html')) fail('dashboard/ holds no index.html to copy', 1);
if (!dashFiles.some((name) => name.endsWith('.css'))) fail('dashboard/ holds no .css file; the gate requires at least one', 1);
if (!dashFiles.some((name) => name.endsWith('.js'))) fail('dashboard/ holds no .js file; the gate requires at least one', 1);

const shots = copyTree(join(repoDir, 'screenshots'), join(outDir, 'screenshots'));
if (shots.length < 3) {
  fail(`screenshots/ holds ${shots.length} image(s); the entry needs 3: the board, a detail view and a filtered view`, 1);
}
for (const name of shots) {
  if (!PLAIN_FILE.test(name)) fail(`screenshots/${name}: file names are letters, digits and . _ -, 1 to 128 characters`, 1);
  if (statSync(join(outDir, 'screenshots', name)).size > SHOT_CAPS.max_bytes) {
    fail(`screenshots/${name} is over the ${SHOT_CAPS.max_bytes}-byte screenshot cap`, 1);
  }
}

writeOut('dossier.json', buildDossier(outDir, { text_max_bytes: TEXT_CAP, screenshots: SHOT_CAPS, dashboard: DASH_CAPS }));

process.stdout.write(
  `token radar: ${snap.protocols.length} protocols read, ${snap.watchlist.length} on the watchlist, ` +
    `${board.length} ranked (${payload.early_size} early finds), ${payload.live_size} live tokens set aside\n` +
    `token radar: wrote board.json, data.js, dashboard/ (${dashFiles.length} files), screenshots/ (${shots.length} images), dossier.json into ${outDir}\n`,
);

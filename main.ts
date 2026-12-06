// Token Launch Radar v3 — entrypoint.
//
// Reads the sealed snapshot, builds the banded peer-comps board with
// lib/model.ts, and writes everything the gate and the judge consume:
//   /output/board.json     the ranked board (rows with farm steps)
//   /output/data.js        window.RADAR for the dashboard page
//   /output/dashboard/     the page (copied from this repository)
//   /output/screenshots/   the three views (copied from this repository)
//   /output/dossier.json   buildDossier over dashboard/ + screenshots/
//
// Local run:  MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
// Grader run: node main.ts            (reads /input/snapshot.json, writes /output)
//
// Deterministic: no clock, no randomness, every sort has a slug tie-break,
// so two runs write byte-identical outputs. Files are written 0644 and
// subdirectories 0755; the output directory itself is never chmodded or
// removed (the grader owns it).

import { chmodSync, copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRadar, type Snapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const repoRoot = dirname(fileURLToPath(import.meta.url));

/** Resolve the snapshot path: --input wins, else the grader's /input. */
function inputPath(argv: string[]): string {
  const i = argv.indexOf('--input');
  if (i >= 0 && argv[i + 1]) return argv[i + 1]!;
  return '/input/snapshot.json';
}

/** Resolve the output directory: MAKEFUN_OUTPUT_DIR wins, else /output. */
function outputDir(): string {
  return process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
}

/** Copy a repository directory into the output tree, files 0644 and
 *  subdirectories 0755. Only directories this program creates are chmodded. */
function copyTree(from: string, to: string): number {
  mkdirSync(to, { recursive: true, mode: 0o755 });
  chmodSync(to, 0o755);
  let files = 0;
  const entries = readdirSync(from, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const e of entries) {
    const src = join(from, e.name);
    const dst = join(to, e.name);
    if (e.isDirectory()) files += copyTree(src, dst);
    else if (e.isFile()) {
      copyFileSync(src, dst);
      chmodSync(dst, 0o644);
      files += 1;
    }
  }
  return files;
}

/** Write one output file with mode 0644. */
function writeOut(path: string, data: string | Uint8Array): void {
  writeFileSync(path, data, { mode: 0o644 });
  chmodSync(path, 0o644);
}

function main(): void {
  const input = inputPath(process.argv.slice(2));
  const out = outputDir();
  const snapshot = JSON.parse(readFileSync(input, 'utf8')) as Snapshot;
  const radar = buildRadar(snapshot);

  // Fail loudly rather than emit a board the gate would refuse: every
  // watchlist slug must be ranked, the board must hold 100+ rows, ranks
  // must run 1..N with implied values never rising, and every farm plan
  // must hold 3-12 steps of 20-600 characters.
  const ranked = new Set(radar.rows.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !ranked.has(s));
  if (missing.length > 0) throw new Error(`watchlist slugs missing from board: ${missing.join(', ')}`);
  if (radar.rows.length < 100) throw new Error(`board holds ${radar.rows.length} rows, under the 100-row floor`);
  radar.rows.forEach((r, i) => {
    if (r.rank !== i + 1) throw new Error(`rank sequence broken at ${r.slug}: rank ${r.rank}, expected ${i + 1}`);
    if (i > 0 && r.implied_value_usd > radar.rows[i - 1]!.implied_value_usd) {
      throw new Error(`implied value rises at rank ${r.rank} (${r.slug})`);
    }
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) {
      throw new Error(`${r.slug} holds ${r.farm_steps.length} farm steps, outside 3-12`);
    }
    for (const s of r.farm_steps) {
      const len = s.trim().length;
      if (len < 20 || len > 600) throw new Error(`${r.slug} has a farm step of ${len} characters, outside 20-600`);
    }
  });

  mkdirSync(out, { recursive: true });
  writeOut(join(out, 'board.json'), `${JSON.stringify({ rows: radar.rows }, null, 2)}\n`);
  writeOut(join(out, 'data.js'), `window.RADAR=${JSON.stringify(radar)};\n`);
  const dashFiles = copyTree(join(repoRoot, 'dashboard'), join(out, 'dashboard'));
  const shotFiles = copyTree(join(repoRoot, 'screenshots'), join(out, 'screenshots'));
  writeOut(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes: 65536 }));

  console.log(
    `token radar: ${snapshot.protocols.length} protocols read, ${snapshot.watchlist.length} on the watchlist, ` +
    `${radar.rows.length} ranked (${radar.early_size} early finds), ${radar.peers_used} peers used, ${radar.outlier_count} outliers set aside`,
  );
  console.log(`token radar: wrote board.json, data.js, dashboard/ (${dashFiles} files), screenshots/ (${shotFiles} images), dossier.json into ${out}`);
}

main();

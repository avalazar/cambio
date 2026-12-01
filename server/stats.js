'use strict';

// Per-genre game-duration stats, persisted to a JSON file so averages accumulate
// across games (and survive within a running server process / between restarts
// wherever the filesystem is durable).
//
// A game's duration is measured from the first card move to the official end;
// games that are abandoned (never officially ended) are never recorded.

const fs = require('fs');
const path = require('path');

const GENRES = ['cambio', 'un-solitaire', 'five-suits'];
const FILE = path.join(__dirname, 'stats.json');

// { [genre]: { count, totalMs } }
let data = Object.fromEntries(GENRES.map(g => [g, { count: 0, totalMs: 0 }]));

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    for (const g of GENRES) {
      if (raw[g] && Number.isFinite(raw[g].count) && Number.isFinite(raw[g].totalMs)) {
        data[g] = { count: raw[g].count, totalMs: raw[g].totalMs };
      }
    }
  } catch {
    // No file yet (or unreadable) — start from zeroed stats.
  }
}

function save() {
  try {
    fs.writeFileSync(FILE, JSON.stringify(data), 'utf8');
  } catch (err) {
    console.error('[stats] failed to persist:', err.message);
  }
}

// Record one completed game. Ignores unknown genres and non-positive durations.
function recordGame(genre, durationMs) {
  if (!GENRES.includes(genre)) return;
  if (!Number.isFinite(durationMs) || durationMs <= 0) return;
  data[genre].count += 1;
  data[genre].totalMs += durationMs;
  save();
}

// { [genre]: { avgMs, count } } — avgMs is null when no games recorded yet.
function getAverages() {
  const out = {};
  for (const g of GENRES) {
    const { count, totalMs } = data[g];
    out[g] = { avgMs: count > 0 ? Math.round(totalMs / count) : null, count };
  }
  return out;
}

load();

module.exports = { recordGame, getAverages, GENRES };

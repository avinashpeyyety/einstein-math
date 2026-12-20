# Einstein Math (Kids' Offline Camp) — Full Pipeline & Architecture Specification

**Repo:** `https://github.com/avinashpeyyety/einstein-math` (`HEAD`: `c9e078d`)  
**Nomad Mirror:** `/Users/avinashpeyyety/Nomad/apps/einstein-math/` (embedded inside Nomad Offline Studio as **Kids' Offline Camp**)  
**Stack:** 100% static client-side PWA (`sw.js` `einstein-math-v2.7.0`, zero backend, zero CDN runtime dependencies), vanilla ES modules, Python curriculum compiler (`scripts/`), Node.js test suite (`29` test files), Three.js (vendored), PGlite WebAssembly Postgres (vendored), MediaPipe Selfie/Hair Segmenter (vendored).

---

## 1. Unified 4-Module Suite (v2.7.0 Field Atlas Theme)

1. **Einstein Math & Physics (`index.html`, `js/`, `data/subjects/`):**
   - **Math (`data/subjects/math.json`, v2.3.3):** **125 lessons** across 4 tracks — `ages-5-6` (8 units / 32 lessons), `ages-7-8` (7 units / 43 lessons), `ages-9-10` (6 units / 42 lessons), `ages-11-12` (4 units / 8 lessons).
   - **Physics (`data/subjects/physics.json`, v0.6.0):** **18 lessons** across 3 tracks — `ages-5-6` (1 unit / 3 lessons), `ages-7-8` (2 units / 9 lessons), `ages-9-10` (2 units / 6 lessons) + **11 interactive physics simulations** (`js/sims/`: `ramp`, `lever`, `pulley`, `circuit`, `fall`, `float`, `push`, `speed`, `engine`, `kit`, `checks`).
   - **On-Device Comic Avatar (`js/comicify.js` + `vendor/mediapipe/`):** Local `selfie_segmenter.tflite` + `hair_segmenter.tflite` (~40 MB, cached in `einstein-math-models-v1`) converts a student portrait into 4 comic states (`idle`, `explain`, `cheer`, `think`).
   - **Read-Aloud:** Local browser `speechSynthesis` (rate `0.95`, auto-cancels prior utterances).
2. **Space Lab / Cosmos (`cosmos/`):**
   - Vendored Three.js 3D Solar System + 4 interactive modules (`bodies.js`, `earth.js`, `leo-catalog.js`, `leo.js`, `moons.js`, `recovery.js`, `starLifecycle.js`, `main.js`) with Guided Tour, Compare-to-Earth, Flight Phases, Tiangong + Sentinel-2 LEO telemetry, and Live Star Physics.
3. **Data Lab (`data-lab/`):**
   - In-browser real PostgreSQL via vendored **PGlite WASM** (`vendor/pglite/pglite.wasm` + `initdb.wasm` + `pglite.data`), interactive SQL curriculum (`curriculum.js`, `factory.js`, `pg-lab.js`, `sql-engine.js`), plus Zen Story mode (`zen-app.js`, `zen-chapters.js`, `zen-world.js`, `zen-audio.js` with **15 narrated MP3 chapters** `ch01.mp3`–`ch15.mp3`).
4. **Joke Galaxy (`dev-jokes/index.html`):**
   - Kid-safe, offline STEM/dev jokes module styled in the unified v2.7.0 Field Atlas theme.

---

## 2. Curriculum Build & Expansion Pipeline (`scripts/`)

- **Modular Python Builders:** `scripts/lesson_helpers.py`, `lessons_56.py`, `lessons_78.py`, `lessons_910.py`, and incremental expansion modules `lessons_x10.py` through `lessons_x28.py`.
- **Compiler (`scripts/expand_curriculum.py`):**
  1. Loads `data/subjects/math.json` and records all existing lesson IDs (strict append-only guarantee — existing IDs are never mutated or deleted so student progress never breaks).
  2. Appends new units/lessons and updates 10-question track diagnostics.
  3. Runs hard schema assertions: `len(lessons) == sum(len(u.lessons))`, every lesson has `einsteinIntro`, `explain.panels`, `workedExample`, `unitId`, `>= 3` practice items, and `>= 2` quickCheck items.
  4. Writes formatted UTF-8 JSON back to `data/subjects/math.json`.

---

## 3. Mastery, Spaced Review & Storage Pipeline (`js/storage.js`, `js/backup.js`)

- **Schema:** `einstein-math-v3` in `localStorage` (multi-user profiles, per-subject `trackBySubject`, progress keyed by `<subject>:<trackId>`).
- **Spaced Review Rules:**
  - Quick check `>= 80%` → `mastered` (review intervals `1d → 3d → 7d`).
  - `60–79%` → `practicing` (~1d follow-up).
  - `< 60%` → `needs_review` (targeted retry on `missedCheckIds` before full redo).
- **Multi-Device Handoff & Parent Export:** File-based JSON export/import (`Merge` resolves conflicts by newest `updatedAt`/`lastAt`; `Replace all` requires double confirmation) + Print/PDF and JSON parent summary (`Storage.getParentSummary`).

---

## 4. Offline Caching, Mirroring & QA Gates

- **Service Worker (`sw.js`):** 3-tier cache — `CACHE` (`einstein-math-v2.7.0` precaches app shell, `math.json`, and comic panels), `MODEL_CACHE` (`einstein-math-models-v1` persists MediaPipe models across version bumps), and `PACK_CACHE` (`einstein-math-packs-v1` lazy-caches `physics.json` and future subject packs). **Rule:** Always bump `CACHE` in `sw.js` on every UI/CSS/panel ship.
- **Automated Tests (`tests/`):** **29 test files** covering math/physics generators, sims, Space Lab (Hubble/LEO/HUD overlap/recovery), storage v3 migration/merge, subject packs, and arcade (`node --test tests/*.test.js`).
- **Dual-Target Ship Rule:** Commit & push to GitHub (`origin/main`) **and** mirror directly into `/Users/avinashpeyyety/Nomad/apps/einstein-math/` so Nomad's offline audit (`python3 ~/Nomad/shared/offline_audit.py`) stays `ALL PASS (WIFI-OFF READY)`.

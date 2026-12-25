/* Einstein Math — main app controller (multi-track + multi-profile) */
(function () {
  let curriculum = null; // full JSON with tracks
  let store = Storage.loadStore();
  let progress = null; // active track progress blob
  let lessonCtx = null;
  let arcadeSprint = null; // X11 Fact Arcade sprint in play
  let arcadeTimer = null;

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  function activeUser() {
    return Storage.getActiveUser(store);
  }

  /* X3: the active subject (math | physics) scopes the track, progress, Today's path and parent summary */
  function activeSubjectId() {
    return Storage.getActiveSubject(store);
  }

  function activeTrackId() {
    const u = activeUser();
    return (u && Storage.subjectTrackId(u, activeSubjectId())) || curriculum?.meta?.defaultTrackId || 'ages-7-8';
  }

  /** Age tracks (labels / picker) come from math, the subject every explorer has. */
  function ageTracks() {
    return (curriculum && curriculum.subjects && curriculum.subjects.math && curriculum.subjects.math.tracks) || (curriculum && curriculum.tracks) || {};
  }

  /** Lessons for the active subject + track, or null when the subject has none yet (physics stub). */
  function activeTrack() {
    if (!curriculum) return null;
    const id = activeTrackId();
    if (activeSubjectId() !== 'math') return curriculum.tracks[id] || null;
    return curriculum.tracks[id] || curriculum.tracks['ages-7-8'];
  }

  function subjectReady() {
    return !!activeTrack();
  }

  /** The warm-up diagnostic is a math thing; physics lessons open straight from the map / Today's path. */
  function isMathSubject() {
    return activeSubjectId() === 'math';
  }

  /** Friendly empty state for a subject without lessons yet (physics stub). */
  function comingSoonHtml(compact) {
    const sub = Subjects.get(activeSubjectId());
    return `
      <div class="todays-path-inner todays-path-empty subject-soon">
        <h3 class="todays-path-title">${escapeHtml(sub.label)} with Einstein — coming soon!</h3>
        <p class="todays-path-lede">${Object.keys((curriculum && curriculum.subjects && curriculum.subjects[sub.id] && curriculum.subjects[sub.id].tracks) || {}).length
          ? `Einstein's lab is open for other age groups — ${escapeHtml((ageTracks()[activeTrackId()] || {}).label || 'this age')} experiments are on the way!`
          : 'Ramps, magnets, light and sinking-or-floating experiments are being built right now.'}</p>
        ${compact ? '' : '<p class="todays-path-empty-copy">Your Math stars and lessons are safe — they stay under Math.</p>'}
        <button type="button" class="btn btn-cyan btn-sm" data-switch-subject="math">Back to Math</button>
      </div>`;
  }

  function wireComingSoon(host) {
    host.querySelectorAll('[data-switch-subject]').forEach(btn => {
      btn.addEventListener('click', () => switchSubject(btn.dataset.switchSubject));
    });
  }



  function wireStudentMirror() {
    if (typeof Einstein === 'undefined' || typeof Student === 'undefined') return;
    if (Einstein._studentMirrorWired) return;
    Einstein._studentMirrorWired = true;
    const origMount = Einstein.mount.bind(Einstein);
    Einstein.mount = function (el, state) {
      origMount(el, state);
      try { Student.mirrorState(state || 'idle'); } catch (_) {}
    };
    const origSet = Einstein.setState && Einstein.setState.bind(Einstein);
    if (origSet) {
      Einstein.setState = function (el, state) {
        origSet(el, state);
        try { Student.mirrorState(state || 'idle'); } catch (_) {}
      };
    }
  }

  function refreshStudentCast(state) {
    if (typeof Student === 'undefined') return;
    const u = activeUser();
    const name = (u && u.displayName) || 'Explorer';
    const avatar = Storage.avatarSrc(u, true); // avatarImage512 || avatarImage || avatarDataUrl
    Student.refreshAll(name, state, avatar);
  }

  function syncProgressFromStore() {
    const u = activeUser();
    if (!u) {
      progress = Storage.trackDefaults();
      refreshStudentCast();
      return;
    }
    // a subject without lessons gets an in-memory blank (no empty subject:track key is written)
    progress = subjectReady()
      ? Storage.getTrackProgress(u, activeTrackId(), activeSubjectId())
      : Storage.trackDefaults();
    refreshStudentCast();
  }

  function persistProgress() {
    const u = activeUser();
    if (!u || !subjectReady()) return;
    Storage.saveTrackProgress(store, u.id, activeTrackId(), progress, activeSubjectId());
  }

  const SPEECH_RATE_KEY = 'einstein-math-speech-rate';
  const SPEECH_SPEEDS = [
    { rate: 0.8, label: '🐢 Slow', name: 'Slow' },
    { rate: 0.95, label: '🙂 Normal', name: 'Normal' },
    { rate: 1.15, label: '🐇 Fast', name: 'Fast' }
  ];

  function loadSpeechSpeed() {
    try {
      const raw = parseFloat(localStorage.getItem(SPEECH_RATE_KEY));
      const hit = SPEECH_SPEEDS.find(s => Math.abs(s.rate - raw) < 0.01);
      if (hit) return hit;
    } catch (_) { /* ignore storage errors */ }
    return SPEECH_SPEEDS[1];
  }

  function saveSpeechRate(rate) {
    try {
      localStorage.setItem(SPEECH_RATE_KEY, String(rate));
    } catch (_) { /* ignore storage errors */ }
  }

  function cycleSpeechSpeed() {
    const cur = loadSpeechSpeed();
    const idx = SPEECH_SPEEDS.indexOf(cur);
    const next = SPEECH_SPEEDS[(idx + 1) % SPEECH_SPEEDS.length];
    saveSpeechRate(next.rate);
    syncSpeechFromStore();
  }

  function answerInputMode(values) {
    const list = (Array.isArray(values) ? values : [values])
      .filter(v => v != null && String(v).trim() !== '')
      .map(v => String(v).trim());
    if (!list.length) return 'text';
    const normalize = (s) => s
      .trim()
      .replace(/^\$\s*/, '')
      .replace(/\s*[¢°]$/, '')
      .replace(/(\d),(?=\d{3}(?:\D|$))/g, '$1');
    const canonical = normalize(list[0]);
    if (!canonical) return 'text';
    if (/[-−/%a-zA-Z]/.test(canonical)) return 'text';
    const alts = list.slice(1).map(normalize);
    if (alts.some(a => /[-−/%]/.test(a))) return 'text';
    if (/^\d*\.\d+$/.test(canonical)) return 'decimal';
    if (/^\d+$/.test(canonical)) {
      if (alts.some(a => /^\d*\.\d+$/.test(a))) return 'decimal';
      return 'numeric';
    }
    return 'text';
  }

  function arcadeInputMode(trackId, op) {
    if (op === 'int') return 'text';
    if (op === 'mix' && Arcade.opsFor(trackId).some(o => o.id === 'int')) return 'text';
    return 'numeric';
  }

  function questionReadAloudText(prompt, choices) {
    const base = String(prompt || '').trim();
    if (Array.isArray(choices) && choices.length) {
      const sep = /[.?!…:]$/.test(base) ? ' ' : '. ';
      return `${base}${sep}Choices: ${choices.join(', ')}`;
    }
    return base;
  }

  function syncSpeechFromStore() {
    const on = Storage.getSpeechEnabled(store);
    const speed = loadSpeechSpeed();
    Einstein._speechRate = speed.rate;
    Einstein.setSpeechEnabled(on);
    const supported = Einstein.speechSupported();
    const btn = $('#btn-speech-toggle');
    const replay = $('#btn-speech-replay');
    const speedBtn = $('#btn-speech-speed');
    if (btn) {
      btn.disabled = !supported;
      btn.textContent = on ? '🔊 Read aloud on' : '🔇 Read aloud';
      btn.title = supported
        ? (on ? 'Turn off Einstein read-aloud' : 'Turn on Einstein read-aloud')
        : 'Read-aloud not supported in this browser';
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    if (replay) {
      if (on && supported) replay.classList.remove('hidden');
      else replay.classList.add('hidden');
    }
    if (speedBtn) {
      speedBtn.textContent = speed.label;
      speedBtn.setAttribute('aria-label', `Reading speed: ${speed.name}`);
      if (on && supported) speedBtn.classList.remove('hidden');
      else speedBtn.classList.add('hidden');
    }
  }

  function toggleSpeech() {
    if (!Einstein.speechSupported()) {
      alert('Read-aloud needs Web Speech support (try Chrome or Edge).');
      return;
    }
    const next = !Storage.getSpeechEnabled(store);
    Storage.setSpeechEnabled(store, next);
    store = Storage.loadStore();
    syncSpeechFromStore();
    if (next) {
      Einstein.speakAloud("Read aloud is on! I'll narrate my speech bubbles.", { force: true });
    }
  }

  function renderTodaysPath(hostId) {
    const host = typeof hostId === 'string' ? document.getElementById(hostId) : hostId;
    if (!host) return;
    const u = activeUser();
    if (!u || !curriculum) {
      host.classList.add('hidden');
      host.innerHTML = '';
      return;
    }
    syncProgressFromStore();
    if (!subjectReady()) {
      host.classList.remove('hidden');
      host.innerHTML = comingSoonHtml(false);
      wireComingSoon(host);
      return;
    }
    if (isMathSubject() && !progress.diagnosticDone && !progress.started) {
      host.classList.add('hidden');
      host.innerHTML = '';
      return;
    }
    const track = activeTrack();
    const suggestions = Storage.getSuggestedPath(progress, track, 3);
    host.classList.remove('hidden');
    if (!suggestions.length) {
      host.innerHTML = `
      <div class="todays-path-inner todays-path-empty">
        <h3 class="todays-path-title">Today's path</h3>
        <p class="todays-path-lede">You're all caught up for now.</p>
        <p class="todays-path-empty-copy">No reviews due and no next mission queued. Open the <strong>Mission Map</strong> and pick any lesson — or check back later when a spaced review pops up!</p>
      </div>`;
      return;
    }
    host.innerHTML = `
      <div class="todays-path-inner">
        <h3 class="todays-path-title">Today's path</h3>
        <p class="todays-path-lede">Up to 3 missions — reviews first, then new learning.</p>
        <ol class="todays-path-list">
          ${suggestions.map((s, i) => `
            <li>
              <button type="button" class="todays-path-btn" data-lesson="${escapeAttr(s.lessonId)}" data-mode="${escapeAttr(s.mode)}">
                <span class="todays-path-n">${i + 1}</span>
                <span class="todays-path-text">
                  <strong>${escapeHtml(s.title)}</strong>
                  <span class="muted">${escapeHtml(s.reason)}</span>
                </span>
              </button>
            </li>`).join('')}
        </ol>
      </div>`;
    host.querySelectorAll('.todays-path-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        startLesson(btn.dataset.lesson, { mode: btn.dataset.mode || 'lesson' });
      });
    });
  }

  /** Smarter Continue: due review → needs_review → recommended → next ready / in_progress */
  function continueAdventure() {
    syncProgressFromStore();
    if (!subjectReady()) {
      renderHub();
      return;
    }
    if (isMathSubject() && !progress.diagnosticDone) {
      startDiagnostic();
      return;
    }
    const track = activeTrack();
    const suggestions = Storage.getSuggestedPath(progress, track, 1);
    if (suggestions.length) {
      const s = suggestions[0];
      startLesson(s.lessonId, { mode: s.mode || 'lesson' });
      return;
    }
    renderHub();
  }

  function updateActiveNav(screenId) {
    const activeScreen = screenId || ($('.screen.active') && $('.screen.active').id) || 'screen-landing';
    const sub = activeSubjectId();
    let activeKey = '';
    if (activeScreen === 'screen-landing') activeKey = 'landing';
    else if (activeScreen === 'screen-hub' || activeScreen === 'screen-lesson' || activeScreen === 'screen-diagnostic' || activeScreen === 'screen-diag-result') activeKey = sub;
    else if (activeScreen === 'screen-arcade') activeKey = 'arcade';
    else if (activeScreen === 'screen-space') activeKey = 'space';
    else if (activeScreen === 'screen-data') activeKey = 'data';
    else if (activeScreen === 'screen-progress') activeKey = 'progress';
    $$('.nav-btns [data-nav]').forEach(btn => {
      const isCurrent = btn.dataset.nav === activeKey;
      btn.classList.toggle('nav-active', isCurrent);
      if (isCurrent) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
  }

  function showScreen(id) {
    if (id !== 'screen-arcade') stopArcadeTimer();
    $$('.screen').forEach(s => s.classList.remove('active'));
    const el = document.getElementById(id);
    if (el) el.classList.add('active');
    if (id !== 'screen-space' && location.hash === '#space') history.replaceState(null, '', location.pathname + location.search);
    if (id !== 'screen-data' && location.hash === '#data') history.replaceState(null, '', location.pathname + location.search);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    updateHeaderUser();
    updateSubjectChip();
    updateActiveNav(id);
  }

  function updateHeaderUser() {
    const chip = $('#user-chip');
    const u = activeUser();
    if (!chip) return;
    if (!u) {
      chip.classList.add('hidden');
      return;
    }
    chip.classList.remove('hidden');
    const av = $('#user-avatar');
    const nameEl = $('#user-name');
    if (av) paintAvatarEl(av, u);
    if (nameEl) nameEl.textContent = u.displayName;
    const trackMeta = $('#user-track-label');
    if (trackMeta && curriculum) {
      const t = ageTracks()[activeTrackId()];
      trackMeta.textContent = t ? t.label : '';
    }
    updateSubjectChip();
    refreshAvatarButtons();
  }

  function updateSubjectChip() {
    const label = $('#subject-chip-label');
    if (!label || typeof Subjects === 'undefined') return;
    const id = Storage.getActiveSubject(store);
    const sub = Subjects.get(id);
    label.textContent = sub ? sub.label : 'Math';
  }

  /** Letter or comic avatar into a .user-avatar element (one field: avatarImage || avatarDataUrl) */
  function paintAvatarEl(el, u) {
    if (!el || !u) return;
    const letter = (u.displayName || 'E').trim().charAt(0).toUpperCase();
    const src = Storage.avatarSrc(u);
    el.classList.remove('has-photo');
    el.style.backgroundImage = '';
    if (src) {
      el.classList.add('has-img');
      el.innerHTML = `<img src="${escapeAttr(src)}" alt="">`;
      el.style.background = '';
    } else {
      el.classList.remove('has-img');
      el.textContent = letter;
      el.style.background = u.avatarColor || '#FF6B35';
    }
  }

  /** Comic avatar when present (avatarImage || avatarDataUrl), else the letter-in-colour circle. */
  function avatarSpanHtml(u, extraClass = '') {
    const letter = escapeHtml(((u && u.displayName) || 'E').trim().charAt(0).toUpperCase());
    const extra = extraClass ? ' ' + extraClass : '';
    const src = Storage.avatarSrc(u);
    if (src) {
      return `<span class="user-avatar has-img${extra}"><img src="${escapeAttr(src)}" alt=""></span>`;
    }
    return `<span class="user-avatar${extra}" style="background:${escapeAttr((u && u.avatarColor) || '#FF6B35')}">${letter}</span>`;
  }

  /* ---------- one photo flow ----------
   * Home card upload, the create form and the profile "Comic avatar" modal all go through
   * renderExplorerAvatar() and saveExplorerAvatar() (avatarImage + avatarImage512, read via Storage.avatarSrc).
   * W1b MediaPipe comicify first; origin's canvas filter only when the model can't run on this browser
   * (no wasm SIMD / model failed to load); the letter avatar is the last resort. Never any network call. */
  const MODEL_BASE = 'vendor/mediapipe/';

  /** Non-blocking notice (no alert(), so a fallback never stops the flow). */
  function notice(msg) {
    const t = document.createElement('div');
    t.className = 'backup-toast';
    t.setAttribute('role', 'status');
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 4000);
  }

  const dataUrlBytes = (u) => Math.floor((u.length - u.indexOf(',') - 1) * 3 / 4);

  /** Fallback: origin's simple canvas comic filter (posterize + warm + edge ink + ink frame) on the square crop. */
  function filterAvatar(src, crop) {
    const MAX = (typeof Comicify !== 'undefined' && Comicify.MAX_BYTES) || 150 * 1024;
    const draw = (levels) => {
      const w = 512, h = 512;
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = '#FFF8E7';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(src, crop.x, crop.y, crop.side, crop.side, 0, 0, w, h);
      const imageData = ctx.getImageData(0, 0, w, h);
      const data = imageData.data;
      // Posterize (`levels`, 8 by default) + gentle contrast/warmth (less muddy than 5-level)
      const step = 255 / (levels - 1);
      for (let i = 0; i < data.length; i += 4) {
        let r = data[i], g = data[i + 1], b = data[i + 2];
        // Contrast midtones slightly before quantize
        const contrast = 1.12;
        r = (r - 128) * contrast + 128;
        g = (g - 128) * contrast + 128;
        b = (b - 128) * contrast + 128;
        r = Math.round(Math.min(255, Math.max(0, r)) / step) * step;
        g = Math.round(Math.min(255, Math.max(0, g)) / step) * step;
        b = Math.round(Math.min(255, Math.max(0, b)) / step) * step;
        r = Math.min(255, r * 1.04 + 8);
        g = Math.min(255, g * 1.01 + 4);
        b = Math.min(255, b * 0.96);
        data[i] = r; data[i + 1] = g; data[i + 2] = b;
      }
      // Sobel-ish edge ink (thinner, higher threshold → less blotchy)
      const copy = new Uint8ClampedArray(data);
      const lum = (i) => 0.299 * copy[i] + 0.587 * copy[i + 1] + 0.114 * copy[i + 2];
      const thr = 52;
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = (y * w + x) * 4;
          const c = lum(i);
          const gx = Math.abs(c - lum(i + 4)) + Math.abs(c - lum(i - 4));
          const gy = Math.abs(c - lum(i + w * 4)) + Math.abs(c - lum(i - w * 4));
          if (gx + gy > thr) {
            const ink = 0.55;
            data[i] = Math.round(data[i] * (1 - ink) + 22 * ink);
            data[i + 1] = Math.round(data[i + 1] * (1 - ink) + 18 * ink);
            data[i + 2] = Math.round(data[i + 2] * (1 - ink) + 28 * ink);
          }
        }
      }
      ctx.putImageData(imageData, 0, 0);
      ctx.globalCompositeOperation = 'soft-light';
      ctx.fillStyle = 'rgba(255, 228, 170, 0.14)';
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = '#1a1a2e';
      ctx.lineWidth = Math.max(2, Math.round(Math.min(w, h) * 0.012));
      ctx.strokeRect(1, 1, w - 2, h - 2);
      return canvas;
    };
    let big = null, png512 = '';
    for (const levels of [8, 6, 4, 3]) {
      big = draw(levels);
      png512 = big.toDataURL('image/png');
      if (dataUrlBytes(png512) <= MAX) break;
    }
    if (dataUrlBytes(png512) > MAX) png512 = big.toDataURL('image/jpeg', 0.82);
    const sm = document.createElement('canvas');
    sm.width = 128;
    sm.height = 128;
    const sctx = sm.getContext('2d');
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(big, 0, 0, 128, 128);
    return { png512, png128: sm.toDataURL('image/png'), mode: 'filter' };
  }

  /** The one avatar builder: W1b comic when the vendored model runs, else the canvas filter. Render errors
   *  (e.g. no person in the photo) are thrown so the caller keeps the letter avatar. */
  async function renderExplorerAvatar(src, crop, avatarColor) {
    let modelOk = typeof Comicify !== 'undefined';
    if (modelOk) {
      try { await Comicify.loadSegmenter(MODEL_BASE); } catch (_) { modelOk = false; }
    }
    if (!modelOk) return filterAvatar(src, crop);
    const r = await Comicify.render(src, crop, { avatarColor, modelBase: MODEL_BASE });
    return { png128: r.png128, png512: r.png512, mode: 'comic' };
  }

  function saveExplorerAvatar(userId, result) {
    Storage.setComicAvatar(store, userId, result.png128, result.png512);
    store = Storage.loadStore();
    syncProgressFromStore();
  }

  /** Read a picked photo (canvas only; works without the model). */
  async function loadExplorerPhoto(file) {
    if (typeof Comicify === 'undefined') throw new Error('Photo tools did not load.');
    return Comicify.load(file);
  }

  function refreshAfterProfileChange() {
    updateHeaderUser();
    refreshStudentCast();
    const onLanding = $('#screen-landing')?.classList.contains('active');
    const onProgress = $('#screen-progress')?.classList.contains('active');
    if (onLanding) renderLanding();
    else if (onProgress) renderProgress();
  }

  /** Home card + create form: auto face crop, no crop step, no blocking alert. */
  async function applyExplorerPhoto(file, userId) {
    const id = userId || activeUser()?.id;
    if (!id || !file || !store.users[id]) return false;
    let src = null;
    try {
      const loaded = await loadExplorerPhoto(file);
      src = loaded.src;
      const res = await renderExplorerAvatar(src, loaded.box, store.users[id].avatarColor);
      saveExplorerAvatar(id, res);
      if (res.mode === 'filter') notice('Comic style isn\'t available on this device, so we used a simple photo filter.');
      return true;
    } catch (err) {
      notice(((err && err.message) || 'That photo did not work.') + ' Keeping the letter avatar.');
      return false;
    } finally {
      if (src && src.close) src.close();
      refreshAfterProfileChange();
    }
  }

  function clearExplorerPhoto(userId) {
    const id = userId || activeUser()?.id;
    if (!id) return;
    const u = store.users[id];
    if (!u || !Storage.avatarSrc(u)) return;
    if (!confirm('Clear comic photo avatar for ' + u.displayName + '?')) return;
    Storage.clearComicAvatar(store, id);
    store = Storage.loadStore();
    syncProgressFromStore();
    refreshAfterProfileChange();
  }

  function renameActiveExplorer() {
    const u = activeUser();
    if (!u) return;
    const next = prompt('Explorer name:', u.displayName);
    if (next == null) return;
    Storage.renameUser(store, u.id, next);
    store = Storage.loadStore();
    syncProgressFromStore();
    updateHeaderUser();
    refreshStudentCast();
    const onProgress = $('#screen-progress')?.classList.contains('active');
    if (onProgress) renderProgress();
    else renderLanding();
  }

  function renameExplorerById(userId) {
    const u = store.users[userId];
    if (!u) return;
    const next = prompt('Explorer name:', u.displayName);
    if (next == null) return;
    Storage.renameUser(store, userId, next);
    store = Storage.loadStore();
    syncProgressFromStore();
    updateHeaderUser();
    refreshStudentCast();
    renderLanding();
  }

  function deleteExplorerById(userId) {
    const u = store.users[userId];
    if (!u) return;
    if (!confirm(`Delete explorer "${u.displayName}" and all their progress on this device?`)) return;
    Storage.deleteUser(store, userId);
    store = Storage.loadStore();
    syncProgressFromStore();
    updateHeaderUser();
    showScreen('screen-landing');
    renderLanding();
  }

  function resetAllExplorers() {
    const n = Object.keys(store.users || {}).length;
    if (!n) {
      alert('No explorers to remove.');
      return;
    }
    if (!confirm(
      `Remove ALL ${n} explorer(s) on this device?\n\n` +
      'This clears every profile and progress under Mathletes on this browser. Prefs (like read-aloud) stay.\n\n' +
      'This is NOT an import replace — it just wipes local explorers.\n\nOK to continue…'
    )) return;
    if (!confirm('Final confirm: permanently delete all explorers on this device?')) return;
    Storage.resetAllUsers(store);
    store = Storage.loadStore();
    syncProgressFromStore();
    updateHeaderUser();
    showScreen('screen-landing');
    renderLanding();
  }

  function trackButtonsHtml(selectedId, namePrefix) {
    const tracks = ageTracks();
    const order = ['ages-5-6', 'ages-7-8', 'ages-9-10', 'ages-11-12'];
    return order.map(id => {
      const t = tracks[id];
      if (!t) return '';
      const sel = id === selectedId ? ' selected' : '';
      return `<button type="button" class="track-btn${sel}" data-${namePrefix}-track="${id}">
        <span class="track-btn-label">${escapeHtml(t.label)}</span>
        <span class="track-btn-grade">${escapeHtml(t.gradeBand)}</span>
        <span class="track-btn-blurb">${escapeHtml(t.blurb)}</span>
      </button>`;
    }).join('');
  }


  /** X21 — unit-square grid visual (3.MD). Pure SVG; optional labels / L-cut / split / perimeter. */
  function unitSquareGrid(opts) {
    const o = Object.assign({
      rows: 3, cols: 4, cell: 22, gap: 2, pad: 14,
      labels: false, lCut: null, splitAtCol: null, splitAtRow: null,
      perimeter: false, caption: '', aria: ''
    }, opts || {});
    const { rows, cols, cell, gap, pad } = o;
    const labelPad = o.labels ? 18 : 0;
    const gw = cols * cell + (cols - 1) * gap;
    const gh = rows * cell + (rows - 1) * gap;
    const ox = pad + labelPad;
    const oy = pad;
    const vbW = ox + gw + pad + (o.labels ? 8 : 0);
    const vbH = oy + gh + pad + (o.labels ? 16 : 0) + (o.caption ? 0 : 0);
    const cut = o.lCut; // { rows, cols } missing from bottom-right
    const cells = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const inCut = cut && r >= rows - cut.rows && c >= cols - cut.cols;
        if (inCut) continue;
        const x = ox + c * (cell + gap);
        const y = oy + r * (cell + gap);
        cells.push(`<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="#FFE66D" stroke="#1a1a1a" stroke-width="2"/>`);
      }
    }
    let extras = '';
    if (o.splitAtCol != null) {
      const x = ox + o.splitAtCol * (cell + gap) - gap / 2;
      extras += `<line x1="${x}" y1="${oy - 2}" x2="${x}" y2="${oy + gh + 2}" stroke="#FF6B35" stroke-width="3" stroke-dasharray="5 3"/>`;
    }
    if (o.splitAtRow != null) {
      const y = oy + o.splitAtRow * (cell + gap) - gap / 2;
      extras += `<line x1="${ox - 2}" y1="${y}" x2="${ox + gw + 2}" y2="${y}" stroke="#FF6B35" stroke-width="3" stroke-dasharray="5 3"/>`;
    }
    if (o.perimeter) {
      extras += `<rect x="${ox - 2}" y="${oy - 2}" width="${gw + 4}" height="${gh + 4}" fill="none" stroke="#FF6B35" stroke-width="3" stroke-dasharray="6 3"/>`;
    }
    let labels = '';
    if (o.labels) {
      for (let r = 0; r < rows; r++) {
        const y = oy + r * (cell + gap) + cell / 2 + 4;
        labels += `<text x="${pad + 4}" y="${y}" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif">${r + 1}</text>`;
      }
      for (let c = 0; c < cols; c++) {
        const x = ox + c * (cell + gap) + cell / 2;
        labels += `<text x="${x}" y="${oy + gh + 14}" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif">${c + 1}</text>`;
      }
      labels += `<text x="${pad + 4}" y="${oy - 4}" text-anchor="middle" font-size="9" font-family="Nunito,sans-serif">rows</text>`;
      labels += `<text x="${ox + gw / 2}" y="${oy + gh + 26}" text-anchor="middle" font-size="9" font-family="Nunito,sans-serif">columns</text>`;
    }
    const aria = o.aria || o.caption || `${rows} by ${cols} unit square grid`;
    const cap = o.caption
      ? `<div style="font-family:Nunito,sans-serif;font-size:0.95rem;margin-top:0.25rem;">${o.caption}</div>`
      : '';
    // bump viewBox if column labels need space
    const vbH2 = o.labels ? oy + gh + pad + 28 : oy + gh + pad;
    return `<div class="viz-box" role="img" aria-label="${aria}">
          <svg viewBox="0 0 ${vbW} ${vbH2}" width="${Math.min(240, vbW)}" height="${Math.min(180, vbH2)}" aria-hidden="true">
            ${cells.join('')}
            ${extras}
            ${labels}
          </svg>
          ${cap}
        </div>`;
  }

  /** X22 — fraction-bar visual (5.NF). Pure SVG: one bar per row, d equal parts, first n shaded;
   *  `take` marks the last k shaded parts as taken away (subtraction). */
  function fractionBars(opts) {
    const o = Object.assign({ bars: [], width: 200, h: 22, gap: 10, labelW: 64, caption: '', aria: '' }, opts || {});
    const pad = 8;
    let y = pad;
    let out = '';
    o.bars.forEach((b) => {
      const d = Math.max(1, b.d | 0);
      const n = Math.max(0, Math.min(d, b.n | 0));
      const take = Math.max(0, Math.min(n, b.take | 0));
      const w = o.width / d;
      out += `<text x="${pad + o.labelW - 6}" y="${y + o.h / 2 + 5}" text-anchor="end" font-size="13" font-family="Bangers,Impact,sans-serif">${b.label || (n + '/' + d)}</text>`;
      for (let i = 0; i < d; i++) {
        const x = pad + o.labelW + i * w;
        const fill = i < n - take ? (b.color || '#4ECDC4') : (i < n ? '#FFD3C2' : '#FFFFFF');
        const dash = i >= n - take && i < n ? ' stroke-dasharray="4 2"' : '';
        out += `<rect x="${x.toFixed(2)}" y="${y}" width="${w.toFixed(2)}" height="${o.h}" fill="${fill}" stroke="#1a1a1a" stroke-width="1.5"${dash}/>`;
      }
      y += o.h + o.gap;
    });
    const vbW = pad * 2 + o.labelW + o.width;
    const vbH = y - o.gap + pad;
    const aria = o.aria || o.caption || 'fraction bars';
    const cap = o.caption ? `<div style="font-family:Nunito,sans-serif;font-size:0.95rem;margin-top:0.25rem;">${o.caption}</div>` : '';
    return `<div class="viz-box" role="img" aria-label="${aria}">
          <svg viewBox="0 0 ${vbW} ${vbH}" width="${Math.min(280, vbW)}" height="${Math.min(200, vbH)}" aria-hidden="true">${out}</svg>
          ${cap}
        </div>`;
  }

  /** X22 — 0-to-1 number line with benchmark ticks (0, 1/2, 1) and labelled points. */
  function fractionNumberLine(opts) {
    const o = Object.assign({ points: [], caption: '', aria: '' }, opts || {});
    const x0 = 20, x1 = 260, y = 34;
    const X = (v) => (x0 + (x1 - x0) * v).toFixed(1);
    let out = `<line x1="${x0}" y1="${y}" x2="${x1}" y2="${y}" stroke="#1a1a1a" stroke-width="2"/>`;
    [[0, '0'], [0.5, '1/2'], [1, '1']].forEach(([v, t]) => {
      out += `<line x1="${X(v)}" y1="${y - 7}" x2="${X(v)}" y2="${y + 7}" stroke="#1a1a1a" stroke-width="2"/>`;
      out += `<text x="${X(v)}" y="${y + 22}" text-anchor="middle" font-size="12" font-family="Bangers,Impact,sans-serif">${t}</text>`;
    });
    o.points.forEach((pt) => {
      out += `<circle cx="${X(pt.v)}" cy="${y}" r="5" fill="${pt.color || '#FF6B35'}" stroke="#1a1a1a" stroke-width="1.5"/>`;
      out += `<text x="${X(pt.v)}" y="${y - 11}" text-anchor="middle" font-size="12" font-family="Bangers,Impact,sans-serif" fill="${pt.color || '#FF6B35'}">${pt.label}</text>`;
    });
    const aria = o.aria || o.caption || 'number line from 0 to 1';
    const cap = o.caption ? `<div style="font-family:Nunito,sans-serif;font-size:0.95rem;margin-top:0.25rem;">${o.caption}</div>` : '';
    return `<div class="viz-box" role="img" aria-label="${aria}">
          <svg viewBox="0 0 280 66" width="280" height="66" aria-hidden="true">${out}</svg>
          ${cap}
        </div>`;
  }

  /** X25 — number line(s) from 0 to `max` cut into d equal parts (3.NF.2–3). One row per line; every row
   *  shares the same 0..max scale so equivalent fractions line up. Whole numbers are labelled under
   *  the line (`labelTicks` also labels each k/d); points are given as k = jumps from 0. */
  function fractionLineParts(opts) {
    const o = Object.assign({ lines: [], max: 1, labelTicks: false, caption: '', aria: '' }, opts || {});
    const x0 = 22, x1 = 258, rowH = 58, top = 26;
    const max = Math.max(1, o.max | 0);
    const X = (v) => (x0 + (x1 - x0) * v / max).toFixed(1);
    let out = '';
    o.lines.forEach((ln, r) => {
      const d = Math.max(1, ln.d | 0);
      const y = top + r * rowH;
      out += `<line x1="${x0}" y1="${y}" x2="${x1}" y2="${y}" stroke="#1a1a1a" stroke-width="2"/>`;
      for (let k = 0; k <= d * max; k++) {
        const whole = k % d === 0;
        const t = whole ? String(k / d) : (o.labelTicks ? k + '/' + d : '');
        out += `<line x1="${X(k / d)}" y1="${y - (whole ? 8 : 5)}" x2="${X(k / d)}" y2="${y + (whole ? 8 : 5)}" stroke="#1a1a1a" stroke-width="${whole ? 2 : 1.5}"/>`;
        if (t) out += `<text x="${X(k / d)}" y="${y + 22}" text-anchor="middle" font-size="${whole ? 13 : 11}" font-family="Bangers,Impact,sans-serif">${t}</text>`;
      }
      (ln.points || []).forEach((pt) => {
        const q = typeof pt === 'number' ? { k: pt } : pt;
        const color = q.color || ln.color || '#FF6B35';
        out += `<circle cx="${X(q.k / d)}" cy="${y}" r="5" fill="${color}" stroke="#1a1a1a" stroke-width="1.5"/>`;
        out += `<text x="${X(q.k / d)}" y="${y - 11}" text-anchor="middle" font-size="12" font-family="Bangers,Impact,sans-serif" fill="${color}">${q.label || (q.k + '/' + d)}</text>`;
      });
    });
    const vbH = top + Math.max(1, o.lines.length) * rowH - 14;
    const aria = o.aria || o.caption || 'fraction number line';
    const cap = o.caption ? `<div style="font-family:Nunito,sans-serif;font-size:0.95rem;margin-top:0.25rem;">${o.caption}</div>` : '';
    return `<div class="viz-box" role="img" aria-label="${aria}">
          <svg viewBox="0 0 280 ${vbH}" width="280" height="${vbH}" aria-hidden="true">${out}</svg>
          ${cap}
        </div>`;
  }

  /** X24 — lightweight SVG geometry figures (4.G.1–2, 4.MD.5–7), no third-party code. `kind`:
   *  'lines' (line / ray / segment rows), 'angles' (side-by-side angles from `angles` in degrees, each with
   *  an arc, its size and acute/right/obtuse name), 'protractor' (half-circle 0–180 scale with an angle of
   *  `deg`, or `parts` [a, b] drawn as two adjoining angles that add up), 'parallel', 'perpendicular'. */
  function geometryFigure(opts) {
    const o = Object.assign({ kind: 'lines', deg: 60, parts: null, angles: [50, 90, 130], caption: '', aria: '' }, opts || {});
    const INK = '#1a1a1a', HOT = '#FF6B35', COOL = '#7C5CFF', FONT = 'Bangers,Impact,sans-serif';
    const f = (v) => (+v).toFixed(1);
    const rad = (d) => d * Math.PI / 180;
    const pt = (cx, cy, r, d) => [cx + r * Math.cos(rad(d)), cy - r * Math.sin(rad(d))];
    const seg = (a, b, c, w) => `<line x1="${f(a[0])}" y1="${f(a[1])}" x2="${f(b[0])}" y2="${f(b[1])}" stroke="${c || INK}" stroke-width="${w || 2.5}" stroke-linecap="round"/>`;
    const dot = (p, c) => `<circle cx="${f(p[0])}" cy="${f(p[1])}" r="4" fill="${c || INK}"/>`;
    const head = (from, to, c) => {
      const a = Math.atan2(to[1] - from[1], to[0] - from[0]), L = 10, s = 0.45;
      const p1 = [to[0] - L * Math.cos(a - s), to[1] - L * Math.sin(a - s)];
      const p2 = [to[0] - L * Math.cos(a + s), to[1] - L * Math.sin(a + s)];
      return `<polygon points="${f(to[0])},${f(to[1])} ${f(p1[0])},${f(p1[1])} ${f(p2[0])},${f(p2[1])}" fill="${c || INK}"/>`;
    };
    const txt = (x, y, s, c, size, halo) => `<text x="${f(x)}" y="${f(y)}" text-anchor="middle" font-size="${size || 13}" font-family="${FONT}" fill="${c || INK}"${halo ? ` stroke="${halo}" stroke-width="3" paint-order="stroke"` : ''}>${s}</text>`;
    const arc = (cx, cy, r, d0, d1, c) => {
      const a = pt(cx, cy, r, d0), b = pt(cx, cy, r, d1);
      return `<path d="M${f(a[0])} ${f(a[1])} A${r} ${r} 0 0 0 ${f(b[0])} ${f(b[1])}" fill="none" stroke="${c || HOT}" stroke-width="2.5"/>`;
    };
    const square = (cx, cy, d0, s, c) => {
      const a = pt(cx, cy, s, d0), b = pt(cx, cy, s, d0 + 90), m = [a[0] + b[0] - cx, a[1] + b[1] - cy];
      return `<path d="M${f(a[0])} ${f(a[1])} L${f(m[0])} ${f(m[1])} L${f(b[0])} ${f(b[1])}" fill="none" stroke="${c || HOT}" stroke-width="2"/>`;
    };
    const kindOf = (d) => (d < 90 ? 'acute' : d === 90 ? 'right' : d < 180 ? 'obtuse' : 'straight');
    let out = '', W = 280, H = 150;
    if (o.kind === 'lines') {
      [['line AB', 80, 200], ['ray CD', 40, 160], ['segment EF', 40, 240]].forEach(([name, xa, xb], i) => {
        const y = 32 + i * 48, L = [32, y], R = [248, y];
        const nm = name.split(' ')[1];
        out += txt(140, y - 10, name, COOL, 12);
        if (i === 0) out += seg(L, R) + head(R, L) + head(L, R);
        else if (i === 1) out += seg([xa, y], R) + head([xa, y], R);
        else out += seg([xa, y], [xb, y]);
        out += dot([xa, y]) + dot([xb, y]) + txt(xa, y + 18, nm[0]) + txt(xb, y + 18, nm[1]);
      });
    } else if (o.kind === 'angles') {
      const n = Math.max(1, o.angles.length), w = W / n, vy = 92;
      o.angles.forEach((d, i) => {
        const Lr = Math.min(62, (w - 18) / (1 - Math.min(0, Math.cos(rad(d)))));
        const lo = Math.min(0, Lr * Math.cos(rad(d)));
        const vx = i * w + w / 2 - (lo + Lr) / 2;
        const tip0 = [vx + Lr, vy], tip1 = pt(vx, vy, Lr, d);
        out += seg([vx, vy], tip0) + head([vx, vy], tip0) + seg([vx, vy], tip1) + head([vx, vy], tip1);
        out += d === 90 ? square(vx, vy, 0, 13) : arc(vx, vy, 18, 0, d);
        const lab = pt(vx, vy, 32, d / 2);
        out += dot([vx, vy]) + txt(lab[0], lab[1] + 4, d + '°', HOT, 12) + txt(i * w + w / 2, vy + 26, kindOf(d), COOL, 14);
      });
      H = 128;
    } else if (o.kind === 'protractor') {
      const cx = 140, cy = 140, r = 118;
      out += `<path d="M${cx - r} ${cy} A${r} ${r} 0 0 1 ${cx + r} ${cy} Z" fill="#FFF8E1" stroke="${INK}" stroke-width="2"/>`;
      for (let d = 0; d <= 180; d += 10) {
        const big = d % 30 === 0;
        out += seg(pt(cx, cy, r, d), pt(cx, cy, r - (big ? 12 : 7), d), INK, big ? 1.8 : 1.2);
        if (big) {
          const a = pt(cx, cy, r - 22, d), b = pt(cx, cy, r - 36, d), lift = d % 180 === 0 ? -9 : 0;
          out += txt(a[0], a[1] + 4 + lift, String(d), INK, 11, '#FFF8E1') + txt(b[0], b[1] + 4 + lift, String(180 - d), '#9a9a9a', 9, '#FFF8E1');
        }
      }
      const rays = o.parts ? [0, o.parts[0], o.parts[0] + o.parts[1]] : [0, o.deg];
      if (o.parts) {
        out += arc(cx, cy, 34, 0, o.parts[0], HOT) + arc(cx, cy, 44, o.parts[0], rays[2], COOL);
        const a = pt(cx, cy, 56, o.parts[0] / 2), b = pt(cx, cy, 66, o.parts[0] + o.parts[1] / 2);
        out += txt(a[0], a[1] + 4, o.parts[0] + '°', HOT, 13) + txt(b[0], b[1] + 4, o.parts[1] + '°', COOL, 13);
      } else {
        const a = pt(cx, cy, 54, o.deg / 2);
        out += arc(cx, cy, 34, 0, o.deg, HOT) + txt(a[0], a[1] + 4, o.deg + '°', HOT, 15);
      }
      rays.forEach((d) => { const tip = pt(cx, cy, r - 2, d); out += seg([cx, cy], tip, HOT, 3) + head([cx, cy], tip, HOT); });
      out += dot([cx, cy]);
      H = 150;
    } else if (o.kind === 'parallel') {
      [42, 92].forEach((y) => {
        out += seg([28, y], [252, y]) + head([252, y], [28, y]) + head([28, y], [252, y]);
        out += `<path d="M134 ${y - 6} L142 ${y} L134 ${y + 6}" fill="none" stroke="${HOT}" stroke-width="2.5"/>`;
      });
      [70, 210].forEach((x) => { out += `<line x1="${x}" y1="46" x2="${x}" y2="88" stroke="${COOL}" stroke-width="2" stroke-dasharray="4 3"/>`; });
      out += txt(70, 112, 'same gap', COOL, 12) + txt(210, 112, 'same gap', COOL, 12);
      H = 122;
    } else if (o.kind === 'perpendicular') {
      out += seg([28, 96], [252, 96]) + head([252, 96], [28, 96]) + head([28, 96], [252, 96]);
      out += seg([140, 16], [140, 132]) + head([140, 132], [140, 16]) + head([140, 16], [140, 132]);
      out += square(140, 96, 0, 15) + txt(170, 82, '90°', HOT, 15) + dot([140, 96]);
      H = 142;
    } else if (o.kind === 'triangles') {
      const poly = (pts, c) => `<polygon points="${pts.map((q) => f(q[0]) + ',' + f(q[1])).join(' ')}" fill="${c || '#FFF8E1'}" stroke="${INK}" stroke-width="2.5" stroke-linejoin="round"/>`;
      [['equilateral', [[-30, 0], [30, 0], [0, -52]]],
        ['isosceles', [[-22, 0], [22, 0], [0, -70]]],
        ['scalene', [[-36, 0], [34, 0], [-16, -56]]]].forEach(([name, ps], i) => {
        const cx = 47 + i * 93, by = 92;
        out += poly(ps.map(([x, y]) => [cx + x, by + y])) + txt(cx, by + 22, name, COOL, 13);
      });
      H = 124;
    } else if (o.kind === 'quads') {
      const poly = (pts) => `<polygon points="${pts.map((q) => f(q[0]) + ',' + f(q[1])).join(' ')}" fill="#FFF8E1" stroke="${INK}" stroke-width="2.5" stroke-linejoin="round"/>`;
      [['square', [[-22, -22], [22, -22], [22, 22], [-22, 22]]],
        ['rectangle', [[-30, -17], [30, -17], [30, 17], [-30, 17]]],
        ['rhombus', [[0, -28], [22, 0], [0, 28], [-22, 0]]],
        ['parallelogram', [[-20, -17], [30, -17], [20, 17], [-30, 17]]]].forEach(([name, ps], i) => {
        const cx = 35 + i * 70, cy = 48;
        out += poly(ps.map(([x, y]) => [cx + x, cy + y])) + txt(cx, 98, name, COOL, 10);
      });
      H = 110;
    } else if (o.kind === 'symmetry') {
      const dash = (a, b) => `<line x1="${f(a[0])}" y1="${f(a[1])}" x2="${f(b[0])}" y2="${f(b[1])}" stroke="${HOT}" stroke-width="2" stroke-dasharray="5 4"/>`;
      const poly = (pts) => `<polygon points="${pts.map((q) => f(q[0]) + ',' + f(q[1])).join(' ')}" fill="#FFF8E1" stroke="${INK}" stroke-width="2.5" stroke-linejoin="round"/>`;
      const cy = 58;
      const sq = [[17, cy - 30], [77, cy - 30], [77, cy + 30], [17, cy + 30]];
      out += poly(sq) + dash([47, cy - 38], [47, cy + 38]) + dash([9, cy], [85, cy]) + dash(sq[0], sq[2]) + dash(sq[1], sq[3]);
      out += poly([[102, cy - 22], [178, cy - 22], [178, cy + 22], [102, cy + 22]]) + dash([140, cy - 32], [140, cy + 32]) + dash([94, cy], [186, cy]);
      const tv = [[201, cy + 26], [265, cy + 26], [233, cy + 26 - 55.4]];
      out += poly(tv);
      tv.forEach((v, i) => { const a = tv[(i + 1) % 3], b = tv[(i + 2) % 3]; out += dash(v, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]); });
      out += txt(47, 112, '4 lines', COOL, 13) + txt(140, 112, '2 lines', COOL, 13) + txt(233, 112, '3 lines', COOL, 13);
      H = 124;
    } else if (o.kind === 'letters') {
      const dash = (a, b) => `<line x1="${f(a[0])}" y1="${f(a[1])}" x2="${f(b[0])}" y2="${f(b[1])}" stroke="${HOT}" stroke-width="2" stroke-dasharray="5 4"/>`;
      [['A', 'v', '1 line'], ['H', 'vh', '2 lines'], ['B', 'h', '1 line'], ['F', '', 'none']].forEach(([ch, ax, lab], i) => {
        const cx = 35 + i * 70;
        out += `<text x="${cx}" y="80" text-anchor="middle" font-size="60" font-weight="700" font-family="Arial,Helvetica,sans-serif" fill="${INK}">${ch}</text>`;
        if (ax.includes('v')) out += dash([cx, 14], [cx, 88]);
        if (ax.includes('h')) out += dash([cx - 28, 58], [cx + 28, 58]);
        out += txt(cx, 108, lab, ax ? COOL : INK, 13);
      });
      H = 118;
    }
    const aria = o.aria || o.caption || 'geometry figure';
    const cap = o.caption ? `<div style="font-family:Nunito,sans-serif;font-size:0.95rem;margin-top:0.25rem;">${o.caption}</div>` : '';
    return `<div class="viz-box" role="img" aria-label="${aria}">
          <svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true">${out}</svg>
          ${cap}
        </div>`;
  }

  function renderVisual(key) {
    const map = {
      'place-value-247': `
        <div class="viz-box">
          <div class="place-blocks">
            <div class="place-block hundreds">2 hundreds<br>= 200</div>
            <div class="place-block tens">4 tens<br>= 40</div>
            <div class="place-block ones">7 ones<br>= 7</div>
          </div>
          <div style="margin-top:0.5rem;font-family:Bangers,Impact,sans-serif;font-size:1.5rem;">247</div>
        </div>`,
      'place-value-power': `
        <div class="viz-box">Digit place = POWER!<br>
          <strong>4</strong> in ones &rarr; 4 &nbsp;|&nbsp;
          <strong>4</strong> in tens &rarr; 40 &nbsp;|&nbsp;
          <strong>4</strong> in hundreds &rarr; 400
        </div>`,
      'expanded-247': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">
          247 = 200 + 40 + 7
        </div>`,
      'add-align': `
        <div class="viz-box" style="font-family:monospace;font-size:1.4rem;line-height:1.6;">
          &nbsp;&nbsp;37<br>+ 25<br>────
        </div>`,
      'add-carry': `
        <div class="viz-box" style="font-family:monospace;font-size:1.3rem;">
          <span style="color:#FF6B35;">¹</span><br>
          &nbsp;&nbsp;37<br>+ 25<br>────<br>&nbsp;&nbsp;&nbsp;2
          <div style="margin-top:0.4rem;font-family:Nunito,sans-serif;font-size:1rem;">Ones: 7+5=12 &rarr; write 2, carry 1</div>
        </div>`,
      'add-result': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.6rem;">
          37 + 25 = 62 ★
        </div>`,
      'groups-3x4': `
        <div class="viz-box">
          <div style="display:flex;gap:1rem;justify-content:center;flex-wrap:wrap;">
            ${[1,2,3].map(() => `<div class="dot-grid" style="grid-template-columns:repeat(2,1fr);">${'<div class="dot"></div>'.repeat(4)}</div>`).join('')}
          </div>
          <div style="margin-top:0.5rem;">3 groups of 4 = 12 &nbsp;&rarr;&nbsp; 3 × 4 = 12</div>
        </div>`,
      'array-2x5': `
        <div class="viz-box">
          <div class="dot-grid" style="grid-template-columns:repeat(5,1fr);">${'<div class="dot"></div>'.repeat(10)}</div>
          <div>2 rows × 5 = 10</div>
        </div>`,
      'half-sandwich': `
        <div class="viz-box"><div class="fraction-pie"></div>1/2 — one half!</div>`,
      'fourths': `
        <div class="viz-box"><div class="fraction-pie fourths"></div>1/4 — one fourth!</div>`,
      'compare-tens': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.5rem;">
          73 &gt; 68<br><span style="font-family:Nunito,sans-serif;font-size:1rem;">7 tens beat 6 tens!</span>
        </div>`,
      'sub-borrow': `
        <div class="viz-box" style="font-family:monospace;font-size:1.3rem;">
          Borrow a ten: 12 − 8 = 4
        </div>`,
      'sub-result': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.6rem;">52 − 18 = 34 ★</div>`,
      'count-line': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;letter-spacing:0.08em;">
          1  2  3  4  5  6  7  8  9  10 …
        </div>`,
      'count-20': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">20 = 10 + 10 ★</div>`,
      'compare-small': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.5rem;">4 &lt; 7</div>`,
      'compare-gt': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.5rem;">8 &gt; 3 &nbsp;🐊 eats the bigger!</div>`,
      'add-small': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.5rem;">3 + 2 = 5</div>`,
      'friends-10': `
        <div class="viz-box">Friends of 10: 6+4 · 7+3 · 5+5</div>`,
      'sub-small': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.5rem;">8 − 3 = 5</div>`,
      'sub-think': `
        <div class="viz-box">What + 3 makes 8? → 5</div>`,
      'make-ten': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">9 + 5 → 10 + 4 = 14</div>`,
      'count-on': `
        <div class="viz-box">9… 10, 11, 12, 13, 14!</div>`,
      'shapes-basic': `
        <div class="viz-box" style="font-size:2rem;">⚪ circle &nbsp; ⬛ square</div>`,
      'shapes-more': `
        <div class="viz-box" style="font-size:2rem;">▲ triangle &nbsp; ▬ rectangle</div>`,
      'multi-add-align': `
        <div class="viz-box" style="font-family:monospace;font-size:1.2rem;line-height:1.5;">
          &nbsp;1,456<br>+&nbsp;&nbsp;378<br>──────
        </div>`,
      'multi-add-carry': `
        <div class="viz-box" style="font-family:monospace;font-size:1.2rem;">Ones: 6+8=14 → write 4, carry 1</div>`,
      'multi-add-result': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.5rem;">1,456 + 378 = 1,834 ★</div>`,
      'multi-sub-borrow': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">5,000 − 1,234</div>`,
      'multi-sub-result': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">= 3,766 ★</div>`,
      'factors-12': `
        <div class="viz-box">12 = 1×12 · 2×6 · 3×4</div>`,
      'prime-7': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">7 is PRIME → only 1 and 7</div>`,
      'frac-equiv': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">1/2 = 2/4 = 3/6</div>`,
      'frac-simplify': `
        <div class="viz-box">4/8 ÷ 4/4 = 1/2</div>`,
      'frac-same-den': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">5/8 &gt; 3/8</div>`,
      'frac-same-num': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">1/3 &gt; 1/5</div>`,
      'decimal-tenths': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">0.7 = 7/10</div>`,
      'area-rect': `
        <div class="viz-box">Area = length × width<br><strong>5 × 3 = 15</strong></div>`,
      'teen-compose': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">11 = 10 + 1 &nbsp;·&nbsp; 15 = 10 + 5</div>`,
      'teen-line': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;letter-spacing:0.05em;">11 12 13 14 15 16 17 18 19</div>`,
      'compose-10-viz': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">8 + 2 = 10 ★</div>`,
      'length-compare': `
        <div class="viz-box">━━━ longer<br>━ shorter</div>`,
      'length-same': `
        <div class="viz-box">═══ &amp; ═══ same length!</div>`,
      'clock-hour': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">🕐 Long hand on 12 → o'clock</div>`,
      'clock-3': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.5rem;">3:00</div>`,
      'coins-row': `
        <div class="viz-box">🪙 1¢ · 5¢ · 10¢ · 25¢</div>`,
      'coins-groups': `
        <div class="viz-box">5 pennies = 1 nickel · 2 nickels = 1 dime</div>`,
      'word-add': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">3 + 2 = 5 ★</div>`,
      'word-add-words': `
        <div class="viz-box">more · altogether · in all → ADD</div>`,
      'word-sub': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">8 − 3 = 5 ★</div>`,
      'word-sub-words': `
        <div class="viz-box">left · gave away · fewer → SUBTRACT</div>`,
      'skip-2': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">2  4  6  8  10 …</div>`,
      'skip-5': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">5  10  15  20 …</div>`,
      'round-rule': `
        <div class="viz-box">Ones 0–4 → down &nbsp;|&nbsp; 5–9 → up</div>`,
      'round-47': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.5rem;">47 → 50</div>`,
      'array-3x4': `
        <div class="viz-box">
          <div class="dot-grid" style="grid-template-columns:repeat(4,1fr);">${'<div class="dot"></div>'.repeat(12)}</div>
          <div>3 × 4 = 12</div>
        </div>`,
      'div-share': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">12 ÷ 3 = 4</div>`,
      'thirds-pie': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">1/3 · 2/3 · 3/3</div>`,
      'frac-set': `
        <div class="viz-box">1/3 of 12 = 4</div>`,
      'ruler-inch-cm': `
        <div class="viz-box">📏 inches &amp; centimeters</div>`,
      'ruler-zero': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">Start at 0!</div>`,
      'clock-5min': `
        <div class="viz-box">Each number = +5 min for the long hand</div>`,
      'clock-430': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.5rem;">4:30</div>`,
      'money-change': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">50¢ − 35¢ = 15¢ change</div>`,
      'money-countup': `
        <div class="viz-box">Count up from price → money paid</div>`,
      'wp-1step-add': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">24 + 15 = 39</div>`,
      'wp-1step-sub': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">50 − 18 = 32</div>`,
      'wp-2step': `
        <div class="viz-box">Step 1 → Step 2 → Answer!</div>`,
      'wp-2step-ex': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">(20+8)−5 = 23</div>`,
      'wp-groups': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">4 × 5 = 20</div>`,
      'wp-share': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">20 ÷ 4 = 5</div>`,
      'mult-break': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;">23×4 = 80+12 = 92</div>`,
      'mult-stack': `
        <div class="viz-box" style="font-family:monospace;font-size:1.3rem;">&nbsp;&nbsp;23<br>×&nbsp;&nbsp;4<br>────</div>`,
      'div-concept': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">84 ÷ 4 = ?</div>`,
      'div-back': `
        <div class="viz-box">4 × 21 = 84 ★</div>`,
      'factors-mult': `
        <div class="viz-box">Factors of 12 · Multiples of 4: 4,8,12…</div>`,
      'lcm-hint': `
        <div class="viz-box">Multiples of 6 are also multiples of 2 &amp; 3</div>`,
      'oomd': `
        <div class="viz-box">() first → ×÷ → +−</div>`,
      'oomd-ex': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">2 + 3 × 4 = 14</div>`,
      'frac-add': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">2/7 + 3/7 = 5/7</div>`,
      'frac-sub': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">5/8 − 2/8 = 3/8</div>`,
      'mixed-convert': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">7/3 = 2 1/3</div>`,
      'mixed-viz': `
        <div class="viz-box">2 wholes + 1/4 = 2 1/4</div>`,
      'dec-pv': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">0.46 → 4 tenths, 6 hundredths</div>`,
      'dec-frac': `
        <div class="viz-box">0.5 = 5/10 = 1/2</div>`,
      'dec-compare': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">0.5 &gt; 0.45</div>`,
      'dec-zeros': `
        <div class="viz-box">0.4 = 0.40</div>`,
      'volume-box': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">V = l × w × h<br>2×3×4 = 24</div>`,
      '3d-real': `
        <div class="viz-box">
          <div style="font-size:2rem;line-height:1.4;">⚽ sphere &nbsp; 🎲 cube &nbsp; 🍦 cone</div>
          <div style="font-family:Nunito,sans-serif;font-size:0.95rem;">Ball · Die · Ice cream scoop!</div>
        </div>`,
      '3d-shapes': `
        <div class="viz-box">
          <svg viewBox="0 0 220 90" width="220" height="90" aria-hidden="true">
            <rect x="10" y="30" width="40" height="40" fill="#FF6B35" stroke="#1a1a1a" stroke-width="3"/>
            <text x="30" y="85" text-anchor="middle" font-size="10" font-family="Nunito,sans-serif">2D</text>
            <path d="M80 55 L100 35 L140 35 L120 55 Z" fill="#4ECDC4" stroke="#1a1a1a" stroke-width="3"/>
            <path d="M80 55 L120 55 L120 75 L80 75 Z" fill="#45B7AA" stroke="#1a1a1a" stroke-width="3"/>
            <path d="M120 55 L140 35 L140 55 L120 75 Z" fill="#3AA89C" stroke="#1a1a1a" stroke-width="3"/>
            <text x="110" y="85" text-anchor="middle" font-size="10" font-family="Nunito,sans-serif">3D cube</text>
            <circle cx="180" cy="50" r="22" fill="#FFE66D" stroke="#1a1a1a" stroke-width="3"/>
            <ellipse cx="180" cy="50" rx="22" ry="8" fill="none" stroke="#1a1a1a" stroke-width="2"/>
            <text x="180" y="85" text-anchor="middle" font-size="10" font-family="Nunito,sans-serif">sphere</text>
          </svg>
          <div style="font-family:Nunito,sans-serif;font-size:0.95rem;">Flat = 2D · Solid = 3D (takes up space!)</div>
        </div>`,
      'ab-pattern': `
        <div class="viz-box">
          <div style="font-size:1.6rem;">🔴 🟦 🔴 🟦 🔴 🟦 <span style="color:#FF6B35;">?</span></div>
          <div style="font-family:Nunito,sans-serif;margin-top:0.35rem;">Core: AB · next = 🔴</div>
        </div>`,
      'about-how-many': `
        <div class="viz-box">
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">About how many?</div>
          <div style="font-family:Nunito,sans-serif;">≈ 50 &nbsp;not&nbsp; 47</div>
        </div>`,
      'annex-zero': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">
          0.5 = 0.50
          <div style="font-family:Nunito,sans-serif;font-size:1rem;margin-top:0.3rem;">Annex zeros to align places!</div>
        </div>`,
      'area-vs-perim': `
        <div class="viz-box">
          <svg viewBox="0 0 200 100" width="200" height="100" aria-hidden="true">
            <rect x="20" y="20" width="70" height="50" fill="#FFE66D" stroke="#1a1a1a" stroke-width="3"/>
            <text x="55" y="50" text-anchor="middle" font-size="12" font-family="Bangers,Impact,sans-serif">AREA</text>
            <rect x="110" y="20" width="70" height="50" fill="none" stroke="#FF6B35" stroke-width="4" stroke-dasharray="6 3"/>
            <text x="145" y="50" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#FF6B35">PERIM</text>
          </svg>
          <div style="font-family:Nunito,sans-serif;">Inside vs around!</div>
        </div>`,
      'bakery': `
        <div class="viz-box">
          <div style="font-size:1.4rem;">🧁🧁🧁🧁 &nbsp;×&nbsp; 6 &nbsp;+&nbsp; 🧁×5</div>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;margin-top:0.35rem;">4×6+5 = 29</div>
        </div>`,
      'balance-scale': `
        <div class="viz-box">
          <svg viewBox="0 0 200 90" width="200" height="90" aria-hidden="true">
            <line x1="100" y1="15" x2="100" y2="45" stroke="#1a1a1a" stroke-width="3"/>
            <line x1="40" y1="50" x2="160" y2="35" stroke="#1a1a1a" stroke-width="3"/>
            <rect x="25" y="50" width="40" height="20" rx="3" fill="#FF6B35" stroke="#1a1a1a" stroke-width="2"/>
            <rect x="145" y="28" width="40" height="14" rx="3" fill="#FFE66D" stroke="#1a1a1a" stroke-width="2"/>
            <text x="45" y="85" text-anchor="middle" font-size="10" font-family="Nunito,sans-serif">heavy ↓</text>
            <text x="165" y="85" text-anchor="middle" font-size="10" font-family="Nunito,sans-serif">light ↑</text>
          </svg>
        </div>`,
      'bar-graph': `
        <div class="viz-box">
          <svg viewBox="0 0 180 100" width="180" height="100" aria-hidden="true">
            <line x1="30" y1="10" x2="30" y2="85" stroke="#1a1a1a" stroke-width="2"/>
            <line x1="30" y1="85" x2="170" y2="85" stroke="#1a1a1a" stroke-width="2"/>
            <rect x="45" y="45" width="25" height="40" fill="#FF6B35" stroke="#1a1a1a" stroke-width="2"/>
            <rect x="85" y="25" width="25" height="60" fill="#4ECDC4" stroke="#1a1a1a" stroke-width="2"/>
            <rect x="125" y="55" width="25" height="30" fill="#FFE66D" stroke="#1a1a1a" stroke-width="2"/>
            <text x="57" y="98" text-anchor="middle" font-size="10">A</text>
            <text x="97" y="98" text-anchor="middle" font-size="10">B</text>
            <text x="137" y="98" text-anchor="middle" font-size="10">C</text>
          </svg>
          <div style="font-family:Nunito,sans-serif;">Taller bar = more!</div>
        </div>`,
      'bar-read': `
        <div class="viz-box">
          <svg viewBox="0 0 160 90" width="160" height="90" aria-hidden="true">
            <line x1="25" y1="5" x2="25" y2="75" stroke="#1a1a1a" stroke-width="2"/>
            <line x1="25" y1="75" x2="150" y2="75" stroke="#1a1a1a" stroke-width="2"/>
            <text x="8" y="20" font-size="9">8</text>
            <text x="8" y="45" font-size="9">4</text>
            <text x="8" y="75" font-size="9">0</text>
            <rect x="50" y="35" width="30" height="40" fill="#FF6B35" stroke="#1a1a1a" stroke-width="2"/>
            <rect x="100" y="15" width="30" height="60" fill="#4ECDC4" stroke="#1a1a1a" stroke-width="2"/>
          </svg>
          <div style="font-family:Nunito,sans-serif;">Check the axis numbers!</div>
        </div>`,
      'borrow': `
        <div class="viz-box" style="font-family:monospace;font-size:1.3rem;">
          Borrow: 1 ten → 10 ones
          <div style="font-family:Nunito,sans-serif;font-size:1rem;margin-top:0.3rem;">Regrouping, not stealing!</div>
        </div>`,
      'carry': `
        <div class="viz-box" style="font-family:monospace;font-size:1.3rem;">
          <span style="color:#FF6B35;">¹</span><br>
          &nbsp;&nbsp;27<br>+ 18<br>────
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Carry keeps place value honest!</div>
        </div>`,
      'clock-230': `
        <div class="viz-box">
          <svg viewBox="0 0 120 120" width="110" height="110" aria-hidden="true">
            <circle cx="60" cy="60" r="50" fill="#fff" stroke="#1a1a1a" stroke-width="3"/>
            <text x="60" y="22" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif">12</text>
            <text x="98" y="64" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif">3</text>
            <text x="60" y="105" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif">6</text>
            <text x="22" y="64" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif">9</text>
            <line x1="60" y1="60" x2="81.3" y2="54.3" stroke="#1a1a1a" stroke-width="4" stroke-linecap="round"/>
            <line x1="60" y1="60" x2="60.0" y2="94.0" stroke="#1a1a1a" stroke-width="3" stroke-linecap="round"/>
            <circle cx="60" cy="60" r="4" fill="#FF6B35"/>
          </svg>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">2:30 — half past 2</div>
        </div>`,
      'clock-count': `
        <div class="viz-box">
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;">2:00 → 2:05 → 2:10 → … → 2:30</div>
          <div style="font-family:Nunito,sans-serif;">Count forward until the end!</div>
        </div>`,
      'clock-half': `
        <div class="viz-box">
          <svg viewBox="0 0 120 120" width="110" height="110" aria-hidden="true">
            <circle cx="60" cy="60" r="50" fill="#fff" stroke="#1a1a1a" stroke-width="3"/>
            <text x="60" y="22" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif">12</text>
            <text x="98" y="64" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif">3</text>
            <text x="60" y="105" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif">6</text>
            <text x="22" y="64" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif">9</text>
            <line x1="60" y1="60" x2="65.7" y2="38.7" stroke="#1a1a1a" stroke-width="4" stroke-linecap="round"/>
            <line x1="60" y1="60" x2="60.0" y2="94.0" stroke="#1a1a1a" stroke-width="3" stroke-linecap="round"/>
            <circle cx="60" cy="60" r="4" fill="#FF6B35"/>
          </svg>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">Long hand on 6 = :30</div>
        </div>`,
      'coin-combo': `
        <div class="viz-box">
          <div>10¢+5¢ &nbsp;=&nbsp; 5¢+5¢+5¢ &nbsp;=&nbsp; 15×1¢</div>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;margin-top:0.3rem;">All make 15¢ ★</div>
        </div>`,
      'coins': `
        <div class="viz-box">
          <div style="display:flex;gap:0.6rem;justify-content:center;flex-wrap:wrap;font-family:Bangers,Impact,sans-serif;">
            <span style="border:3px solid #1a1a1a;border-radius:50%;width:42px;height:42px;display:inline-flex;align-items:center;justify-content:center;background:#CD7F32;">1¢</span>
            <span style="border:3px solid #1a1a1a;border-radius:50%;width:48px;height:48px;display:inline-flex;align-items:center;justify-content:center;background:#C0C0C0;">5¢</span>
            <span style="border:3px solid #1a1a1a;border-radius:50%;width:42px;height:42px;display:inline-flex;align-items:center;justify-content:center;background:#FFD700;">10¢</span>
          </div>
          <div style="font-family:Nunito,sans-serif;margin-top:0.4rem;">Nickel=5 · Dime=10</div>
        </div>`,
      'compare-kids': `
        <div class="viz-box">
          <div>Mia ⭐⭐⭐⭐⭐⭐⭐⭐ &nbsp; Leo ⭐⭐⭐⭐⭐</div>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;margin-top:0.3rem;">8 − 5 = 3 more</div>
        </div>`,
      'compare-teens': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">
          14 vs 17
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Same tens? 7 ones &gt; 2 ones!</div>
        </div>`,
      'compare-wp': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          How many more? → subtract the gap!
        </div>`,
      'coord': `
        <div class="viz-box">
          <svg viewBox="0 0 140 140" width="130" height="130" aria-hidden="true">
            <line x1="20" y1="120" x2="120" y2="120" stroke="#1a1a1a" stroke-width="2"/>
            <line x1="20" y1="120" x2="20" y2="20" stroke="#1a1a1a" stroke-width="2"/>
            <text x="125" y="124" font-size="12" font-family="Bangers,Impact,sans-serif">x</text>
            <text x="12" y="18" font-size="12" font-family="Bangers,Impact,sans-serif">y</text>
            <circle cx="20" cy="120" r="4" fill="#FF6B35"/>
            <text x="28" y="135" font-size="10">(0,0)</text>
          </svg>
          <div style="font-family:Nunito,sans-serif;">First = x (right), second = y (up)</div>
        </div>`,
      'decimal-add': `
        <div class="viz-box" style="font-family:monospace;font-size:1.3rem;">
          &nbsp;0.40<br>+ 0.35<br>─────<br>&nbsp;0.75
        </div>`,
      'decimal-align': `
        <div class="viz-box" style="font-family:monospace;font-size:1.3rem;">
          &nbsp;1.25<br>+ 0.40<br>─────
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Line up the dots!</div>
        </div>`,
      'decimal-sub': `
        <div class="viz-box" style="font-family:monospace;font-size:1.3rem;">
          &nbsp;0.90<br>− 0.35<br>─────<br>&nbsp;0.55
        </div>`,
      'div-check': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          24 ÷ 6 = 4<br>
          <span style="font-family:Nunito,sans-serif;font-size:1rem;">Check: 4 × 6 = 24 ★</span>
        </div>`,
      'div-types': `
        <div class="viz-box">
          <div><strong>Sharing:</strong> 12 ÷ 3 → 4 each</div>
          <div><strong>Grouping:</strong> how many 3s in 12? → 4</div>
        </div>`,
      'divisibility': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          15 ÷ 5 = 3 R0 → divisible!
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">No remainder = divides evenly</div>
        </div>`,
      'doubles': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.5rem;">
          6 + 6 = 12
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Same + same = double!</div>
        </div>`,
      'doubles-chart': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;">
          5+5=10 · 7+7=14 · 8+8=16
        </div>`,
      'elapsed': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          2:00 → 2:30 = 30 min
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Elapsed time!</div>
        </div>`,
      'eq-groups-wp': `
        <div class="viz-box">
          <div style="display:flex;gap:0.5rem;justify-content:center;flex-wrap:wrap;">
            ${[1,2,3,4].map(() => `<div class="dot-grid" style="grid-template-columns:repeat(3,1fr);border:2px dashed #1a1a1a;padding:4px;">${'<div class="dot"></div>'.repeat(6)}</div>`).join('')}
          </div>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;margin-top:0.35rem;">4 × 6 = 24</div>
        </div>`,
      'estimate': `
        <div class="viz-box">
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">48 + 31 ≈ 50 + 30 = 80</div>
          <div style="font-family:Nunito,sans-serif;font-size:0.95rem;">Round → add → quick check!</div>
        </div>`,
      'fact-family': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;">
          2+6=8 · 6+2=8<br>8−6=2 · 8−2=6
        </div>`,
      'factor-pairs': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.15rem;">
          24: 1×24 · 2×12 · 3×8 · 4×6
        </div>`,
      'fluency-add': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;">
          20+30 → easy!<br>27+18 → regroup!
        </div>`,
      'fluency-check': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          47+36 ≈ 50+40 = 90
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Estimate to check!</div>
        </div>`,
      'frac-set-ex': `
        <div class="viz-box">
          <div class="dot-grid" style="grid-template-columns:repeat(4,1fr);">${'<div class="dot"></div>'.repeat(12)}</div>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">1/4 of 12 = 3</div>
        </div>`,
      'frac-size': `
        <div class="viz-box">
          <div style="display:flex;gap:1rem;justify-content:center;align-items:center;flex-wrap:wrap;">
            <div>
              <div style="border:3px solid #1a1a1a;width:90px;height:28px;background:linear-gradient(90deg,#FF6B35 50%,#fff 50%);margin:0 auto;"></div>
              <div style="font-family:Bangers,Impact,sans-serif;">1/2</div>
            </div>
            <div style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">&gt;</div>
            <div>
              <div style="border:3px solid #1a1a1a;width:90px;height:28px;background:linear-gradient(90deg,#4ECDC4 25%,#fff 25%);margin:0 auto;"></div>
              <div style="font-family:Bangers,Impact,sans-serif;">1/4</div>
            </div>
          </div>
          <div style="font-family:Nunito,sans-serif;margin-top:0.3rem;">More splits = tinier pieces!</div>
        </div>`,
      'frac-sub-simp': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          4/6 − 1/6 = 3/6 = 1/2
        </div>`,
      'frac-times': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          a/b × n = (a×n)/b
        </div>`,
      'frac-times-ex': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          2/5 × 10 = 20/5 = 4 ★
        </div>`,
      'g4-wp': `
        <div class="viz-box">
          <div style="font-family:Nunito,sans-serif;">Hidden steps?</div>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;">Multiply → then subtract leftovers</div>
        </div>`,
      'long-div': `
        <div class="viz-box" style="font-family:monospace;font-size:1.25rem;line-height:1.4;">
          &nbsp;&nbsp;&nbsp;28<br>3 ) 84<br>
          <div style="font-family:Nunito,sans-serif;font-size:0.95rem;">3s in 8? 2… bring down 4…</div>
        </div>`,
      'long-mult': `
        <div class="viz-box" style="font-family:monospace;font-size:1.25rem;">
          &nbsp;&nbsp;23<br>×&nbsp;&nbsp;4<br>────<br>&nbsp;&nbsp;92
          <div style="font-family:Nunito,sans-serif;font-size:0.95rem;">Ones, then tens — add partials!</div>
        </div>`,
      'ltr': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          12÷3×2 = 4×2 = 8
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Same level → left to right</div>
        </div>`,
      'make-10': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          8+5 → (8+2)+3 = 10+3 = 13
        </div>`,
      'mixed-add': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          1 2/5 + 2 1/5 = 3 3/5
        </div>`,
      'mixed-regroup': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          3 5/4 → 4 1/4
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Fraction ≥1? Regroup!</div>
        </div>`,
      'mixed-sub': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.15rem;">
          3 1/4 − 1 2/4 → borrow → 1 3/4
        </div>`,
      'mixed-sub-ex': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          Same denominators → smooth gears!
        </div>`,
      'money-ex': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;">
          40¢ + 25¢ = 65¢<br>100¢ − 65¢ = 35¢ change
        </div>`,
      'money-wp': `
        <div class="viz-box">
          <div style="font-family:Nunito,sans-serif;">Cost + cost → pay → change</div>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;margin-top:0.3rem;">Add costs · Subtract to get change</div>
        </div>`,
      'mult-clues': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;">
          each · every · groups of → ×
        </div>`,
      'multi-step': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;">
          ① Underline question<br>② Step 1 · Step 2<br>③ Check!
        </div>`,
      'neither': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.5rem;">
          1 is NEITHER
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Not prime, not composite!</div>
        </div>`,
      'number-line-teens': `
        <div class="viz-box">
          <svg viewBox="0 0 280 50" width="280" height="50" aria-hidden="true">
            <line x1="10" y1="25" x2="270" y2="25" stroke="#1a1a1a" stroke-width="3"/>
            <line x1="20" y1="18" x2="20" y2="32" stroke="#1a1a1a" stroke-width="2"/><text x="20" y="46" text-anchor="middle" font-size="9" font-family="Nunito,sans-serif">10</text><line x1="46" y1="18" x2="46" y2="32" stroke="#1a1a1a" stroke-width="2"/><text x="46" y="46" text-anchor="middle" font-size="9" font-family="Nunito,sans-serif">11</text><line x1="72" y1="18" x2="72" y2="32" stroke="#1a1a1a" stroke-width="2"/><circle cx="72" cy="25" r="5" fill="#4ECDC4" stroke="#1a1a1a" stroke-width="2"/><text x="72" y="46" text-anchor="middle" font-size="9" font-family="Nunito,sans-serif">12</text><line x1="98" y1="18" x2="98" y2="32" stroke="#1a1a1a" stroke-width="2"/><text x="98" y="46" text-anchor="middle" font-size="9" font-family="Nunito,sans-serif">13</text><line x1="124" y1="18" x2="124" y2="32" stroke="#1a1a1a" stroke-width="2"/><text x="124" y="46" text-anchor="middle" font-size="9" font-family="Nunito,sans-serif">14</text><line x1="150" y1="18" x2="150" y2="32" stroke="#1a1a1a" stroke-width="2"/><text x="150" y="46" text-anchor="middle" font-size="9" font-family="Nunito,sans-serif">15</text><line x1="176" y1="18" x2="176" y2="32" stroke="#1a1a1a" stroke-width="2"/><text x="176" y="46" text-anchor="middle" font-size="9" font-family="Nunito,sans-serif">16</text><line x1="202" y1="18" x2="202" y2="32" stroke="#1a1a1a" stroke-width="2"/><text x="202" y="46" text-anchor="middle" font-size="9" font-family="Nunito,sans-serif">17</text><line x1="228" y1="18" x2="228" y2="32" stroke="#1a1a1a" stroke-width="2"/><text x="228" y="46" text-anchor="middle" font-size="9" font-family="Nunito,sans-serif">18</text><line x1="254" y1="18" x2="254" y2="32" stroke="#1a1a1a" stroke-width="2"/><circle cx="254" cy="25" r="5" fill="#FF6B35" stroke="#1a1a1a" stroke-width="2"/><text x="254" y="46" text-anchor="middle" font-size="9" font-family="Nunito,sans-serif">19</text>
          </svg>
          <div style="font-family:Nunito,sans-serif;">12 &lt; 19 — more ones wins!</div>
        </div>`,
      'partial-products': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.25rem;">
          3×4=12 · 20×4=80<br>12+80=92
        </div>`,
      'pemdas': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          3+(2×4) = 3+8 = 11
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">() first — not 20!</div>
        </div>`,
      'perimeter': `
        <div class="viz-box">
          <svg viewBox="0 0 140 90" width="140" height="90" aria-hidden="true">
            <rect x="20" y="15" width="100" height="55" fill="#4ECDC4" stroke="#1a1a1a" stroke-width="3"/>
            <text x="70" y="10" text-anchor="middle" font-size="11" font-family="Nunito,sans-serif">5</text>
            <text x="8" y="48" font-size="11" font-family="Nunito,sans-serif">3</text>
          </svg>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;">Walk the outline!</div>
        </div>`,
      'pictograph': `
        <div class="viz-box" style="text-align:left;display:inline-block;">
          <div>Dogs: 🐶🐶🐶 = 3</div>
          <div>Cats: 🐱🐱 = 2</div>
          <div style="font-family:Nunito,sans-serif;margin-top:0.3rem;text-align:center;">Each picture = 1</div>
        </div>`,
      'plot-point': `
        <div class="viz-box">
          <svg viewBox="0 0 140 140" width="130" height="130" aria-hidden="true">
            <line x1="20" y1="120" x2="120" y2="120" stroke="#1a1a1a" stroke-width="2"/>
            <line x1="20" y1="120" x2="20" y2="20" stroke="#1a1a1a" stroke-width="2"/>
            <line x1="20" y1="120" x2="80" y2="120" stroke="#4ECDC4" stroke-width="2" stroke-dasharray="4"/>
            <line x1="80" y1="120" x2="80" y2="80" stroke="#4ECDC4" stroke-width="2" stroke-dasharray="4"/>
            <circle cx="80" cy="80" r="6" fill="#FF6B35" stroke="#1a1a1a" stroke-width="2"/>
            <text x="88" y="76" font-size="12" font-family="Bangers,Impact,sans-serif">(3,2)</text>
          </svg>
          <div style="font-family:Nunito,sans-serif;">Right 3, up 2!</div>
        </div>`,
      'primes': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;">
          <span style="color:#FF6B35;">Prime:</span> 2,3,5,7,11<br>
          <span style="color:#4ECDC4;">Composite:</span> 4,6,8,9
        </div>`,
      'put-together': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;">
          in all · altogether · total → ADD
        </div>`,
      'quotative': `
        <div class="viz-box">
          <div class="dot-grid" style="grid-template-columns:repeat(3,1fr);">${'<div class="dot"></div>'.repeat(12)}</div>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;">12 ÷ 3 = 4 groups</div>
        </div>`,
      'rect-perim': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          3+5+3+5 = 16
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Rectangle 3×5 around</div>
        </div>`,
      'regroup-add': `
        <div class="viz-box" style="font-family:monospace;font-size:1.25rem;">
          <span style="color:#FF6B35;">¹</span><br>&nbsp;&nbsp;27<br>+ 18<br>────<br>&nbsp;&nbsp;45
          <div style="font-family:Nunito,sans-serif;font-size:0.95rem;">7+8=15 → write 5, carry 1</div>
        </div>`,
      'regroup-sub': `
        <div class="viz-box" style="font-family:monospace;font-size:1.25rem;">
          5² − 18 → 12−8=4, 4−1=3
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;margin-top:0.3rem;">52 − 18 = 34 ★</div>
        </div>`,
      'rockets-sum': `
        <div class="viz-box" style="font-size:1.4rem;">
          🚀🚀🚀 + 🚀🚀🚀🚀 = <strong>7</strong>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;">3 + 4 = 7</div>
        </div>`,
      'round-100': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          Peek at tens digit<br>0–4 down · 5–9 up
        </div>`,
      'round-examples': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          350 → 400 &nbsp;·&nbsp; 340 → 300
        </div>`,
      'shape-ab': `
        <div class="viz-box">
          <div style="font-size:1.8rem;">⚪ ⬛ ⚪ ⬛ ⚪ <span style="color:#FF6B35;">?</span></div>
          <div style="font-family:Nunito,sans-serif;">Circle, square… next is circle!</div>
        </div>`,
      // X20 — ages 7–8 facts, missing factor, properties
      'facts-3s': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          3, 6, 9, 12, 15, 18 → 3×6=18
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">6 jumps of 3!</div>
        </div>`,
      'double-double': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          4×7: 7 → 14 → 28
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Double, then double again!</div>
        </div>`,
      'five-plus-one': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          6×7 = 5×7 + 7 = 35 + 7 = 42
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Know 5s? Add one more group!</div>
        </div>`,
      'nines-trick': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          9×6 = 10×6 − 6 = 54
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Ten groups, take one away. 5+4 = 9!</div>
        </div>`,
      'missing-factor': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">
          24 ÷ 6 = ? &nbsp;⟷&nbsp; 6 × <span style="color:#FF6B35;">?</span> = 24
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Division hides a missing factor!</div>
        </div>`,
      'fact-family-24': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.15rem;line-height:1.5;">
          6×4=24 · 4×6=24<br>24÷6=4 · 24÷4=6
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">One fact family, four facts!</div>
        </div>`,
      'turn-around': `
        <div class="viz-box" style="font-size:0.8rem;">
          <div style="display:inline-grid;grid-template-columns:repeat(4,1.1em);gap:2px;margin:0 0.6rem;vertical-align:middle;"><span>⭐</span><span>⭐</span><span>⭐</span><span>⭐</span><span>⭐</span><span>⭐</span><span>⭐</span><span>⭐</span></div><span style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">=</span><div style="display:inline-grid;grid-template-columns:repeat(2,1.1em);gap:2px;margin:0 0.6rem;vertical-align:middle;"><span>⭐</span><span>⭐</span><span>⭐</span><span>⭐</span><span>⭐</span><span>⭐</span><span>⭐</span><span>⭐</span></div>
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">2×4 = 4×2 = 8. Turn it — same stars!</div>
        </div>`,
      'break-apart': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.25rem;">
          7×6 = <span style="color:#4ECDC4;">5×6</span> + <span style="color:#FF6B35;">2×6</span> = 30 + 12 = 42
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Break a big fact into easy pieces!</div>
        </div>`,
      // X23 — ages 5–6 tens & ones (1.NBT)
      'tens-ones-34': `
        <div class="viz-box">
          <div class="place-blocks"><div class="place-block tens" style="min-width:1.6rem;">10</div><div class="place-block tens" style="min-width:1.6rem;">10</div><div class="place-block tens" style="min-width:1.6rem;">10</div><div class="place-block ones">● ● ● ●</div></div>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">3 tens + 4 ones = 34</div>
        </div>`,
      'compare-alligator': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.5rem;">
          52 <span style="color:#2ecc71;">&gt;</span> 25 &nbsp;·&nbsp; 25 <span style="color:#2ecc71;">&lt;</span> 52 &nbsp;·&nbsp; 40 = 40
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">🐊 The mouth opens to the bigger number. Tens first, then ones!</div>
        </div>`,
      'ten-more-34': `
        <div class="viz-box">
          <div class="place-blocks"><div class="place-block tens" style="min-width:1.6rem;">10</div><div class="place-block tens" style="min-width:1.6rem;">10</div><div class="place-block tens" style="min-width:1.6rem;">10</div><div class="place-block ones">● ● ● ●</div></div>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">34 + one ten → <span style="color:#FF6B35;">4</span>4</div>
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">10 more: tens go up, ones stay!</div>
        </div>`,
      'ten-less-34': `
        <div class="viz-box">
          <div class="place-blocks"><div class="place-block tens" style="min-width:1.6rem;">10</div><div class="place-block tens" style="min-width:1.6rem;">10</div><div class="place-block ones">● ● ● ●</div></div>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">34 − one ten → <span style="color:#FF6B35;">2</span>4</div>
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">10 less: tens go down, ones stay!</div>
        </div>`,
      'add-ones-23-4': `
        <div class="viz-box">
          <div class="place-blocks"><div class="place-block tens" style="min-width:1.6rem;">10</div><div class="place-block tens" style="min-width:1.6rem;">10</div><div class="place-block ones">● ● ● ● ● ● ●</div></div>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">23 + 4: 3 + 4 = 7 ones → 27</div>
        </div>`,
      'make-new-ten': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          28 + 5 = 28 + <span style="color:#4ECDC4;">2</span> + <span style="color:#FF6B35;">3</span> = 30 + 3 = 33
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">10 ones make a NEW ten!</div>
        </div>`,

      // X28 — ages 7–8 add/sub within 1000, skip-count & expanded form, even/odd (2.NBT, 2.OA.3)
      'add-1000-regroup': `
        <div class="viz-box" style="font-family:monospace;font-size:1.25rem;">
          <span style="color:#FF6B35;">&nbsp;¹¹</span><br>&nbsp;&nbsp;456<br>+ 278<br>─────<br>&nbsp;&nbsp;734
          <div style="font-family:Nunito,sans-serif;font-size:0.95rem;">Ones 6+8=14 → write 4, carry 1 · Tens 5+7+1=13 → write 3, carry 1 · Hundreds 4+2+1=7</div>
        </div>`,
      'sub-1000-borrow': `
        <div class="viz-box" style="font-family:monospace;font-size:1.25rem;">
          &nbsp;&nbsp;532<br>− 187<br>─────<br>&nbsp;&nbsp;345
          <div style="font-family:Nunito,sans-serif;font-size:0.95rem;">Trade a ten: 12−7=5 · Trade a hundred: 12−8=4 · 4−1=3</div>
        </div>`,
      'skip-count-5-10-100': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;line-height:1.6;">
          5s: 5 · 10 · 15 · 20 · <span style="color:#FF6B35;">25</span><br>
          10s: 340 · 350 · 360 · <span style="color:#FF6B35;">370</span><br>
          100s: 200 · 300 · 400 · <span style="color:#FF6B35;">500</span>
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">🦘 Hop by 10 → the tens change. Hop by 100 → the hundreds change!</div>
        </div>`,
      'expanded-482': `
        <div class="viz-box">
          <div class="place-blocks">
            <div class="place-block hundreds">4 hundreds<br>= 400</div>
            <div class="place-block tens">8 tens<br>= 80</div>
            <div class="place-block ones">2 ones<br>= 2</div>
          </div>
          <div style="margin-top:0.5rem;font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">482 = 400 + 80 + 2</div>
        </div>`,
      'even-pairs-8-7': `
        <div class="viz-box" style="font-size:1.3rem;line-height:1.5;">
          <div>(●●) (●●) (●●) (●●) &nbsp;<span style="font-family:Bangers,Impact,sans-serif;">8 = EVEN</span></div>
          <div>(●●) (●●) (●●) <span style="color:#FF6B35;">●</span> &nbsp;<span style="font-family:Bangers,Impact,sans-serif;">7 = ODD</span></div>
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Everyone has a partner → even. One left over → odd!</div>
        </div>`,
      'even-doubles': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;line-height:1.5;">
          6 = 3 + 3 &nbsp;·&nbsp; 10 = 5 + 5 &nbsp;→ even<br>
          7 = 3 + 3 + <span style="color:#FF6B35;">1</span> &nbsp;→ odd
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Even numbers end in 0, 2, 4, 6 or 8!</div>
        </div>`,

      // X26 — ages 9–10 thousandths & rounding, powers of 10, multiply & divide decimals (5.NBT.1–4, 5.NBT.7)
      'decimal-thousandths-pv': `
        <div class="viz-box">
          <div class="place-blocks">
            <div class="place-block ones">3<br>ones</div>
            <div class="place-block tens">4<br>tenths<br>= 0.4</div>
            <div class="place-block hundreds">7<br>hundredths<br>= 0.07</div>
            <div class="place-block ones" style="border-color:#FF6B35;">2<br>thousandths<br>= 0.002</div>
          </div>
          <div style="margin-top:0.5rem;font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">3.472 = 3 + 0.4 + 0.07 + 0.002</div>
        </div>`,
      'decimal-round-line': `
        <div class="viz-box">
          <svg viewBox="0 0 260 70" width="260" height="70" role="img" aria-label="Number line from 4.2 to 4.3 with 4.268 marked closer to 4.3">
            <line x1="20" y1="35" x2="240" y2="35" stroke="#333" stroke-width="3"/>
            <line x1="20" y1="25" x2="20" y2="45" stroke="#333" stroke-width="3"/>
            <line x1="130" y1="28" x2="130" y2="42" stroke="#999" stroke-width="2"/>
            <line x1="240" y1="25" x2="240" y2="45" stroke="#333" stroke-width="3"/>
            <circle cx="169.6" cy="35" r="6" fill="#FF6B35"/>
            <text x="8" y="62" font-size="13" font-family="Bangers,Impact,sans-serif">4.2</text>
            <text x="117" y="62" font-size="11">4.25</text>
            <text x="228" y="62" font-size="13" font-family="Bangers,Impact,sans-serif">4.3</text>
            <text x="150" y="18" font-size="13" fill="#FF6B35" font-family="Bangers,Impact,sans-serif">4.268</text>
          </svg>
          <div style="font-family:Nunito,sans-serif;">Past the halfway mark → rounds to <strong>4.3</strong></div>
        </div>`,
      'pow10-shift': `
        <div class="viz-box" style="font-family:monospace;font-size:1.2rem;line-height:1.6;">
          &nbsp;&nbsp;&nbsp;&nbsp;3.6<br>
          × 10 &nbsp;&nbsp;→ &nbsp;&nbsp;36<br>
          × 100 &nbsp;→ &nbsp;360<br>
          × 1000 → 3600
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">⬅ Digits hop left one place per zero. ÷ makes them hop right ➡</div>
        </div>`,
      'pow10-exponents': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.25rem;line-height:1.6;">
          10¹ = 10<br>
          10² = 10 × 10 = 100<br>
          10³ = 10 × 10 × 10 = <span style="color:#FF6B35;">1000</span>
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">The little number = how many zeros!</div>
        </div>`,
      'decimal-mult-grid': `
        <div class="viz-box">
          <svg viewBox="0 0 110 110" width="130" height="130" role="img" aria-label="Hundred grid: 3 tenths shaded one way, 2 tenths the other, 6 squares overlap">
            <rect x="5" y="5" width="30" height="100" fill="#4ECDC4" opacity="0.45"/>
            <rect x="5" y="5" width="100" height="20" fill="#FFD93D" opacity="0.55"/>
            <rect x="5" y="5" width="30" height="20" fill="#FF6B35"/>
            <g stroke="#999" stroke-width="0.5">
              <line x1="15" y1="5" x2="15" y2="105"/><line x1="25" y1="5" x2="25" y2="105"/><line x1="35" y1="5" x2="35" y2="105"/>
              <line x1="45" y1="5" x2="45" y2="105"/><line x1="55" y1="5" x2="55" y2="105"/><line x1="65" y1="5" x2="65" y2="105"/>
              <line x1="75" y1="5" x2="75" y2="105"/><line x1="85" y1="5" x2="85" y2="105"/><line x1="95" y1="5" x2="95" y2="105"/>
              <line x1="5" y1="15" x2="105" y2="15"/><line x1="5" y1="25" x2="105" y2="25"/><line x1="5" y1="35" x2="105" y2="35"/>
              <line x1="5" y1="45" x2="105" y2="45"/><line x1="5" y1="55" x2="105" y2="55"/><line x1="5" y1="65" x2="105" y2="65"/>
              <line x1="5" y1="75" x2="105" y2="75"/><line x1="5" y1="85" x2="105" y2="85"/><line x1="5" y1="95" x2="105" y2="95"/>
            </g>
            <rect x="5" y="5" width="100" height="100" fill="none" stroke="#333" stroke-width="2"/>
          </svg>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;">0.3 × 0.2 = <span style="color:#FF6B35;">0.06</span></div>
          <div style="font-family:Nunito,sans-serif;font-size:0.95rem;">The overlap is 6 of 100 tiny squares</div>
        </div>`,
      'decimal-mult-places': `
        <div class="viz-box" style="font-family:monospace;font-size:1.2rem;line-height:1.5;">
          24 × 15 = 360<br>
          2.<span style="color:#FF6B35;">4</span> × 1.<span style="color:#FF6B35;">5</span> → 1 + 1 = 2 places<br>
          = 3.<span style="color:#FF6B35;">60</span> = 3.6
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Multiply like whole numbers, then count the decimal places!</div>
        </div>`,
      'decimal-div-share': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;line-height:1.5;">
          4.8 = 48 tenths<br>
          48 tenths ÷ 4 = 12 tenths each<br>
          4.8 ÷ 4 = <span style="color:#FF6B35;">1.2</span>
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Check: 1.2 × 4 = 4.8 ★</div>
        </div>`,
      'decimal-div-halves': `
        <div class="viz-box" style="font-size:1.3rem;line-height:1.5;">
          <div>[◐◑] [◐◑] [◐◑]</div>
          <div style="font-family:Bangers,Impact,sans-serif;">3 wholes = 6 halves → 3 ÷ 0.5 = <span style="color:#FF6B35;">6</span></div>
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Dividing by a number less than 1 makes it BIGGER!</div>
        </div>`,

      // X10 — ages 11–12 ratios, rates & percents (6.RP)
      'ratio-tape': `
        <div class="viz-box" style="font-size:1.6rem;line-height:1.5;">
          <div><span style="color:#FF6B35;">★★★</span> <span style="color:#3B82F6;">★★</span></div>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;">red : blue = 3 : 2 · red : all = 3 : 5</div>
        </div>`,
      'ratio-table': `
        <div class="viz-box">
          <table style="border-collapse:collapse;font-family:Bangers,Impact,sans-serif;font-size:1.15rem;margin:0 auto;" aria-label="Ratio table 2 to 3, 4 to 6, 6 to 9">
            <tr><th style="border:2px solid #1a1a1a;padding:4px 10px;">flour</th><td style="border:2px solid #1a1a1a;padding:4px 10px;">2</td><td style="border:2px solid #1a1a1a;padding:4px 10px;">4</td><td style="border:2px solid #1a1a1a;padding:4px 10px;">6</td></tr>
            <tr><th style="border:2px solid #1a1a1a;padding:4px 10px;">milk</th><td style="border:2px solid #1a1a1a;padding:4px 10px;">3</td><td style="border:2px solid #1a1a1a;padding:4px 10px;">6</td><td style="border:2px solid #1a1a1a;padding:4px 10px;">9</td></tr>
          </table>
          <div style="font-family:Nunito,sans-serif;">× 2, × 3 … same ratio!</div>
        </div>`,
      'unit-rate-bar': `
        <div class="viz-box">
          <svg viewBox="0 0 240 60" width="240" height="60" role="img" aria-label="120 miles split into 3 equal parts of 40">
            <rect x="5" y="10" width="76" height="30" fill="#4ECDC4" stroke="#1a1a1a" stroke-width="2"/>
            <rect x="81" y="10" width="76" height="30" fill="#4ECDC4" stroke="#1a1a1a" stroke-width="2"/>
            <rect x="157" y="10" width="76" height="30" fill="#4ECDC4" stroke="#1a1a1a" stroke-width="2"/>
            <text x="43" y="31" text-anchor="middle" font-size="12" font-family="Bangers,Impact,sans-serif">40 mi</text>
            <text x="119" y="31" text-anchor="middle" font-size="12" font-family="Bangers,Impact,sans-serif">40 mi</text>
            <text x="195" y="31" text-anchor="middle" font-size="12" font-family="Bangers,Impact,sans-serif">40 mi</text>
            <text x="120" y="55" text-anchor="middle" font-size="10" font-family="Nunito,sans-serif">hour 1 · hour 2 · hour 3</text>
          </svg>
          <div style="font-family:Bangers,Impact,sans-serif;">120 ÷ 3 = <span style="color:#FF6B35;">40 miles per hour</span></div>
        </div>`,
      'unit-price': `
        <div class="viz-box" style="font-size:1.3rem;line-height:1.5;">
          <div>⭐⭐⭐⭐⭐⭐ = $3.00</div>
          <div style="font-family:Bangers,Impact,sans-serif;">$3.00 ÷ 6 = <span style="color:#FF6B35;">$0.50 each</span></div>
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Lowest price for ONE = best deal</div>
        </div>`,
      'percent-grid': `
        <div class="viz-box">
          <svg viewBox="0 0 110 110" width="130" height="130" role="img" aria-label="Hundred grid with 35 squares shaded"><rect x="5" y="5" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="15" y="5" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="25" y="5" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="35" y="5" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="45" y="5" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="55" y="5" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="65" y="5" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="75" y="5" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="85" y="5" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="95" y="5" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="5" y="15" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="15" y="15" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="25" y="15" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="35" y="15" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="45" y="15" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="55" y="15" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="65" y="15" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="75" y="15" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="85" y="15" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="95" y="15" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="5" y="25" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="15" y="25" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="25" y="25" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="35" y="25" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="45" y="25" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="55" y="25" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="65" y="25" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="75" y="25" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="85" y="25" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="95" y="25" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="5" y="35" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="15" y="35" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="25" y="35" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="35" y="35" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="45" y="35" width="10" height="10" fill="#FF6B35" stroke="#999" stroke-width="0.5"/><rect x="55" y="35" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="65" y="35" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="75" y="35" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="85" y="35" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="95" y="35" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="5" y="45" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="15" y="45" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="25" y="45" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="35" y="45" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="45" y="45" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="55" y="45" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="65" y="45" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="75" y="45" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="85" y="45" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="95" y="45" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="5" y="55" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="15" y="55" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="25" y="55" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="35" y="55" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="45" y="55" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="55" y="55" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="65" y="55" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="75" y="55" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="85" y="55" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="95" y="55" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="5" y="65" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="15" y="65" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="25" y="65" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="35" y="65" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="45" y="65" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="55" y="65" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="65" y="65" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="75" y="65" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="85" y="65" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="95" y="65" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="5" y="75" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="15" y="75" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="25" y="75" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="35" y="75" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="45" y="75" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="55" y="75" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="65" y="75" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="75" y="75" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="85" y="75" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="95" y="75" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="5" y="85" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="15" y="85" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="25" y="85" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="35" y="85" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="45" y="85" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="55" y="85" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="65" y="85" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="75" y="85" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="85" y="85" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="95" y="85" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="5" y="95" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="15" y="95" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="25" y="95" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="35" y="95" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="45" y="95" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="55" y="95" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="65" y="95" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="75" y="95" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="85" y="95" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/><rect x="95" y="95" width="10" height="10" fill="#fff" stroke="#999" stroke-width="0.5"/></svg>
          <div style="font-family:Bangers,Impact,sans-serif;">35 out of 100 = <span style="color:#FF6B35;">35%</span> = 0.35</div>
        </div>`,
      'percent-fdp': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;line-height:1.6;">
          1/2 = 0.5 = <span style="color:#FF6B35;">50%</span><br>
          1/4 = 0.25 = <span style="color:#FF6B35;">25%</span><br>
          3/4 = 0.75 = <span style="color:#FF6B35;">75%</span><br>
          1/10 = 0.1 = <span style="color:#FF6B35;">10%</span>
        </div>`,
      'percent-tape': `
        <div class="viz-box">
          <svg viewBox="0 0 240 64" width="240" height="64" role="img" aria-label="Tape of 80 split into four parts of 20, each 25 percent">
            <rect x="5" y="8" width="57" height="30" fill="#FF6B35" stroke="#1a1a1a" stroke-width="2"/>
            <rect x="62" y="8" width="57" height="30" fill="#FFE66D" stroke="#1a1a1a" stroke-width="2"/>
            <rect x="119" y="8" width="57" height="30" fill="#FFE66D" stroke="#1a1a1a" stroke-width="2"/>
            <rect x="176" y="8" width="57" height="30" fill="#FFE66D" stroke="#1a1a1a" stroke-width="2"/>
            <text x="33" y="28" text-anchor="middle" font-size="12" font-family="Bangers,Impact,sans-serif">20</text>
            <text x="90" y="28" text-anchor="middle" font-size="12" font-family="Bangers,Impact,sans-serif">20</text>
            <text x="147" y="28" text-anchor="middle" font-size="12" font-family="Bangers,Impact,sans-serif">20</text>
            <text x="204" y="28" text-anchor="middle" font-size="12" font-family="Bangers,Impact,sans-serif">20</text>
            <text x="120" y="56" text-anchor="middle" font-size="10" font-family="Nunito,sans-serif">25% · 50% · 75% · 100% = 80</text>
          </svg>
          <div style="font-family:Bangers,Impact,sans-serif;">25% of 80 = <span style="color:#FF6B35;">20</span></div>
        </div>`,
      'percent-tenths': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;line-height:1.6;">
          10% of 70 = 70 ÷ 10 = 7<br>
          30% = 3 × 7 = <span style="color:#FF6B35;">21</span><br>
          50% = half of 70 = 35
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Find 10% first, then build!</div>
        </div>`,

      // X10 cycle 2 — ages 11–12 negatives (6.NS.5–7) & one-step equations (6.EE.5–7)
      'int-number-line': `
        <div class="viz-box">
          <svg viewBox="0 0 240 70" width="260" height="76" role="img" aria-label="Number line from minus 5 to 5 with 3 and minus 3 marked as opposites"><line x1="10" y1="32" x2="230" y2="32" stroke="#1a1a1a" stroke-width="2"/><line x1="20" y1="26" x2="20" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="20" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#3B82F6">−5</text><line x1="40" y1="26" x2="40" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="40" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#3B82F6">−4</text><line x1="60" y1="26" x2="60" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="60" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#3B82F6">−3</text><line x1="80" y1="26" x2="80" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="80" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#3B82F6">−2</text><line x1="100" y1="26" x2="100" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="100" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#3B82F6">−1</text><line x1="120" y1="26" x2="120" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="120" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#1a1a1a">0</text><line x1="140" y1="26" x2="140" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="140" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#FF6B35">1</text><line x1="160" y1="26" x2="160" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="160" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#FF6B35">2</text><line x1="180" y1="26" x2="180" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="180" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#FF6B35">3</text><line x1="200" y1="26" x2="200" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="200" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#FF6B35">4</text><line x1="220" y1="26" x2="220" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="220" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#FF6B35">5</text><circle cx="60" cy="32" r="6" fill="#3B82F6"/><circle cx="180" cy="32" r="6" fill="#FF6B35"/><path d="M60 18 Q120 0 180 18" fill="none" stroke="#A855F7" stroke-width="2" stroke-dasharray="4 3"/></svg>
          <div style="font-family:Bangers,Impact,sans-serif;"><span style="color:#3B82F6;">−3</span> and <span style="color:#FF6B35;">3</span> are opposites — 3 steps each side of 0</div>
        </div>`,
      'int-thermometer': `
        <div class="viz-box">
          <svg viewBox="0 0 120 150" width="110" height="140" role="img" aria-label="Thermometer showing 5 degrees above zero and minus 3 degrees below zero">
            <rect x="50" y="10" width="20" height="110" rx="10" fill="#fff" stroke="#1a1a1a" stroke-width="2"/>
            <circle cx="60" cy="128" r="14" fill="#FF6B35" stroke="#1a1a1a" stroke-width="2"/>
            <rect x="54" y="40" width="12" height="88" fill="#FF6B35"/>
            <line x1="40" y1="70" x2="80" y2="70" stroke="#1a1a1a" stroke-width="3"/>
            <text x="86" y="74" font-size="12" font-family="Bangers,Impact,sans-serif">0°</text>
            <text x="86" y="44" font-size="12" font-family="Bangers,Impact,sans-serif" fill="#FF6B35">5°</text>
            <text x="4" y="92" font-size="12" font-family="Bangers,Impact,sans-serif" fill="#3B82F6">−3°</text>
            <line x1="36" y1="88" x2="50" y2="88" stroke="#3B82F6" stroke-width="2"/>
          </svg>
          <div style="font-family:Nunito,sans-serif;">Below the 0 line = negative = colder</div>
        </div>`,
      'abs-distance': `
        <div class="viz-box">
          <svg viewBox="0 0 240 70" width="260" height="76" role="img" aria-label="Distance bars from 0: minus 5 is 5 steps away, 4 is 4 steps away"><line x1="10" y1="32" x2="230" y2="32" stroke="#1a1a1a" stroke-width="2"/><line x1="20" y1="26" x2="20" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="20" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#3B82F6">−5</text><line x1="40" y1="26" x2="40" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="40" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#3B82F6">−4</text><line x1="60" y1="26" x2="60" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="60" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#3B82F6">−3</text><line x1="80" y1="26" x2="80" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="80" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#3B82F6">−2</text><line x1="100" y1="26" x2="100" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="100" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#3B82F6">−1</text><line x1="120" y1="26" x2="120" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="120" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#1a1a1a">0</text><line x1="140" y1="26" x2="140" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="140" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#FF6B35">1</text><line x1="160" y1="26" x2="160" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="160" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#FF6B35">2</text><line x1="180" y1="26" x2="180" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="180" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#FF6B35">3</text><line x1="200" y1="26" x2="200" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="200" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#FF6B35">4</text><line x1="220" y1="26" x2="220" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="220" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#FF6B35">5</text><circle cx="20" cy="32" r="6" fill="#3B82F6"/><circle cx="200" cy="32" r="6" fill="#FF6B35"/><rect x="20" y="12" width="100" height="8" fill="#3B82F6" opacity="0.5"/><rect x="120" y="12" width="80" height="8" fill="#FF6B35" opacity="0.5"/></svg>
          <div style="font-family:Bangers,Impact,sans-serif;">|−5| = <span style="color:#3B82F6;">5</span> · |4| = <span style="color:#FF6B35;">4</span> — steps back to 0</div>
        </div>`,
      'int-compare': `
        <div class="viz-box">
          <svg viewBox="0 0 240 70" width="260" height="76" role="img" aria-label="Minus 5 is left of minus 2 on the number line"><line x1="10" y1="32" x2="230" y2="32" stroke="#1a1a1a" stroke-width="2"/><line x1="20" y1="26" x2="20" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="20" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#3B82F6">−5</text><line x1="40" y1="26" x2="40" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="40" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#3B82F6">−4</text><line x1="60" y1="26" x2="60" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="60" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#3B82F6">−3</text><line x1="80" y1="26" x2="80" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="80" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#3B82F6">−2</text><line x1="100" y1="26" x2="100" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="100" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#3B82F6">−1</text><line x1="120" y1="26" x2="120" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="120" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#1a1a1a">0</text><line x1="140" y1="26" x2="140" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="140" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#FF6B35">1</text><line x1="160" y1="26" x2="160" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="160" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#FF6B35">2</text><line x1="180" y1="26" x2="180" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="180" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#FF6B35">3</text><line x1="200" y1="26" x2="200" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="200" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#FF6B35">4</text><line x1="220" y1="26" x2="220" y2="38" stroke="#1a1a1a" stroke-width="2"/><text x="220" y="54" text-anchor="middle" font-size="11" font-family="Bangers,Impact,sans-serif" fill="#FF6B35">5</text><circle cx="20" cy="32" r="6" fill="#3B82F6"/><circle cx="80" cy="32" r="6" fill="#4ECDC4"/></svg>
          <div style="font-family:Bangers,Impact,sans-serif;">−5 &lt; −2 (farther left) · but |−5| &gt; |−2| (farther from 0)</div>
        </div>`,
      'eq-balance': `
        <div class="viz-box">
          <svg viewBox="0 0 240 110" width="240" height="110" role="img" aria-label="Balance scale with x plus 3 on the left and 8 on the right">
            <polygon points="120,60 108,100 132,100" fill="#1a1a1a"/>
            <line x1="30" y1="60" x2="210" y2="60" stroke="#1a1a1a" stroke-width="4"/>
            <rect x="22" y="22" width="76" height="36" rx="6" fill="#A855F7" stroke="#1a1a1a" stroke-width="2"/>
            <text x="60" y="46" text-anchor="middle" font-size="16" font-family="Bangers,Impact,sans-serif" fill="#fff">x + 3</text>
            <rect x="142" y="22" width="76" height="36" rx="6" fill="#4ECDC4" stroke="#1a1a1a" stroke-width="2"/>
            <text x="180" y="46" text-anchor="middle" font-size="16" font-family="Bangers,Impact,sans-serif">8</text>
          </svg>
          <div style="font-family:Bangers,Impact,sans-serif;">take 3 off both sides → <span style="color:#FF6B35;">x = 5</span></div>
        </div>`,
      'eq-undo': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;line-height:1.6;">
          x − 4 = 10<br>
          x − 4 <span style="color:#FF6B35;">+ 4</span> = 10 <span style="color:#FF6B35;">+ 4</span><br>
          x = <span style="color:#FF6B35;">14</span>
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">+ undoes −, and − undoes +</div>
        </div>`,
      'eq-groups': `
        <div class="viz-box">
          <svg viewBox="0 0 240 64" width="240" height="64" role="img" aria-label="3 equal boxes holding 12 stars, 4 in each"><rect x="8" y="14" width="56" height="40" rx="6" fill="#FFE66D" stroke="#1a1a1a" stroke-width="2"/><text x="36" y="40" text-anchor="middle" font-size="13" font-family="Bangers,Impact,sans-serif">x = ★★★★</text><rect x="86" y="14" width="56" height="40" rx="6" fill="#FFE66D" stroke="#1a1a1a" stroke-width="2"/><text x="114" y="40" text-anchor="middle" font-size="13" font-family="Bangers,Impact,sans-serif">x = ★★★★</text><rect x="164" y="14" width="56" height="40" rx="6" fill="#FFE66D" stroke="#1a1a1a" stroke-width="2"/><text x="192" y="40" text-anchor="middle" font-size="13" font-family="Bangers,Impact,sans-serif">x = ★★★★</text></svg>
          <div style="font-family:Bangers,Impact,sans-serif;">3x = 12 → 12 ÷ 3 = <span style="color:#FF6B35;">4</span></div>
        </div>`,
      'eq-inverse': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;line-height:1.6;">
          x ÷ 5 = 6<br>
          x ÷ 5 <span style="color:#FF6B35;">× 5</span> = 6 <span style="color:#FF6B35;">× 5</span><br>
          x = <span style="color:#FF6B35;">30</span>
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">× undoes ÷, and ÷ undoes ×</div>
        </div>`,

      // X21 — ages 7–8 area (3.MD) unit-square grids
      'area-grid-3x4': unitSquareGrid({
        rows: 3, cols: 4,
        caption: '3 × 4 = <strong>12</strong> square units',
        aria: 'A 3 by 4 grid of 12 unit squares'
      }),
      'area-grid-tile': unitSquareGrid({
        rows: 2, cols: 5,
        caption: 'Tile with unit squares — no gaps, no overlaps!',
        aria: 'A 2 by 5 tiled grid of 10 unit squares'
      }),
      'area-grid-rows-cols': unitSquareGrid({
        rows: 3, cols: 4, labels: true,
        caption: '<span style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;">3 rows × 4 columns = 12</span>',
        aria: 'Grid with 3 rows and 4 columns labeled, area 12'
      }),
      'area-grid-mult': unitSquareGrid({
        rows: 2, cols: 5, labels: true,
        caption: 'Rows × columns = area · same as multiplication!',
        aria: 'A 2 by 5 grid showing rows times columns equals area'
      }),
      'area-l-shape': unitSquareGrid({
        rows: 3, cols: 4, lCut: { rows: 1, cols: 2 }, splitAtCol: 2,
        caption: 'Split: 3×2 = 6 &nbsp;+&nbsp; 2×2 = 4 &nbsp;→&nbsp; area <strong>10</strong>',
        aria: 'L-shaped figure split into a 3 by 2 rectangle and a 2 by 2 square, total area 10'
      }),
      'area-vs-perim-grid': unitSquareGrid({
        rows: 3, cols: 5, perimeter: true,
        caption: '<span style="font-family:Bangers,Impact,sans-serif;">Area 15</span> inside · <span style="color:#FF6B35;font-family:Bangers,Impact,sans-serif;">Perimeter 16</span> around',
        aria: 'A 3 by 5 rectangle showing area 15 inside and perimeter 16 around'
      }),
      // X22 — ages 9–10 unlike-denominator fractions (5.NF.1–2)
      'frac-cd-bars': fractionBars({
        bars: [{ d: 2, n: 1, label: '1/2' }, { d: 6, n: 3, label: '= 3/6' }, { d: 3, n: 1, label: '1/3', color: '#FFE66D' }, { d: 6, n: 2, label: '= 2/6', color: '#FFE66D' }],
        caption: 'Cut both into <strong>sixths</strong> → same-size pieces!',
        aria: 'Fraction bars: one half equals three sixths, one third equals two sixths'
      }),
      'frac-cd-multiples': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;line-height:1.6;">
          4 → 4, 8, <span style="color:#FF6B35;">12</span>, 16…<br/>6 → 6, <span style="color:#FF6B35;">12</span>, 18…
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">First match = least common denominator: <strong>12</strong></div>
        </div>`,
      'frac-unlike-add': fractionBars({
        bars: [{ d: 6, n: 3, label: '1/2 = 3/6' }, { d: 6, n: 2, label: '1/3 = 2/6', color: '#FFE66D' }, { d: 6, n: 5, label: '= 5/6', color: '#7C5CFF' }],
        labelW: 86,
        caption: '3/6 + 2/6 = <strong>5/6</strong> · not 2/5!',
        aria: 'Fraction bars: three sixths plus two sixths equals five sixths'
      }),
      'frac-unlike-sub': fractionBars({
        bars: [{ d: 12, n: 9, take: 2, label: '9/12 − 2/12' }, { d: 12, n: 7, label: '= 7/12', color: '#7C5CFF' }],
        labelW: 92,
        caption: '3/4 = 9/12 · 1/6 = 2/12 · take away 2 → <strong>7/12</strong>',
        aria: 'Fraction bars: nine twelfths with two twelfths taken away leaves seven twelfths'
      }),
      'frac-unlike-story': fractionBars({
        bars: [{ d: 6, n: 3, label: 'Maya 3/6' }, { d: 6, n: 2, label: 'Leo 2/6', color: '#FFE66D' }, { d: 6, n: 5, label: 'Both 5/6', color: '#7C5CFF' }],
        labelW: 86,
        caption: '1/2 + 1/3 of one pizza = <strong>5/6</strong> of the pizza',
        aria: 'Story bars: Maya three sixths plus Leo two sixths equals five sixths of a pizza'
      }),
      'frac-benchmark': fractionNumberLine({
        points: [{ v: 0.4, label: '2/5' }, { v: 0.9, label: '9/10', color: '#7C5CFF' }],
        caption: '2/5 is a bit less than 1/2 → 2/5 + 1/2 is a bit less than 1 (9/10)',
        aria: 'Number line from 0 to 1 with two fifths just below one half and nine tenths just below one'
      }),
      // X25 — ages 7–8 fractions on a number line, equivalence, compare (3.NF.2–3)
      'nl-quarters': fractionLineParts({
        lines: [{ d: 4, points: [3] }], labelTicks: true,
        caption: '4 equal jumps make 1 · 3 jumps from 0 → <strong>3/4</strong>',
        aria: 'Number line from 0 to 1 cut into 4 equal parts with a point at three fourths'
      }),
      'nl-sixths': fractionLineParts({
        lines: [{ d: 6, points: [5] }],
        caption: 'Bottom 6 = jumps in 1 whole · top 5 = jumps taken → <strong>5/6</strong>',
        aria: 'Number line from 0 to 1 cut into 6 equal parts with a point at five sixths'
      }),
      'nl-equiv-half': fractionLineParts({
        lines: [{ d: 2, points: [1] }, { d: 4, points: [2], color: '#7C5CFF' }], labelTicks: true,
        caption: '1/2 and 2/4 land on the <strong>same spot</strong> → 1/2 = 2/4',
        aria: 'Two number lines, one in halves and one in fourths; one half and two fourths are at the same spot'
      }),
      'frac-equiv-bars': fractionBars({
        bars: [{ d: 3, n: 2, label: '2/3' }, { d: 6, n: 4, label: '= 4/6', color: '#FFE66D' }, { d: 4, n: 4, label: '4/4 = 1', color: '#7C5CFF' }],
        labelW: 70,
        caption: '2/3 = 4/6 · a full bar is <strong>1 whole</strong>',
        aria: 'Fraction bars: two thirds equals four sixths; four fourths fills the whole bar'
      }),
      'frac-compare-same-den': fractionBars({
        bars: [{ d: 8, n: 3, label: '3/8' }, { d: 8, n: 5, label: '5/8', color: '#FFE66D' }],
        caption: 'Same-size pieces: 3/8 <strong>&lt;</strong> 5/8',
        aria: 'Fraction bars: three eighths is less than five eighths'
      }),
      'frac-compare-same-num': fractionBars({
        bars: [{ d: 3, n: 2, label: '2/3' }, { d: 6, n: 2, label: '2/6', color: '#FFE66D' }],
        caption: 'Same number of pieces: thirds are bigger → 2/3 <strong>&gt;</strong> 2/6',
        aria: 'Fraction bars: two thirds is greater than two sixths'
      }),
      // X24 — ages 9–10 geometry: lines/rays/angles, protractor, parallel/perpendicular (4.G.1–2, 4.MD.5–7)
      'geo-line-ray-seg': geometryFigure({
        kind: 'lines',
        caption: 'Line ↔ forever both ways · Ray → 1 endpoint · Segment • — • 2 endpoints',
        aria: 'A line with arrows on both ends, a ray with one endpoint and one arrow, and a segment with two endpoints'
      }),
      'geo-angle-types': geometryFigure({
        kind: 'angles', angles: [50, 90, 130],
        caption: '<strong>acute</strong> &lt; 90° · <strong>right</strong> = 90° (square corner) · <strong>obtuse</strong> &gt; 90°',
        aria: 'Three angles: 50 degrees acute, 90 degrees right with a square corner mark, 130 degrees obtuse'
      }),
      'geo-protractor-60': geometryFigure({
        kind: 'protractor', deg: 60,
        caption: 'Center dot on the vertex, one ray on 0 → read the other ray: <strong>60°</strong>',
        aria: 'A protractor with one ray on 0 and the other on 60, making a 60 degree angle'
      }),
      'geo-angle-add': geometryFigure({
        kind: 'protractor', parts: [30, 45],
        caption: 'Angle parts add up: 30° + 45° = <strong>75°</strong>',
        aria: 'A protractor showing a 30 degree angle next to a 45 degree angle, together 75 degrees'
      }),
      'geo-parallel': geometryFigure({
        kind: 'parallel',
        caption: '<strong>Parallel</strong> lines never meet — the gap stays the same',
        aria: 'Two parallel lines with arrow marks and equal dashed gaps between them'
      }),
      'geo-perpendicular': geometryFigure({
        kind: 'perpendicular',
        caption: '<strong>Perpendicular</strong> lines cross at a square corner: 90°',
        aria: 'Two perpendicular lines crossing with a right angle mark'
      }),
      // X24 cycle 2 — classify triangles & quadrilaterals (4.G.2, 5.G.3–4), line symmetry (4.G.3)
      'geo-triangle-types': geometryFigure({
        kind: 'triangles',
        caption: '<strong>equilateral</strong> 3 equal sides · <strong>isosceles</strong> 2 equal · <strong>scalene</strong> none equal',
        aria: 'Three triangles: equilateral with all sides equal, isosceles with two equal sides, scalene with no equal sides'
      }),
      'geo-quad-family': geometryFigure({
        kind: 'quads',
        caption: 'A <strong>square</strong> is a rectangle AND a rhombus · every rectangle and rhombus is a parallelogram',
        aria: 'Four quadrilaterals: square, rectangle, rhombus and parallelogram'
      }),
      'geo-symmetry-shapes': geometryFigure({
        kind: 'symmetry',
        caption: 'Lines of symmetry: square <strong>4</strong> · rectangle <strong>2</strong> · equilateral triangle <strong>3</strong>',
        aria: 'A square with 4 dashed lines of symmetry, a rectangle with 2, and an equilateral triangle with 3'
      }),
      'geo-symmetry-letters': geometryFigure({
        kind: 'letters',
        caption: 'Fold to check: A down the middle, H both ways, B top to bottom, F <strong>no</strong> line',
        aria: 'Letters A, H, B and F with their dashed lines of symmetry; F has none'
      }),
      'skip-mult': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          5, 10, 15, 20 → 5×4=20
        </div>`,
      'tally': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.6rem;">
          |||| <span style="text-decoration:line-through;color:#FF6B35;">/</span> &nbsp;= 5
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Four sticks + diagonal = bundle of 5!</div>
        </div>`,
      'teen-16': `
        <div class="viz-box">
          <div class="place-blocks">
            <div class="place-block tens">1 ten<br>= 10</div>
            <div class="place-block ones">6 ones<br>= 6</div>
          </div>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">16 = 10 + 6</div>
        </div>`,
      'teen-add': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.25rem;">
          14+3 = 10+(4+3) = 17
        </div>`,
      'teen-blocks': `
        <div class="viz-box">
          <div class="place-blocks">
            <div class="place-block tens">10</div>
            <div class="place-block ones">· · ·</div>
          </div>
          <div style="font-family:Nunito,sans-serif;">Teens = ten + extras!</div>
        </div>`,
      'ten-friends': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;">
          1+9 · 2+8 · 3+7 · 4+6 · 5+5
        </div>`,
      'tens-line': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.15rem;letter-spacing:0.04em;">
          10 20 30 40 50 60 70 80 90 100
        </div>`,
      'tens-rocket': `
        <div class="viz-box" style="font-size:1.3rem;">
          🚀10 🚀20 🚀30 🚀40…
          <div style="font-family:Nunito,sans-serif;">Skip by 10s — fly!</div>
        </div>`,
      'times-10': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.4rem;">
          7 × 10 = 70
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">×10 tacks on a zero!</div>
        </div>`,
      'triangle-facts': `
        <div class="viz-box">
          <svg viewBox="0 0 160 110" width="160" height="110" aria-hidden="true">
            <polygon points="80,15 20,95 140,95" fill="#FFE66D" stroke="#1a1a1a" stroke-width="3"/>
            <text x="80" y="55" text-anchor="middle" font-size="16" font-family="Bangers,Impact,sans-serif">8</text>
            <text x="40" y="90" text-anchor="middle" font-size="14" font-family="Bangers,Impact,sans-serif">2</text>
            <text x="120" y="90" text-anchor="middle" font-size="14" font-family="Bangers,Impact,sans-serif">6</text>
          </svg>
          <div style="font-family:Nunito,sans-serif;">Fact-family triangle!</div>
        </div>`,
      'two-step-ex': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;">
          10+4=14 → 14−3=11 ★
        </div>`,
      'unit-frac': `
        <div class="viz-box">
          <div style="display:flex;gap:4px;justify-content:center;">
            <div style="width:36px;height:36px;background:#FF6B35;border:3px solid #1a1a1a;"></div>
            <div style="width:36px;height:36px;background:#fff;border:3px solid #1a1a1a;"></div>
            <div style="width:36px;height:36px;background:#fff;border:3px solid #1a1a1a;"></div>
            <div style="width:36px;height:36px;background:#fff;border:3px solid #1a1a1a;"></div>
          </div>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.3rem;margin-top:0.35rem;">1/4 — one piece of four</div>
        </div>`,
      'volume': `
        <div class="viz-box">
          <svg viewBox="0 0 140 110" width="140" height="110" aria-hidden="true">
            <path d="M40 30 L100 30 L120 50 L120 90 L60 90 L40 70 Z" fill="#4ECDC4" stroke="#1a1a1a" stroke-width="3"/>
            <path d="M40 30 L60 50 L120 50 L100 30 Z" fill="#7EDDD6" stroke="#1a1a1a" stroke-width="2"/>
            <path d="M40 30 L40 70 L60 90 L60 50 Z" fill="#3AA89C" stroke="#1a1a1a" stroke-width="2"/>
          </svg>
          <div style="font-family:Bangers,Impact,sans-serif;font-size:1.25rem;">V = 3×2×4 = 24</div>
        </div>`,
      'volume-layers': `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.2rem;">
          Layer = l×w cubes<br>× height layers = V
        </div>`,
      'weight-compare': `
        <div class="viz-box" style="font-size:1.5rem;">
          🍉 &gt; 🍎
          <div style="font-family:Nunito,sans-serif;font-size:1rem;">Watermelon heavier than apple!</div>
        </div>`,
    };
    return map[key] || `<div class="viz-box">${escapeHtml(String(key))}</div>`;
  }

  /* ——— Profile / landing ——— */

  function renderLanding() {
    const users = Storage.listUsers(store);
    const createPanel = $('#landing-create');
    const pickerPanel = $('#landing-picker');
    const continuePanel = $('#landing-continue');

    Einstein.mount($('#landing-einstein'), 'idle');
    refreshStudentCast();
    if (typeof DataLabCatalog !== 'undefined' && DataLabCatalog.renderHomeSlot) {
      DataLabCatalog.renderHomeSlot($('#home-datalab-slot'));
    }

    if (users.length === 0) {
      createPanel?.classList.remove('hidden');
      pickerPanel?.classList.add('hidden');
      continuePanel?.classList.add('hidden');
      const pathLanding = $('#landing-todays-path');
      if (pathLanding) { pathLanding.classList.add('hidden'); pathLanding.innerHTML = ''; }
      Einstein.speak($('#landing-speech'),
        "Greetings! I'm Einstein — and numbers are my superpower. Who's joining the cosmic adventure?"
      );
      renderCreateForm('create');
    } else {
      createPanel?.classList.add('hidden');
      pickerPanel?.classList.remove('hidden');
      continuePanel?.classList.remove('hidden');
      const u = activeUser();
      const dueLanding = u ? Storage.getDueReviews(progress) : [];
      Einstein.speak($('#landing-speech'),
        u
          ? (dueLanding.length
            ? `Welcome back, ${u.displayName}! Time to keep skills sharp — ${dueLanding.length} review${dueLanding.length===1?'':'s'} due!`
            : `Welcome back, ${u.displayName}! Ready to continue our cosmic number adventure?`)
          : "Pick an explorer — or create a new one!"
      );
      renderUserPicker();
      updateContinueVisibility();
      renderTodaysPath('landing-todays-path');
    }
    updateHeaderUser();
    syncSpeechFromStore();
  }

  function updateContinueVisibility() {
    const btn = $('#btn-continue');
    if (!btn) return;
    const u = activeUser();
    syncProgressFromStore();
    if (u && (progress.started || progress.diagnosticDone || progress.currentLessonId)) {
      btn.classList.remove('hidden');
    } else {
      btn.classList.add('hidden');
    }
  }

  function renderCreateForm(mode) {
    const host = mode === 'create' ? $('#create-form') : $('#new-explorer-form');
    if (!host) return;
    const defaultTrack = curriculum.meta.defaultTrackId || 'ages-7-8';
    host.innerHTML = `
      <label class="field-label" for="input-name-${mode}">Explorer name</label>
      <input type="text" id="input-name-${mode}" class="text-input" maxlength="24" placeholder="e.g. Sam" autocomplete="nickname" />
      <p class="field-label" style="margin-top:0.75rem;">Age track</p>
      <div class="track-grid" id="track-grid-${mode}">${trackButtonsHtml(defaultTrack, mode)}</div>
      <p class="field-label" style="margin-top:0.75rem;">Upload comic photo <span class="muted">(optional)</span></p>
      <input type="file" id="input-photo-${mode}" accept="image/*" />
      <p class="muted" style="margin-top:0.35rem;margin-bottom:0;">We comicify it on this device — no cloud upload.</p>
      <div style="margin-top:1rem;display:flex;gap:0.5rem;flex-wrap:wrap;">
        <button type="button" class="btn btn-primary" id="btn-save-profile-${mode}">${mode === 'create' ? 'Start Adventure!' : 'Create Explorer'}</button>
        ${mode === 'new' ? `<button type="button" class="btn btn-ghost" id="btn-cancel-new">Cancel</button>` : ''}
      </div>
      <p class="privacy-note">Progress stays on this device only — no accounts or passwords.</p>`;

    let selected = defaultTrack;
    $$('#track-grid-' + mode + ' .track-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        selected = btn.getAttribute('data-' + mode + '-track');
        $$('#track-grid-' + mode + ' .track-btn').forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
      });
    });

    $('#btn-save-profile-' + mode)?.addEventListener('click', async () => {
      const name = ($('#input-name-' + mode)?.value || '').trim();
      if (!name) {
        $('#input-name-' + mode)?.focus();
        return;
      }
      const created = Storage.createUser(store, { displayName: name, trackId: selected });
      store = Storage.loadStore();
      syncProgressFromStore();
      const photoFile = $('#input-photo-' + mode)?.files?.[0];
      if (photoFile && created?.id) await applyExplorerPhoto(photoFile, created.id);
      if (mode === 'new') {
        $('#new-explorer-form')?.classList.add('hidden');
        renderLanding();
      }
      updateHeaderUser();
      refreshStudentCast();
      // New users go to the (math) warm-up diagnostic for their track
      if (!isMathSubject() || !subjectReady()) await switchSubject('math');
      startDiagnostic();
    });

    $('#btn-cancel-new')?.addEventListener('click', () => {
      $('#new-explorer-form')?.classList.add('hidden');
      renderUserPicker();
    });
  }

  function renderUserPicker() {
    const list = $('#user-picker-list');
    if (!list) return;
    const users = Storage.listUsers(store);
    const activeId = store.activeUserId;
    list.innerHTML = users.map(u => {
      const t = ageTracks()[u.trackId];
      const active = u.id === activeId ? ' active' : '';
      const photoId = 'input-photo-card-' + u.id;
      return `<div class="user-card-row${active}" data-user-id="${escapeAttr(u.id)}">
        <button type="button" class="user-card${active}" data-user-id="${escapeAttr(u.id)}">
          ${avatarSpanHtml(u)}
          <span class="user-card-text">
            <strong>${escapeHtml(u.displayName)}</strong>
            <span class="muted">${escapeHtml(t ? t.label : u.trackId)}</span>
          </span>
        </button>
        <div class="user-card-actions">
          <button type="button" class="btn btn-ghost btn-sm btn-rename-card" data-rename-id="${escapeAttr(u.id)}" title="Rename">✎ Rename</button>
          <label class="btn btn-cyan btn-sm btn-photo-card" for="${escapeAttr(photoId)}" data-photo-id="${escapeAttr(u.id)}" title="Upload comic photo">Upload photo</label>
          <input type="file" id="${escapeAttr(photoId)}" class="hidden input-photo-card" accept="image/*" data-photo-user="${escapeAttr(u.id)}" />
          ${Storage.avatarSrc(u) ? `<button type="button" class="btn btn-ghost btn-sm btn-clear-photo-card" data-clear-photo-id="${escapeAttr(u.id)}" title="Clear photo">Clear photo</button>` : ''}
          <button type="button" class="btn btn-ghost btn-sm btn-delete-card" data-delete-id="${escapeAttr(u.id)}" title="Delete">Delete</button>
        </div>
      </div>`;
    }).join('');

    $$('.user-card', list).forEach(btn => {
      btn.addEventListener('click', () => {
        Storage.setActiveUser(store, btn.dataset.userId);
        store = Storage.loadStore();
        syncProgressFromStore();
        renderLanding();
      });
    });
    $$('.btn-rename-card', list).forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        renameExplorerById(btn.dataset.renameId);
      });
    });
    $$('.btn-photo-card', list).forEach(label => {
      label.addEventListener('click', (e) => e.stopPropagation());
    });
    $$('.input-photo-card', list).forEach(input => {
      input.addEventListener('click', (e) => e.stopPropagation());
      input.addEventListener('change', (e) => {
        e.stopPropagation();
        const f = e.target.files && e.target.files[0];
        const uid = e.target.dataset.photoUser;
        if (f && uid) applyExplorerPhoto(f, uid);
        e.target.value = '';
      });
    });
    $$('.btn-clear-photo-card', list).forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        clearExplorerPhoto(btn.dataset.clearPhotoId);
      });
    });
    $$('.btn-delete-card', list).forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteExplorerById(btn.dataset.deleteId);
      });
    });

    const showNew = $('#btn-show-new');
    if (showNew) {
      showNew.onclick = () => {
        const form = $('#new-explorer-form');
        form?.classList.remove('hidden');
        renderCreateForm('new');
      };
    }
  }

  /* ——— Diagnostic (track-scoped) ——— */

  let diagIndex = 0;
  let diagAnswers = {};

  function startDiagnostic() {
    const u = activeUser();
    if (!u) {
      showScreen('screen-landing');
      renderLanding();
      return;
    }
    syncProgressFromStore();
    if (!subjectReady() || !isMathSubject()) {
      renderHub();
      return;
    }
    diagIndex = 0;
    diagAnswers = {};
    progress.started = true;
    persistProgress();
    showScreen('screen-diagnostic');
    renderDiagnosticQ();
  }

  function renderDiagnosticQ() {
    const track = activeTrack();
    const d = track.diagnostic;
    const q = d.questions[diagIndex];
    Einstein.mount($('#diag-einstein'), diagIndex === 0 ? 'explain' : 'think');
    Einstein.speak($('#diag-speech'),
      diagIndex === 0 ? d.einsteinIntro : "Nice focus! Next question — take your time."
    );
    $('#diag-progress').textContent = `Warm-Up ${diagIndex + 1} / ${d.questions.length}`;
    const card = $('#diag-card');
    const readBtnHtml = Einstein.speechSupported()
      ? `<button type="button" class="btn btn-ghost btn-sm btn-read-q" id="btn-diag-read-q" aria-label="Read question aloud">🔊 Read question</button>`
      : '';
    card.innerHTML = `
      <div class="q-prompt-row">
        <div class="q-prompt">${escapeHtml(q.prompt)}</div>
        ${readBtnHtml}
      </div>
      <div class="choices">
        ${q.choices.map((c) => `
          <button type="button" class="choice" data-val="${escapeAttr(c)}">${escapeHtml(c)}</button>
        `).join('')}
      </div>`;
    $('#btn-diag-read-q', card)?.addEventListener('click', () => {
      Einstein.speakAloud(questionReadAloudText(q.prompt, q.choices), { force: true });
    });
    $$('.choice', card).forEach(btn => {
      btn.addEventListener('click', () => {
        diagAnswers[q.id] = btn.dataset.val;
        $$('.choice', card).forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
        setTimeout(() => {
          if (diagIndex < d.questions.length - 1) {
            diagIndex++;
            renderDiagnosticQ();
          } else {
            finishDiagnostic();
          }
        }, 280);
      });
    });
  }

  function finishDiagnostic() {
    const track = activeTrack();
    const d = track.diagnostic;
    const scores = {};
    const unitHits = {};
    d.questions.forEach(q => {
      const ok = String(diagAnswers[q.id]) === String(q.answer);
      scores[q.skill] = ok;
      if (!ok && q.unitHint) {
        unitHits[q.unitHint] = (unitHits[q.unitHint] || 0) + 1;
      }
    });
    progress.diagnosticDone = true;
    progress.diagnosticScores = scores;
    const recommended = Object.entries(unitHits)
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => id);
    if (!recommended.length && track.units.length) {
      recommended.push(track.units[0].id);
      if (track.units[1]) recommended.push(track.units[1].id);
    }
    progress.recommendedUnits = recommended;
    persistProgress();
    showScreen('screen-diag-result');
    const correct = Object.values(scores).filter(Boolean).length;
    Einstein.mount($('#diag-result-einstein'), 'cheer');
    const totalQ = d.questions.length;
    Einstein.speak($('#diag-result-speech'),
      correct >= Math.ceil(totalQ * 0.7)
        ? `Amazing! You got ${correct} of ${totalQ}. You're ready for bigger adventures!`
        : `You got ${correct} of ${totalQ} — that's a great start! We'll strengthen the spots that need a boost. No shame — every hero trains!`
    );
    const recNames = recommended.map(id => {
      const u = track.units.find(x => x.id === id);
      return u ? u.title : id;
    });
    $('#diag-result-body').innerHTML = `
      <p style="font-weight:700;margin-bottom:0.75rem;">Suggested path (${escapeHtml(track.label)}):</p>
      <ul class="steps-list">${recNames.map(n => `<li>${escapeHtml(n)}</li>`).join('')}</ul>
      <p style="margin-top:1rem;">You can also pick any unlocked lesson from the Mission Map!</p>`;
  }

  /* ——— Hub / Mission Map ——— */

  function renderHub() {
    const u = activeUser();
    if (!u) {
      showScreen('screen-landing');
      renderLanding();
      return;
    }
    syncProgressFromStore();
    const track = activeTrack();
    const hubTitle = $('#hub-subject-title');
    if (hubTitle) hubTitle.textContent = activeSubjectId() === 'physics' ? '⚛️ Physics Lab' : '🔢 Math Lab';
    showScreen('screen-hub');
    if (!track) {
      const sub = Subjects.get(activeSubjectId());
      Einstein.mount($('#hub-einstein'), 'think');
      Einstein.speak($('#hub-speech'), `${sub.label} missions are still in my workshop! Switch back to Math any time — your stars are waiting.`);
      const tl = $('#hub-track-label');
      const age = ageTracks()[activeTrackId()];
      if (tl) tl.textContent = `${sub.label} · ${age ? age.label : ''}`;
      renderTodaysPath('hub-todays-path');
      const rh = $('#review-due-panel');
      if (rh) { rh.classList.add('hidden'); rh.innerHTML = ''; }
      const g = $('#unit-grid');
      g.innerHTML = `<div class="unit-card subject-soon-card" style="border-top: 8px solid #A78BFA"><div class="unit-icon">⚛️</div><h3>${escapeHtml(sub.label)} units</h3><p>Coming soon: new experiments for this age group are being built in Einstein's lab.</p></div>`
        + (activeSubjectId() === 'physics' ? spaceUnitCardHtml() : '');
      wireSpaceUnitCard(g);
      return;
    }
    const due = Storage.getDueReviews(progress);
    Einstein.mount($('#hub-einstein'), due.length ? 'think' : 'idle');
    Einstein.speak($('#hub-speech'),
      due.length
        ? `Time to keep this sharp! You have ${due.length} review mission${due.length === 1 ? '' : 's'} due. Let's stay cosmic!`
        : `Here's the Mission Map for ${track.label}! Pick a unit — I'll coach you through every panel.`
    );
    const trackLabel = $('#hub-track-label');
    if (trackLabel) trackLabel.textContent = `${track.label} · ${track.gradeBand}`;

    renderTodaysPath('hub-todays-path');

    const reviewHost = $('#review-due-panel');
    if (reviewHost) {
      if (due.length) {
        reviewHost.classList.remove('hidden');
        reviewHost.innerHTML = `
          <h3 class="panel-title" style="font-size:1.3rem;">Review due ★</h3>
          <p class="muted" style="margin-bottom:0.5rem;">Spaced review keeps mastery sticky — device-local only.</p>
          <ul class="lesson-list">
            ${due.map(d => {
              const L = track.lessons[d.lessonId];
              const title = L ? L.title : d.lessonId;
              return `<li>
                <span>${escapeHtml(title)}</span>
                <button type="button" class="badge review btn-review" data-lesson="${d.lessonId}">REVIEW</button>
              </li>`;
            }).join('')}
          </ul>`;
        $$('.btn-review', reviewHost).forEach(btn => {
          btn.addEventListener('click', () => startLesson(btn.dataset.lesson, { mode: 'review' }));
        });
      } else {
        reviewHost.classList.add('hidden');
        reviewHost.innerHTML = '';
      }
    }

    const grid = $('#unit-grid');
    grid.innerHTML = track.units.map(unit => {
      const lessons = (unit.lessons || [])
        .map(id => track.lessons[id])
        .filter(Boolean);
      const accent = unit.color || '#FF6B35';
      const rec = (progress.recommendedUnits || []).includes(unit.id);
      const summary = Storage.unitMasterySummary(progress, unit, track);
      return `
        <div class="unit-card${rec ? ' recommended' : ''}" style="border-top: 8px solid ${accent}" data-unit="${unit.id}">
          <div class="unit-icon">${unit.icon}</div>
          <h3>${escapeHtml(unit.title)}${rec ? ' <span class="rec-pill">Suggested</span>' : ''}</h3>
          <p>${escapeHtml(unit.description)}</p>
          <p class="unit-mastery-line">Mastered ${summary.mastered}/${summary.total}${summary.due ? ` · ${summary.due} review due` : ''}</p>
          ${lessons.length ? `
            <ul class="lesson-list">
              ${lessons.map(L => {
                const st = Storage.lessonStatus(progress, L.id, track);
                const weakPrereqs = Storage.prereqNeedsStrengthen(progress, L, track);
                let label = st === 'done' ? 'DONE' : st === 'needs_review' ? 'RETRY' : st === 'in_progress' ? 'RESUME' : st === 'locked' ? 'LOCKED' : 'GO';
                let cls = st === 'done' ? 'done' : st === 'needs_review' ? 'needs-review' : st === 'locked' ? 'locked' : '';
                const strengthen = weakPrereqs.length
                  ? `<span class="strengthen-tag" title="Try prerequisite first">Strengthen first</span>`
                  : '';
                const labTag = L.type === 'sim' ? '<span class="sim-tag" title="Interactive lab">🔬 Lab</span>' : '';
                return `<li>
                  <span>${escapeHtml(L.title)}${labTag}${strengthen}</span>
                  <button type="button" class="badge ${cls} btn-lesson" data-lesson="${L.id}" data-status="${st}" ${st === 'locked' ? 'disabled' : ''}>${label}</button>
                </li>`;
              }).join('')}
            </ul>` : `<p style="opacity:0.6;font-weight:700;">More lessons coming soon!</p>`}
        </div>`;
    }).join('') + (activeSubjectId() === 'physics' ? spaceUnitCardHtml() : arcadeCardHtml());
    wireSpaceUnitCard(grid);
    wireArcadeCard(grid);

    $$('.btn-lesson', grid).forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (btn.dataset.status === 'locked') return;
        const mode = btn.dataset.status === 'needs_review' ? 'remediate' : 'lesson';
        startLesson(btn.dataset.lesson, { mode });
      });
    });
  }

  /* ——— Space Lab (v2.5.0): former Cosmos app, linked from nav, Home and the Physics Mission Map ——— */
  function renderSpace() {
    showScreen('screen-space');
    if (location.hash !== '#space') history.replaceState(null, '', '#space');
    Einstein.mount($('#space-einstein'), 'explain');
    Einstein.speak($('#space-speech'), 'Welcome to my Space Lab! Pick a lab — orbit the planets, launch a rocket, or watch a star grow old. Some labs are still being built in my workshop.');
    const g = $('#space-grid');
    if (g && typeof SpaceLab !== 'undefined') g.innerHTML = SpaceLab.cardsHtml();
  }

  function renderDataLab() {
    showScreen('screen-data');
    if (location.hash !== '#data') history.replaceState(null, '', '#data');
    Einstein.mount($('#data-einstein'), 'explain');
    Einstein.speak($('#data-speech'), 'Welcome to Data Lab! Test the live SQL filter preview below, jump straight into any lesson across Track 1 or Track 2, or open the 5-Layer Agentic Data Stack.');
    const sc = $('#data-showcase');
    if (sc && typeof DataLabCatalog !== 'undefined' && DataLabCatalog.mountShowcase) DataLabCatalog.mountShowcase(sc);
    const g = $('#data-grid');
    if (g && typeof DataLabCatalog !== 'undefined') g.innerHTML = DataLabCatalog.cardsHtml();
  }

  /* ——— X11: Fact Arcade — 60-second fact sprints, streaks and personal bests (logic in js/arcade.js) ——— */
  function stopArcadeTimer() { if (arcadeTimer) { clearInterval(arcadeTimer); arcadeTimer = null; } }

  function arcadeTrackId() {
    const u = activeUser();
    return (u && Storage.subjectTrackId(u, 'math')) || 'ages-7-8';
  }

  function arcadeCardHtml() {
    if (typeof Arcade === 'undefined') return '';
    return `<div class="unit-card arcade-unit" style="border-top: 8px solid #FFC93C" data-unit="fact-arcade">
      <div class="unit-icon">⚡</div>
      <h3>Fact Arcade</h3>
      <p>60-second fact sprints. Build a streak and beat your best!</p>
      <button type="button" class="btn btn-cyan btn-sm btn-arcade-open">Play a sprint</button>
    </div>`;
  }

  function renderArcade() {
    const u = activeUser();
    if (!u) { showScreen('screen-landing'); renderLanding(); return; }
    stopArcadeTimer();
    arcadeSprint = null;
    showScreen('screen-arcade');
    const trackId = arcadeTrackId();
    const age = ageTracks()[trackId];
    const tl = $('#arcade-track-label');
    if (tl) tl.textContent = age ? `Math · ${age.label}` : 'Math';
    Einstein.mount($('#arcade-einstein'), 'explain');
    Einstein.speak($('#arcade-speech'), 'Welcome to my Fact Arcade! Pick a game — you get 60 seconds. Every right answer in a row grows your streak. Ready, set, think fast!');
    const body = $('#arcade-body');
    body.innerHTML = `<div class="arcade-ops" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:.75rem;">
      ${Arcade.opsFor(trackId).map(o => {
        const b = Arcade.getBest(u, trackId, o.id);
        return `<button type="button" class="unit-card arcade-op" data-op="${o.id}" style="text-align:left;font:inherit;">
          <div class="unit-icon">${o.icon}</div>
          <h3>${escapeHtml(o.label)}</h3>
          <p class="arcade-best-line">${b.plays ? `Best ${b.best} · streak ${b.bestStreak}` : 'No sprints yet'}</p>
        </button>`;
      }).join('')}
    </div>
    <p class="muted" style="margin-top:.75rem;">Bests are saved on this device with your progress (💾 backup keeps them). Arcade play doesn't change stars or mastery.</p>`;
    $$('.arcade-op', body).forEach(btn => btn.addEventListener('click', () => startArcadeSprint(btn.dataset.op)));
  }

  function startArcadeSprint(op) {
    const trackId = arcadeTrackId();
    stopArcadeTimer();
    arcadeSprint = Arcade.newSprint(trackId, op, (Date.now() ^ Math.floor(Math.random() * 1e9)) >>> 0);
    const endsAt = Date.now() + Arcade.SPRINT_SECONDS * 1000;
    const opMeta = Arcade.OPS[op] || { label: op, icon: '' };
    const inputMode = arcadeInputMode(trackId, op);
    const textInputAttrs = inputMode === 'text'
      ? ' autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"'
      : ' autocomplete="off"';
    const body = $('#arcade-body');
    body.innerHTML = `<div class="arcade-game" style="text-align:center;">
      <div class="arcade-hud" style="display:flex;justify-content:space-between;gap:.5rem;font-weight:800;font-size:1.1rem;flex-wrap:wrap;">
        <span>${opMeta.icon} ${escapeHtml(opMeta.label)}</span>
        <span>⏱ <span id="arcade-time">${Arcade.SPRINT_SECONDS}</span>s</span>
        <span>✅ <span id="arcade-score">0</span></span>
        <span>🔥 <span id="arcade-streak">0</span></span>
      </div>
      <div id="arcade-fact" class="arcade-fact" style="font-size:2.6rem;font-weight:900;margin:1rem 0;" aria-live="polite"></div>
      <form id="arcade-form" autocomplete="off" style="display:flex;gap:.5rem;justify-content:center;">
        <input id="arcade-input" class="answer-input" inputmode="${inputMode}"${textInputAttrs} aria-label="Your answer" style="font-size:1.6rem;width:8rem;text-align:center;" />
        <button type="submit" class="btn btn-cyan">Go</button>
      </form>
      <div id="arcade-flash" style="min-height:1.6rem;margin-top:.5rem;font-weight:700;"></div>
      <button type="button" class="btn btn-ghost btn-sm" id="btn-arcade-quit" style="margin-top:.5rem;">Stop sprint</button>
    </div>`;
    const showFact = () => { $('#arcade-fact').textContent = `${Arcade.current(arcadeSprint).text} = ?`; };
    showFact();
    const input = $('#arcade-input');
    input.focus();
    $('#arcade-form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (!arcadeSprint || arcadeSprint.done) return;
      if (String(input.value).trim() === '') return;
      const r = Arcade.answer(arcadeSprint, input.value);
      const flash = $('#arcade-flash');
      flash.textContent = r.ok ? 'Yes!' : `${r.fact.text} = ${String(r.fact.answer).replace('-', '−')}`;
      flash.style.color = r.ok ? '#16a34a' : '#dc2626';
      $('#arcade-score').textContent = arcadeSprint.correct;
      $('#arcade-streak').textContent = arcadeSprint.streak;
      input.value = '';
      showFact();
      input.focus();
    });
    $('#btn-arcade-quit').addEventListener('click', () => finishArcadeSprint(true));
    arcadeTimer = setInterval(() => {
      const left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
      const el = $('#arcade-time');
      if (el) el.textContent = left;
      if (left <= 0) finishArcadeSprint(false);
    }, 250);
  }

  function finishArcadeSprint(quit) {
    stopArcadeTimer();
    const sp = arcadeSprint;
    if (!sp || sp.done) return;
    sp.done = true;
    const u = activeUser();
    let res = { newBest: false, newStreak: false, record: Arcade.getBest(u, sp.trackId, sp.op) };
    if (u && !quit && (sp.correct + sp.wrong) > 0) {
      res = Arcade.recordResult(u, sp, new Date().toISOString());
      Storage.saveStore(store);
    }
    const opMeta = Arcade.OPS[sp.op] || { label: sp.op };
    Einstein.mount($('#arcade-einstein'), res.newBest || res.newStreak ? 'cheer' : 'think');
    Einstein.speak($('#arcade-speech'), quit
      ? 'Sprint stopped — no worries. Pick a game whenever you are ready!'
      : res.newBest
        ? `New personal best: ${sp.correct}! Your brain is moving at light speed!`
        : `${sp.correct} right in 60 seconds! Your best is ${res.record.best} — every sprint makes the facts faster.`);
    $('#arcade-body').innerHTML = `<div class="arcade-result" style="text-align:center;">
      <h3 class="panel-title" style="font-size:1.5rem;">${escapeHtml(opMeta.label)} sprint ${quit ? 'stopped' : 'done'}</h3>
      <p style="font-size:1.2rem;font-weight:800;">✅ ${sp.correct} right · ❌ ${sp.wrong} missed · 🔥 longest streak ${sp.bestStreak}</p>
      <p class="arcade-bests">${res.newBest ? '🏆 New best score! ' : ''}${res.newStreak ? '🔥 New best streak! ' : ''}Best ${res.record.best} · best streak ${res.record.bestStreak} · ${res.record.plays} sprint${res.record.plays === 1 ? '' : 's'}</p>
      <div style="display:flex;gap:.5rem;justify-content:center;flex-wrap:wrap;margin-top:.75rem;">
        <button type="button" class="btn btn-cyan" id="btn-arcade-again">Play again</button>
        <button type="button" class="btn btn-ghost" id="btn-arcade-menu">Pick another game</button>
      </div>
    </div>`;
    $('#btn-arcade-again').addEventListener('click', () => startArcadeSprint(sp.op));
    $('#btn-arcade-menu').addEventListener('click', () => renderArcade());
  }

  function wireArcadeCard(grid) {
    $$('.btn-arcade-open', grid).forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); renderArcade(); }));
  }

  function spaceUnitCardHtml() {
    if (typeof SpaceLab === 'undefined') return '';
    return `<div class="unit-card space-unit" style="border-top: 8px solid #7C5CFF" data-unit="space-lab">
      <div class="unit-icon">🔭</div>
      <h3>Space Lab</h3>
      <p>3D labs: planets &amp; orbits, rocket launches, the ISS, and the life of a star.</p>
      ${SpaceLab.cardsHtml({ compact: true })}
      <button type="button" class="btn btn-cyan btn-sm btn-space-open">All space labs</button>
    </div>`;
  }

  function wireSpaceUnitCard(grid) {
    $$('.btn-space-open', grid).forEach(b => b.addEventListener('click', () => renderSpace()));
  }

  /* ——— Progress / profile manage ——— */


  function formatParentWhen(iso) {
    if (!iso) return '—';
    try {
      const d = new Date(iso);
      return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    } catch {
      return String(iso);
    }
  }

  function renderParentSummary() {
    const u = activeUser();
    const host = $('#parent-summary-body');
    if (!host) return;
    if (!u || !curriculum) {
      host.innerHTML = '<p class="privacy-note">Select an explorer to see the family summary.</p>';
      return;
    }
    const summary = Storage.getParentSummary(store, u.id, curriculum);
    if (!summary) {
      host.innerHTML = '<p class="privacy-note">No summary available.</p>';
      return;
    }
    const weak = summary.weakSpots.length
      ? `<ul class="lesson-list">${summary.weakSpots.map(w =>
          `<li><span>${escapeHtml(w.title)}</span><span class="badge needs-review">needs review</span></li>`
        ).join('')}</ul>`
      : '<p class="muted">No weak spots flagged right now — nice!</p>';
    const units = summary.units.map(un =>
      `<li><span>${un.icon || ''} ${escapeHtml(un.title)}</span>
        <span class="badge ${un.mastered === un.total && un.total ? 'done' : ''}">${un.mastered}/${un.total} mastered${un.due ? ` · ${un.due} due` : ''}</span></li>`
    ).join('');
    const recent = summary.recentActivity.length
      ? `<ul class="lesson-list">${summary.recentActivity.map(r =>
          `<li><span>${escapeHtml(r.title)}</span><span class="badge">${escapeHtml((r.masteryLevel || r.status || '').replace('_',' '))} · ${escapeHtml(formatParentWhen(r.lastAt))}</span></li>`
        ).join('')}</ul>`
      : '<p class="muted">No lesson activity yet.</p>';
    const due = summary.reviewsDueCount
      ? `<p style="font-weight:700;">⏱ ${summary.reviewsDueCount} review${summary.reviewsDueCount === 1 ? '' : 's'} due</p>
         <ul class="lesson-list">${summary.reviewsDue.slice(0,6).map(r =>
           `<li><span>${escapeHtml(r.title)}</span><span class="badge">${escapeHtml(formatParentWhen(r.nextReviewAt))}</span></li>`
         ).join('')}</ul>`
      : '<p class="muted">No reviews due.</p>';

    host.innerHTML = `
      <div class="parent-card">
        <div class="parent-identity">
          ${avatarSpanHtml({ displayName: summary.displayName, avatarColor: summary.avatarColor || '#4ECDC4', avatarImage: summary.avatarImage })}
          <div>
            <strong>${escapeHtml(summary.displayName)}</strong>
            <div class="muted" data-summary-subject="${escapeHtml(summary.subjectId)}">${escapeHtml(summary.subjectLabel)} · ${escapeHtml(summary.trackLabel)}${summary.ageRange ? ' · ' + escapeHtml(summary.ageRange) : ''}</div>
          </div>
        </div>
        ${summary.subjectReady ? '' : `<p class="privacy-note subject-soon-note">${escapeHtml(summary.subjectLabel)} lessons are coming soon — nothing to report yet. Switch back to Math to see math progress.</p>`}
        <div class="stat-row parent-stats">
          <div class="stat-box"><div class="num">${summary.stars}</div><div class="label">Stars</div></div>
          <div class="stat-box"><div class="num">${summary.lessonsDone}/${summary.lessonsTotal}</div><div class="label">Lessons Done</div></div>
          <div class="stat-box"><div class="num">${summary.lessonsMastered}</div><div class="label">Mastered</div></div>
          <div class="stat-box"><div class="num">${summary.reviewsDueCount}</div><div class="label">Reviews Due</div></div>
        </div>
        <p class="muted">Last activity: ${escapeHtml(formatParentWhen(summary.lastAt))} · Warm-up: ${summary.diagnosticDone ? 'done' : 'not yet'}</p>
        <h3 class="panel-title" style="font-size:1.1rem;margin-top:1rem;">Unit mastery</h3>
        <ul class="lesson-list">${units}</ul>
        <h3 class="panel-title" style="font-size:1.1rem;margin-top:1rem;">Reviews due</h3>
        ${due}
        <h3 class="panel-title" style="font-size:1.1rem;margin-top:1rem;">Weak spots</h3>
        ${weak}
        <h3 class="panel-title" style="font-size:1.1rem;margin-top:1rem;">Recent activity</h3>
        ${recent}
      </div>`;
  }

  function downloadParentJson() {
    const u = activeUser();
    if (!u || !curriculum) return;
    const summary = Storage.getParentSummary(store, u.id, curriculum);
    if (!summary) return;
    const blob = new Blob([JSON.stringify(summary, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    const safe = (summary.displayName || 'explorer').replace(/[^\w\-]+/g, '_').slice(0, 32);
    a.href = URL.createObjectURL(blob);
    a.download = `mathletes-parent-${safe}.json`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  function printParentSummary() {
    document.body.classList.add('print-parent');
    window.print();
    setTimeout(() => document.body.classList.remove('print-parent'), 400);
  }

  function renderProgress() {
    const u = activeUser();
    if (!u) {
      showScreen('screen-landing');
      renderLanding();
      return;
    }
    syncProgressFromStore();
    const track = activeTrack() || { label: (ageTracks()[activeTrackId()] || {}).label || '', lessons: {}, units: [] };
    const sub = Subjects.get(activeSubjectId());
    showScreen('screen-progress');
    $$('[data-progress-subject]').forEach(btn => {
      const isAct = btn.dataset.progressSubject === activeSubjectId();
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
    });
    const allIds = Object.keys(track.lessons);
    const done = allIds.filter(id => progress.lessons[id]?.status === 'done').length;
    const pct = allIds.length ? Math.round((done / allIds.length) * 100) : 0;
    $('#stat-stars').textContent = progress.stars || 0;
    $('#stat-done').textContent = done;
    $('#stat-total').textContent = allIds.length;
    $('#stat-diag').textContent = progress.diagnosticDone ? 'Yes' : 'No';
    $('#progress-bar').style.width = pct + '%';
    $('#progress-pct').textContent = pct + '%';
    const profileLine = $('#progress-profile-line');
    if (profileLine) {
      profileLine.innerHTML = `
        <div class="profile-identity-row">
          ${avatarSpanHtml(u, 'avatar-lg')}
          <div class="profile-identity-text">
            <strong>${escapeHtml(u.displayName)}</strong> · ${escapeHtml(sub.label)} · ${escapeHtml(track.label)}
            <span class="muted">(progress for this subject &amp; age track)</span>
          </div>
        </div>`;
    }

    const dueCount = Storage.getDueReviews(progress).length;
    const unitHost = $('#progress-unit-mastery');
    if (unitHost) {
      unitHost.innerHTML = `<h3 class="panel-title" style="font-size:1.2rem;margin-top:1rem;">Mastery by unit</h3>
        <ul class="lesson-list">
          ${track.units.map(unit => {
            const s = Storage.unitMasterySummary(progress, unit, track);
            return `<li><span>${unit.icon} ${escapeHtml(unit.title)}</span>
              <span class="badge ${s.mastered === s.total && s.total ? 'done' : ''}">${s.mastered}/${s.total} mastered${s.due ? ` · ${s.due} due` : ''}</span></li>`;
          }).join('')}
        </ul>
        <p class="privacy-note">Mastery &amp; review schedule stay on this device only (no cloud).</p>
        ${dueCount ? `<p style="font-weight:700;">⏱ ${dueCount} review${dueCount === 1 ? '' : 's'} due — open Mission Map!</p>` : ''}`;
    }

    const list = $('#progress-lesson-list');
    list.innerHTML = !subjectReady() ? `<li><span>${escapeHtml(sub.label)} lessons are coming soon — Math progress is under Math.</span></li>` : allIds.map(id => {
      const L = track.lessons[id];
      const st = Storage.lessonStatus(progress, id, track);
      const saved = progress.lessons[id] ? Storage.normalizeLesson(progress.lessons[id]) : null;
      const unit = track.units.find(x => x.id === L.unitId);
      const level = saved?.masteryLevel ? ` · ${saved.masteryLevel.replace('_', ' ')}` : '';
      const cls = st === 'done' ? 'done' : st === 'needs_review' ? 'needs-review' : st === 'locked' ? 'locked' : '';
      return `<li>
        <span>${unit ? unit.icon + ' ' : ''}${escapeHtml(L.title)}</span>
        <span class="badge ${cls}">${st.replace('_', ' ').toUpperCase()}${level}</span>
      </li>`;
    }).join('');

    // Track switcher
    const trackHost = $('#progress-track-switch');
    if (trackHost) {
      trackHost.innerHTML = `
        <p class="field-label">Age track</p>
        <div class="track-grid compact">${trackButtonsHtml(u.trackId, 'prog')}</div>
        <p class="privacy-note">Switching tracks keeps each track's stars separate. Confirm when changing.</p>`;
      $$('.track-btn', trackHost).forEach(btn => {
        btn.addEventListener('click', () => {
          const next = btn.getAttribute('data-prog-track');
          if (next === u.trackId) return;
          const tNext = ageTracks()[next];
          if (!confirm(`Switch ${u.displayName} to ${tNext.label}? Progress on ${track.label} stays saved.`)) return;
          Storage.setUserTrack(store, u.id, next);
          store = Storage.loadStore();
          syncProgressFromStore();
          renderProgress();
        });
      });
    }

    Einstein.mount($('#progress-einstein'), done > 0 ? 'cheer' : 'think');
    const dueN = Storage.getDueReviews(progress).length;
    Einstein.speak($('#progress-speech'),
      done === 0
        ? "Your adventure log is empty — let's earn some stars!"
        : dueN
          ? `You've completed ${done} lesson${done === 1 ? '' : 's'} and earned ${progress.stars || 0} star${(progress.stars||0)===1?'':'s'}! ${dueN} review${dueN===1?'':'s'} due — time to keep skills sharp!`
          : `You've completed ${done} lesson${done === 1 ? '' : 's'} on this track and earned ${progress.stars || 0} star${(progress.stars||0)===1?'':'s'}! Keep going!`
    );

    renderParentSummary();
  }

  /* ——— Lessons ——— */

  function startLesson(lessonId, opts = {}) {
    const track = activeTrack();
    if (!track) return;
    const lesson = track.lessons[lessonId];
    if (!lesson) return;
    syncProgressFromStore();
    const mode = opts.mode || 'lesson'; // lesson | review | remediate
    const saved = progress.lessons[lessonId]
      ? Storage.normalizeLesson(progress.lessons[lessonId])
      : null;

    // Build question lists for review / remediation
    let practiceList = lesson.practice || [];
    let checkList = lesson.quickCheck || [];
    if (lesson.type === 'sim') {
      // X4: sim lessons are explored in the lab, then graded by lab checks (review: all; remediate: the missed ones)
      practiceList = [];
      const all = lesson.simChecks || [];
      const missedIds = (saved && saved.missedCheckIds) || [];
      const weak = all.filter(q => missedIds.includes(q.id));
      checkList = mode === 'remediate' && weak.length ? weak : all;
    } else if (mode === 'review') {
      // Shorter mixed set: up to 3 practice + all check (or practice if no check)
      practiceList = (lesson.practice || []).slice(0, 3);
      checkList = (lesson.quickCheck || []).length
        ? lesson.quickCheck
        : (lesson.practice || []).slice(-2);
    } else if (mode === 'remediate') {
      const missedIds = (saved && saved.missedCheckIds) || [];
      const allCheck = lesson.quickCheck || [];
      const weak = allCheck.filter(q => missedIds.includes(q.id));
      const fromPractice = (lesson.practice || []).filter(q => missedIds.includes(q.id));
      practiceList = (weak.length || fromPractice.length)
        ? [...fromPractice, ...weak].slice(0, 4)
        : (lesson.practice || []).slice(0, 3);
      checkList = weak.length ? weak : allCheck;
    }

    lessonCtx = {
      lesson,
      mode,
      phase: mode === 'review' || mode === 'remediate' ? 'intro' : 'intro',
      panelIndex: 0,
      practiceIndex: 0,
      checkIndex: 0,
      practiceCorrect: 0,
      practiceTotal: 0,
      checkCorrect: 0,
      checkTotal: 0,
      missedCheckIds: [],
      practiceList,
      checkList,
      simParams: null,
      skipExplain: mode === 'review' || mode === 'remediate'
    };
    Storage.setLessonProgress(progress, lessonId, { status: 'in_progress' });
    persistProgress();
    showScreen('screen-lesson');
    renderLessonPhase();
  }

  /* ——— X9: "More practice" — fresh seeded sets from js/generators.js on mapped math lessons.
   * Extra sets never touch stars, mastery or lesson status (no Storage writes in mode 'more'). ——— */
  const MORE_PRACTICE_COUNT = 5;
  let morePracticeLevel = 1; // 1 Easy · 2 Medium · 3 Hard (remembered for this session)

  function morePracticeSkill(L) {
    if (!L || L.type === 'sim' || !window.Generators) return null;
    return window.Generators.skillForLesson(L.id);
  }

  function morePracticeControls(L) {
    if (!morePracticeSkill(L)) return '';
    return `<div class="more-practice" role="group" aria-label="More practice difficulty" style="display:flex;flex-wrap:wrap;gap:.4rem;justify-content:center;align-items:center;margin-top:.8rem;">
      <span style="font-weight:700;">More practice:</span>
      ${window.Generators.LEVELS.map(l => `<button type="button" class="btn btn-sm ${l.id === morePracticeLevel ? 'btn-primary' : 'btn-ghost'}" data-more-level="${l.id}" aria-pressed="${l.id === morePracticeLevel}">${escapeHtml(l.label)}</button>`).join('')}
      <button type="button" class="btn btn-cyan btn-sm" id="btn-more-practice">🎲 More practice</button>
    </div>`;
  }

  function wireMorePractice(L) {
    const btns = $$('[data-more-level]');
    btns.forEach(b => {
      b.onclick = () => {
        morePracticeLevel = Number(b.dataset.moreLevel) || 1;
        btns.forEach(x => {
          const on = Number(x.dataset.moreLevel) === morePracticeLevel;
          x.classList.toggle('btn-primary', on);
          x.classList.toggle('btn-ghost', !on);
          x.setAttribute('aria-pressed', String(on));
        });
      };
    });
    const go = $('#btn-more-practice');
    if (go) go.onclick = () => startMorePractice(L.id, morePracticeLevel);
  }

  function startMorePractice(lessonId, level) {
    const track = activeTrack();
    if (!track) return;
    const lesson = track.lessons[lessonId];
    const skill = morePracticeSkill(lesson);
    if (!skill) return;
    morePracticeLevel = Math.min(3, Math.max(1, Math.round(Number(level) || 1)));
    const practiceList = window.Generators.generate(skill, {
      seed: window.Generators.newSeed(), level: morePracticeLevel, count: MORE_PRACTICE_COUNT
    });
    destroySimLab();
    lessonCtx = {
      lesson, mode: 'more', phase: 'practice',
      panelIndex: 0, practiceIndex: 0, checkIndex: 0,
      practiceCorrect: 0, practiceTotal: 0, checkCorrect: 0, checkTotal: 0,
      missedCheckIds: [], practiceList, checkList: [], simParams: null, skipExplain: true,
      moreSkill: skill, moreLevel: morePracticeLevel
    };
    showScreen('screen-lesson');
    renderLessonPhase();
  }

  function setPips() {
    const L = lessonCtx.lesson;
    const track = activeTrack();
    const isSim = L.type === 'sim';
    const phases = isSim ? ['intro', 'explain', 'practice', 'check', 'complete'] : ['intro', 'explain', 'example', 'practice', 'check', 'complete'];
    const labels = isSim ? ['Hi', 'Learn', 'Lab', 'Check', '★'] : ['Hi', 'Learn', 'Example', 'Practice', 'Check', '★'];
    const cur = phases.indexOf(lessonCtx.phase);
    $('#lesson-pips').innerHTML = labels.map((lab, i) =>
      `<div class="pip ${i < cur ? 'done' : i === cur ? 'current' : ''}" title="${lab}"></div>`
    ).join('');
    $('#lesson-title').textContent = L.title;
    const unit = track.units.find(u => u.id === L.unitId);
    $('#lesson-meta').textContent = (unit ? unit.title + ' · ' : '') + `~${L.durationMin || 8} min`;
  }

  function renderLessonPhase() {
    const L = lessonCtx.lesson;
    if (L.type === 'sim' && ['example', 'practice', 'check'].includes(lessonCtx.phase)) {
      renderSimPhase();
      return;
    }
    destroySimLab();
    setPips();
    const stage = $('#lesson-einstein');
    const bubble = $('#lesson-speech');
    const body = $('#lesson-body');
    const actions = $('#lesson-actions');
    actions.innerHTML = '';
    body.innerHTML = '';

    if (lessonCtx.phase === 'intro') {
      Einstein.mount(stage, lessonCtx.mode === 'review' ? 'think' : 'explain');
      if (lessonCtx.mode === 'review') {
        Einstein.speak(bubble, `Time to keep this sharp! Quick review of "${L.title}" — you've got this!`);
        body.innerHTML = `<div class="viz-box">★ Spaced review mission ★</div>`;
        actions.innerHTML = `<button type="button" class="btn btn-primary" id="btn-next">Start Review!</button>`;
        $('#btn-next').onclick = () => {
          lessonCtx.phase = 'practice';
          lessonCtx.practiceIndex = 0;
          renderLessonPhase();
        };
      } else if (lessonCtx.mode === 'remediate') {
        Einstein.speak(bubble, `Let's retry the weak spots from "${L.title}" — mistakes are plot twists, not endings!`);
        body.innerHTML = `<div class="viz-box">Retry weak spots — short &amp; focused!</div>`;
        actions.innerHTML = `<button type="button" class="btn btn-primary" id="btn-next">Retry Weak Spots!</button>`;
        $('#btn-next').onclick = () => {
          lessonCtx.phase = 'practice';
          lessonCtx.practiceIndex = 0;
          renderLessonPhase();
        };
      } else {
        Einstein.speak(bubble, L.einsteinIntro);
        body.innerHTML = L.type === 'sim'
          ? `<div class="viz-box">🔬 Einstein's lab — experiment, then take the lab check!</div>`
          : `<div class="viz-box">Get ready — comic-panel learning ahead!</div>`;
        actions.innerHTML = `<button type="button" class="btn btn-primary" id="btn-next">Let's Learn!</button>`;
        $('#btn-next').onclick = () => { lessonCtx.phase = 'explain'; lessonCtx.panelIndex = 0; renderLessonPhase(); };
      }
    } else if (lessonCtx.phase === 'explain') {
      const panels = L.explain?.panels || [];
      const panel = panels[lessonCtx.panelIndex];
      Einstein.mount(stage, panel?.state || 'explain');
      Einstein.speak(bubble, panel?.speech || '...');
      body.innerHTML = (panel?.visual ? renderVisual(panel.visual) : '') +
        `<p class="lesson-meta">Panel ${lessonCtx.panelIndex + 1} of ${panels.length}</p>`;
      const isLast = lessonCtx.panelIndex >= panels.length - 1;
      actions.innerHTML = `
        ${lessonCtx.panelIndex > 0 ? `<button type="button" class="btn btn-ghost" id="btn-back">Back</button>` : ''}
        <button type="button" class="btn btn-primary" id="btn-next">${isLast ? (L.type === 'sim' ? 'Open the Lab!' : 'See Example') : 'Next Panel'}</button>`;
      const back = $('#btn-back');
      if (back) back.onclick = () => { lessonCtx.panelIndex--; renderLessonPhase(); };
      $('#btn-next').onclick = () => {
        if (isLast) { lessonCtx.phase = 'example'; renderLessonPhase(); }
        else { lessonCtx.panelIndex++; renderLessonPhase(); }
      };
    } else if (lessonCtx.phase === 'example') {
      const ex = L.workedExample || {};
      Einstein.mount(stage, 'think');
      Einstein.speak(bubble, ex.speech || 'Watch this example.');
      body.innerHTML = `
        <h3 class="panel-title">${escapeHtml(ex.title || 'Worked Example')}</h3>
        <ul class="steps-list">${(ex.steps || []).map(s => `<li>${escapeHtml(s)}</li>`).join('')}</ul>`;
      actions.innerHTML = `<button type="button" class="btn btn-primary" id="btn-next">Try Practice!</button>`;
      $('#btn-next').onclick = () => { lessonCtx.phase = 'practice'; lessonCtx.practiceIndex = 0; renderLessonPhase(); };
    } else if (lessonCtx.phase === 'practice') {
      renderQuestion('practice');
    } else if (lessonCtx.phase === 'check') {
      renderQuestion('check');
    } else if (lessonCtx.phase === 'complete') {
      const pc = lessonCtx.practiceCorrect;
      const pt = lessonCtx.practiceTotal;
      if (lessonCtx.mode === 'more') {
        const lvl = ((window.Generators?.LEVELS || []).find(l => l.id === lessonCtx.moreLevel) || {}).label || '';
        const strong = pt > 0 && pc / pt >= 0.6;
        Einstein.mount(stage, strong ? 'cheer' : 'think');
        if (pt > 0 && pc === pt) Einstein.pow(stage, 'WOW!');
        Einstein.speak(bubble, strong
          ? `More practice (${lvl}) done: ${pc}/${pt}! Fresh numbers every set — go again or turn up the dial!`
          : `More practice (${lvl}) done: ${pc}/${pt}. Every set is new numbers — try another one, maybe a notch easier!`,
          strong ? 'success' : 'correction');
        body.innerHTML = `
          <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.6rem;">🎲 ${pc} / ${pt} RIGHT</div>
          <p class="muted" style="text-align:center;">Extra practice doesn't change stars or mastery.</p>
          ${morePracticeControls(L)}`;
        actions.innerHTML = `<button type="button" class="btn btn-cyan" id="btn-map">Mission Map</button>`;
        $('#btn-map').onclick = renderHub;
        wireMorePractice(L);
        return;
      }
      const cc = lessonCtx.checkCorrect;
      const ct = lessonCtx.checkTotal;
      const checkPct = ct > 0 ? cc / ct : 0;
      const stats = {
        practiceCorrect: pc, practiceTotal: pt,
        checkCorrect: cc, checkTotal: ct,
        missedCheckIds: lessonCtx.missedCheckIds || []
      };
      let entry;
      if (lessonCtx.mode === 'remediate') {
        entry = Storage.applyRemediationSuccess(progress, L.id, stats);
      } else {
        entry = Storage.markLessonDone(progress, L.id, stats, {
          isReview: lessonCtx.mode === 'review',
          missedCheckIds: lessonCtx.missedCheckIds || []
        });
      }
      persistProgress();

      const needsRemediation = checkPct < 0.6;
      Einstein.mount(stage, needsRemediation ? 'think' : 'cheer');
      if (!needsRemediation) Einstein.pow(stage, 'YEAH!');

      let speech;
      if (needsRemediation) {
        speech = `Quick Check ${cc}/${ct} — we'll strengthen the weak spots. No shame — every hero trains!`;
      } else if (lessonCtx.mode === 'review') {
        speech = `Review complete! Practice ${pc}/${pt}, Check ${cc}/${ct}. Skills staying sharp — next review scheduled!`;
      } else if (lessonCtx.mode === 'remediate') {
        speech = entry.masteryLevel === 'mastered'
          ? `Weak spots cleared! Practice ${pc}/${pt}, Check ${cc}/${ct}. Mastery climbing — cosmic recovery!`
          : `Retry done! Practice ${pc}/${pt}, Check ${cc}/${ct}. Mastery nudged up — keep training!`;
      } else if (entry.masteryLevel === 'mastered') {
        speech = `Lesson mastered! Practice ${pc}/${pt}, Quick Check ${cc}/${ct}. Star earned — review in about a day!`;
      } else {
        speech = `Lesson complete! Practice ${pc}/${pt}, Quick Check ${cc}/${ct}. Keep practicing to lock mastery!`;
      }
      if (L.type === 'sim') speech = speech.replace(/Practice \d+\/\d+, (Quick )?Check/, 'Lab Check');
      Einstein.speak(bubble, speech, needsRemediation ? 'correction' : 'success');

      const masteryPct = Math.round((entry.mastery || 0) * 100);
      body.innerHTML = `
        <div class="viz-box" style="font-family:Bangers,Impact,sans-serif;font-size:1.6rem;">
          ${needsRemediation ? '⚡ KEEP TRAINING' : '★ STAR EARNED ★'}
        </div>
        <p style="font-weight:700;text-align:center;">Mastery: ${masteryPct}% · ${escapeHtml((entry.masteryLevel || '').replace('_', ' '))}</p>
        ${entry.nextReviewAt ? `<p class="muted" style="text-align:center;">Next review: ${escapeHtml(new Date(entry.nextReviewAt).toLocaleString())}</p>` : ''}
        <p style="font-weight:700;text-align:center;">Mistakes are just plot twists — you finished the issue!</p>
        ${morePracticeControls(L)}`;

      if (needsRemediation) {
        actions.innerHTML = `
          <button type="button" class="btn btn-primary" id="btn-retry-weak">Retry Weak Spots</button>
          <button type="button" class="btn btn-cyan" id="btn-map">Mission Map</button>
          <button type="button" class="btn btn-ghost" id="btn-redo">Full Lesson Redo</button>`;
        $('#btn-retry-weak').onclick = () => startLesson(L.id, { mode: 'remediate' });
        $('#btn-map').onclick = renderHub;
        $('#btn-redo').onclick = () => startLesson(L.id, { mode: 'lesson' });
      } else {
        actions.innerHTML = `
          <button type="button" class="btn btn-cyan" id="btn-map">Mission Map</button>
          <button type="button" class="btn btn-primary" id="btn-progress">See Progress</button>`;
        $('#btn-map').onclick = renderHub;
        $('#btn-progress').onclick = renderProgress;
      }
      wireMorePractice(L);
    }
  }

  /* ——— X4: physics sim lessons (lazy-loaded js/sims/*, never fetched by math-only sessions) ——— */

  // X6: each sim kind lazy-loads only its own view module (engine + checks are shared).
  const SIM_CORE = ['js/sims/engine.js', 'js/sims/checks.js'];
  const SIM_KINDS = {
    ramp: { global: 'SimRamp', scripts: ['js/sims/ramp.js'] },
    push: { global: 'SimPush', scripts: ['js/sims/kit.js', 'js/sims/push.js'] },
    float: { global: 'SimFloat', scripts: ['js/sims/kit.js', 'js/sims/float.js'] },
    speed: { global: 'SimSpeed', scripts: ['js/sims/kit.js', 'js/sims/speed.js'] },
    fall: { global: 'SimFall', scripts: ['js/sims/kit.js', 'js/sims/fall.js'] },
    circuit: { global: 'SimCircuit', scripts: ['js/sims/kit.js', 'js/sims/circuit.js'] },
    lever: { global: 'SimLever', scripts: ['js/sims/kit.js', 'js/sims/lever.js'] },
    pulley: { global: 'SimPulley', scripts: ['js/sims/kit.js', 'js/sims/pulley.js'] }
  };
  const simScriptPromises = {};
  let simLab = null;

  function loadScriptOnce(src) {
    if (!simScriptPromises[src]) {
      simScriptPromises[src] = new Promise((resolve, reject) => {
        const el = document.createElement('script');
        el.src = src;
        el.onload = () => resolve();
        el.onerror = () => { el.remove(); delete simScriptPromises[src]; reject(new Error('could not load ' + src)); };
        document.head.appendChild(el);
      });
    }
    return simScriptPromises[src];
  }

  function simModule(kind) {
    const k = SIM_KINDS[kind];
    return k ? window[k.global] : null;
  }

  function simsReady(kind) {
    return !!(window.SimEngine && window.SimChecks && simModule(kind));
  }

  /** Engine first, then the kind's view module(s) (they register their model), then checks. */
  function loadSims(kind) {
    if (simsReady(kind)) return Promise.resolve();
    const k = SIM_KINDS[kind];
    if (!k) return Promise.reject(new Error('Unknown sim kind: ' + kind));
    const order = [SIM_CORE[0], ...k.scripts, SIM_CORE[1]];
    return order.reduce((chain, src) => chain.then(() => loadScriptOnce(src)), Promise.resolve());
  }

  function destroySimLab() {
    if (simLab) { try { simLab.destroy(); } catch (_) {} simLab = null; }
  }

  function mountSimLab(host, L, params, opts = {}) {
    destroySimLab();
    simLab = simModule(L.sim.kind).mount(host, {
      params,
      controls: L.sim.controls || [],
      locked: opts.locked || [],
      onRun: opts.onRun,
      onChange: opts.onChange
    });
    return simLab;
  }

  async function renderSimPhase() {
    const L = lessonCtx.lesson;
    const ctxToken = lessonCtx;
    if (lessonCtx.phase === 'example') lessonCtx.phase = 'practice';
    if (lessonCtx.phase === 'practice' && lessonCtx.mode !== 'lesson') { lessonCtx.phase = 'check'; lessonCtx.checkIndex = 0; }
    setPips();
    const stage = $('#lesson-einstein');
    const bubble = $('#lesson-speech');
    const body = $('#lesson-body');
    const actions = $('#lesson-actions');
    actions.innerHTML = '';
    const kind = L.sim && L.sim.kind;
    if (!simsReady(kind)) {
      body.innerHTML = '<div class="viz-box sim-loading">Setting up Einstein\'s lab…</div>';
      try {
        await loadSims(kind);
      } catch (err) {
        if (lessonCtx !== ctxToken) return;
        Einstein.mount(stage, 'think');
        Einstein.speak(bubble, "Hmm, my lab equipment didn't arrive. Let's try again!", 'correction');
        body.innerHTML = `<div class="viz-box">Couldn't open the lab — check your connection and try again.</div>`;
        actions.innerHTML = `<button type="button" class="btn btn-primary" id="btn-sim-retry">Try again</button>
          <button type="button" class="btn btn-cyan" id="btn-map">Mission Map</button>`;
        $('#btn-sim-retry').onclick = () => renderSimPhase();
        $('#btn-map').onclick = renderHub;
        return;
      }
      if (lessonCtx !== ctxToken || !document.querySelector('#screen-lesson.active')) return;
    }
    const problems = SimChecks.validateLesson(L);
    if (problems.length) {
      console.warn('Sim lesson skipped:', problems);
      Einstein.mount(stage, 'think');
      Einstein.speak(bubble, 'This lab is still being built — pick another mission for now!');
      body.innerHTML = '<div class="viz-box">Lab under construction 🔧</div>';
      actions.innerHTML = '<button type="button" class="btn btn-cyan" id="btn-map">Mission Map</button>';
      $('#btn-map').onclick = renderHub;
      return;
    }
    if (lessonCtx.phase === 'practice') renderSimExplore();
    else renderSimCheck();
  }

  function renderSimExplore() {
    const L = lessonCtx.lesson;
    const body = $('#lesson-body');
    const actions = $('#lesson-actions');
    Einstein.mount($('#lesson-einstein'), 'explain');
    Einstein.speak($('#lesson-speech'), L.sim.explore || 'Move the sliders and press Run it — experiment!');
    body.innerHTML = '<div class="sim-host" id="sim-host"></div>';
    mountSimLab($('#sim-host'), L, lessonCtx.simParams || L.sim.params, {
      onChange: (p) => { lessonCtx.simParams = p; },
      onRun: (m, p) => {
        lessonCtx.simParams = p;
        Einstein.setState($('#lesson-einstein'), (m.cheer !== undefined ? m.cheer : m.slides) ? 'cheer' : 'think');
      }
    });
    actions.innerHTML = `<button type="button" class="btn btn-primary" id="btn-next">I'm ready for the Lab Check!</button>`;
    $('#btn-next').onclick = () => { lessonCtx.phase = 'check'; lessonCtx.checkIndex = 0; renderLessonPhase(); };
  }

  function renderSimCheck() {
    const L = lessonCtx.lesson;
    const list = lessonCtx.checkList || L.simChecks || [];
    const idx = lessonCtx.checkIndex;
    const q = list[idx];
    if (!q) {
      lessonCtx.phase = 'complete';
      renderLessonPhase();
      return;
    }
    const stage = $('#lesson-einstein');
    const bubble = $('#lesson-speech');
    const body = $('#lesson-body');
    const actions = $('#lesson-actions');
    const isGoal = q.type === 'goal';
    Einstein.mount(stage, 'explain');
    Einstein.speak(bubble, `Lab Check ${idx + 1} of ${list.length} — ${isGoal ? 'set it up, run it, then check!' : 'make your prediction!'}`);
    const goalText = (isGoal && q.goal && typeof SimChecks !== 'undefined' && SimChecks.describeGoal)
      ? SimChecks.describeGoal(q.goal)
      : '';
    const readBtnHtml = Einstein.speechSupported()
      ? `<button type="button" class="btn btn-ghost btn-sm btn-read-q" id="btn-sim-q-read" aria-label="Read question aloud">🔊 Read question</button>`
      : '';
    body.innerHTML = `
      <div class="q-card sim-check" data-check="${escapeAttr(q.id)}" data-check-type="${escapeAttr(q.type)}">
        <div class="q-prompt-row">
          <div class="q-prompt">${escapeHtml(q.prompt)}</div>
          ${readBtnHtml}
        </div>
        ${isGoal ? `<p class="sim-goal">🎯 Goal: ${escapeHtml(goalText)}</p>` : ''}
        <div class="sim-host${isGoal ? '' : ' sim-predict'}" id="sim-host"></div>
        ${isGoal ? '' : `<div class="choices" id="q-choices">${q.choices.map((c, i) =>
          `<button type="button" class="choice" data-choice="${i}">${escapeHtml(c.label)}</button>`).join('')}</div>`}
        <div class="hint-line hidden" id="q-hint"></div>
        <div class="feedback-line" id="q-feedback" aria-live="polite"></div>
      </div>`;
    $('#btn-sim-q-read', body)?.addEventListener('click', () => {
      const readText = isGoal
        ? (goalText ? `${String(q.prompt || '').trim()}${/[.?!…:]$/.test(String(q.prompt || '').trim()) ? ' ' : '. '}Goal: ${goalText}` : questionReadAloudText(q.prompt))
        : questionReadAloudText(q.prompt, (q.choices || []).map(c => c.label));
      Einstein.speakAloud(readText, { force: true });
    });
    const feedback = $('#q-feedback');
    const hintEl = $('#q-hint');
    let answered = false;

    const controlIds = (L.sim.controls || []).map(c => c.param);
    const startParams = isGoal
      ? SimChecks.paramsFor(q, lessonCtx.simParams || L.sim.params)
      : SimChecks.paramsFor(q, L.sim.params);
    const lab = mountSimLab($('#sim-host'), L, startParams, {
      locked: isGoal ? (q.lock || []) : controlIds,
      onChange: (p) => {
        if (isGoal) lessonCtx.simParams = p;
        const btn = $('#btn-sim-check');
        if (btn && !answered) { btn.disabled = true; btn.textContent = 'Run it first ▶'; }
      },
      onRun: () => {
        const btn = $('#btn-sim-check');
        if (btn && !answered) { btn.disabled = false; btn.textContent = 'Check my setup ✔'; }
      }
    });
    const runRow = $('#sim-host .sim-buttons');
    if (!isGoal && runRow) runRow.classList.add('hidden');   // predict first, then watch it happen

    function finishAnswer(res) {
      answered = true;
      lessonCtx.checkTotal++;
      if (res.ok) lessonCtx.checkCorrect++;
      else if (q.id && !lessonCtx.missedCheckIds.includes(q.id)) lessonCtx.missedCheckIds.push(q.id);
      Storage.setLessonProgress(progress, L.id, {
        status: 'in_progress',
        checkCorrect: lessonCtx.checkCorrect,
        checkTotal: lessonCtx.checkTotal
      });
      persistProgress();
      feedback.classList.add('show', res.ok ? 'ok' : 'bad');
      if (res.ok) {
        const msg = q.feedbackCorrect || (isGoal ? 'You nailed it — real scientist work!' : 'Correct! The lab agrees with you!');
        feedback.textContent = msg;
        Einstein.setState(stage, 'cheer');
        Einstein.speak(bubble, msg, 'success');
        Einstein.pow(stage, 'YES!');
      } else {
        let msg = q.feedbackWrong;
        if (!msg && isGoal) {
          const a = res.actual;
          msg = `Not yet — your run gave ${SimChecks.describeValue(q.goal.metric, a)}. Goal: ${SimChecks.describeGoal(q.goal)}. Experiments teach us!`;
        }
        if (!msg) {
          const right = (q.choices || []).find(c => c.value === res.expected);
          msg = `Not quite — the lab shows: ${right ? right.label : res.expected}. Watch it happen!`;
        }
        feedback.textContent = msg;
        Einstein.setState(stage, 'think');
        Einstein.speak(bubble, msg, 'correction');
        if (q.hint) { hintEl.textContent = 'Hint: ' + q.hint; hintEl.classList.remove('hidden'); }
      }
      const isLast = idx >= list.length - 1;
      actions.innerHTML = `<button type="button" class="btn btn-primary" id="btn-next">${isLast ? 'Finish!' : 'Next'}</button>`;
      $('#btn-next').onclick = () => {
        lessonCtx.checkIndex++;
        if (lessonCtx.checkIndex >= list.length) lessonCtx.phase = 'complete';
        renderLessonPhase();
      };
    }

    if (isGoal) {
      actions.innerHTML = `<button type="button" class="btn btn-primary" id="btn-sim-check" disabled>Run it first ▶</button>`;
      $('#btn-sim-check').onclick = () => {
        if (answered) return;
        const metrics = lab.lastMetrics();
        if (!metrics) return;
        const res = SimChecks.grade(q, { kind: L.sim.kind, params: lab.getParams(), metrics });
        $('#btn-sim-check').disabled = true;
        finishAnswer(res);
      };
    } else {
      $$('.choice', body).forEach(btn => {
        btn.addEventListener('click', () => {
          if (answered) return;
          const choice = q.choices[Number(btn.dataset.choice)];
          const res = SimChecks.grade(q, { kind: L.sim.kind, params: startParams, choice: choice.value });
          $$('.choice', body).forEach(b => {
            b.disabled = true;
            const c = q.choices[Number(b.dataset.choice)];
            if (c.value === res.expected) b.classList.add('correct');
            else if (b === btn && !res.ok) b.classList.add('incorrect');
          });
          finishAnswer(res);
          if (runRow) runRow.classList.remove('hidden');
          if (!q.compare) lab.run();
        });
      });
    }
  }

  function renderQuestion(mode) {
    const L = lessonCtx.lesson;
    const list = mode === 'practice'
      ? (lessonCtx.practiceList || L.practice || [])
      : (lessonCtx.checkList || L.quickCheck || []);
    const idx = mode === 'practice' ? lessonCtx.practiceIndex : lessonCtx.checkIndex;
    const q = list[idx];
    const stage = $('#lesson-einstein');
    const bubble = $('#lesson-speech');
    const body = $('#lesson-body');
    const actions = $('#lesson-actions');

    if (!q) {
      if (mode === 'practice') {
        lessonCtx.phase = 'check';
        lessonCtx.checkIndex = 0;
        renderLessonPhase();
      } else {
        lessonCtx.phase = 'complete';
        renderLessonPhase();
      }
      return;
    }

    Einstein.mount(stage, 'explain');
    Einstein.speak(bubble,
      lessonCtx.mode === 'more'
        ? `More practice ${idx + 1} of ${list.length} — fresh numbers!`
        : mode === 'practice'
        ? `Practice ${idx + 1} of ${list.length} — give it a shot!`
        : `Quick Check ${idx + 1} of ${list.length} — show what you know!`
    );

    const readBtnHtml = Einstein.speechSupported()
      ? `<button type="button" class="btn btn-ghost btn-sm btn-read-q" id="btn-q-read" aria-label="Read question aloud">🔊 Read question</button>`
      : '';
    let html = `<div class="q-card"><div class="q-prompt-row"><div class="q-prompt">${escapeHtml(q.prompt)}</div>${readBtnHtml}</div>`;
    if (q.type === 'mc') {
      html += `<div class="choices" id="q-choices">
        ${q.choices.map(c => `<button type="button" class="choice" data-val="${escapeAttr(c)}">${escapeHtml(c)}</button>`).join('')}
      </div>`;
    } else {
      const fillMode = answerInputMode([q.answer, ...(q.accept || [])]);
      const fillTextAttrs = fillMode === 'text'
        ? ' autocorrect="off" autocapitalize="off" spellcheck="false"'
        : '';
      html += `<div class="fill-row">
        <input type="text" id="q-fill" inputmode="${fillMode}" autocomplete="off"${fillTextAttrs} placeholder="Your answer" />
        <button type="button" class="btn btn-primary btn-sm" id="btn-submit">Check</button>
      </div>`;
    }
    html += `<div class="hint-line hidden" id="q-hint"></div>`;
    html += `<div class="feedback-line" id="q-feedback"></div></div>`;
    body.innerHTML = html;
    actions.innerHTML = '';

    $('#btn-q-read', body)?.addEventListener('click', () => {
      Einstein.speakAloud(questionReadAloudText(q.prompt, q.type === 'mc' ? q.choices : null), { force: true });
    });

    const feedback = $('#q-feedback');
    const hintEl = $('#q-hint');
    let answered = false;

    function grade(val) {
      if (answered) return;
      answered = true;
      const accept = (q.accept || [q.answer]).map(a => String(a).trim().toLowerCase());
      const ok = accept.includes(String(val).trim().toLowerCase());

      if (mode === 'practice') {
        lessonCtx.practiceTotal++;
        if (ok) lessonCtx.practiceCorrect++;
        else if (q.id) {
          if (!lessonCtx.missedCheckIds.includes(q.id)) lessonCtx.missedCheckIds.push(q.id);
        }
      } else {
        lessonCtx.checkTotal++;
        if (ok) lessonCtx.checkCorrect++;
        else if (q.id) {
          if (!lessonCtx.missedCheckIds.includes(q.id)) lessonCtx.missedCheckIds.push(q.id);
        }
      }

      // Checkpoint mid-lesson so refresh doesn't lose attempt counts entirely
      // (X9: extra "More practice" sets never write lesson progress)
      if (lessonCtx.mode !== 'more') {
        Storage.setLessonProgress(progress, L.id, {
          status: 'in_progress',
          practiceCorrect: lessonCtx.practiceCorrect,
          practiceTotal: lessonCtx.practiceTotal,
          checkCorrect: lessonCtx.checkCorrect,
          checkTotal: lessonCtx.checkTotal
        });
        persistProgress();
      }

      if (q.type === 'mc') {
        $$('.choice', body).forEach(b => {
          b.disabled = true;
          if (String(b.dataset.val) === String(q.answer)) b.classList.add('correct');
          else if (b.dataset.val === val && !ok) b.classList.add('incorrect');
        });
      } else {
        const input = $('#q-fill');
        if (input) {
          input.disabled = true;
          input.style.borderColor = ok ? 'var(--correct)' : 'var(--wrong)';
        }
        const sub = $('#btn-submit');
        if (sub) sub.disabled = true;
      }

      feedback.classList.add('show', ok ? 'ok' : 'bad');
      if (ok) {
        feedback.textContent = q.feedbackCorrect || 'Yes! Cosmic!';
        Einstein.setState(stage, 'cheer');
        Einstein.speak(bubble, q.feedbackCorrect || 'Yes! Cosmic!', 'success');
        Einstein.pow(stage, 'YES!');
      } else {
        feedback.textContent = q.feedbackWrong || (`Not quite — the answer is ` + q.answer + `. You've got the next one!`);
        Einstein.setState(stage, 'think');
        Einstein.speak(bubble, q.feedbackWrong || (`Gentle correction: the answer is ` + q.answer + `. Mistakes help us grow!`), 'correction');
        if (q.hint) {
          hintEl.textContent = 'Hint: ' + q.hint;
          hintEl.classList.remove('hidden');
        }
      }

      const nextLabel = idx >= list.length - 1
        ? (mode === 'practice' && lessonCtx.mode !== 'more' ? 'Quick Check' : 'Finish!')
        : 'Next';
      actions.innerHTML = `<button type="button" class="btn btn-primary" id="btn-next">${nextLabel}</button>`;
      $('#btn-next').onclick = () => {
        if (mode === 'practice') {
          lessonCtx.practiceIndex++;
          if (lessonCtx.practiceIndex >= list.length) {
            lessonCtx.phase = 'check';
            lessonCtx.checkIndex = 0;
          }
        } else {
          lessonCtx.checkIndex++;
          if (lessonCtx.checkIndex >= list.length) {
            lessonCtx.phase = 'complete';
          }
        }
        renderLessonPhase();
      };
    }

    if (q.type === 'mc') {
      $$('.choice', body).forEach(btn => {
        btn.addEventListener('click', () => grade(btn.dataset.val));
      });
    } else {
      const submit = () => {
        const v = ($('#q-fill')?.value || '').trim();
        if (!v) return;
        grade(v);
      };
      $('#btn-submit').onclick = submit;
      $('#q-fill').addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
    }
  }


  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function escapeAttr(s) {
    return escapeHtml(s).replace(/'/g, '&#39;');
  }

  function requireUserThen(fn) {
    if (!activeUser()) {
      showScreen('screen-landing');
      renderLanding();
      return;
    }
    fn();
  }


  /** X3: switch the active subject — loads its pack on first use (X2), then progress / Today's path / summary
   *  read and write `<subject>:<track>`. The choice persists in prefs.activeSubject. */
  async function switchSubject(id, opts) {
    if (!Subjects.isSelectable(id)) return false;
    try {
      curriculum = Subjects.isPackLoaded(curriculum, id)
        ? Subjects.normalizeCurriculum(curriculum, id)
        : Subjects.applyPack(curriculum, id, await Subjects.loadPack(id), id);
    } catch (err) {
      notice(((err && err.message) || 'Could not load that subject.') + ' Staying on ' + Subjects.get(activeSubjectId()).label + '.');
      return false;
    }
    store = Storage.setActiveSubject(store, id);
    store = Storage.loadStore();
    syncProgressFromStore();
    updateSubjectChip();
    if (opts && opts.openHub) renderHub();
    else if ($('#screen-progress')?.classList.contains('active')) renderProgress();
    else if ($('#screen-hub')?.classList.contains('active')) renderHub();
    else { showScreen('screen-landing'); renderLanding(); }
    return true;
  }

  function openSubjectLab(subjectId) {
    requireUserThen(async () => {
      if (activeSubjectId() !== subjectId || !Subjects.isPackLoaded(curriculum, subjectId)) {
        await switchSubject(subjectId, { openHub: true });
      } else {
        renderHub();
      }
    });
  }


  /* ---------- W1b comic avatar (device-local) ---------- */
  const avatarCtx = { src: null, cx: 0, cy: 0, side: 0, base: 0, result: null, drag: null };
  let avatarModalOpener = null;
  let switcherModalOpener = null;

  function drawAvatarCrop() {
    const cv = $('#avatar-crop');
    if (!cv || !avatarCtx.src) return;
    const g = cv.getContext('2d');
    const W = cv.width;
    const { src, cx, cy, side } = avatarCtx;
    g.fillStyle = '#FFF8E7';
    g.fillRect(0, 0, W, W);
    g.drawImage(src, cx - side / 2, cy - side / 2, side, side, 0, 0, W, W);
    // head-and-shoulders guide (same shape Comicify keeps)
    g.save();
    g.setLineDash([8, 6]);
    g.lineWidth = 3;
    g.strokeStyle = '#1A1A2E';
    g.beginPath();
    g.ellipse(W * 0.5, W * 0.40, W * 0.31, W * 0.37, 0, 0, Math.PI * 2);
    g.moveTo(W * 0.20, W * 0.68); g.lineTo(W * 0.0, W * 0.92);
    g.moveTo(W * 0.80, W * 0.68); g.lineTo(W * 1.0, W * 0.92);
    g.stroke();
    g.restore();
  }

  function clampAvatarCrop() {
    const { src } = avatarCtx;
    const zoom = parseFloat($('#avatar-zoom')?.value || '1') || 1;
    avatarCtx.side = avatarCtx.base / zoom;
    const half = avatarCtx.side / 2;
    avatarCtx.cx = Math.min(src.width - half, Math.max(half, avatarCtx.cx));
    avatarCtx.cy = Math.min(src.height - half, Math.max(half, avatarCtx.cy));
  }

  function showAvatarStep(step) {
    $('#avatar-step-crop')?.classList.toggle('hidden', step !== 'crop');
    $('#avatar-step-preview')?.classList.toggle('hidden', step !== 'preview');
  }

  function closeAvatarModal() {
    $('#avatar-modal')?.classList.add('hidden');
    if (avatarCtx.src && avatarCtx.src.close) avatarCtx.src.close();
    avatarCtx.src = null;
    avatarCtx.result = null;
    if (avatarModalOpener && avatarModalOpener.focus) {
      try { avatarModalOpener.focus(); } catch (_) { /* ignore */ }
    }
    avatarModalOpener = null;
  }

  /** Profile modal: same builder as the Home card, plus the drag/zoom crop step and a preview. */
  async function startComicAvatar(file) {
    try {
      avatarModalOpener = document.activeElement;
      const { src, box } = await loadExplorerPhoto(file);
      // warm the vendored model while the parent adjusts the crop; if it can't load, Make → canvas filter
      if (typeof Comicify !== 'undefined') Comicify.loadSegmenter(MODEL_BASE).catch(() => {});
      avatarCtx.src = src;
      avatarCtx.base = Math.min(src.width, src.height);
      avatarCtx.cx = box.x + box.side / 2;
      avatarCtx.cy = box.y + box.side / 2;
      const zoomEl = $('#avatar-zoom');
      if (zoomEl) zoomEl.value = String(Math.max(1, Math.min(4, avatarCtx.base / box.side)));
      clampAvatarCrop();
      showAvatarStep('crop');
      $('#avatar-modal')?.classList.remove('hidden');
      drawAvatarCrop();
      $('#btn-avatar-cancel')?.focus();
    } catch (err) {
      notice(((err && err.message) || 'That photo did not work.') + ' Keeping the letter avatar.');
    }
  }

  async function makeComicAvatar() {
    const u = activeUser();
    if (!u || !avatarCtx.src) return;
    const btn = $('#btn-avatar-make');
    if (btn) { btn.disabled = true; btn.textContent = 'Inking…'; }
    try {
      const crop = { x: avatarCtx.cx - avatarCtx.side / 2, y: avatarCtx.cy - avatarCtx.side / 2, side: avatarCtx.side };
      avatarCtx.result = await renderExplorerAvatar(avatarCtx.src, crop, u.avatarColor);
      $('#avatar-preview-big').src = avatarCtx.result.png512;
      $('#avatar-preview-small').src = avatarCtx.result.png128;
      showAvatarStep('preview');
      if (avatarCtx.result.mode === 'filter') notice('Comic style isn\'t available on this device, so this is a simple photo filter.');
    } catch (err) {
      notice(((err && err.message) || 'Comicify failed.') + ' Keeping the letter avatar.');
      closeAvatarModal();
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Make my comic'; }
    }
  }

  function refreshAvatarButtons() {
    const u = activeUser();
    $('#btn-remove-avatar')?.classList.toggle('hidden', !Storage.avatarSrc(u));
  }

  function wireComicAvatar() {
    const input = $('#input-avatar-photo');
    $('#btn-comic-avatar')?.addEventListener('click', () => {
      if (!activeUser() || !input) return;
      input.value = '';
      input.click();
    });
    input?.addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) startComicAvatar(f);
    });
    $('#btn-remove-avatar')?.addEventListener('click', () => {
      const u = activeUser();
      if (!u) return;
      Storage.clearComicAvatar(store, u.id);
      store = Storage.loadStore();
      syncProgressFromStore();
      refreshAfterProfileChange();
      refreshAvatarButtons();
    });
    const cv = $('#avatar-crop');
    cv?.addEventListener('pointerdown', (e) => {
      avatarCtx.drag = { x: e.clientX, y: e.clientY };
      cv.setPointerCapture(e.pointerId);
    });
    cv?.addEventListener('pointermove', (e) => {
      if (!avatarCtx.drag || !avatarCtx.src) return;
      const k = avatarCtx.side / cv.getBoundingClientRect().width;
      avatarCtx.cx -= (e.clientX - avatarCtx.drag.x) * k;
      avatarCtx.cy -= (e.clientY - avatarCtx.drag.y) * k;
      avatarCtx.drag = { x: e.clientX, y: e.clientY };
      clampAvatarCrop();
      drawAvatarCrop();
    });
    const endDrag = () => { avatarCtx.drag = null; };
    cv?.addEventListener('pointerup', endDrag);
    cv?.addEventListener('pointercancel', endDrag);
    $('#avatar-zoom')?.addEventListener('input', () => {
      if (!avatarCtx.src) return;
      clampAvatarCrop();
      drawAvatarCrop();
    });
    $('#btn-avatar-make')?.addEventListener('click', makeComicAvatar);
    $('#btn-avatar-retry')?.addEventListener('click', () => showAvatarStep('crop'));
    $('#btn-avatar-cancel')?.addEventListener('click', closeAvatarModal);
    $('#btn-avatar-keep')?.addEventListener('click', closeAvatarModal);
    $('#btn-avatar-use')?.addEventListener('click', () => {
      const u = activeUser();
      if (!u || !avatarCtx.result) return;
      saveExplorerAvatar(u.id, avatarCtx.result);
      closeAvatarModal();
      refreshAfterProfileChange();
      refreshAvatarButtons();
    });
  }

  function closeSwitcher() {
    $('#switcher-modal')?.classList.add('hidden');
    if (switcherModalOpener && switcherModalOpener.focus) {
      try { switcherModalOpener.focus(); } catch (_) { /* ignore */ }
    }
    switcherModalOpener = null;
  }

  function openSwitcher() {
    const modal = $('#switcher-modal');
    if (!modal) return;
    switcherModalOpener = document.activeElement;
    const list = $('#switcher-list');
    const users = Storage.listUsers(store);
    list.innerHTML = users.map(u => {
      const t = ageTracks()[u.trackId];
      return `<button type="button" class="user-card" data-switch-id="${escapeAttr(u.id)}">
        ${avatarSpanHtml(u)}
        <span class="user-card-text">
          <strong>${escapeHtml(u.displayName)}</strong>
          <span class="muted">${escapeHtml(t ? t.label : '')}</span>
        </span>
      </button>`;
    }).join('');
    $$('[data-switch-id]', list).forEach(btn => {
      btn.addEventListener('click', () => {
        Storage.setActiveUser(store, btn.dataset.switchId);
        store = Storage.loadStore();
        syncProgressFromStore();
        closeSwitcher();
        showScreen('screen-landing');
        renderLanding();
      });
    });
    modal.classList.remove('hidden');
    ($('[data-switch-id]', list) || $('#btn-close-switcher'))?.focus();
  }

  function wireNav() {
    $('#btn-start')?.addEventListener('click', () => {
      requireUserThen(() => {
        syncProgressFromStore();
        if (isMathSubject() && !progress.diagnosticDone) startDiagnostic();
        else renderHub();
      });
    });
    $('#btn-continue')?.addEventListener('click', () => {
      requireUserThen(() => continueAdventure());
    });
    $('#btn-to-hub')?.addEventListener('click', () => requireUserThen(renderHub));
    $('#btn-parent-print')?.addEventListener('click', () => printParentSummary());
    $('#btn-parent-json')?.addEventListener('click', () => downloadParentJson());

    $('#btn-diag-to-hub')?.addEventListener('click', () => requireUserThen(renderHub));
    $('#btn-open-math')?.addEventListener('click', () => openSubjectLab('math'));
    $('#btn-open-physics')?.addEventListener('click', () => openSubjectLab('physics'));
    $('#btn-open-arcade')?.addEventListener('click', () => requireUserThen(renderArcade));
    $('#btn-open-space')?.addEventListener('click', () => renderSpace());
    $('#btn-open-data-lab')?.addEventListener('click', () => renderDataLab());
    $$('[data-progress-subject]').forEach(btn => {
      btn.addEventListener('click', () => switchSubject(btn.dataset.progressSubject));
    });
    $$('[data-nav]').forEach(btn => {
      btn.addEventListener('click', () => {
        const t = btn.dataset.nav;
        if (t === 'landing') { showScreen('screen-landing'); renderLanding(); }
        else if (t === 'math') openSubjectLab('math');
        else if (t === 'physics') openSubjectLab('physics');
        else if (t === 'hub') requireUserThen(renderHub);
        else if (t === 'progress') requireUserThen(renderProgress);
        else if (t === 'space') renderSpace();
        else if (t === 'data') renderDataLab();
        else if (t === 'arcade') requireUserThen(renderArcade);
      });
    });
    $('#btn-reset')?.addEventListener('click', () => {
      const u = activeUser();
      if (!u) return;
      const track = activeTrack();
      if (!track) return;
      const subLabel = Subjects.get(activeSubjectId()).label;
      if (confirm(`Reset ${u.displayName}'s ${subLabel} progress on ${track.label} only? Other subjects, tracks & explorers stay safe.`)) {
        progress = Storage.resetTrackProgress(store, u.id, activeTrackId(), activeSubjectId());
        store = Storage.loadStore();
        syncProgressFromStore();
        renderProgress();
      }
    });
    $('#btn-delete-user')?.addEventListener('click', () => {
      const u = activeUser();
      if (!u) return;
      deleteExplorerById(u.id);
    });
    $('#btn-reset-all-explorers')?.addEventListener('click', () => resetAllExplorers());
    $('#user-chip')?.addEventListener('click', openSwitcher);
    $('#btn-close-switcher')?.addEventListener('click', closeSwitcher);
    $('#switcher-modal')?.addEventListener('click', (e) => {
      if (e.target.id === 'switcher-modal') closeSwitcher();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const avatarModal = $('#avatar-modal');
      if (avatarModal && !avatarModal.classList.contains('hidden')) {
        closeAvatarModal();
        return;
      }
      const switcherModal = $('#switcher-modal');
      if (switcherModal && !switcherModal.classList.contains('hidden')) {
        closeSwitcher();
      }
    });
    wireComicAvatar();
    const goHome = () => {
      showScreen('screen-landing');
      renderLanding();
    };
    const logoEl = $('.logo');
    logoEl?.addEventListener('click', goHome);
    logoEl?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        goHome();
      }
    });

    $('#btn-speech-toggle')?.addEventListener('click', () => toggleSpeech());
    $('#btn-speech-replay')?.addEventListener('click', () => Einstein.replayLast());
    $('#btn-speech-speed')?.addEventListener('click', () => cycleSpeechSpeed());

    $('#btn-export-all')?.addEventListener('click', () => exportAllProfiles());
    $('#btn-import-profiles')?.addEventListener('click', () => {
      const input = $('#input-import-profiles');
      if (input) {
        input.value = '';
        input.click();
      }
    });
    $('#input-import-profiles')?.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) importProfilesFromFile(file);
    });
  }

  function exportAllProfiles() {
    store = Storage.loadStore();
    const payload = Storage.exportAllProfiles(store);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 10);
    a.href = URL.createObjectURL(blob);
    a.download = `mathletes-profiles-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  function importProfilesFromFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = Storage.parseImportPayload(String(reader.result || ''));
        const userCount = Object.keys(data.users || {}).length;
        if (!userCount) {
          alert('That file has no explorer profiles.');
          return;
        }
        const mode = confirm(
          `Import ${userCount} explorer profile(s) from "${file.name}"?\n\n` +
          'OK = MERGE with this device (recommended).\n' +
          'Cancel = stop (or use Replace on the next prompt).\n\n' +
          'Merge keeps newer updatedAt / lesson lastAt on conflicts. This is a file handoff — not cloud sync.'
        );
        if (mode) {
          const { store: next, stats } = Storage.mergeImportedStore(store, data);
          store = next;
          syncProgressFromStore();
          syncSpeechFromStore();
          alert(`Merge complete: ${stats.added} added, ${stats.merged} merged.`);
          renderProgress();
          updateHeaderUser();
          return;
        }
        const replace = confirm(
          'REPLACE ALL profiles on THIS device with the file?\n\n' +
          'This deletes current explorers on this browser origin and cannot be undone (unless you exported first).\n\n' +
          'OK = replace all. Cancel = do nothing.'
        );
        if (!replace) return;
        const really = confirm("Final confirm: wipe this device's Mathletes profiles and load the file?");
        if (!really) return;
        store = Storage.replaceAllFromImport(data);
        syncProgressFromStore();
        syncSpeechFromStore();
        alert('Replace-all complete. Profiles loaded from file.');
        showScreen('screen-landing');
        renderLanding();
      } catch (err) {
        alert('Import failed: ' + (err && err.message ? err.message : String(err)));
      }
    };
    reader.onerror = () => alert('Could not read that file.');
    reader.readAsText(file);
  }

  async function boot() {
    const wantSpace = location.hash === '#space'; // back link from cosmos/ (read before showScreen clears it)
    const wantData = location.hash === '#data';   // back link from data-lab/
    try {
      // X2: lazy subject packs — only data/subjects/math.json (+ the active subject's pack) is fetched
      store = Storage.loadStore();
      curriculum = await Subjects.loadCurriculum(Storage.getActiveSubject(store));
      if (!Object.keys(ageTracks()).length) throw new Error('Curriculum missing tracks');
    } catch (err) {
      document.body.innerHTML = `
        <div class="app"><div class="comic-panel">
          <h1 class="panel-title">Oops!</h1>
          <p style="font-weight:700;">Could not load the lessons (data/subjects/). Please serve this site over HTTP
          (not file://). Try: <code>python3 -m http.server 8080</code> from the project folder.</p>
          <p style="margin-top:0.5rem;opacity:0.7">${escapeHtml(String(err))}</p>
        </div></div>`;
      return;
    }
    store = Storage.loadStore();
    syncProgressFromStore();
    syncSpeechFromStore();
    wireStudentMirror();
    refreshStudentCast('idle');
    wireNav();
    renderLanding();
    showScreen('screen-landing');
    if (wantSpace) renderSpace();
    else if (wantData) renderDataLab();
  }

  document.addEventListener('DOMContentLoaded', boot);
})();

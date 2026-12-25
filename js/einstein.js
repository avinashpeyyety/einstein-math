/* Einstein comic teacher — Imagine expression panels + optional Web Speech read-aloud */
const Einstein = {
  states: ['idle', 'explain', 'cheer', 'think'],
  panelBase: 'assets/panels/',
  _speechEnabled: false,
  _speechRate: 0.95,
  _lastSpoken: '',
  _utterance: null,

  panelSrc(state) {
    const s = this.states.includes(state) ? state : 'idle';
    return this.panelBase + s + '.png';
  },

  mount(el, state = 'idle') {
    if (!el) return;
    const s = this.states.includes(state) ? state : 'idle';
    el.classList.add('einstein-stage');
    el.innerHTML =
      '<img class="einstein-panel" src="' +
      this.panelSrc(s) +
      '" alt="Einstein" width="200" height="267" decoding="async" />';
    this.setState(el, s);
  },

  setState(el, state) {
    if (!el) return;
    this.states.forEach((x) => el.classList.remove('state-' + x));
    const s = this.states.includes(state) ? state : 'idle';
    el.classList.add('state-' + s);
    const img = el.querySelector('.einstein-panel');
    if (img) {
      const next = this.panelSrc(s);
      if (!img.getAttribute('src') || !img.getAttribute('src').endsWith('/' + s + '.png')) {
        img.setAttribute('src', next);
      }
    }
  },

  setSpeechEnabled(on) {
    this._speechEnabled = !!on;
    if (!this._speechEnabled) this.cancelSpeech();
  },

  isSpeechEnabled() {
    return !!this._speechEnabled;
  },

  speechSupported() {
    return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance === 'function';
  },

  cancelSpeech() {
    try {
      if (this.speechSupported()) window.speechSynthesis.cancel();
    } catch (_) { /* Safari quirks */ }
    this._utterance = null;
  },

  /** Strip UI-ish punctuation noise and verbalize math symbols for kid-friendly TTS */
  _cleanForSpeech(text) {
    const FRAC_DENOMS = {
      2: ['half', 'halves'],
      3: ['third', 'thirds'],
      4: ['fourth', 'fourths'],
      5: ['fifth', 'fifths'],
      6: ['sixth', 'sixths'],
      7: ['seventh', 'sevenths'],
      8: ['eighth', 'eighths'],
      9: ['ninth', 'ninths'],
      10: ['tenth', 'tenths']
    };
    const speakFrac = (numStr, denStr) => {
      const num = parseInt(numStr, 10);
      const den = parseInt(denStr, 10);
      const words = FRAC_DENOMS[den];
      if (words) return (num === 1 ? 'one' : num) + ' ' + (num === 1 ? words[0] : words[1]);
      return num + ' over ' + den;
    };

    let s = String(text || '').replace(/[★⚡⏱→←]/g, ' ');

    // Negative sign: − or - at start or after an operator, "(", "=", comparison, comma, or space, directly before a digit
    s = s.replace(/(^|[+\-\u2212×÷=≠≤≥<>(,\s])[\u2212-](?=\d)/g, (_, pre) => (pre === '(' ? '(negative ' : pre + ' negative '));

    // Mixed numbers (e.g. "1 3/4" -> "1 and 3 fourths") — skip URLs/paths/dates
    s = s.replace(/(^|[^/.\w])(\d+)\s+(\d+)\/(\d+)(?![/.\w])/g, (_, pre, whole, n, d) => pre + whole + ' and ' + speakFrac(n, d));

    // Simple fractions (e.g. "3/4" -> "3 fourths", "7/12" -> "7 over 12") — skip URLs/paths/dates
    s = s.replace(/(^|[^/.\w])(\d+)\/(\d+)(?![/.\w])/g, (_, pre, n, d) => pre + speakFrac(n, d));

    // Subtraction: − or - between numbers/parentheses/variables (preserves hyphenated words like "well-known")
    s = s.replace(/(\d|\))\s*[\u2212-]\s*(?=\d|\(|negative\b)/g, '$1 minus ');
    s = s.replace(/(\b[a-zA-Z]\b|\d|\))\s+[\u2212-]\s+(?=\d|\(|negative\b|\b[a-zA-Z]\b)/g, '$1 minus ');
    s = s.replace(/\u2212/g, ' minus ');

    // Comparison & arithmetic symbols
    s = s
      .replace(/≠/g, ' is not equal to ')
      .replace(/≤/g, ' is less than or equal to ')
      .replace(/≥/g, ' is greater than or equal to ')
      .replace(/</g, ' is less than ')
      .replace(/>/g, ' is greater than ')
      .replace(/=/g, ' equals ')
      .replace(/×/g, ' times ')
      .replace(/÷/g, ' divided by ')
      .replace(/\+/g, ' plus ')
      .replace(/%(?=\s|[.,!?;:]|$)/g, ' percent')
      .replace(/%/g, ' percent ');

    return s.replace(/\s+/g, ' ').trim();
  },

  speakAloud(text, opts = {}) {
    if (!this._speechEnabled && !opts.force) return;
    if (!this.speechSupported()) return;
    const cleaned = this._cleanForSpeech(text);
    if (!cleaned) return;
    try {
      this.cancelSpeech();
      const u = new SpeechSynthesisUtterance(cleaned);
      u.rate = typeof opts.rate === 'number' ? opts.rate : (typeof this._speechRate === 'number' ? this._speechRate : 0.95);
      u.pitch = 1;
      u.volume = 1;
      this._utterance = u;
      this._lastSpoken = cleaned;
      window.speechSynthesis.speak(u);
    } catch (_) {
      /* graceful no-op */
    }
  },

  replayLast() {
    if (this._lastSpoken) this.speakAloud(this._lastSpoken, { force: true });
  },

  speak(bubbleEl, text, variant) {
    if (!bubbleEl) return;
    bubbleEl.textContent = text;
    bubbleEl.classList.remove('correction', 'success');
    if (variant === 'correction') bubbleEl.classList.add('correction');
    if (variant === 'success') bubbleEl.classList.add('success');
    // Auto-speak when bubble text changes if read-aloud is on
    this.speakAloud(text);
  },

  pow(anchorEl, word = 'POW!') {
    if (!anchorEl) return;
    const rect = anchorEl.getBoundingClientRect();
    const pow = document.createElement('div');
    pow.className = 'pow';
    pow.textContent = word;
    pow.style.left = rect.left + rect.width * 0.5 + window.scrollX - 20 + 'px';
    pow.style.top = rect.top + window.scrollY + 'px';
    pow.style.position = 'absolute';
    document.body.appendChild(pow);
    setTimeout(() => pow.remove(), 700);
  },
};

window.Einstein = Einstein;

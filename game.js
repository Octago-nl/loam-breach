/* Loam Breach — game.js
 * A self-contained, guaranteed-playable dig/gravity-physics puzzle (genome: loam-breach):
 * dig tunnels through soft earth, bank a glowing-ore quota before a draining countdown,
 * push loose rock chunks sideways, and stay ahead of a roaming hazard-grub — all while rock
 * chunks ROLL down the slopes you carve (a momentum/rolling physics model, NOT a simple
 * vertical drop-and-crush). Reach the gate once quota is hit to advance to a denser cavern.
 *
 * INTEGRATES the shared Octagonal engine/beacon + the reusable engine/arcade-controls.js deck
 * AND the shared engine/retro-visual.js console-generation module (cr-retro-visual-gen-0006),
 * but NEVER depends on any of them for the core loop — the cabinet plays (in a degraded,
 * flat-color look) even if the engine/deck/retro-visual fail to load.
 *
 * C64-GENERATION VISUAL PIPELINE (the point of this cartridge): the whole dig-field is drawn
 * into a small low-res OCTAGO_RETRO.pixel.createChunkyBuffer(...) canvas, ordered-dither +
 * palette-quantized in place with OCTAGO_RETRO.pixel.ditherQuantize(...,{palette:"c64"}), then
 * nearest-neighbor upscaled back onto the main canvas via chunky.blit(...). That single pass
 * (chunky pixels + Bayer dither at the quantization boundary) is the "reads as C64" cue.
 *
 * TRADEMARK-SAFE: original title/slug; "Boulder Dash" (or any other mark) never appears in any
 * shipped string/asset. The mechanic is described generically ("dig/gravity puzzle", "rolling
 * rock chunks", "hazard-grub") and diverges ≥2 signature mechanics from the genre-founding combo
 * per the genome's `divergence` field (rolling-slope rock physics + a hunting, non-spreading
 * grub — no falling-and-crushing drop timer, no organism-spread hazard).
 */
(function () {
  "use strict";

  /* ---- Cartridge integration (all guarded — missing engine = no-op, never a crash) ---- */
  var SLUG = "loam-breach";
  var Beacon = (window.OCTAGO_BEACON && typeof window.OCTAGO_BEACON.emit === "function")
    ? window.OCTAGO_BEACON : { emit: function () {} };
  var Meta = (window.OCTAGO && window.OCTAGO.meta) || null;   // meta-layer lives at OCTAGO.meta
  var VARIANT = "A";
  // Boot the beacon ourselves: this cabinet does NOT call OCTAGO.boot(), so nothing else inits the
  // beacon — without this, emit() only buffers and never POSTs.
  if (window.OCTAGO_BEACON && window.OCTAGO_BEACON.init) {
    window.OCTAGO_BEACON.init({ collector: window.OCTAGO_COLLECTOR || "", key: window.OCTAGO_KEY || "octagonl-pub-1", entity: "slug", slug: SLUG });
  }
  function emit(event, value, unit, dims) {
    try {
      Beacon.emit(event, {
        entity: SLUG, value: value == null ? 1 : value, unit: unit || "count",
        dims: Object.assign({ variant: VARIANT, slug: SLUG }, dims || {})
      });
    } catch (e) {}
  }

  /* ---- live error telemetry (the template pattern for every game) ----------------------
   * The rAF loop is wrapped and BOTH global error hooks funnel through emit("error", ...) (the
   * only error verb in the 17-event vocab). Guarded so the reporter itself can never throw. QA
   * (?debug=1) can read errorCount() as evidence.
   */
  var _errCount = 0, _lastErr = null;
  function emitError(msg, src) {
    _errCount++;
    _lastErr = { msg: String(msg == null ? "" : msg), src: String(src == null ? "" : src) };
    try { emit("error", 1, "count", { msg: _lastErr.msg.slice(0, 120), src: _lastErr.src.slice(0, 60) }); } catch (e) {}
  }
  addEventListener("error", function (e) {
    try { emitError((e && e.message) || "error", ((e && e.filename) || "") + ":" + ((e && e.lineno) || 0)); } catch (_) {}
  });
  addEventListener("unhandledrejection", function (e) {
    try { var r = e && e.reason; emitError((r && r.message) || String(r || "rejection"), "promise"); } catch (_) {}
  });

  function xp(n) {
    try {
      if (Meta && Meta.awardXp) { Meta.awardXp(n); return; }
      if (Meta && Meta.addXP) { Meta.addXP(n); return; }
    } catch (e) {}
    emit("xp_earn", n, "count");
  }

  var reduce = false;
  try { reduce = matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) {}

  /* ---- shared console-generation module (retro-visual.js), guarded everywhere ----------- */
  var RETRO = window.OCTAGO_RETRO || null;

  /* ---- house-anchored fallback palette (used verbatim if retro-visual failed to load) ----
   * Mirrors engine.js's synthwave hexes AND the shape retro-visual's own PAL_C64 builds
   * (void, dim, crimson, 4-step cyan ramp, 4-step magenta ramp, 4-step gold ramp, ink) so the
   * degraded no-module render path stays visually on-brand instead of going generic gray.
   */
  var FALLBACK_C64 = [
    "#0b0420", "#6a4b8a", "#ff2a6d",
    "#123a4a", "#0f6b86", "#1fb6d6", "#31e0ff",
    "#4a1240", "#8a1f6a", "#c9299c", "#ff2fb9",
    "#5a3a10", "#8a5c1a", "#c98a28", "#ffcc33",
    "#f5e6ff"
  ];
  var C64PAL = (function () {
    try { if (RETRO && RETRO.palette && RETRO.palette.get) return RETRO.palette.get("c64"); } catch (e) {}
    return FALLBACK_C64.slice();
  })();
  // Named indices into C64PAL (documented, not magic — see retro-visual.js PAL_C64 layout).
  var PAL = {
    VOID: C64PAL[0], DIM: C64PAL[1], CRIMSON: C64PAL[2],
    CYAN0: C64PAL[3], CYAN1: C64PAL[4], CYAN2: C64PAL[5], CYAN3: C64PAL[6],
    MAG0: C64PAL[7], MAG1: C64PAL[8], MAG2: C64PAL[9], MAG3: C64PAL[10],
    GOLD0: C64PAL[11], GOLD1: C64PAL[12], GOLD2: C64PAL[13], GOLD3: C64PAL[14],
    INK: C64PAL[15]
  };
  function shade(hex, t) {
    try { if (RETRO && RETRO.palette && RETRO.palette.shade) return RETRO.palette.shade(hex, t); } catch (e) {}
    return hex; // degraded no-op — still renders, just without the extra highlight
  }

  /* ---- procedural WebAudio SFX — SID-3-voice via retro-visual, with a tiny fallback ------
   * NO sampled audio; every voice is generated at call time. The SID preset (audio.sid3) slots
   * into THIS game's own AudioContext/master gain (never a second context), per retro-visual's
   * documented contract. If retro-visual failed to load, a minimal local oscillator fallback
   * keeps SFX working (degraded timbre, same cues) so the cabinet is never silent-broken.
   */
  var Sound = (function () {
    var ctx = null, master = null, muted = false, sid = null;
    try { muted = localStorage.getItem("oct.loam-breach.muted") === "1"; } catch (e) {}
    var VOL = 0.5;
    function ensure() {
      if (ctx) return ctx;
      try {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ctx = new AC();
        master = ctx.createGain();
        master.gain.value = muted ? 0 : VOL;
        master.connect(ctx.destination);
        try { if (RETRO && RETRO.audio && RETRO.audio.sid3) sid = RETRO.audio.sid3(ctx, master); } catch (e2) { sid = null; }
      } catch (e) { ctx = null; }
      return ctx;
    }
    function unlock() { var c = ensure(); if (c && c.state === "suspended") { try { c.resume(); } catch (e) {} } }
    // fallback voice (only used if sid3 is unavailable)
    function fbTone(type, f0, dur, opts) {
      if (muted) return; var c = ensure(); if (!c) return;
      opts = opts || {}; var t0 = c.currentTime, d = dur || 0.1;
      var osc = c.createOscillator(), g = c.createGain();
      osc.type = type; osc.frequency.setValueAtTime(f0, t0);
      if (opts.slideTo != null) { try { osc.frequency.exponentialRampToValueAtTime(Math.max(1, opts.slideTo), t0 + d); } catch (e) {} }
      var peak = opts.gain == null ? 0.26 : opts.gain;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(peak, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
      osc.connect(g); g.connect(master);
      osc.start(t0); osc.stop(t0 + d + 0.02);
    }
    function fbNoise(dur, gain) {
      if (muted) return; var c = ensure(); if (!c) return;
      var t0 = c.currentTime, n = Math.max(1, Math.floor(c.sampleRate * (dur || 0.1)));
      var buf = c.createBuffer(1, n, c.sampleRate), data = buf.getChannelData(0);
      for (var i = 0; i < n; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / n);
      var src = c.createBufferSource(); src.buffer = buf;
      var g = c.createGain(); g.gain.value = gain == null ? 0.18 : gain;
      src.connect(g); g.connect(master); src.start(t0);
    }
    function square(f0, dur, opts) { if (muted) return; var c = ensure(); if (!c) return; try { if (sid) return sid.square(f0, dur, opts); } catch (e) {} fbTone("square", f0, dur, opts); }
    function triangle(f0, dur, opts) { if (muted) return; var c = ensure(); if (!c) return; try { if (sid) return sid.triangle(f0, dur, opts); } catch (e) {} fbTone("triangle", f0, dur, opts); }
    function noise(dur, opts) { if (muted) return; var c = ensure(); if (!c) return; opts = opts || {}; try { if (sid) return sid.noise(dur, opts); } catch (e) {} fbNoise(dur, opts.gain); }
    function filterSweep(type, f0, dur, f1From, f1To, opts) {
      if (muted) return; var c = ensure(); if (!c) return;
      try { if (sid) return sid.filterSweep(type, f0, dur, f1From, f1To, opts); } catch (e) {}
      fbTone(type || "square", f0, dur, opts); // degraded: no filter, still audible
    }
    function arp(freqs, step, type) {
      if (muted) return;
      for (var i = 0; i < freqs.length; i++) {
        (function (f, d) { setTimeout(function () { triangle(f, step * 1.6, { gain: 0.24 }); }, d * 1000); })(freqs[i], step * i);
      }
    }
    var SFX = {
      dig:    function () { square(230, 0.05, { gain: 0.13, slideTo: 140 }); },
      ore:    function () { filterSweep("square", 520, 0.22, 420, 2000, { gain: 0.24 }); },
      push:   function () { noise(0.10, { gain: 0.16 }); },
      roll:   function () { noise(0.06, { gain: 0.08 }); },
      bump:   function () { square(150, 0.05, { gain: 0.10, slideTo: 110 }); },
      warn:   function () { square(380, 0.045, { gain: 0.055, slideTo: 320 }); },
      unlock: function () { filterSweep("square", 300, 0.42, 220, 1700, { gain: 0.26 }); },
      crush:  function () { noise(0.14, { gain: 0.24 }); square(90, 0.14, { gain: 0.20, slideTo: 46 }); },
      hurt:   function () { triangle(220, 0.26, { gain: 0.24, slideTo: 76 }); },
      clear:  function () { arp([523, 659, 784, 988], 0.08, "triangle"); },
      level:  function () { arp([392, 523, 659], 0.07, "triangle"); },
      over:   function () { arp([392, 330, 262, 196], 0.16, "square"); }
    };
    return {
      unlock: unlock,
      play: function (name, opts) { try { if (SFX[name]) SFX[name](opts); } catch (e) {} },
      state: function () { return ctx ? ctx.state : "none"; },
      isMuted: function () { return muted; },
      hasSid: function () { return !!sid; },
      toggle: function () {
        muted = !muted;
        try { localStorage.setItem("oct.loam-breach.muted", muted ? "1" : "0"); } catch (e) {}
        if (master) master.gain.value = muted ? 0 : VOL;
        if (!muted) unlock();
        return muted;
      }
    };
  })();

  /* ---- deterministic RNG (mulberry32) — reproducible cavern layout per level+run seed ---- */
  var _seed = 0x9e3779b9;
  function seedRng(n) { _seed = (0x9e3779b9 ^ (n * 2654435761)) >>> 0; }
  function rng() {
    _seed |= 0; _seed = (_seed + 0x6D2B79F5) | 0;
    var t = Math.imul(_seed ^ (_seed >>> 15), 1 | _seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function ri(n) { return (rng() * n) | 0; }

  /* ---- dig-field geometry ---------------------------------------------------------------- */
  var cvs = document.getElementById("game"), ctx = cvs.getContext("2d");
  var W = cvs.width, H = cvs.height;        // 480 x 600
  var COLS = 16, ROWS = 20, CELL = 30;      // 480 x 600 exactly
  var CHUNK_SCALE = 5;                      // 480/5=96, 600/5=120 — CELL/scale=6, exact, no seams
  var TILE_LR = CELL / CHUNK_SCALE;         // 6px per tile in the low-res buffer

  // Tile codes: 'B' bedrock (wall), 'D' dirt, 'O' ore-dirt, '.' tunnel, 'L' gate-locked, 'X' gate-open.
  function inBounds(r, c) { return r >= 0 && r < ROWS && c >= 0 && c < COLS; }

  var chunky = null;
  try { if (RETRO && RETRO.pixel && RETRO.pixel.createChunkyBuffer) chunky = RETRO.pixel.createChunkyBuffer(W, H, CHUNK_SCALE); } catch (e) { chunky = null; }

  /* ---- DOM refs ------------------------------------------------------------------------- */
  var els = {
    score: document.getElementById("score"), best: document.getElementById("best"),
    level: document.getElementById("level"), lives: document.getElementById("lives"),
    ore: document.getElementById("ore"), timeleft: document.getElementById("timeleft"),
    overlay: document.getElementById("overlay"), title: document.getElementById("title"),
    tag: document.getElementById("tag"), start: document.getElementById("start"),
    shareWrap: document.getElementById("share-wrap"), share: document.getElementById("share"),
    status: document.getElementById("a11y-status"), metaProgress: document.getElementById("meta-progress")
  };

  var best = +(localStorage.getItem("oct.loam-breach.best") || 0);
  if (els.best) els.best.textContent = best;
  var FLAGS = null, sessionStartTs = Date.now(), interstitialShown = 0;

  /* ---- beat-my-score deep link (?s=&p=) ------------------------------------------------- */
  var q = new URLSearchParams(location.search);
  var rivalScore = +q.get("s") || 0, rival = q.get("p") || "";

  /* ---- flags.json → monetization slots -------------------------------------------------- */
  fetch("./flags.json").then(function (r) { return r.json(); }).then(function (f) {
    FLAGS = f;
    var slots = (f && f.slots) || {};
    VARIANT = (f && f.experiment && f.experiment.variant) || "A";
    Object.keys(slots).forEach(function (k) {
      var on = slots[k] && slots[k].on;
      var el = document.querySelector('[data-slot="' + k + '"]');
      if (el && on) {
        el.classList.add("on");
        if (k === "cabinet_banner") emit("ad_impression", 1, "count", { network: (slots[k].network || "house") });
        if (k === "insert_coin_jar") {
          el.href = "https://ko-fi.com/octagonal";        // hosted checkout — zero server
          el.addEventListener("click", function () {
            emit("coin_insert", 1, "count");
            emit("checkout_step", 1, "count", { step: "jar_click" });
          });
        }
      }
    });
  }).catch(function () {/* flags optional */ });

  /* ---- arcade control deck (engine/arcade-controls.js) ----------------------------------
   * A single dpad: each direction either digs (into dirt/ore), moves (into a dug tunnel),
   * or pushes a rock sideways. No separate action button — the genome specifies dpad dig/move.
   */
  var deck = null;
  (function mountDeck() {
    try {
      var mountEl = document.getElementById("controls");
      if (mountEl && window.ArcadeControls) {
        deck = window.ArcadeControls.mount({
          mount: mountEl, theme: "synthwave",
          layout: [
            { id: "dig", type: "dpad", side: "center", label: "DIG / MOVE",
              keys: { up: ["ArrowUp", "KeyW"], down: ["ArrowDown", "KeyS"], left: ["ArrowLeft", "KeyA"], right: ["ArrowRight", "KeyD"] } }
          ]
        });
      }
    } catch (e) { deck = null; }
  })();

  /* ---- difficulty curve (gentle→gauntlet) ------------------------------------------------
   * QA (first-submit FAIL, fun 0.74/eng 6.5): cavern 1 was NOT gentle — 13 rocks packed into
   * the small starting grid, with almost no telegraph, crushed 5/5 bots within 1-6s. Quota and
   * the countdown had huge slack (never the bottleneck), so the fix is density + reaction time
   * on level 1 specifically, NOT overall pacing. Level 1 is hand-capped low; the level>=2 ramp
   * is untouched (still `10 + level*3`, capped 64) so the promised gentle→gauntlet curve holds.
   */
  var LEVEL1_ROCK_COUNT = 7;   // was 13 (10 + 1*3) — QA root cause; ~half density on the tutorial cavern
  function paramsFor(level) {
    return {
      quota: Math.min(46, 8 + level * 2),
      timeLimit: Math.max(42, 92 - level * 4),
      rockCount: level <= 1 ? LEVEL1_ROCK_COUNT : Math.min(64, 10 + level * 3),
      bedrockClusters: Math.min(10, 1 + Math.floor(level / 2)),
      grubCount: Math.min(4, 1 + Math.floor(level / 3)),
      grubIntervalMs: Math.max(150, 620 - level * 32)
    };
  }
  var ROCK_TICK_MS = 130;      // rock physics cadence (density scales with level, not this)
  // Telegraph/settle beat (QA fix #1 + #2): a RESTING rock that just became free to move (e.g. the
  // player dug the tile that opens its fall/roll path) wobbles in place for ROCK_WOBBLE_MS before
  // it actually moves, instead of moving the very next 130ms tick. That's the reaction window QA's
  // bots didn't have. A rock already mid-fall/roll (momentum chain) is NOT re-telegraphed each tick
  // — it's already visibly moving, so the escalation pacing for level 2+ is untouched.
  var ROCK_WOBBLE_MS = 240;
  var WIN_LEVEL = 10;          // capstone depth — clearing this cavern's gate is BREACH COMPLETE
  var MOVE_FIRST_MS = 170, MOVE_REPEAT_MS = 108;   // hold-to-repeat dig/move cadence
  var ORE_PTS = 55, GRUB_CRUSH_PTS = 160;

  /* ---- state ---------------------------------------------------------------------------- */
  var S = null;
  var particles = [], shake = 0;

  function rockAt(r, c) {
    if (!S) return null;
    for (var i = 0; i < S.rocks.length; i++) if (S.rocks[i].r === r && S.rocks[i].c === c) return S.rocks[i];
    return null;
  }
  function grubAt(r, c) {
    if (!S) return null;
    for (var i = 0; i < S.grubs.length; i++) if (S.grubs[i].r === r && S.grubs[i].c === c) return S.grubs[i];
    return null;
  }
  function cellPassableForRock(r, c) { return inBounds(r, c) && S.grid[r][c] === "."; }
  function cellFreeForRock(r, c) { return cellPassableForRock(r, c) && !rockAt(r, c); }

  /* ---- cavern generation ----------------------------------------------------------------- */
  function buildCavern(level, runSeed) {
    seedRng((runSeed ^ (level * 2654435761)) >>> 0);
    var p = paramsFor(level);
    var grid = [];
    for (var r = 0; r < ROWS; r++) {
      var row = [];
      for (var c = 0; c < COLS; c++) row.push((r === 0 || r === ROWS - 1 || c === 0 || c === COLS - 1) ? "B" : "D");
      grid.push(row);
    }
    var used = {}; function key(r, c) { return r + "," + c; }
    function mark(r, c) { used[key(r, c)] = true; }
    function isUsed(r, c) { return !!used[key(r, c)]; }

    var spawnR = 2, spawnC = 2, gateR = ROWS - 3, gateC = COLS - 3;
    // carve the spawn pocket so the digger never starts buried
    for (var pr = spawnR - 1; pr <= spawnR + 1; pr++) for (var pc = spawnC - 1; pc <= spawnC + 1; pc++) {
      if (inBounds(pr, pc) && grid[pr][pc] !== "B") { grid[pr][pc] = "."; mark(pr, pc); }
    }
    grid[gateR][gateC] = "L"; mark(gateR, gateC);

    function randInterior() {
      for (var tries = 0; tries < 400; tries++) {
        var r = 1 + ri(ROWS - 2), c = 1 + ri(COLS - 2);
        if (grid[r][c] === "D" && !isUsed(r, c)) return [r, c];
      }
      return null;
    }

    // interior bedrock clusters (small blobs — "tighter slopes" as level rises)
    for (var b = 0; b < p.bedrockClusters; b++) {
      var spot = randInterior(); if (!spot) break;
      var br = spot[0], bc = spot[1];
      grid[br][bc] = "B"; mark(br, bc);
      if (rng() < 0.7 && inBounds(br, bc + 1) && grid[br][bc + 1] === "D" && !isUsed(br, bc + 1)) { grid[br][bc + 1] = "B"; mark(br, bc + 1); }
      if (rng() < 0.5 && inBounds(br + 1, bc) && grid[br + 1][bc] === "D" && !isUsed(br + 1, bc)) { grid[br + 1][bc] = "B"; mark(br + 1, bc); }
    }
    // ore veins (a little slack above quota so there's real route choice)
    var oreCount = p.quota + 6;
    for (var o = 0; o < oreCount; o++) {
      var os = randInterior(); if (!os) break;
      grid[os[0]][os[1]] = "O"; mark(os[0], os[1]);
    }
    // rock chunks — embedded in tiny natural pockets (grid cell '.'); the surrounding dirt is
    // still solid, so the player has to dig it open before the rock's slope physics matter
    var rocks = [];
    for (var k = 0; k < p.rockCount; k++) {
      var rs = randInterior(); if (!rs) break;
      grid[rs[0]][rs[1]] = "."; mark(rs[0], rs[1]);
      rocks.push({ r: rs[0], c: rs[1], falling: false, rollDir: 0, momentum: 0, wobble: 0, animT: 0, animFromR: rs[0], animFromC: rs[1] });
    }
    // hazard-grubs — dormant in their own den pocket until the player digs a tunnel to them
    var grubs = [];
    for (var g = 0; g < p.grubCount; g++) {
      var gs = null;
      for (var t2 = 0; t2 < 400; t2++) {
        var cand = randInterior();
        if (cand && (Math.abs(cand[0] - spawnR) + Math.abs(cand[1] - spawnC)) > 6) { gs = cand; break; }
      }
      if (!gs) gs = randInterior();
      if (!gs) break;
      grid[gs[0]][gs[1]] = "."; mark(gs[0], gs[1]);
      grubs.push({ r: gs[0], c: gs[1], lastR: -1, lastC: -1, acc: rng() * p.grubIntervalMs, pulse: 0 });
    }

    return {
      grid: grid, rocks: rocks, grubs: grubs,
      spawnR: spawnR, spawnC: spawnC, gateR: gateR, gateC: gateC,
      quota: p.quota, timeLimit: p.timeLimit, grubIntervalMs: p.grubIntervalMs
    };
  }

  function newCavern(level) {
    var cav = buildCavern(level, S ? S.runSeed : ((Date.now() ^ 0x5bd1e995) >>> 0));
    S.level = level;
    S.grid = cav.grid; S.rocks = cav.rocks; S.grubs = cav.grubs;
    S.spawnR = cav.spawnR; S.spawnC = cav.spawnC; S.gateR = cav.gateR; S.gateC = cav.gateC;
    S.quota = cav.quota; S.timeLimit = cav.timeLimit; S.grubIntervalMs = cav.grubIntervalMs;
    S.ore = 0; S.timeLeft = cav.timeLimit;
    S.player = { r: cav.spawnR, c: cav.spawnC, invuln: 0.6, facing: "down", animT: 0, animFromR: cav.spawnR, animFromC: cav.spawnC };
    S.heldDir = null; S.repeatT = 0; S.rockAcc = 0;
    S.gateOpen = false;
    hud();
    // fun-lift: tell the player what's coming (rock density) instead of letting the ramp
    // ambush them — escalation you can SEE is tense; escalation you can't is just unfair.
    showToast(level === 1 ? "CAVERN 1 — dig in" : "CAVERN " + level + " · " + cav.rocks.length + " rocks incoming");
    emit("level", level, "count", {});
  }

  function startGame() {
    seedRng((Date.now() ^ 0x51ed270b) >>> 0);
    var runSeed = (Date.now() ^ 0x9e3779b9) >>> 0;
    S = {
      mode: "play", runSeed: runSeed, score: 0, lives: 3,
      startTs: Date.now(), last: performance.now(),
      toastT: 0, toastText: "", flash: 0
    };
    particles = []; shake = 0;
    newCavern(1);
    els.overlay.classList.add("hide");
    if (els.metaProgress) els.metaProgress.textContent = "";
    emit("play_start", 1, "count", {});
    hud();
    requestAnimationFrame(loop);
  }

  /* ---- movement / dig / push ------------------------------------------------------------- */
  function checkGateUnlock() {
    if (!S.gateOpen && S.ore >= S.quota) {
      S.gateOpen = true;
      S.grid[S.gateR][S.gateC] = "X";
      Sound.play("unlock");
      if (!reduce) S.flash = Math.max(S.flash, 0.3);
      showToast("GATE OPEN — reach it!");
      emit("quest_progress", S.ore, "count", { kind: "quota_met", total: S.ore });
    }
  }

  function crushGrub(g, r, c) {
    var idx = S.grubs.indexOf(g);
    if (idx >= 0) S.grubs.splice(idx, 1);
    S.score += GRUB_CRUSH_PTS; hud();
    Sound.play("crush");
    if (!reduce) shake = Math.min(10, shake + 4);
    spawnCrumbs(r, c, true);
    showToast("GRUB CRUSHED +" + GRUB_CRUSH_PTS);
    emit("quest_progress", 1, "count", { kind: "grub_crushed" });
  }

  function loseLife(reason) {
    if (!S || S.mode !== "play") return;
    if (S.player.invuln > 0) return;
    S.lives--;
    Sound.play("hurt");
    if (!reduce) shake = Math.min(10, shake + 5);
    hud();
    if (S.lives <= 0) { endGame(false); return; }
    if (reason === "timeout") {
      showToast("CAVE-IN! LIVES " + S.lives);
      newCavern(S.level);
    } else {
      S.player.r = S.spawnR; S.player.c = S.spawnC; S.player.invuln = 1.2;
      showToast((reason === "rock" ? "CRUSHED! " : "CAUGHT! ") + "LIVES " + S.lives);
    }
    emit("quest_progress", 0, "count", { kind: "life_lost", reason: reason, lives: S.lives });
  }

  function levelClear() {
    var bonus = Math.round(S.timeLeft * 5) + S.level * 300;
    S.score += bonus; hud();
    if (!reduce) S.flash = 0.4;
    emit("score", S.score, "count");
    xp(bonus);
    // win capstone (QA fix #4): forceWin() aside, a real run reaches "win" by clearing the
    // target cavern depth's gate — endGame(true) was previously dead code, so "BREACH COMPLETE"
    // was unreachable. This gives the session a satisfying end instead of only ever dying.
    if (S.level >= WIN_LEVEL) {
      showToast("BREACH COMPLETE! +" + bonus);
      endGame(true);
      return;
    }
    Sound.play("clear");
    showToast("CAVERN CLEAR +" + bonus);
    newCavern(S.level + 1);
  }

  function movePlayerTo(r, c) {
    S.player.animFromR = S.player.r; S.player.animFromC = S.player.c; S.player.animT = 1;
    if (c > S.player.c) S.player.facing = "right"; else if (c < S.player.c) S.player.facing = "left";
    else if (r > S.player.r) S.player.facing = "down"; else if (r < S.player.r) S.player.facing = "up";
    S.player.r = r; S.player.c = c;
  }

  function attemptMove(dr, dc) {
    if (!S || S.mode !== "play") return false;
    var r = S.player.r, c = S.player.c, tr = r + dr, tc = c + dc;
    if (!inBounds(tr, tc)) return false;
    var tt = S.grid[tr][tc];
    if (tt === "B") { Sound.play("bump"); return false; }
    if (tt === "L") { Sound.play("bump"); showToast("LOCKED — need " + Math.max(0, S.quota - S.ore) + " more ore"); return false; }

    var rock = rockAt(tr, tc);
    if (rock) {
      if (dr !== 0) { Sound.play("bump"); return false; }         // rocks only push sideways
      var pushR = tr, pushC = tc + dc;
      if (!inBounds(pushR, pushC)) { Sound.play("bump"); return false; }
      var destType = S.grid[pushR][pushC];
      if (destType !== "." || rockAt(pushR, pushC)) { Sound.play("bump"); return false; }
      var destGrub = grubAt(pushR, pushC);
      if (destGrub) crushGrub(destGrub, pushR, pushC);
      rock.animFromR = rock.r; rock.animFromC = rock.c; rock.animT = 1;   // capture OLD cell before mutating
      rock.r = pushR; rock.c = pushC; rock.momentum = 0; rock.rollDir = 0; rock.falling = false; rock.wobble = 0;
      Sound.play("push");
      movePlayerTo(tr, tc);
      return true;
    }

    if (tt === "D" || tt === "O") {
      if (tt === "O") {
        var prevOre = S.ore;
        S.ore++; S.score += ORE_PTS; hud();
        emit("quest_progress", S.ore, "count", { kind: "ore", total: S.ore });
        emit("score", S.score, "count");
        Sound.play("ore"); spawnCrumbs(tr, tc, true);
        // fun-lift: a felt "ore-bank" beat at each quarter of quota — reuses the existing
        // flash/particle/toast pipeline, no new juice system, just a clearer reward cadence.
        if (!S.gateOpen && S.quota > 0) {
          var milestone = Math.floor((S.ore / S.quota) * 4) > Math.floor((prevOre / S.quota) * 4);
          if (milestone) {
            if (!reduce) { S.flash = Math.max(S.flash, 0.18); spawnCrumbs(tr, tc, true); }
            showToast("ORE BANKED " + S.ore + "/" + S.quota);
          }
        }
      } else { Sound.play("dig"); spawnCrumbs(tr, tc, false); }
      S.grid[tr][tc] = ".";
      checkGateUnlock();
      movePlayerTo(tr, tc);
      return true;
    }

    // tt === "." or "X" (open gate)
    var grub = grubAt(tr, tc);
    if (grub) { loseLife("grub"); return false; }
    if (tt === "X") { movePlayerTo(tr, tc); levelClear(); return true; }
    movePlayerTo(tr, tc);
    return true;
  }

  /* ---- rock physics: gravity + rolling-slope momentum (the divergent rule) --------------
   * Straight-down free-fall is standard; when blocked, a rock only SLIDES onto a diagonal if
   * BOTH the diagonal-down cell AND its shoulder (same row, adjacent column) are clear — the
   * classic no-phasing-through-a-wall slope rule. What's different from a simple single-step
   * drop-and-crush: `momentum` accrues every consecutive tick a rock has been falling/rolling,
   * and once it's built up (>=3) the rock rolls TWO cells in a single tick along its slope
   * instead of one — a rock that's been rolling a while blitzes down a long slope, and keeps
   * its rollDir (doesn't flip-flop) as long as that side stays open. Momentum resets to 0 the
   * instant it comes to rest on flat ground with no open diagonal.
   */
  function stepRocks() {
    var order = S.rocks.slice().sort(function (a, b) { return b.r - a.r; }); // bottom rows first
    var anyRoll = false, anyWarn = false;
    for (var i = 0; i < order.length; i++) {
      var rock = order[i];

      // ---- telegraph/settle beat (QA fix #1+#2): a rock at REST that just became free to
      // move (dug open above/beside it) wobbles for ROCK_WOBBLE_MS before it actually moves —
      // that's the reaction window. A rock already mid-fall/roll (falling===true) skips this
      // and moves immediately every tick, same as before — no extra delay on an escalating chain.
      if (!rock.falling) {
        if (rock.wobble > 0) {
          rock.wobble -= ROCK_TICK_MS;
          if (rock.wobble > 0) continue;         // still telegraphing — hold position
          rock.wobble = 0;                        // telegraph finished — fall through and move now
        } else {
          var canFallNow = cellFreeForRock(rock.r + 1, rock.c);
          var canRollLNow = !canFallNow && cellFreeForRock(rock.r + 1, rock.c - 1) && cellFreeForRock(rock.r, rock.c - 1);
          var canRollRNow = !canFallNow && cellFreeForRock(rock.r + 1, rock.c + 1) && cellFreeForRock(rock.r, rock.c + 1);
          if (canFallNow || canRollLNow || canRollRNow) { rock.wobble = ROCK_WOBBLE_MS; anyWarn = true; continue; }
          continue; // resting, nothing newly open — stays put
        }
      }

      var br = rock.r + 1, bc = rock.c;
      if (cellFreeForRock(br, bc)) {
        landRock(rock, br, bc);
        rock.falling = true; rock.rollDir = 0; rock.momentum++;
        anyRoll = true;
        continue;
      }
      var canL = cellFreeForRock(rock.r + 1, rock.c - 1) && cellFreeForRock(rock.r, rock.c - 1);
      var canR = cellFreeForRock(rock.r + 1, rock.c + 1) && cellFreeForRock(rock.r, rock.c + 1);
      if (!canL && !canR) { rock.falling = false; rock.momentum = 0; rock.rollDir = 0; continue; }
      var dir;
      if (rock.rollDir === -1 && canL) dir = -1;
      else if (rock.rollDir === 1 && canR) dir = 1;
      else if (canL && canR) dir = rng() < 0.5 ? -1 : 1;
      else dir = canL ? -1 : 1;
      var steps = rock.momentum >= 3 ? 2 : 1, moved = 0;
      for (var s = 0; s < steps; s++) {
        var nr = rock.r + 1, nc = rock.c + dir;
        if (!(cellFreeForRock(nr, nc) && cellFreeForRock(rock.r, nc))) break;
        landRock(rock, nr, nc);
        moved++;
      }
      if (moved > 0) { rock.rollDir = dir; rock.falling = true; rock.momentum += moved; anyRoll = true; }
      else { rock.falling = false; rock.momentum = 0; rock.rollDir = 0; }
    }
    if (anyRoll && !reduce) Sound.play("roll");
    if (anyWarn) Sound.play("warn");
  }
  function landRock(rock, nr, nc) {
    var g = grubAt(nr, nc);
    if (g) crushGrub(g, nr, nc);
    if (S.player.r === nr && S.player.c === nc) loseLife("rock");
    rock.animFromR = rock.r; rock.animFromC = rock.c; rock.animT = 1;
    rock.r = nr; rock.c = nc;
  }

  /* ---- hazard-grub AI: roams dug tunnels and HUNTS — never spreads/grows -----------------
   * QA fix #3: the original AI was pure 1-tile greedy Manhattan-distance hunting, which jitters
   * (flip-flops between two equally-good neighbours tick to tick) and can walk into dead-end
   * pockets a genuinely-hunting creature would avoid. Two small, cheap additions (still O(1)
   * neighbours, no real pathfinding/BFS, so it stays exactly as fast as before — NOT unfairly
   * faster):
   *   1) a 1-ply lookahead — score each candidate by the BEST distance it can reach one further
   *      step from there, so it prefers a corridor that keeps closing the gap over a pocket that
   *      dead-ends, without ever seeing more than 2 tiles ahead.
   *   2) anti-oscillation — among still-tied candidates, avoid immediately reversing back onto
   *      the tile it just came from, so it doesn't visibly jitter in a narrow dead-end tunnel.
   */
  function stepGrub(g) {
    var deltas = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    function openCell(r, c) {
      if (!inBounds(r, c)) return false;
      var t = S.grid[r][c];
      return (t === "." || t === "X") && !rockAt(r, c);
    }
    var cands = [];
    for (var i = 0; i < deltas.length; i++) {
      var nr = g.r + deltas[i][0], nc = g.c + deltas[i][1];
      if (openCell(nr, nc)) cands.push([nr, nc]);
    }
    if (!cands.length) return;

    var scored = cands.map(function (cd) {
      var d1 = Math.abs(cd[0] - S.player.r) + Math.abs(cd[1] - S.player.c);
      var d2 = d1; // 1-ply lookahead: best distance reachable from cd after one more step
      for (var j = 0; j < deltas.length; j++) {
        var nr2 = cd[0] + deltas[j][0], nc2 = cd[1] + deltas[j][1];
        if (!openCell(nr2, nc2)) continue;
        var dd = Math.abs(nr2 - S.player.r) + Math.abs(nc2 - S.player.c);
        if (dd < d2) d2 = dd;
      }
      return { cd: cd, d1: d1, d2: d2, back: (cd[0] === g.lastR && cd[1] === g.lastC) };
    });
    scored.sort(function (a, b) {
      if (a.d2 !== b.d2) return a.d2 - b.d2;
      if (a.d1 !== b.d1) return a.d1 - b.d1;
      if (a.back !== b.back) return a.back ? 1 : -1;   // prefer NOT backtracking among ties
      return 0;
    });
    var top = scored[0];
    var tied = scored.filter(function (s) { return s.d2 === top.d2 && s.d1 === top.d1 && s.back === top.back; });
    var pick = tied[ri(tied.length)].cd;

    g.lastR = g.r; g.lastC = g.c;
    g.r = pick[0]; g.c = pick[1]; g.pulse = 1;
    if (g.r === S.player.r && g.c === S.player.c) loseLife("grub");
  }

  function endGame(won) {
    if (!S) return;
    S.mode = won ? "win" : "over";
    Sound.play(won ? "clear" : "over");
    var dur = Date.now() - S.startTs;
    emit("score", S.score, "count");
    emit("play_end", dur, "ms", { score: S.score, level: S.level, ore: S.ore, won: won ? 1 : 0 });
    xp(S.score);
    if (S.score > best) { best = S.score; try { localStorage.setItem("oct.loam-breach.best", best); } catch (e) {} if (els.best) els.best.textContent = best; }

    // interstitial (gated behind min_play_s + cap, only at the game-over boundary)
    var elapsed = (Date.now() - sessionStartTs) / 1000;
    var fi = FLAGS && FLAGS.slots && FLAGS.slots.interstitial;
    if (!won && fi && fi.on && interstitialShown < (fi.cap_per_session || 1) && elapsed >= (fi.min_play_s || 60)) {
      interstitialShown++;
      emit("ad_impression", 1, "count", { placement: "interstitial" });
    }
    showEnd(won);
  }

  function showEnd(won) {
    els.title.textContent = won ? "BREACH COMPLETE" : "CAVE-IN — GAME OVER";
    els.tag.innerHTML = "score <b style='color:#ffd23f'>" + S.score + "</b> · reached cavern <b>" + S.level + "</b><br>" +
      (S.score >= best ? "★ NEW BEST ★" : "best " + best) + " — insert coin to dig again";
    els.start.textContent = "▶ INSERT COIN";
    els.shareWrap.style.display = "";
    announce((won ? "Breach complete." : "Cave-in, game over.") + " Final score " + S.score + ".");
    els.overlay.classList.remove("hide");
  }

  function primaryAction() {
    Sound.unlock();
    if (!S || S.mode === "idle" || S.mode === "over" || S.mode === "win") { startGame(); return; }
  }

  /* ---- juice: particles ------------------------------------------------------------------ */
  function spawnCrumbs(r, c, ore) {
    if (reduce) return;
    var x = c * CELL + CELL / 2, y = r * CELL + CELL / 2;
    var col = ore ? PAL.CYAN3 : PAL.GOLD1;
    for (var i = 0; i < (ore ? 10 : 6); i++) {
      particles.push({
        x: x, y: y, vx: (Math.random() - 0.5) * 160, vy: (Math.random() - 0.5) * 160 - 30,
        t: 1, color: col, s: 2 + Math.random() * 3
      });
    }
  }
  function updateParticles(dt) {
    for (var i = particles.length - 1; i >= 0; i--) {
      var p = particles[i];
      p.t -= dt * 1.7;
      if (p.t <= 0) { particles.splice(i, 1); continue; }
      p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 340 * dt;
    }
    if (shake > 0) shake = Math.max(0, shake - dt * 22);
    if (S && S.flash > 0) S.flash = Math.max(0, S.flash - dt * 1.6);
    if (S && S.toastT > 0) S.toastT = Math.max(0, S.toastT - dt);
    if (S && S.player) {
      if (S.player.animT > 0) S.player.animT = Math.max(0, S.player.animT - dt * 9);
      if (S.player.invuln > 0) S.player.invuln = Math.max(0, S.player.invuln - dt);
    }
    if (S) for (var ri2 = 0; ri2 < S.rocks.length; ri2++) { var rk = S.rocks[ri2]; if (rk.animT > 0) rk.animT = Math.max(0, rk.animT - dt * 10); }
    if (S) for (var gi = 0; gi < S.grubs.length; gi++) { var gb = S.grubs[gi]; if (gb.pulse > 0) gb.pulse = Math.max(0, gb.pulse - dt * 4); }
  }
  function showToast(text) { if (!S) return; S.toastText = text; S.toastT = 1.5; }

  /* ---- hud + a11y ------------------------------------------------------------------------ */
  function hud() {
    if (!S) return;
    if (els.score) els.score.textContent = S.score;
    if (els.level) els.level.textContent = S.level;
    if (els.lives) els.lives.textContent = S.lives;
    if (els.ore) els.ore.textContent = S.ore + "/" + S.quota;
    if (els.timeleft) els.timeleft.textContent = Math.max(0, Math.ceil(S.timeLeft));
  }
  var _lastAnnounce = "";
  function announce(msg) {
    if (!els.status || msg === _lastAnnounce) return;
    _lastAnnounce = msg; els.status.textContent = msg;
  }

  /* ---- render: C64-generation chunky-pixel + ordered-dither pipeline --------------------- */
  var COPPER_STOPS = [
    { t: 0, color: PAL.GOLD1 }, { t: 0.35, color: "#2a1550" }, { t: 1, color: PAL.VOID }
  ];
  function lrGradient(cctx, lx, ly, lw, lh, hexA, hexB, diag) {
    var g = diag ? cctx.createLinearGradient(lx, ly, lx + lw, ly + lh) : cctx.createLinearGradient(lx, ly, lx, ly + lh);
    g.addColorStop(0, hexA); g.addColorStop(1, hexB);
    cctx.fillStyle = g; cctx.fillRect(lx, ly, lw, lh);
  }
  function drawFieldChunky() {
    var cctx = chunky.ctx, lw = chunky.width, lh = chunky.height;
    chunky.clear();
    // ambient depth-glow backdrop (Amiga-style copper gradient, house-anchored) — bleeds through
    // dug tunnels only (drawn with partial alpha there), giving carved-out space a moody glow.
    try { if (RETRO && RETRO.gradient && RETRO.gradient.copper) RETRO.gradient.copper(cctx, 0, 0, lw, lh, COPPER_STOPS, { steps: 12, cacheKey: "lb-bg" }); }
    catch (e) { cctx.fillStyle = PAL.VOID; cctx.fillRect(0, 0, lw, lh); }

    var t = performance.now() / 1000;
    for (var r = 0; r < ROWS; r++) {
      for (var c = 0; c < COLS; c++) {
        var lx = c * TILE_LR, ly = r * TILE_LR;
        var tt = S.grid[r][c];
        if (tt === "B") {
          cctx.fillStyle = PAL.VOID; cctx.fillRect(lx, ly, TILE_LR, TILE_LR);
          cctx.fillStyle = PAL.DIM; cctx.fillRect(lx + 1, ly + 1, TILE_LR - 2, TILE_LR - 2);
        } else if (tt === "D") {
          lrGradient(cctx, lx, ly, TILE_LR, TILE_LR, PAL.GOLD1, PAL.GOLD0, true);
        } else if (tt === "O") {
          lrGradient(cctx, lx, ly, TILE_LR, TILE_LR, PAL.GOLD1, PAL.GOLD0, true);
          cctx.fillStyle = PAL.CYAN3;
          cctx.fillRect(lx + TILE_LR / 2 - 1, ly + 1, 2, TILE_LR - 2);
          cctx.fillRect(lx + 1, ly + TILE_LR / 2 - 1, TILE_LR - 2, 2);
        } else if (tt === "L") {
          cctx.fillStyle = PAL.VOID; cctx.fillRect(lx, ly, TILE_LR, TILE_LR);
          cctx.fillStyle = PAL.CRIMSON;
          cctx.fillRect(lx + 1, ly + TILE_LR / 2 - 1, TILE_LR - 2, 2);
        } else if (tt === "X") {
          var glow = 0.7 + 0.3 * Math.sin(t * 4);
          cctx.fillStyle = shade(PAL.GOLD3, glow - 0.85);
          cctx.fillRect(lx, ly, TILE_LR, TILE_LR);
        } else { // tunnel — near-void, faintly lets the copper backdrop read through
          cctx.globalAlpha = 0.6; cctx.fillStyle = PAL.VOID; cctx.fillRect(lx, ly, TILE_LR, TILE_LR); cctx.globalAlpha = 1;
        }
      }
    }
    // rocks (with a short landing-lerp animation toward their current cell)
    for (var i = 0; i < S.rocks.length; i++) {
      var rk = S.rocks[i];
      var lerp = rk.animT || 0;
      var rr = rk.r - (rk.r - rk.animFromR) * lerp, rc = rk.c - (rk.c - rk.animFromC) * lerp;
      // QA fix #2 — readable roll telegraph: a wobbling (about-to-move) rock gets a fast
      // crimson-pulse outline + a tiny jitter shake, distinct from its normal magenta idle look,
      // so a rock that's about to drop/roll reads as a clear warning, not a 1px highlight.
      var wob = rk.wobble > 0;
      var jx = wob && !reduce ? Math.sin(t * 55 + rk.r * 3.1 + rk.c * 1.7) * 0.7 : 0;
      var jy = wob && !reduce ? Math.cos(t * 47 + rk.r * 1.3 + rk.c * 2.9) * 0.5 : 0;
      var rx = rc * TILE_LR + jx, ry = rr * TILE_LR + jy;
      lrGradient(cctx, rx, ry, TILE_LR, TILE_LR, wob ? shade(PAL.MAG3, 0.4) : PAL.MAG2, PAL.MAG0, true);
      if (wob) {
        var pulse = 0.55 + 0.45 * Math.sin(t * 20);
        cctx.fillStyle = shade(PAL.CRIMSON, pulse * 0.4);
        cctx.fillRect(rx, ry, TILE_LR, 1);
        cctx.fillRect(rx, ry + TILE_LR - 1, TILE_LR, 1);
        cctx.fillRect(rx, ry, 1, TILE_LR);
        cctx.fillRect(rx + TILE_LR - 1, ry, 1, TILE_LR);
      }
      var hi = shade(PAL.MAG3, 0.35);
      cctx.fillStyle = hi;
      var hx = rk.rollDir < 0 ? rx + 1 : rx + TILE_LR - 2;
      cctx.fillRect(hx, ry + 1, 1, 1);
    }
    // hazard-grubs (crimson, hunting pulse)
    for (var g2 = 0; g2 < S.grubs.length; g2++) {
      var gb = S.grubs[g2];
      var gx = gb.c * TILE_LR, gy = gb.r * TILE_LR;
      var sq = 1 - (gb.pulse || 0) * 0.3;
      var inset = Math.max(0, (TILE_LR * (1 - sq)) / 2);
      cctx.fillStyle = PAL.CRIMSON;
      cctx.fillRect(gx + inset, gy + inset, TILE_LR - inset * 2, TILE_LR - inset * 2);
      cctx.fillStyle = PAL.INK;
      cctx.fillRect(gx + TILE_LR / 2, gy + TILE_LR / 2 - 1, 1, 1);
    }
    // player digger
    if (S.player) {
      var plerp = S.player.animT || 0;
      var pr2 = S.player.r - (S.player.r - S.player.animFromR) * plerp;
      var pc2 = S.player.c - (S.player.c - S.player.animFromC) * plerp;
      var px = pc2 * TILE_LR, py = pr2 * TILE_LR;
      var body = (S.player.invuln > 0 && Math.floor(t * 8) % 2 === 0) ? PAL.CYAN2 : PAL.INK;
      cctx.fillStyle = body;
      cctx.fillRect(px + 1, py + 1, TILE_LR - 2, TILE_LR - 2);
      cctx.fillStyle = PAL.CYAN3;
      var fx = px + 1, fy = py + 1;
      if (S.player.facing === "right") fx = px + TILE_LR - 2;
      else if (S.player.facing === "up") fy = py + 1;
      else if (S.player.facing === "down") fy = py + TILE_LR - 2;
      cctx.fillRect(fx, fy, 1, 1);
    }

    // THE C64 CUE: ordered-dither + hard palette quantization over the whole buffer at once.
    try {
      if (RETRO && RETRO.pixel && RETRO.pixel.ditherQuantize) {
        RETRO.pixel.ditherQuantize(cctx, 0, 0, lw, lh, { palette: "c64", matrix: 4, amount: 46 });
      }
    } catch (e) {}
  }
  function blitOrFallback() {
    if (chunky) { chunky.blit(ctx, 0, 0, W, H); return; }
    // degraded fallback render (no retro-visual): flat-color direct draw, still fully playable.
    ctx.fillStyle = PAL.VOID; ctx.fillRect(0, 0, W, H);
    for (var r = 0; r < ROWS; r++) for (var c = 0; c < COLS; c++) {
      var tt = S.grid[r][c], x = c * CELL, y = r * CELL;
      if (tt === "B") { ctx.fillStyle = PAL.DIM; ctx.fillRect(x, y, CELL, CELL); }
      else if (tt === "D") { ctx.fillStyle = PAL.GOLD0; ctx.fillRect(x, y, CELL, CELL); }
      else if (tt === "O") { ctx.fillStyle = PAL.GOLD0; ctx.fillRect(x, y, CELL, CELL); ctx.fillStyle = PAL.CYAN3; ctx.fillRect(x + CELL / 2 - 3, y + CELL / 2 - 3, 6, 6); }
      else if (tt === "L") { ctx.fillStyle = PAL.CRIMSON; ctx.fillRect(x + 4, y + 4, CELL - 8, CELL - 8); }
      else if (tt === "X") { ctx.fillStyle = PAL.GOLD3; ctx.fillRect(x + 2, y + 2, CELL - 4, CELL - 4); }
    }
    for (var i = 0; i < S.rocks.length; i++) { var rk = S.rocks[i]; ctx.fillStyle = PAL.MAG1; ctx.fillRect(rk.c * CELL + 3, rk.r * CELL + 3, CELL - 6, CELL - 6); }
    for (var g2 = 0; g2 < S.grubs.length; g2++) { var gb = S.grubs[g2]; ctx.fillStyle = PAL.CRIMSON; ctx.fillRect(gb.c * CELL + 6, gb.r * CELL + 6, CELL - 12, CELL - 12); }
    if (S.player) { ctx.fillStyle = PAL.INK; ctx.fillRect(S.player.c * CELL + 4, S.player.r * CELL + 4, CELL - 8, CELL - 8); }
  }
  function draw() {
    var ox = shake ? (Math.random() * 2 - 1) * shake : 0;
    var oy = shake ? (Math.random() * 2 - 1) * shake : 0;
    ctx.setTransform(1, 0, 0, 1, ox, oy);

    if (!S || !S.grid) { ctx.fillStyle = PAL.VOID; ctx.fillRect(-8, -8, W + 16, H + 16); ctx.setTransform(1, 0, 0, 1, 0, 0); return; }

    if (chunky) { try { drawFieldChunky(); } catch (e) { chunky = null; } }
    blitOrFallback();

    // particles (crumbs) — crisp, drawn over the pixel-art field at native resolution
    for (var pi = 0; pi < particles.length; pi++) {
      var pt = particles[pi];
      ctx.globalAlpha = Math.max(0, pt.t);
      ctx.fillStyle = pt.color;
      ctx.fillRect(pt.x, pt.y, pt.s, pt.s);
    }
    ctx.globalAlpha = 1;

    // toast
    if (S.toastT > 0 && S.toastText) {
      ctx.globalAlpha = Math.min(1, S.toastT * 1.5);
      ctx.fillStyle = "#fff"; ctx.font = "bold 14px 'Chakra Petch',monospace";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.shadowColor = "#ff2fb9"; ctx.shadowBlur = reduce ? 0 : 10;
      ctx.fillText(S.toastText, W / 2, 20);
      ctx.shadowBlur = 0; ctx.globalAlpha = 1;
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (S.flash > 0) { ctx.fillStyle = "rgba(255,255,255," + (S.flash * 0.5).toFixed(3) + ")"; ctx.fillRect(0, 0, W, H); }
  }

  /* ---- input: control deck + keyboard fallback ------------------------------------------ */
  var kb = { up: false, down: false, left: false, right: false };
  var kbJust = { up: false, down: false, left: false, right: false };
  addEventListener("keydown", function (e) {
    if (e.repeat) {
      if (S && S.mode === "play" && (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight")) e.preventDefault();
      return;
    }
    if (!deck && (e.key === "Enter" || e.key === " ") && (!S || S.mode !== "play")) { primaryAction(); e.preventDefault(); return; }
    if (deck) { if ((e.key === "Enter" || e.key === " ") && (!S || S.mode !== "play")) { primaryAction(); e.preventDefault(); } return; }
    // ---- keyboard fallback (engine/deck failed to load) ----
    if (!S || S.mode !== "play") return;
    if (e.key === "ArrowUp" || e.key === "w" || e.key === "W") { kb.up = true; kbJust.up = true; e.preventDefault(); }
    else if (e.key === "ArrowDown" || e.key === "s" || e.key === "S") { kb.down = true; kbJust.down = true; e.preventDefault(); }
    else if (e.key === "ArrowLeft" || e.key === "a" || e.key === "A") { kb.left = true; kbJust.left = true; e.preventDefault(); }
    else if (e.key === "ArrowRight" || e.key === "d" || e.key === "D") { kb.right = true; kbJust.right = true; e.preventDefault(); }
  });
  addEventListener("keyup", function (e) {
    if (deck) return;
    if (e.key === "ArrowUp" || e.key === "w" || e.key === "W") kb.up = false;
    else if (e.key === "ArrowDown" || e.key === "s" || e.key === "S") kb.down = false;
    else if (e.key === "ArrowLeft" || e.key === "a" || e.key === "A") kb.left = false;
    else if (e.key === "ArrowRight" || e.key === "d" || e.key === "D") kb.right = false;
  });
  cvs.addEventListener("pointerdown", function () { if (!S || S.mode === "idle" || S.mode === "over" || S.mode === "win") primaryAction(); });
  if (els.start) els.start.addEventListener("click", primaryAction);
  if (els.share) els.share.addEventListener("click", share);

  function readInput() {
    var up, down, left, right, jUp, jDown, jLeft, jRight;
    if (deck) {
      var st = deck.state(); var dp = (st.dig && st.dig) || {}; var jp = dp.justPressed || {};
      up = !!dp.up; down = !!dp.down; left = !!dp.left; right = !!dp.right;
      jUp = !!jp.up; jDown = !!jp.down; jLeft = !!jp.left; jRight = !!jp.right;
      deck.frameEnd();
    } else {
      up = kb.up; down = kb.down; left = kb.left; right = kb.right;
      jUp = kbJust.up; jDown = kbJust.down; jLeft = kbJust.left; jRight = kbJust.right;
      kbJust.up = kbJust.down = kbJust.left = kbJust.right = false;
    }
    return { up: up, down: down, left: left, right: right, jUp: jUp, jDown: jDown, jLeft: jLeft, jRight: jRight };
  }
  function dirDelta(dir) {
    if (dir === "up") return [-1, 0]; if (dir === "down") return [1, 0];
    if (dir === "left") return [0, -1]; if (dir === "right") return [0, 1];
    return [0, 0];
  }
  function doMove(dir) { var d = dirDelta(dir); attemptMove(d[0], d[1]); }

  /* ---- main loop (crash-safe: try/catch always resolves through the real endGame) -------- */
  function loop(now) {
    if (!S) return;
    try {
      var dt = (now - S.last) / 1000; S.last = now;
      if (dt > 0.1) dt = 0.1;

      if (S.mode === "play") {
        if (S.__injectErr) { S.__injectErr = false; throw new Error("qa-injected loop error"); }
        var inp = readInput();
        var justDir = inp.jUp ? "up" : inp.jDown ? "down" : inp.jLeft ? "left" : inp.jRight ? "right" : null;
        if (justDir) { doMove(justDir); S.heldDir = justDir; S.repeatT = MOVE_FIRST_MS; }
        else {
          var heldDir = inp.up ? "up" : inp.down ? "down" : inp.left ? "left" : inp.right ? "right" : null;
          if (heldDir && heldDir === S.heldDir) {
            S.repeatT -= dt * 1000;
            var guard = 0;
            while (S.repeatT <= 0 && guard < 10 && S.mode === "play") { doMove(S.heldDir); S.repeatT += MOVE_REPEAT_MS; guard++; }
          } else if (!heldDir) { S.heldDir = null; S.repeatT = 0; }
          else { S.heldDir = heldDir; S.repeatT = MOVE_FIRST_MS; }
        }

        if (S.mode === "play") {
          S.rockAcc += dt * 1000;
          var rguard = 0;
          while (S.rockAcc >= ROCK_TICK_MS && rguard < 6) { S.rockAcc -= ROCK_TICK_MS; stepRocks(); rguard++; if (S.mode !== "play") break; }
        }
        if (S.mode === "play") {
          for (var gi = 0; gi < S.grubs.length; gi++) {
            var g = S.grubs[gi];
            g.acc += dt * 1000;
            if (g.acc >= S.grubIntervalMs) { g.acc -= S.grubIntervalMs; stepGrub(g); if (S.mode !== "play") break; }
          }
        }
        if (S.mode === "play") {
          S.timeLeft -= dt;
          if (S.timeLeft <= 0) { S.timeLeft = 0; hud(); loseLife("timeout"); }
          else if (Math.ceil(S.timeLeft) !== Math.ceil(S.timeLeft + dt)) hud();
        }
      }

      updateParticles(dt);
      draw();

      if (S.mode === "play") requestAnimationFrame(loop);
      else requestAnimationFrame(idleLoop);
    } catch (err) {
      // fail SAFE: report once, end through the real game-over path, drop to the idle loop.
      emitError((err && err.message) || err, "loop");
      try { if (S && S.mode === "play") endGame(false); }
      catch (_) { try { if (S) S.mode = "over"; } catch (__) {} }
      try { requestAnimationFrame(idleLoop); } catch (_) {}
    }
  }
  function idleLoop(now) {
    if (!S) return;
    try {
      var dt = (now - S.last) / 1000; S.last = now; if (dt > 0.1) dt = 0.1;
      updateParticles(dt);
      draw();
      if (S && (S.mode === "over" || S.mode === "win")) requestAnimationFrame(idleLoop);
    } catch (err) { emitError((err && err.message) || err, "idleLoop"); }
  }

  /* ---- mute toggle (on-screen speaker icon; state persisted in Sound) ------------------- */
  (function mountMute() {
    var btn = document.createElement("button");
    btn.id = "mute"; btn.type = "button";
    btn.style.cssText = "position:fixed;top:8px;right:8px;z-index:50;width:34px;height:34px;" +
      "border-radius:8px;border:1px solid rgba(32,230,255,.4);background:rgba(11,4,32,.72);" +
      "color:#20e6ff;font-size:17px;line-height:1;cursor:pointer;padding:0;box-shadow:0 0 10px rgba(32,230,255,.25)";
    document.body.appendChild(btn);
    function render() {
      var m = Sound.isMuted();
      btn.textContent = m ? "🔇" : "🔊";
      btn.setAttribute("aria-label", m ? "Unmute sound" : "Mute sound");
      btn.setAttribute("aria-pressed", m ? "true" : "false");
    }
    btn.addEventListener("click", function () { Sound.toggle(); render(); });
    render();
  })();

  /* ---- unlock audio on the very first user gesture (autoplay policy) --------------------- */
  (function () {
    var done = false;
    function go() { if (done) return; done = true; Sound.unlock(); }
    ["pointerdown", "keydown", "touchstart"].forEach(function (ev) {
      try { addEventListener(ev, go, { passive: true }); } catch (e) { addEventListener(ev, go); }
    });
  })();

  /* ---- share (beat-my-score deep link) -------------------------------------------------- */
  function share() {
    var pid = (Meta && Meta.pid && Meta.pid()) || localStorage.getItem("oct_pid") || ("g" + (Date.now() % 1e7));
    try { localStorage.setItem("oct_pid", pid); } catch (e) {}
    var sc = S ? S.score : 0;
    var url = location.origin + location.pathname + "?s=" + sc + "&p=" + encodeURIComponent(pid);
    emit("share_click", 1, "count", { score: sc });
    var text = "I banked " + sc + " ore in Loam Breach — can you beat it? ⯃";
    if (navigator.share) { navigator.share({ title: "Loam Breach", text: text, url: url }).catch(function () {}); }
    else if (navigator.clipboard) {
      navigator.clipboard.writeText(url).then(function () {
        els.share.textContent = "✓ LINK COPIED";
        setTimeout(function () { els.share.textContent = "↗ SHARE / BEAT MY SCORE"; }, 1500);
      }).catch(function () { prompt("Copy your challenge link:", url); });
    } else prompt("Copy your challenge link:", url);
  }

  /* ---- optional test hook (inert unless ?debug=1) — used only by the QA smoke harness ---
   * Required accessors per the ship checklist: score(), lives(), mode(), plus injectError().
   */
  if (/[?&]debug=1/.test(location.search)) {
    window.__LB = {
      state: function () { return S; },
      grid: function () { return S && S.grid; },
      start: function () { startGame(); },
      move: function (dir) { doMove(dir); return S; },
      score: function () { return S ? S.score : -1; },
      lives: function () { return S ? S.lives : -1; },
      mode: function () { return S ? S.mode : "none"; },
      level: function () { return S ? S.level : -1; },
      ore: function () { return S ? S.ore : -1; },
      quota: function () { return S ? S.quota : -1; },
      timeLeft: function () { return S ? S.timeLeft : -1; },
      rocks: function () { return S ? S.rocks.slice() : []; },
      grubs: function () { return S ? S.grubs.slice() : []; },
      hasDeck: function () { return !!deck; },
      hasRetro: function () { return !!RETRO; },
      hasChunky: function () { return !!chunky; },
      audioState: function () { return Sound.state(); },
      hasSid: function () { return Sound.hasSid(); },
      mute: function () { return Sound.isMuted(); },
      errorCount: function () { return _errCount; },
      lastError: function () { return _lastErr; },
      injectError: function () { if (S) S.__injectErr = true; },
      // force-fill ore to the current quota (QA: "the gate unlocks reachably")
      forceQuota: function () { if (!S) return -1; S.ore = S.quota; checkGateUnlock(); hud(); return S.ore; },
      // force a WIN by teleporting to (and clearing) the open gate
      // forceWin now genuinely reaches mode==="win": levelClear() only routes to endGame(true)
      // once S.level >= WIN_LEVEL (the real capstone), so QA jumps the level there first — same
      // deterministic teleport-and-clear the hook always did, just landed on the capstone cavern.
      forceWin: function () { if (!S) startGame(); S.level = WIN_LEVEL; S.ore = S.quota; checkGateUnlock(); S.player.r = S.gateR; S.player.c = S.gateC; levelClear(); return S.mode; },
      // force a LOSE by draining lives directly (bypasses the timer/hazards for determinism)
      forceLose: function () { if (!S) startGame(); S.lives = 1; S.player.invuln = 0; loseLife("qa"); return S.mode; },
      forceTimeout: function () { if (!S) startGame(); S.timeLeft = 0; return S.mode; }
    };
  }

  /* ---- boot: idle attract screen + deep-link challenge ---------------------------------- */
  S = null;
  (function bootIdle() {
    // a minimal idle-mode board so the attract screen has something to render behind the overlay
    var idleGrid = []; for (var r = 0; r < ROWS; r++) { var row = []; for (var c = 0; c < COLS; c++) row.push((r === 0 || r === ROWS - 1 || c === 0 || c === COLS - 1) ? "B" : "D"); idleGrid.push(row); }
    S = { mode: "idle", last: performance.now(), grid: idleGrid, rocks: [], grubs: [], player: null, score: 0, level: 1, lives: 3, ore: 0, quota: 8, timeLeft: 90, toastT: 0, flash: 0 };
  })();
  hud();
  if (rivalScore > 0) {
    els.tag.innerHTML = "a challenger banked <b style='color:#ffd23f'>" + rivalScore + "</b> ore — can you beat it?<br>dpad digs/moves · push rock sideways · rocks ROLL, not just drop";
    emit("cross_promo_click", 1, "count", { referrer: "share", rival: rival });
  }
  draw();
})();

// Interface de l'appli Musicalité : écoute au micro (ou fichier), affichage des comptes,
// liste des événements en direct et bilan exportable.
(function () {
  "use strict";
  const BS = window.BS;
  const $ = id => document.getElementById(id);
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };
  const mmss = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

  let actx = null, capture = null, mus = null, wakeLock = null, raf = 0, evCount = 0;
  let lastSummary = null, liveQueued = false;

  // ---------- Affichage des comptes ----------
  const countEl = $("count");
  for (let i = 1; i <= 8; i++) {
    const d = document.createElement("div");
    d.textContent = i;
    if (i === 1 || i === 5) d.className = "one";
    countEl.appendChild(d);
  }
  const cells = [...countEl.children];
  const phraseCells = [...$("phrase").children];

  function renderPosition(p) {
    if (!p) {
      $("bpm").innerHTML = "—<small>BPM</small>";
      $("where-phrase").textContent = "Phrase —";
      $("where-eight").textContent = mus ? "écoute du rythme…" : "8-temps —";
      $("to-phrase").textContent = "";
      $("feel").textContent = "";
      cells.forEach(c => c.classList.remove("on"));
      phraseCells.forEach(c => c.className = "");
      return;
    }
    $("bpm").innerHTML = `${Math.round(p.bpm)}<small>BPM</small>`;
    $("feel").textContent = `tempo ${BS.tempoCategory(p.bpm)}` + (p.feeling ? ` · ${p.feeling}` : "") + (p.section ? ` · section ${p.section}` : "");
    const tp = $("to-phrase");
    if (p.phraseSure) {
      $("where-phrase").textContent = `Phrase ${p.phrase}`;
      $("where-eight").textContent = p.tag ? "tag · temps en plus" : `8-temps ${p.eight}/4`;
      tp.textContent = p.tag ? "" : p.toPhrase === 32 ? "début de phrase !" : `prochaine phrase dans ${p.toPhrase}`;
      tp.className = !p.tag && (p.toPhrase <= 8 || p.toPhrase === 32) ? "soon" : "";
    } else {
      // Écoute commencée en cours de morceau : le grand 1 se confirme au prochain changement.
      $("where-phrase").textContent = "Phrase ?";
      $("where-eight").textContent = "grand 1 à confirmer";
      tp.textContent = "";
    }
    phraseCells.forEach(c => c.classList.toggle("unsure", !p.phraseSure));
    cells.forEach((c, i) => {
      c.classList.toggle("on", i + 1 === p.count);
      c.classList.toggle("pulse", i + 1 === p.count && p.frac < 0.2); // flash court sur chaque temps
    });
    phraseCells.forEach((c, i) => c.className = i + 1 < p.eight ? "done" : i + 1 === p.eight ? "on" : "");
  }

  const latency = () => (Number($("latency").value) || 0) / 1000;
  $("latency").value = store.get("mu:latency") ?? 60;
  $("latency-v").textContent = `${$("latency").value} ms`;
  $("latency").addEventListener("input", e => {
    $("latency-v").textContent = `${e.target.value} ms`;
    store.set("mu:latency", Number(e.target.value));
  });

  let level = 0;
  function loop() {
    raf = requestAnimationFrame(loop);
    if (!mus || !capture) return renderPlayback();
    renderPosition(mus.now(clockNow() + latency()));
    $("meter").style.width = `${Math.min(100, level * 2500)}%`;
  }

  // ---------- Événements ----------
  function clearEvents() {
    $("events").innerHTML = "";
    evCount = 0;
    $("ev-count").textContent = "";
    $("events-box").hidden = false;
  }

  function addEvent(ev) {
    if (ev.type === "tempo" && evCount > 0 && !/avant/.test(ev.detail)) return;
    const info = BS.EVENT_TYPES[ev.type];
    const li = document.createElement("li");
    li.innerHTML = `<div class="ev-time"></div><div class="ev-main"><span class="chip"></span><span class="pos"></span><span class="detail"></span></div>`;
    li.querySelector(".ev-time").textContent = mmss(ev.t);
    const chip = li.querySelector(".chip");
    chip.textContent = ev.label;
    chip.style.background = info.color;
    li.querySelector(".pos").textContent = ev.position;
    li.querySelector(".detail").textContent = ev.detail;
    const list = $("events");
    list.insertBefore(li, list.firstChild);
    while (list.children.length > 300) list.removeChild(list.lastChild);
    evCount++;
    $("ev-count").textContent = `(${evCount})`;
  }

  function setStatus(msg, err) {
    $("status").textContent = msg || "";
    $("status").className = err ? "err" : "";
  }

  // ---------- Écoute au micro ----------
  function audioCtx() {
    if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === "suspended") actx.resume();
    return actx;
  }

  function newAnalyzer(frameDur, live) {
    return new BS.MusicalityAnalyzer(frameDur, {
      onEvent: addEvent,
      onBeat: () => { if (live && !liveQueued) { liveQueued = true; requestAnimationFrame(() => { liveQueued = false; renderLiveMap(); }); } },
    });
  }

  // Horloge de la source audio en cours (temps des trames d'analyse).
  const clockNow = () => (capture ? capture.clock() : actx ? actx.currentTime : 0);

  // Enregistrement pour l'apprentissage : empreinte rythmique (énergie par bande, ~86 fois par
  // seconde, pas l'audio) + taps de l'utilisateur, à télécharger en fin d'écoute.
  let rec = null;
  const r4 = x => +x.toPrecision(4);

  // `huit` : numéro du 8-temps dans la phrase (1 à 4) que l'utilisateur tape sur chaque temps.
  function recordTap(type, huit = null, flash = "•") {
    if (!rec || !capture) return;
    rec.taps.push(huit ? { t: +clockNow().toFixed(3), type, huit } : { t: +clockNow().toFixed(3), type });
    const beats = rec.taps.filter(x => x.type === "temps").length;
    const phrases = rec.taps.filter((x, i) => x.type === "grand1" || (x.huit === 1 && i > 0 && rec.taps[i - 1].huit === 4)).length;
    $("tap-count").textContent = beats ? `Taps : ${beats} temps · ${phrases} grands 1` : `Taps : ${phrases} grands 1`;
    const el = $("tap-flash");
    el.textContent = flash;
    el.classList.remove("on"); void el.offsetWidth; el.classList.add("on");
  }

  // Tap d'un temps avec le numéro du 8-temps : quand le chiffre change, ce temps est un 1 ;
  // quand on repasse à 1, c'est un grand 1. Les comptes affichés se recalent dessus.
  let lastHuit = null, lastHuitAt = 0;
  function tapHuit(n) {
    if (!mus || !capture) return;
    const now = clockNow();
    const prev = now - lastHuitAt < 3 ? lastHuit : null; // après une pause, on ne déduit rien
    lastHuit = n; lastHuitAt = now;
    if (prev == null || prev === n) return recordTap("temps", n, String(n));
    const grand = n === 1;
    recordTap("temps", n, grand ? "GRAND 1" : `1 (${n}/4)`);
    mus.tapOne(now + latency(), grand);
  }

  // Mode de saisie pour l'apprentissage : « temps » (chaque temps, touches 1 à 4) ou
  // « grands1 » (mode léger : seulement le grand 1 de chaque phrase, quand on en est sûr).
  let tapMode = store.get("mu:tapMode") === "grands1" ? "grands1" : "temps";
  function applyTapMode() {
    const light = tapMode === "grands1";
    document.querySelectorAll('input[name="tap-mode"]').forEach(r => (r.checked = r.value === tapMode));
    document.querySelector(".huit-row").hidden = light;
    $("tap-grand").hidden = !light;
    $("learn-temps").hidden = light;
    $("learn-grands1").hidden = !light;
    if (rec) rec.mode = tapMode;
  }
  document.querySelectorAll('input[name="tap-mode"]').forEach(r => r.addEventListener("change", () => {
    tapMode = r.value;
    store.set("mu:tapMode", tapMode);
    applyTapMode();
    r.blur();
  }));
  applyTapMode();

  function tapGrand() {
    if (!mus || !capture) return;
    recordTap("grand1", null, "GRAND 1");
    mus.tapOne(clockNow() + latency(), true);
  }
  $("tap-grand").addEventListener("pointerdown", tapGrand);

  async function startListening(kind = "mic") {
    let cap;
    try {
      setStatus(kind === "tab" ? "Choisis l'onglet Spotify et coche « Partager aussi l'audio de l'onglet »…" : "Autorise l'accès au micro…");
      cap = await BS.openCapture(kind);
    } catch (err) {
      if (err.name === "NotAllowedError") return setStatus(kind === "tab" ? "Partage annulé." : "Accès au micro refusé.", true);
      return setStatus(kind === "tab" ? `Impossible de capter l'onglet : ${err.message}` : `Micro indisponible : ${err.message}`, true);
    }
    clearPlayback();
    clearEvents();
    $("summary").className = "";

    // Si la musique disparaît juste après le lancement (Android Auto, Bluetooth…), on le signale.
    const cut = { start: null, ref: [], low: 0, shown: false };
    const pending = [];
    const onFrame = f => {
      level = (f.e[0] + f.e[1] + f.e[2] + f.e[3]) / 4;
      if (rec) rec.frames.push([+f.t.toFixed(3), ...f.e.map(r4), ...(f.z || [0, 0, 0, 0]).map(r4)]);
      if (kind === "tab") { if (mus) mus.push(f); else pending.push(f); return; }
      if (cut.start == null) cut.start = f.t;
      const since = f.t - cut.start;
      if (since < 0.6) cut.ref.push(level);
      else if (since < 8 && !cut.shown) {
        const ref = cut.ref.reduce((a, x) => a + x, 0) / Math.max(1, cut.ref.length);
        cut.low = level < 0.2 * ref ? cut.low + 1 : 0;
        if (ref > 0.003 && cut.low > 80) { // ~1 s bien plus bas qu'au départ
          cut.shown = true;
          setStatus("Ta musique s'est coupée ? Relance-la dans ton lecteur : l'écoute continue.", true);
        }
      }
      if (mus) mus.push(f); else pending.push(f);
    };
    rec = { version: 1, source: kind === "tab" ? "onglet" : "micro", date: new Date().toISOString(),
      mode: tapMode, frameDur: null, frames: [], taps: [] };
    try {
      // Lecture directe du micro si possible (aucun son produit par la page), sinon moteur audio.
      capture = await BS.openMicFrames(cap.stream, onFrame);
      if (!capture) capture = await BS.createAnalyzer(audioCtx(), cap.stream, 0, onFrame);
    } catch (err) {
      cap.stream.getTracks().forEach(t => t.stop());
      capture = null;
      rec = null;
      return setStatus(`Impossible d'analyser le son : ${err.message}`, true);
    }
    rec.frameDur = capture.frameDur;
    mus = newAnalyzer(capture.frameDur, true);
    pending.forEach(f => mus.push(f));
    listenKind = kind;
    cap.stream.getAudioTracks().forEach(t => t.addEventListener("ended", () => { if (capture) stopListening(); }));
    renderLiveMap();
    if (!cut.shown) setStatus("À l'écoute. Le tempo et les comptes apparaissent quand un rythme est bien audible.");
    $("listen").textContent = "Arrêter et voir le bilan";
    $("listen").classList.add("stop");
    $("tap-one").disabled = $("tap-phrase").disabled = false;
    document.querySelectorAll(".huit-btn").forEach(b => (b.disabled = false));
    lastHuit = null;
    applyTapMode();
    $("pick-file").disabled = true;
    $("listen-tab").hidden = true;
    $("learn").hidden = false;
    $("tap-count").textContent = "Taps : aucun pour l'instant";
    try { wakeLock = await navigator.wakeLock.request("screen"); } catch {}
  }

  function stopListening() {
    capture && capture.stop();
    capture = null;
    const songs = mus.finish();
    mus = null;
    level = 0;
    renderPosition(null);
    $("listen").textContent = "Écouter";
    $("listen").classList.remove("stop");
    $("tap-one").disabled = $("tap-phrase").disabled = true;
    document.querySelectorAll(".huit-btn").forEach(b => (b.disabled = true));
    $("pick-file").disabled = false;
    $("listen-tab").hidden = !canTab;
    $("learn").hidden = true;
    try { wakeLock && wakeLock.release(); } catch {}
    wakeLock = null;
    setStatus("");
    if (rec) rec.analyse = songs;
    lastRec = rec && rec.frames.length ? rec : null;
    rec = null;
    showSummary(songs, listenKind === "tab" ? "onglet" : "micro");
  }

  let listenKind = "mic", lastRec = null;
  // Sur ordinateur (Chrome/Edge) : écouter directement l'onglet Spotify, sans micro.
  const canTab = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) && matchMedia("(pointer: fine)").matches;
  $("listen-tab").hidden = !canTab;
  $("listen").addEventListener("click", () => (capture ? stopListening() : startListening("mic")));
  $("listen-tab").addEventListener("click", () => startListening("tab"));

  // Clavier (sur ordinateur) : sur chaque temps, la touche 1, 2, 3 ou 4 selon le 8-temps de la
  // phrase (1 pour le premier, 2 pour le deuxième…). Espace = un temps sans savoir où on en est.
  window.addEventListener("keydown", e => {
    if (!capture || e.repeat) return;
    if (tapMode === "grands1") {
      // Mode léger : Espace, Entrée ou 1 = grand 1.
      if (/^(Space|Enter|NumpadEnter|Digit1|Numpad1)$/.test(e.code)) {
        e.preventDefault();
        if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
        tapGrand();
      }
      return;
    }
    const m = /^(?:Digit|Numpad)([1-4])$/.exec(e.code);
    if (m) { e.preventDefault(); tapHuit(+m[1]); }
    else if (e.code === "Space") { e.preventDefault(); recordTap("temps"); }
  });
  document.querySelectorAll(".huit-btn[data-h]").forEach(b => b.addEventListener("pointerdown", () => tapHuit(+b.dataset.h)));

  function tap(phraseStart) {
    if (!mus || !capture) return;
    recordTap(phraseStart ? "grand1" : "1");
    if (mus.tapOne(clockNow() + latency(), phraseStart)) {
      setStatus(phraseStart ? "Début de phrase recalé." : "Le 1 est recalé.");
      navigator.vibrate && navigator.vibrate(30);
    } else {
      setStatus("Attends que le tempo soit détecté pour recaler.");
    }
  }
  $("tap-one").addEventListener("pointerdown", () => tap(false));
  $("tap-phrase").addEventListener("pointerdown", () => tap(true));

  // ---------- Lecture du fichier analysé ----------
  // Après l'analyse, le fichier se joue dans l'appli : les comptes, les phrases et la carte suivent
  // la lecture, à partir des temps calculés sur tout le morceau (calage final, pas d'estimation en direct).
  const audio = $("audio");
  let playback = null; // { name, url, beats, moments, cards }
  const playOffset = () => (Number($("play-offset").value) || 0) / 1000;
  $("play-offset").value = store.get("mu:playOffset") ?? 0;
  $("play-offset-v").textContent = `${$("play-offset").value} ms`;
  $("play-offset").addEventListener("input", e => {
    $("play-offset-v").textContent = `${e.target.value} ms`;
    store.set("mu:playOffset", Number(e.target.value));
  });

  function setupPlayback(file, songs) {
    clearPlayback();
    const beats = [], moments = [];
    for (const m of songs) {
      m.temps.forEach((b, i) => beats.push({ ...b, T: m.horloge_debut + b.t_s, song: m, i }));
      for (const ev of m.evenements) {
        if (BS.KEY_MOMENTS.includes(ev.code)) moments.push({ T: m.horloge_debut + ev.t_s, code: ev.code, label: ev.type });
      }
    }
    if (!beats.length) return;
    playback = { name: file.name, url: URL.createObjectURL(file), beats, moments, cards: new Map(), last: -1 };
    audio.src = playback.url;
    $("player-name").textContent = file.name;
    $("player-section").textContent = "";
    $("player").hidden = false;
  }

  function clearPlayback() {
    if (!playback) return;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(playback.url);
    playback = null;
    $("player").hidden = true;
  }

  // Dernier temps passé à l'instant t (recherche dichotomique).
  function beatAt(t) {
    const B = playback.beats;
    let lo = 0, hi = B.length - 1;
    if (t < B[0].T) return -1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (B[mid].T <= t) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  function playbackPosition(t) {
    const B = playback.beats, i = beatAt(t);
    if (i < 0) return { i };
    const b = B[i], n = B[i + 1];
    const P = 60 / b.song.tempo_bpm;
    const sameSong = n && n.song === b.song;
    if (!sameSong && t - b.T > P) return { i: -1 }; // fin du morceau (ou silence entre deux morceaux)
    const frac = sameSong ? (t - b.T) / Math.max(0.05, n.T - b.T) : (t - b.T) / P;
    return { i, pos: { bpm: b.song.tempo_bpm, feeling: b.song.feeling, section: b.section, phraseSure: true,
      phrase: b.phrase, eight: b.huit, count: b.compte, tag: b.tag, frac: Math.min(0.999, frac),
      toPhrase: (4 - b.huit) * 8 + (8 - b.compte) + 1 } };
  }

  // Curseur sur la carte du morceau : entoure le temps en cours.
  function movePlayhead(i) {
    for (const [song, c] of playback.cards) c.cursor.setAttribute("visibility", "hidden");
    if (i < 0) return;
    const b = playback.beats[i], c = playback.cards.get(b.song);
    const w = c && c.svg.beatXY.get(b.i);
    if (!w) return;
    c.cursor.setAttribute("x", w.x - 5);
    c.cursor.setAttribute("y", w.base - 30);
    c.cursor.setAttribute("visibility", "visible");
  }

  function addPlayhead(card, song) {
    const svg = card.svg;
    const r = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    for (const [k, v] of Object.entries({ width: 10, height: 34, rx: 3, fill: "none", stroke: "#ffffff", "stroke-width": 1.5, visibility: "hidden" })) r.setAttribute(k, v);
    svg.appendChild(r);
    playback.cards.set(song, { svg, cursor: r });
    // Un clic sur un temps de la carte place la lecture à cet endroit.
    svg.style.cursor = "pointer";
    svg.addEventListener("click", e => {
      const pt = svg.createSVGPoint();
      pt.x = e.clientX; pt.y = e.clientY;
      const p = pt.matrixTransform(svg.getScreenCTM().inverse());
      let best = null, bestD = Infinity;
      for (const [i, w] of svg.beatXY) {
        const d = Math.abs(w.x - p.x) + 2 * Math.abs(w.base - 12 - p.y);
        if (d < bestD) { bestD = d; best = i; }
      }
      if (best == null || bestD > 30) return;
      audio.currentTime = Math.max(0, song.horloge_debut + song.temps[best].t_s - 0.02);
      if (audio.paused) audio.play().catch(() => {});
    });
  }

  let shownMoment = null;
  function renderPlayback() {
    if (!playback || capture) return;
    if (audio.paused && audio.currentTime === 0) { if (playback.last !== -2) { renderPosition(null); movePlayhead(-1); playback.last = -2; } return; }
    const t = audio.currentTime - playOffset();
    const { i, pos } = playbackPosition(t);
    renderPosition(pos || null);
    if (i !== playback.last) { movePlayhead(i); playback.last = i; }
    $("player-section").textContent = pos ? (pos.tag ? "tag" : `P${pos.phrase} · ${pos.eight}/4 · section ${pos.section}`) : "";
    // Moment clé (break, drop…) affiché pendant 2 s.
    const mo = playback.moments.filter(m => m.T <= t && t - m.T < 2).pop() || null;
    if (mo !== shownMoment) {
      shownMoment = mo;
      if (mo) { $("status").innerHTML = ""; const b = el("span", "moment", mo.label); b.style.color = (BS.MOMENT_MARKS[mo.code] || {}).color || ""; $("status").appendChild(b); $("status").className = ""; }
      else setStatus("");
    }
  }

  function playHere() {
    $("player").scrollIntoView({ behavior: "smooth", block: "center" });
    audio.play().catch(() => {});
  }

  // ---------- Analyse d'un fichier ----------
  $("pick-file").addEventListener("click", () => $("file").click());
  $("file").addEventListener("change", async e => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f || capture) return;
    const ctx = audioCtx();
    clearPlayback();
    clearEvents();
    $("summary").className = "";
    try {
      setStatus(`Décodage de « ${f.name} »…`);
      const buffer = await ctx.decodeAudioData(await f.arrayBuffer());
      const an = newAnalyzer(BS.HOP / buffer.sampleRate);
      await BS.analyzeBuffer(buffer, an, p => setStatus(`Analyse… ${Math.round(p * 100)} %`));
      setStatus("");
      const songs = an.finish();
      setupPlayback(f, songs);
      showSummary(songs, f.name);
      if (playback) setStatus("Analyse terminée. Lance la lecture : les comptes et la carte suivent le morceau.");
    } catch (err) {
      console.error(err);
      setStatus(`Impossible d'analyser ce fichier : ${err.message}`, true);
    }
  });

  // ---------- Carte et bilan ----------
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // Carte d'un morceau : en-tête, forme en lettres, carte visuelle, légende.
  function songCard(m, live) {
    const card = el("div", "song");
    const head = el("div", "song-head");
    head.appendChild(el("h3", null, live ? "En cours" : `Morceau ${m.morceau}`));
    head.appendChild(el("span", "muted", [`${Math.round(m.tempo_bpm)} BPM`, m.tempo_categorie, m.feeling, mmss(m.duree_s)]
      .filter(Boolean).join(" · ")));
    card.appendChild(head);

    const form = el("div", "form");
    m.sections.forEach(sec => {
      const c = el("span", "letter");
      c.appendChild(el("b", null, sec.lettre));
      c.appendChild(el("small", null, `${sec.huit_temps}×8`));
      c.style.setProperty("--c", BS.SECTION_COLORS[(sec.lettre.charCodeAt(0) - 65) % BS.SECTION_COLORS.length]);
      c.title = `${mmss(sec.debut_s)} · ${sec.debut} · énergie ${sec.energie}`;
      form.appendChild(c);
    });
    card.appendChild(form);

    const map = el("div", "map");
    const svg = BS.renderMap(m);
    map.appendChild(svg);
    card.appendChild(map);

    const legend = el("div", "legend");
    legend.appendChild(el("span", null, "ligne = phrase · trait blanc = grand 1 · couleur = section · intensité = énergie"));
    for (const [, mark] of BS.mapLegend(m)) {
      const it = el("span");
      const sym = el("b", null, mark.sym);
      sym.style.color = mark.color;
      it.append(sym, ` ${mark.label}`);
      legend.appendChild(it);
    }
    card.appendChild(legend);
    card.svg = svg;
    return card;
  }

  // Carte en direct : redessinée à chaque fin de 8-temps.
  function renderLiveMap() {
    const box = $("live-map");
    const m = mus && mus.current();
    box.innerHTML = "";
    if (m) box.appendChild(songCard(m, true));
    else box.appendChild(el("p", "muted", "La carte du morceau se dessine ici au fil de l'écoute."));
  }

  function download(blob, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function showSummary(songs, source) {
    const box = $("summary");
    box.innerHTML = "";
    $("live-map").innerHTML = "";
    lastSummary = { app: "Musicalité", date: new Date().toISOString(), source, morceaux: songs };
    box.appendChild(el("h2", null, "Bilan"));
    if (!songs.length) {
      box.appendChild(el("p", "muted", "Pas assez de musique entendue pour faire un bilan (il faut au moins une dizaine de secondes avec un rythme)."));
      box.className = "show";
      return;
    }
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    for (const m of songs) {
      const card = songCard(m, false);
      const b = el("button", "btn ghost small", "Enregistrer l'image");
      b.addEventListener("click", async () => {
        try {
          const title = `Morceau ${m.morceau} · ${Math.round(m.tempo_bpm)} BPM · forme ${m.forme}`;
          download(await BS.mapToPng(card.svg, title), `musicalite-${stamp}-morceau-${m.morceau}.png`);
        } catch (err) {
          b.textContent = "Image impossible";
        }
      });
      card.appendChild(b);
      if (playback && source === playback.name) {
        addPlayhead(card, m);
        const p = el("button", "btn primary small", "▶ Écouter le morceau ici");
        p.style.marginLeft = "8px";
        p.addEventListener("click", playHere);
        card.appendChild(p);
      }
      box.appendChild(card);
    }

    const text = BS.summaryText(songs);
    const json = JSON.stringify(lastSummary, null, 2);
    const exp = el("div", "export");
    const btn = (label, fn) => { const b = el("button", "btn", label); b.dataset.label = label; b.addEventListener("click", () => fn(b)); exp.appendChild(b); return b; };
    btn("Copier le résumé", async b => {
      try { await navigator.clipboard.writeText(text); b.textContent = "Copié ✓"; }
      catch { b.textContent = "Copie impossible"; }
      setTimeout(() => (b.textContent = b.dataset.label), 1500);
    });
    btn("Télécharger .json", () => download(new Blob([json], { type: "application/json" }), `musicalite-${stamp}.json`));
    if (lastRec) {
      const data = lastRec;
      const b = btn(`Données d'apprentissage (${data.taps.length} taps)`, async () => {
        const text = JSON.stringify(data);
        let blob = new Blob([text], { type: "application/json" }), ext = "json";
        if (typeof CompressionStream !== "undefined") {
          blob = await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).blob();
          ext = "json.gz";
        }
        download(blob, `apprentissage-${stamp}.${ext}`);
      });
      b.style.gridColumn = "1 / -1";
      b.classList.add("primary");
    }
    if (navigator.share) {
      const b = btn("Partager", () => navigator.share({ title: "Musicalité", text }).catch(() => {}));
      b.style.gridColumn = "1 / -1";
    }
    box.appendChild(exp);
    const det = el("details");
    det.style.marginTop = "12px";
    det.appendChild(el("summary", "muted", "Résumé texte"));
    det.appendChild(el("pre", null, text));
    box.appendChild(det);
    box.className = "show";
    box.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  renderPosition(null);
  loop();

  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
})();

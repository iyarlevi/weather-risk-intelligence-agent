// The hub globe: drag to spin, scroll or pinch to zoom.
// Two layers: a <canvas> draws the Earth (coastlines and borders from globe.json) and an <svg>
// on top holds the hubs, so hubs stay real, keyboard-focusable elements.
// Each hub is drawn like a weather-station symbol: a dot coloured by risk tier with five
// spokes, one per hazard, whose lengths are that hazard's score (0-100).
// Hubs come from GET /hubs and GET /rankings: real scores, no LLM. They can be anywhere in the
// world; the starting view frames whatever hubs exist.
// Uses d3-geo (web/vendor) for the projection. Exposes one global, HubMap, that app.js uses.

const HubMap = (() => {
  const NS = "http://www.w3.org/2000/svg";
  // Spoke order, clockwise from the top.
  const HAZARDS = [
    ["winter", "Winter"], ["hurricane_wind", "Hurricane & wind"], ["flood", "Flood"],
    ["severe_storm", "Tornado & hail"], ["heat", "Heat"],
  ];
  const RAD = Math.PI / 180;

  const canvas = document.getElementById("globe");
  const ctx = canvas.getContext("2d");
  const svg = document.getElementById("map");
  const layer = document.getElementById("map-hubs");
  const wrap = document.getElementById("map-wrap");   // the free area between title and controls
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");

  const hubs = new Map();       // id -> { hub, scores: {hazard: {score, tier}}, node, ... }
  let hazard = "composite";
  let selected = null;
  let onSelect = () => {};

  // ---------------------------------------------------------------- the view
  let shapes = null;                               // land, countries, states
  let size = { w: 0, h: 0, cx: 0, cy: 0, freeW: 0, freeH: 0 };
  const view = { lon: -96, lat: 38, r: 0 };        // point facing us, and globe radius in px
  let atHome = true;                               // still on the starting view? then keep it on resize
  let frame = 0, flight = 0, spin = 0;

  const projection = d3.geoOrthographic().clipAngle(90).precision(0.4);
  const path = d3.geoPath(projection, ctx);
  const graticule = d3.geoGraticule().step([15, 15])();

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const worldRadius = () => Math.min(size.freeW * 0.48, size.freeH * 0.5);
  const limits = () => [Math.min(worldRadius(), 140), Math.max(size.freeW, size.freeH) * 5];
  const center = () => [view.lon, view.lat];
  const isFacing = (hub) => d3.geoDistance([hub.lon, hub.lat], center()) < 86 * RAD;

  // The view that shows every hub: centred between them, as large as fits.
  function homeView() {
    let x = 0, y = 0, z = 0;
    for (const { hub } of hubs.values()) {
      x += Math.cos(hub.lat * RAD) * Math.cos(hub.lon * RAD);
      y += Math.cos(hub.lat * RAD) * Math.sin(hub.lon * RAD);
      z += Math.sin(hub.lat * RAD);
    }
    const lon = Math.atan2(y, x) / RAD, lat = Math.atan2(z, Math.hypot(x, y)) / RAD;
    const flat = d3.geoOrthographic().rotate([-lon, -lat]).scale(1).translate([0, 0]);
    let halfW = 0.05, halfH = 0.05, spread = 0;
    for (const { hub } of hubs.values()) {
      const p = flat([hub.lon, hub.lat]);
      halfW = Math.max(halfW, Math.abs(p[0])); halfH = Math.max(halfH, Math.abs(p[1]));
      spread = Math.max(spread, d3.geoDistance([hub.lon, hub.lat], [lon, lat]));
    }
    // Hubs all around the world can't fit on one side, so show the whole globe instead.
    if (spread > 65 * RAD) return { lon, lat, r: worldRadius() };
    const fit = Math.min((size.freeW * 0.44) / halfW, (size.freeH * 0.44) / halfH);
    // Not closer than needed: keep the curve of the Earth in sight when there's room for it.
    return { lon, lat, r: Math.min(fit, Math.max(330, size.freeW * 0.68)) };
  }

  // ---------------------------------------------------------------- drawing
  let colors = {};
  function readColors() {
    const css = getComputedStyle(document.documentElement);
    for (const name of ["ocean", "ocean-edge", "land", "line", "grid", "glow"]) {
      colors[name] = css.getPropertyValue(`--${name}`).trim();
    }
  }

  function requestDraw() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw(); });
  }

  function draw() {
    if (!size.w || !shapes) return;
    const { cx, cy } = size, r = view.r;
    projection.rotate([-view.lon, -view.lat]).scale(r).translate([cx, cy])
      .clipExtent([[-20, -20], [size.w + 20, size.h + 20]]);  // skip what's off screen
    const ratio = canvas.width / size.w;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);

    // Soft light around the edge, then the ocean lit from the upper left.
    const glow = ctx.createRadialGradient(cx, cy, r * 0.97, cx, cy, r * 1.09);
    glow.addColorStop(0, colors.glow); glow.addColorStop(1, "transparent");
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(cx, cy, r * 1.09, 0, 7); ctx.fill();
    const ocean = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.1, cx, cy, r);
    ocean.addColorStop(0, colors.ocean); ocean.addColorStop(1, colors["ocean-edge"]);
    ctx.fillStyle = ocean;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, 7); ctx.fill();

    const stroke = (shape, color, width) => {
      ctx.beginPath(); path(shape); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke();
    };
    stroke(graticule, colors.grid, 0.7);
    ctx.beginPath(); path(shapes.land); ctx.fillStyle = colors.land; ctx.fill();
    stroke(shapes.countries, colors.line, 0.9);
    if (r > 260) stroke(shapes.states, colors.line, 0.6);  // too fine to see from further out

    placeHubs();
  }

  // Symbols shrink a little when zoomed out, but never as fast as the globe does.
  function placeHubs() {
    const scale = clamp(Math.sqrt(view.r / 800), 0.5, 1.15);
    svg.classList.toggle("far", view.r < 260);  // from far away: dots only, no spokes
    for (const e of hubs.values()) {
      e.facing = isFacing(e.hub);
      e.node.style.display = e.facing ? "" : "none";
      if (!e.facing) continue;
      [e.x, e.y] = projection([e.hub.lon, e.hub.lat]) || [-999, -999];
      e.node.setAttribute("transform", `translate(${e.x.toFixed(1)} ${e.y.toFixed(1)})`);
      e.symbol.setAttribute("transform", `scale(${scale.toFixed(3)})`);
    }
    placeLabels(scale);
  }

  // Names go where there's room, most important hubs first. A name with no room is left out
  // until you zoom in, hover or focus the hub.
  function placeLabels(scale) {
    const rank = (e) => (e.hub.id === selected ? 0 : e.node.classList.contains("mentioned") ? 1
      : e.node.classList.contains("top") ? 2 : 3);
    const shown = [...hubs.values()].filter((e) => e.facing)
      .sort((a, b) => rank(a) - rank(b) || b.scores[hazard].score - a.scores[hazard].score);
    const taken = shown.map((e) => ({ of: e, x0: e.x - 6, x1: e.x + 6, y0: e.y - 6, y1: e.y + 6, dot: true }));
    taken.push({ of: null, ...size.tools });  // keep clear of the zoom buttons
    const far = view.r < 260;
    const reach = (e, key) => (far ? 6 : (6 + 0.26 * e.scores[key].score) * scale);
    for (const e of shown) {
      const w = (e.textWidth ||= e.label.getComputedTextLength());
      const spots = {
        right: [Math.max(11, reach(e, "hurricane_wind") + 5), 4, "start"],
        left: [-Math.max(11, reach(e, "heat") + 5), 4, "end"],
        top: [0, -(reach(e, "winter") + 5), "middle"],
        bottom: [0, reach(e, "flood") * 0.8 + 15, "middle"],
      };
      const box = ([dx, dy, anchor]) => {
        const x0 = e.x + dx - (anchor === "end" ? w : anchor === "middle" ? w / 2 : 0);
        return { x0: x0 - 2, x1: x0 + w + 2, y0: e.y + dy - 11, y1: e.y + dy + 3 };
      };
      const hit = (b, t) => b.x1 >= t.x0 && b.x0 <= t.x1 && b.y1 >= t.y0 && b.y0 <= t.y1;
      const free = (b, overDots) => b.x0 > 4 && b.x1 < size.w - 4 && taken.every((t) => t.of === e
        || (t.dot && overDots) || !hit(b, t));
      // Try the side it's on first, so names don't jump around while the globe turns.
      const sides = [e.side, "right", "left", "top", "bottom"].filter((s, i, all) => s && all.indexOf(s) === i);
      // If nothing is free, the names that matter most may cover dots (as few as possible),
      // but never another name.
      const covers = (s) => taken.filter((t) => t.dot && t.of !== e && hit(box(spots[s]), t)).length;
      const side = sides.find((s) => free(box(spots[s])))
        || (rank(e) < 3 && sides.filter((s) => free(box(spots[s]), true)).sort((a, b) => covers(a) - covers(b))[0]);
      const spot = spots[side || e.side || "right"];
      if (side) { e.side = side; taken.push({ of: null, ...box(spot) }); }  // room found: claim it
      e.label.classList.toggle("crowded", !side && rank(e) > 1);
      e.label.setAttribute("x", spot[0].toFixed(1));
      e.label.setAttribute("y", spot[1].toFixed(1));
      e.label.setAttribute("text-anchor", spot[2]);
    }
  }

  // ---------------------------------------------------------------- moving
  function stop() { cancelAnimationFrame(flight); cancelAnimationFrame(spin); flight = spin = 0; }

  function flyTo(target, ms = 900) {
    stop();
    const to = { ...view, ...target };
    to.r = clamp(to.r, ...limits());
    if (calm.matches || ms === 0) { Object.assign(view, to); requestDraw(); return; }
    const from = { ...view }, t0 = performance.now();
    const along = d3.geoInterpolate([from.lon, from.lat], [to.lon, to.lat]);  // shortest way round
    const step = (now) => {
      const t = clamp((now - t0) / ms, 0, 1), k = t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
      [view.lon, view.lat] = along(k);
      view.r = from.r * (to.r / from.r) ** k;
      draw();
      flight = t < 1 ? requestAnimationFrame(step) : 0;
    };
    flight = requestAnimationFrame(step);
  }

  const goHome = (ms) => { flyTo(homeView(), ms); atHome = true; };
  const goWorld = () => { flyTo({ r: worldRadius() }); atHome = false; };
  const zoomBy = (factor, ms = 250) => { flyTo({ r: view.r * factor }, ms); atHome = false; };

  function turn(dx, dy) {
    view.lon = ((view.lon - dx / view.r / RAD / Math.max(Math.cos(view.lat * RAD), 0.35) + 540) % 360) - 180;
    view.lat = clamp(view.lat + dy / view.r / RAD, -85, 85);
    atHome = false;
  }

  // Turn towards hubs that are on the far side or outside the visible area.
  function bringIntoView(ids) {
    if (flight && atHome) return;  // already on the way to the view that shows every hub
    const list = ids.map((id) => hubs.get(id)).filter(Boolean);
    const inSight = (e) => {
      if (!isFacing(e.hub)) return false;
      const [x, y] = projection([e.hub.lon, e.hub.lat]) || [-999, -999];
      return Math.abs(x - size.cx) < size.freeW / 2 && Math.abs(y - size.cy) < size.freeH / 2;
    };
    if (!list.length || !shapes || list.every(inSight)) return;
    if (list.length === 1) { flyTo({ lon: list[0].hub.lon, lat: list[0].hub.lat }); atHome = false; }
    else goHome();
  }

  // Drag with one finger or the mouse, pinch with two. A press that hardly moves stays a click.
  const fingers = new Map();
  let dragged = false, speed = [0, 0], lastMove = 0, travelled = 0;
  const gap = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]); };

  svg.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    stop();
    if (!fingers.size) { dragged = false; travelled = 0; speed = [0, 0]; }
    fingers.set(e.pointerId, [e.clientX, e.clientY]);
  });
  window.addEventListener("pointermove", (e) => {
    const old = fingers.get(e.pointerId);
    if (!old) return;
    const dx = e.clientX - old[0], dy = e.clientY - old[1];
    const before = fingers.size === 2 ? gap() : 0;
    fingers.set(e.pointerId, [e.clientX, e.clientY]);
    travelled += Math.hypot(dx, dy);
    if (!dragged && travelled < 5) return;
    dragged = true;
    svg.classList.add("dragging");
    if (before) { view.r = clamp((view.r * gap()) / before, ...limits()); atHome = false; }
    turn(dx / fingers.size, dy / fingers.size);
    speed = [dx, dy]; lastMove = performance.now();
    requestDraw();
  });
  function release(e) {
    if (!fingers.delete(e.pointerId) || fingers.size) return;
    svg.classList.remove("dragging");
    // Keep turning for a moment, like a real globe.
    if (!dragged || calm.matches || performance.now() - lastMove > 60) return;
    let [vx, vy] = speed.map((v) => clamp(v, -40, 40));
    const coast = () => {
      vx *= 0.94; vy *= 0.94;
      turn(vx, vy); draw();
      spin = Math.hypot(vx, vy) > 0.3 ? requestAnimationFrame(coast) : 0;
    };
    spin = requestAnimationFrame(coast);
  }
  window.addEventListener("pointerup", release);
  window.addEventListener("pointercancel", release);
  // The click that ends a drag must not select the hub under the pointer.
  svg.addEventListener("click", (e) => { if (dragged) { e.stopPropagation(); dragged = false; } }, true);
  svg.addEventListener("wheel", (e) => {
    e.preventDefault();
    stop();
    const lines = e.deltaMode === 1 ? 16 : 1;  // some mice report lines, not pixels
    view.r = clamp(view.r * Math.exp(-clamp(e.deltaY * lines, -120, 120) * 0.0025), ...limits());
    atHome = false;
    requestDraw();
  }, { passive: false });
  svg.addEventListener("keydown", (e) => {
    const move = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key];
    if (move) { e.preventDefault(); stop(); turn(...move); requestDraw(); }
    else if (e.key === "+" || e.key === "=") zoomBy(1.5);
    else if (e.key === "-") zoomBy(1 / 1.5);
  });
  document.getElementById("zoom-in").addEventListener("click", () => zoomBy(1.6));
  document.getElementById("zoom-out").addEventListener("click", () => zoomBy(1 / 1.6));
  document.getElementById("view-hubs").addEventListener("click", () => goHome());
  document.getElementById("view-world").addEventListener("click", goWorld);

  // ---------------------------------------------------------------- hubs
  function make(tag, attrs, parent) {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    parent.append(node);
    return node;
  }

  function drawHub(entry) {
    const { hub } = entry;
    const g = entry.node = make("g", { class: "hub", tabindex: "0", role: "button" }, layer);
    make("circle", { class: "hit", r: 14 }, g);     // larger, invisible touch target
    const symbol = entry.symbol = make("g", {}, g);
    make("circle", { class: "alert-ring", r: 11 }, symbol);  // shown while a NOAA alert is active
    make("circle", { class: "halo", r: 11 }, symbol);        // shown when selected or mentioned
    entry.spokes = HAZARDS.map(([key], i) => {
      const s = make("line", { class: "spoke", "data-hazard": key, x1: 0, y1: 0, x2: 0, y2: -26 }, symbol);
      s.style.setProperty("--turn", `${i * 72}deg`);
      return s;
    });
    entry.dot = make("circle", { class: "dot", r: 4.5 }, symbol);
    entry.label = make("text", { class: "hub-label" }, g);
    const choose = () => select(selected === hub.id ? null : hub.id);
    g.addEventListener("click", choose);
    g.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(); }
    });
    g.addEventListener("focus", () => { if (g.matches(":focus-visible")) bringIntoView([hub.id]); });
  }

  // Redraw scores for the current hazard. The three highest are always labelled with a score.
  function update() {
    const ranked = [...hubs.values()].sort((a, b) => b.scores[hazard].score - a.scores[hazard].score);
    const top = new Set(ranked.slice(0, 3));
    for (const e of hubs.values()) {
      const { score, tier } = e.scores[hazard];
      e.dot.setAttribute("class", `dot tier-${tier}`);
      e.spokes.forEach((s, i) => {
        const key = HAZARDS[i][0];
        s.style.setProperty("--len", e.scores[key].score / 100);
        s.classList.toggle("dim", hazard !== "composite" && hazard !== key);
      });
      e.node.classList.toggle("top", top.has(e));
      const showScore = top.has(e) || e.hub.id === selected || e.node.classList.contains("mentioned");
      e.label.textContent = showScore ? `${e.hub.name} ${score.toFixed(0)}` : e.hub.name;
      e.textWidth = 0;  // measured again when the label is placed
      const alerts = e.alerts.length ? `. Active alert: ${e.alerts.map((a) => a.event).join(", ")}` : "";
      e.node.setAttribute("aria-label", `${e.hub.name}: ${score.toFixed(1)} of 100, ${tier}${alerts}`);
      e.node.classList.toggle("alert", e.alerts.length > 0);
      e.node.classList.toggle("alert-severe", e.alerts.some((a) => ["Severe", "Extreme"].includes(a.severity)));
      e.node.setAttribute("aria-pressed", String(e.hub.id === selected));
      e.node.classList.toggle("selected", e.hub.id === selected);
    }
    requestDraw();
  }

  function select(id) {
    selected = id;
    update();
    const e = id && hubs.get(id);
    if (e) {
      bringIntoView([id]);
      layer.append(e.node);  // draw it above its neighbours
      e.node.style.display = "";
      if (document.activeElement !== e.node) e.node.focus({ preventScroll: true });
    }
    onSelect(e || null);
  }

  // ---------------------------------------------------------------- setup
  function resize() {
    const box = svg.getBoundingClientRect(), free = wrap.getBoundingClientRect();
    const tools = wrap.querySelector(".globe-tools").getBoundingClientRect();
    if (!box.width || !free.width) return;  // hidden, e.g. behind the chat on phones
    size = {
      w: box.width, h: box.height, freeW: free.width, freeH: free.height,
      cx: free.left - box.left + free.width / 2, cy: free.top - box.top + free.height / 2,
      tools: { x0: tools.left - box.left, x1: tools.right - box.left, y0: tools.top - box.top, y1: tools.bottom - box.top },
    };
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(size.w * ratio);
    canvas.height = Math.round(size.h * ratio);
    if (atHome && hubs.size && !flight) Object.assign(view, homeView());
    draw();
  }

  async function getJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function load() {
    const keys = ["composite", ...HAZARDS.map(([k]) => k)];
    const [world, hubList, ...rankings] = await Promise.all([
      getJson("/static/globe.json"), getJson("/hubs"), ...keys.map((k) => getJson(`/rankings?hazard=${k}`)),
    ]);
    for (const hub of hubList) hubs.set(hub.id, { hub, scores: {}, alerts: [] });
    keys.forEach((k, i) => rankings[i].forEach((r) => { hubs.get(r.hub_id).scores[k] = r; }));
    // Kept apart, because the what-if sliders replace scores.composite.
    for (const e of hubs.values()) e.standard = e.scores.composite;
    hubs.forEach(drawHub);
    shapes = world;
    readColors();
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { readColors(); requestDraw(); });
    resize();
    update();
    const watcher = new ResizeObserver(resize);
    watcher.observe(svg);
    watcher.observe(wrap);
    document.fonts?.ready.then(update);  // label widths change once the web font is in
    // Opening move: the whole Earth turns and closes in on the hubs.
    const home = homeView();
    if (!calm.matches) {
      Object.assign(view, { lon: home.lon + 110, lat: 10, r: worldRadius() });
      flyTo(home, 1800);
    }
    requestAnimationFrame(() => requestAnimationFrame(() => svg.classList.add("ready")));
  }

  return {
    HAZARDS,
    load,
    select,
    setHazard(h) { hazard = h; update(); },
    get entries() { return [...hubs.values()]; },
    refresh: update,
    // Is the hub in the left half of the map? (The card then opens on the right.)
    isLeft: (e) => isFacing(e.hub) && !flight && e.x < size.cx,
    // alerts: { hub_id: [alert, ...] }, only for hubs that have any
    setAlerts(alerts) {
      for (const e of hubs.values()) e.alerts = alerts[e.hub.id] || [];
      update();
    },
    // Light up the hubs an answer talks about.
    mention(ids) {
      for (const e of hubs.values()) e.node.classList.toggle("mentioned", ids.includes(e.hub.id));
      svg.classList.toggle("has-mentions", ids.some((id) => hubs.has(id)));
      if (hubs.size) { update(); bringIntoView(ids); }
    },
    set onSelect(fn) { onSelect = fn; },
  };
})();

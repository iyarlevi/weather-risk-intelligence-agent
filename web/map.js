// The hub map. Each hub is drawn like a weather-station symbol: a dot coloured by risk tier
// with five spokes, one per hazard, whose lengths are that hazard's score (0-100).
// Everything shown here comes from GET /hubs and GET /rankings: real scores, no LLM.
// Exposes one global, HubMap, that app.js uses.

const HubMap = (() => {
  const NS = "http://www.w3.org/2000/svg";
  // Spoke order, clockwise from the top.
  const HAZARDS = [
    ["winter", "Winter"], ["hurricane_wind", "Hurricane & wind"], ["flood", "Flood"],
    ["severe_storm", "Tornado & hail"], ["heat", "Heat"],
  ];
  // Which side of the dot each name sits on, so neighbours don't collide. Default: right.
  const LABEL_SIDE = {
    minneapolis: "left", milwaukee: "left", chicago: "left", kansas_city: "left", memphis: "left",
    dallas: "left", houston: "left", miami: "left", detroit: "top", indianapolis: "bottom",
    phoenix: "bottom", salt_lake: "top", boston: "top",
  };

  const svg = document.getElementById("map");
  const layer = document.getElementById("map-hubs");
  const hubs = new Map();       // id -> { hub, scores: {hazard: {score, tier}}, node, ... }
  let hazard = "composite";
  let selected = null;
  let onSelect = () => {};

  const rad = (d) => (d * Math.PI) / 180;

  // Albers equal-area conic projection, with the same settings as the outline in us-map.json
  // (d3's geoAlbersUsa at 975x610), so hubs land on the right spot of the drawn map.
  const project = (() => {
    const s0 = Math.sin(rad(29.5)), n = (s0 + Math.sin(rad(45.5))) / 2;
    const c = 1 + s0 * (2 * n - s0), r0 = Math.sqrt(c) / n;
    const raw = (lon, lat) => {
      const r = Math.sqrt(c - 2 * n * Math.sin(rad(lat))) / n, a = rad(lon + 96) * n;
      return [r * Math.sin(a), r0 - r * Math.cos(a)];
    };
    const [cx, cy] = raw(-96.6, 38.7);
    return (lon, lat) => {
      const [x, y] = raw(lon, lat);
      return [487.5 + 1300 * (x - cx), 305 - 1300 * (y - cy)];
    };
  })();

  function make(tag, attrs, parent) {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    parent.append(node);
    return node;
  }

  function drawHub(entry) {
    const { hub } = entry;
    const [x, y] = project(hub.lon, hub.lat);
    entry.x = x; entry.y = y;
    const g = make("g", { class: "hub", tabindex: "0", role: "button" }, layer);
    // Hubs appear from west to east, the way weather usually crosses the country.
    g.style.setProperty("--delay", `${Math.round(x * 0.6)}ms`);
    entry.node = g;
    make("circle", { class: "hit", r: 16 }, g);     // larger, invisible touch target
    make("circle", { class: "alert-ring", r: 11 }, g);  // shown while a NOAA alert is active
    make("circle", { class: "halo", r: 11 }, g);    // shown when selected or mentioned
    entry.spokes = HAZARDS.map(([key], i) => {
      const s = make("line", { class: "spoke", "data-hazard": key, x1: 0, y1: 0, x2: 0, y2: -26 }, g);
      s.style.setProperty("--turn", `${i * 72}deg`);
      return s;
    });
    entry.dot = make("circle", { class: "dot", r: 4.5 }, g);
    const side = entry.side = LABEL_SIDE[hub.id] || "right";
    const [dx, dy, anchor] = {
      right: [13, 4, "start"], left: [-13, 4, "end"], top: [0, -15, "middle"], bottom: [0, 24, "middle"],
    }[side];
    entry.label = make("text", { class: "hub-label", x: dx, y: dy, "text-anchor": anchor }, g);
    const choose = () => select(selected === hub.id ? null : hub.id);
    g.addEventListener("click", choose);
    g.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(); }
    });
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
      // Start a side label just past the spoke on that side (wind points right, heat left).
      if (e.side === "right" || e.side === "left") {
        const near = e.scores[e.side === "right" ? "hurricane_wind" : "heat"].score;
        const gap = Math.max(12, 0.95 * (6 + 0.26 * near) + 6);
        e.label.setAttribute("x", e.side === "right" ? gap : -gap);
      } else if (e.side === "top") {  // the winter spoke points up
        e.label.setAttribute("y", -(6 + 0.26 * e.scores.winter.score + 5));
      }
      e.node.classList.toggle("top", top.has(e));
      const showScore = top.has(e) || e.hub.id === selected || e.node.classList.contains("mentioned");
      e.label.textContent = showScore ? `${e.hub.name} ${score.toFixed(0)}` : e.hub.name;
      const alerts = e.alerts.length ? `. Active alert: ${e.alerts.map((a) => a.event).join(", ")}` : "";
      e.node.setAttribute("aria-label", `${e.hub.name}: ${score.toFixed(1)} of 100, ${tier}${alerts}`);
      e.node.classList.toggle("alert", e.alerts.length > 0);
      e.node.classList.toggle("alert-severe", e.alerts.some((a) => ["Severe", "Extreme"].includes(a.severity)));
      e.node.setAttribute("aria-pressed", String(e.hub.id === selected));
      e.node.classList.toggle("selected", e.hub.id === selected);
    }
  }

  function select(id) {
    selected = id;
    update();
    const e = id && hubs.get(id);
    if (e) layer.append(e.node);  // draw it above its neighbours
    if (e && document.activeElement !== e.node) e.node.focus({ preventScroll: true });
    onSelect(e || null);
  }

  // Hub symbols keep the same on-screen size however large the map is drawn.
  function resize() {
    const w = svg.getBoundingClientRect().width;
    if (!w) return;
    const k = 975 / w;
    for (const e of hubs.values()) e.node.setAttribute("transform", `translate(${e.x} ${e.y}) scale(${k})`);
  }

  async function getJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function load() {
    const keys = ["composite", ...HAZARDS.map(([k]) => k)];
    const [shape, hubList, ...rankings] = await Promise.all([
      getJson("/static/us-map.json"), getJson("/hubs"), ...keys.map((k) => getJson(`/rankings?hazard=${k}`)),
    ]);
    document.getElementById("map-land").setAttribute("d", shape.land);
    document.getElementById("map-borders").setAttribute("d", shape.borders);
    for (const hub of hubList) hubs.set(hub.id, { hub, scores: {}, alerts: [] });
    keys.forEach((k, i) => rankings[i].forEach((r) => { hubs.get(r.hub_id).scores[k] = r; }));
    // Kept apart, because the what-if sliders replace scores.composite.
    for (const e of hubs.values()) e.standard = e.scores.composite;
    hubs.forEach(drawHub);
    resize();
    update();
    new ResizeObserver(resize).observe(svg);
    // Two frames later, so the browser has the start state to animate from.
    requestAnimationFrame(() => requestAnimationFrame(() => svg.classList.add("ready")));
  }

  return {
    HAZARDS,
    load,
    select,
    setHazard(h) { hazard = h; update(); },
    get entries() { return [...hubs.values()]; },
    refresh: update,
    // alerts: { hub_id: [alert, ...] }, only for hubs that have any
    setAlerts(alerts) {
      for (const e of hubs.values()) e.alerts = alerts[e.hub.id] || [];
      update();
    },
    // Light up the hubs an answer talks about.
    mention(ids) {
      for (const e of hubs.values()) e.node.classList.toggle("mentioned", ids.includes(e.hub.id));
      svg.classList.toggle("has-mentions", ids.some((id) => hubs.has(id)));
      if (hubs.size) update();
    },
    set onSelect(fn) { onSelect = fn; },
  };
})();

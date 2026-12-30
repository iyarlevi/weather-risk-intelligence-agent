// "What if" weights: re-weight the five hazards and see the map and ranking change.
// The scoring rule is the same as in app/scoring/engine.py: overall score = the hazard scores
// averaged by weight. Weights and tier limits come from GET /methodology, so changing
// config/scoring.yaml also changes the starting point here. Nothing is saved on the server.
// Exposes one global, WhatIf, that app.js uses.

const WhatIf = (() => {
  let standard = null;   // { winter: 0.27, ... } from the scoring config
  let tiers = [];        // [{ min, label }], highest first
  let sliders = {};      // hazard -> slider value, 0-100
  let onChange = () => {};
  const inputs = {};

  // Sliders are relative: their shares always add up to 100%.
  function shares() {
    const total = Object.values(sliders).reduce((a, b) => a + b, 0);
    return Object.fromEntries(Object.entries(sliders).map(([k, v]) => [k, v / total]));
  }

  const isCustom = () => standard !== null &&
    Object.entries(sliders).some(([k, v]) => v !== Math.round(standard[k] * 100));

  // hazardScores: { winter: 58.4, ... } -> { score, tier, driver }
  function score(hazardScores) {
    const w = shares();
    const parts = Object.keys(w).map((k) => [k, hazardScores[k] * w[k]]);
    const total = parts.reduce((sum, [, v]) => sum + v, 0);
    const driver = parts.reduce((best, p) => (p[1] > best[1] ? p : best))[0];
    return { score: Math.round(total * 10) / 10, tier: tiers.find((t) => total >= t.min).label, driver };
  }

  function refresh() {
    const w = shares();
    for (const [k, { range, out }] of Object.entries(inputs)) {
      const pct = `${Math.round(w[k] * 100)}%`;
      range.value = sliders[k];
      range.setAttribute("aria-valuetext", `${pct} of the overall score`);
      out.textContent = pct;
    }
    onChange();
  }

  function reset() {
    for (const k of Object.keys(standard)) sliders[k] = Math.round(standard[k] * 100);
    refresh();
  }

  // Loads the standard weights and builds one slider per hazard inside `container`.
  async function load(container, hazards) {
    const res = await fetch("/methodology");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const m = await res.json();
    standard = Object.fromEntries(hazards.map(([k]) => [k, m.hazards[k].weight]));
    tiers = m.tiers;
    for (const [key, label] of hazards) {
      const row = document.createElement("label");
      row.className = "slider";
      const name = document.createElement("span");
      name.textContent = label;
      const out = document.createElement("output");
      const range = document.createElement("input");
      Object.assign(range, { type: "range", min: 0, max: 100, step: 1 });
      range.addEventListener("input", () => {
        sliders[key] = Number(range.value);
        // At least one hazard has to count, or there's nothing to average.
        if (Object.values(sliders).every((v) => v === 0)) sliders[key] = 1;
        refresh();
      });
      row.append(name, out, range);
      container.append(row);
      inputs[key] = { range, out };
    }
    reset();
  }

  return { load, reset, score, isCustom, set onChange(fn) { onChange = fn; } };
})();

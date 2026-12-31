// Weather Risk Intelligence: chat UI.
// A plain client of the HTTP API: POST /chat for the agent, GET /rankings for the ranking panel.
// The map lives in map.js.
// No framework or build step, so the server can serve this folder as-is.

const $ = (id) => document.getElementById(id);
const messagesEl = $("messages");
const inputEl = $("input");
const sendBtn = $("send");

const EXAMPLES = [
  "Which hubs in the Midwest are most exposed to winter disruption?",
  "Compare Miami and Houston in terms of hurricane and flood exposure.",
  "What percentage of days in Denver last year had snowfall?",
  "Why is the Dallas hub's weather disruption risk high?",
  "How is the risk score calculated?",
];

// ------------------------------------------------------------------ session id
// Kept in sessionStorage so a page refresh continues the same conversation.
// Wrapped in try/catch: storage can be blocked (private mode), and the app must still work.
let sessionId = null;
try { sessionId = sessionStorage.getItem("wria_session"); } catch (_) {}
function setSession(id) {
  sessionId = id;
  try { id ? sessionStorage.setItem("wria_session", id) : sessionStorage.removeItem("wria_session"); } catch (_) {}
}

// ------------------------------------------------------------------ helpers
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// Minimal, safe markdown: escape everything first, then allow **bold**, *italic* and line breaks.
function renderMarkdown(text) {
  const html = escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, "$1<em>$2</em>");
  const div = el("div", { class: "answer-text" });
  div.innerHTML = html.split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, "<br>")}</p>`).join("");
  return div;
}

function scrollToBottom() { messagesEl.scrollTop = messagesEl.scrollHeight; }
// Put a new answer's question at the top, so reading starts at the answer's first line.
// A very long question would push the answer off screen, so then the answer itself goes on top.
function scrollToAnswer(card) {
  const question = card.previousElementSibling;
  const target = question && question.offsetHeight < messagesEl.clientHeight / 2 ? question : card;
  const gap = parseFloat(getComputedStyle(messagesEl).paddingTop);  // keeps it clear of the fade at the top
  messagesEl.scrollTop += target.getBoundingClientRect().top - messagesEl.getBoundingClientRect().top - gap;
}
// "1 alert", not "1 alerts"
function unitFor(value, unit) {
  return value === 1 ? unit.replace(/^(alert|day|event|hub|point)s\b/, "$1") : unit;
}
// A question as a full-width row you can click (examples and follow-ups).
function questionRow(q) {
  return el("li", {}, el("button", { class: "question", type: "button", onclick: () => ask(q) }, q));
}
function startConversation() {
  const w = $("welcome");
  if (w) w.remove();
  $("layout").classList.add("chatting");  // on phones this gives the chat the whole screen
}

// ------------------------------------------------------------------ rendering
function renderUser(text) {
  startConversation();
  messagesEl.append(el("div", { class: "msg user" }, text));
  scrollToBottom();
}

function renderAgent(resp, { restored = false } = {}) {
  const a = resp.answer;
  const card = el("div", { class: `msg agent${restored ? "" : " fresh"}` });  // new answers ease in
  card.append(renderMarkdown(a.answer));

  // Scores are 0-100, so the gauge's width is the score itself.
  if (a.ranking.length) {
    card.append(el("ol", { class: "ranks" }, a.ranking.map((r) =>
      el("li", {},
        el("span", { class: "no" }, r.rank),
        el("span", { class: "name" }, r.name),
        el("span", { class: "score", "aria-label": `score ${r.score.toFixed(1)} of 100` }, r.score.toFixed(1)),
        el("span", { class: "note" }, r.note),
        el("span", { class: "gauge" }, el("i", { style: `width:${Math.max(0, Math.min(100, r.score))}%` }))),
    )));
  }

  // Key figures only when there's no ranking table (a ranking already shows its numbers).
  if (a.key_figures.length && !a.ranking.length) {
    card.append(el("div", { class: "figures" }, a.key_figures.slice(0, 8).map((f) =>
      el("div", { class: "figure" },
        el("span", { class: "v" }, `${f.value}${f.unit === "%" ? "%" : ""}`),
        f.unit !== "%" ? el("span", { class: "u" }, ` ${unitFor(f.value, f.unit)}`) : null,
        el("span", { class: "l" }, f.label))
    )));
  }

  const list = (title, items) => items.length
    ? el("details", {}, el("summary", {}, `${title} (${items.length})`), el("ul", {}, items.map((x) => el("li", {}, x))))
    : null;
  card.append(el("div", { class: "more" },
    list("Reasoning", a.reasoning),
    list("Assumptions", a.assumptions),
    list("Data sources", a.data_sources),
  ));

  card.append(el("p", { class: "answer-meta" },
    el("span", { class: `conf conf-${a.confidence}` },
      `${a.confidence[0].toUpperCase()}${a.confidence.slice(1)} confidence.`),
    ` ${a.confidence_reason}`,
    restored ? null : ` Answered in ${(resp.latency_ms / 1000).toFixed(1)} s.`,
  ));

  // The server's grounding check: numbers the AI quoted that no tool returned.
  for (const w of resp.grounding_warnings) {
    card.append(el("p", { class: "warning" }, "Unverified: ", w));
  }

  if (a.follow_up_suggestions.length) {
    card.append(el("ul", { class: "followups" }, a.follow_up_suggestions.map(questionRow)));
  }

  messagesEl.append(card);
  scrollToAnswer(card);
  HubMap.mention([...a.hubs, ...a.ranking.map((r) => r.hub_id)]);
  if (!restored) speak(a.answer);
}

function renderError(text) {
  messagesEl.append(el("div", { class: "msg agent error" }, text));
  scrollToBottom();
}

// ------------------------------------------------------------------ chat
let busy = false;

async function ask(question) {
  question = question.trim();
  if (!question || busy) return;
  busy = true;
  HubMap.select(null);  // close the hub card; the answer highlights its own hubs
  if (isNarrow() && !$("whatif").hidden) setWhatIfOpen(false);  // on phones it covers the chat
  sendBtn.disabled = true;
  inputEl.value = "";
  autoGrow();
  renderUser(question);

  // Show elapsed time: answers take 10-20 s because the agent calls tools first.
  const secs = el("span", { class: "secs" });
  const thinking = el("div", { class: "msg agent thinking" },
    el("span", { class: "dial", "aria-hidden": "true" }), el("span", {}, "Checking the data", secs));
  messagesEl.append(thinking);
  scrollToBottom();
  const t0 = Date.now();
  const timer = setInterval(() => { secs.textContent = `, ${Math.round((Date.now() - t0) / 1000)} s`; }, 1000);

  try {
    const res = await fetch("/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: question, session_id: sessionId }),
    });
    const body = await res.json().catch(() => ({}));
    thinking.remove();
    if (!res.ok) {
      const detail = typeof body.detail === "string" ? body.detail : `HTTP ${res.status}`;
      renderError(`The agent couldn't answer: ${detail}`);
    } else {
      setSession(body.session_id);
      renderAgent(body);
    }
  } catch (err) {
    thinking.remove();
    renderError(`Can't reach the server (${err.message}). Is it running?`);
  } finally {
    clearInterval(timer);
    busy = false;
    sendBtn.disabled = false;
    inputEl.focus();
  }
}

$("chat-form").addEventListener("submit", (e) => { e.preventDefault(); ask(inputEl.value); });
inputEl.addEventListener("keydown", (e) => {
  // Enter sends; Shift+Enter adds a new line.
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(inputEl.value); }
});
function autoGrow() { inputEl.style.height = "auto"; inputEl.style.height = `${inputEl.scrollHeight}px`; }
inputEl.addEventListener("input", autoGrow);

$("new-chat").addEventListener("click", async () => {
  if (sessionId) fetch(`/chat/${encodeURIComponent(sessionId)}`, { method: "DELETE" }).catch(() => {});
  setSession(null);
  messagesEl.replaceChildren(welcomeNode);
  $("layout").classList.remove("chatting", "map-open");
  $("map-toggle").setAttribute("aria-expanded", "false");
  HubMap.mention([]);
  inputEl.focus();
});

// Example questions on the welcome screen.
const welcomeNode = $("welcome");
$("examples").append(...EXAMPLES.map(questionRow));

// ------------------------------------------------------------------ map + ranking panel
// One hazard choice drives both the map and the ranking.
const HAZARD_LABELS = Object.fromEntries([["composite", "Overall"], ...HubMap.HAZARDS]);
let hazard = "composite";

// The question asked about a hub follows the selected hazard.
function hubQuestion(name) {
  return hazard === "composite"
    ? `Why does the ${name} hub have this overall weather risk score?`
    : `Explain the ${name} hub's ${HAZARD_LABELS[hazard].toLowerCase()} risk score.`;
}

function scoreBar(r) {
  return el("span", { class: "track" }, el("i", { class: `tier-${r.tier}`, style: `width:${r.score}%` }));
}

// Rows for the overall ranking under the what-if weights, in the same shape as /rankings plus
// `moved`: how many places the hub climbed compared with the standard weights.
function whatIfRows(region) {
  const place = (list, key) => new Map(
    [...list].sort((a, b) => key(b) - key(a) || a.hub.id.localeCompare(b.hub.id)).map((e, i) => [e, i + 1]));
  const pool = HubMap.entries.filter((e) => !region || e.hub.region === region);
  const before = place(pool, (e) => e.standard.score);
  return [...place(pool, (e) => e.scores.composite.score)].map(([e, rank]) => ({
    ...e.scores.composite, rank, name: e.hub.name, moved: before.get(e) - rank,
  }));
}

function movedMark(n) {
  if (!n) return null;
  return el("span", { class: "moved", "aria-label": `${n > 0 ? "up" : "down"} ${Math.abs(n)}` },
    `${n > 0 ? "▲" : "▼"}${Math.abs(n)}`);
}

function renderRanking(rows) {
  $("ranking-list").replaceChildren(...rows.map((r) => el("li", {},
    el("button", {
      type: "button",
      title: `${r.tier}. Main driver: ${r.top_driver}`,
      onclick: () => { if (isNarrow()) setRankingOpen(false); ask(hubQuestion(r.name)); },
    },
      el("span", { class: "no" }, r.rank), el("span", {}, r.name, " ", movedMark(r.moved)), scoreBar(r),
      el("span", { class: "num" }, r.score.toFixed(1))),
  )));
}

async function loadRanking() {
  const region = $("rank-region").value;
  if (hazard === "composite" && WhatIf.isCustom()) { renderRanking(whatIfRows(region)); return; }
  const wanted = hazard;
  const params = new URLSearchParams({ hazard });
  if (region) params.set("region", region);
  try {
    const res = await fetch(`/rankings?${params}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rows = await res.json();
    // Drop the reply if the hazard, region or weights changed while it was loading.
    if (wanted !== hazard || region !== $("rank-region").value) return;
    if (hazard === "composite" && WhatIf.isCustom()) return;
    renderRanking(rows);
  } catch (err) {
    $("ranking-list").replaceChildren(el("li", {}, `Couldn't load the ranking: ${err.message}`));
  }
}

function updateTitle() {
  const custom = hazard === "composite" && WhatIf.isCustom();
  $("ranking-title").textContent = custom ? "Your weights" : `${HAZARD_LABELS[hazard]} risk`;
}

function setHazard(next) {
  hazard = next;
  for (const b of $("hazards").children) b.setAttribute("aria-pressed", String(b.dataset.hazard === next));
  updateTitle();
  $("legend-note").textContent = next === "composite"
    ? "Spokes, clockwise from top: winter, wind, flood, storms, heat"
    : `Bright spoke: ${HAZARD_LABELS[next].toLowerCase()} score`;
  HubMap.setHazard(next);
  HubMap.select(null);
  loadRanking();
}
$("hazards").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b) setHazard(b.dataset.hazard);
});
$("rank-region").addEventListener("change", loadRanking);

// Selecting a hub on the map opens a card with its five hazard scores. It doesn't ask the
// agent by itself: that costs an API call, so it needs the button.
HubMap.onSelect = (entry) => {
  const card = $("hub-card");
  card.hidden = !entry;
  if (!entry) return;
  card.classList.toggle("at-right", HubMap.isLeft(entry));  // don't cover the hub itself
  const total = entry.scores.composite;
  card.replaceChildren(
    el("button", { class: "close", type: "button", "aria-label": "Close", onclick: () => HubMap.select(null) }, "×"),
    el("h2", {}, entry.hub.name),
    el("p", { class: "sub" }, WhatIf.isCustom()
      ? `${total.tier} with your weights, ${total.score.toFixed(1)} (standard ${entry.standard.score.toFixed(1)})`
      : `${total.tier} overall, ${total.score.toFixed(1)} of 100`),
    entry.alerts.length ? alertList(entry) : null,
    ...HubMap.HAZARDS.map(([key, label]) => el("div", { class: "row" },
      el("span", {}, label), scoreBar(entry.scores[key]), el("span", { class: "num" }, entry.scores[key].score.toFixed(0)))),
    el("button", { class: "btn-signal", type: "button",
      onclick: () => ask(hubQuestion(entry.hub.name)) }, `Ask about ${entry.hub.name}`),
  );
};

// ------------------------------------------------------------------ live NOAA alerts
// NOAA times carry the hub's own UTC offset, so reading the clock part of the text as it is
// gives the hub's local time, wherever the user is.
function hubTime(iso) {
  const d = new Date(`${iso.slice(0, 19)}Z`);
  return isNaN(d) ? "" : d.toLocaleString("en-US",
    { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function alertList(entry) {
  const shown = entry.alerts.slice(0, 3), more = entry.alerts.length - shown.length;
  return el("div", { class: "alerts" },
    ...shown.map((a) => el("p", {},
      el("strong", {}, a.event),
      a.ends ? el("span", {}, `Until ${hubTime(a.ends)}, hub time`) : null)),
    more > 0 ? el("p", {}, `and ${more} more`) : null,
    el("button", { type: "button",
      onclick: () => ask(`What weather alerts are active at the ${entry.hub.name} hub right now, and what do they mean for operations?`),
    }, "Ask about the alerts"));
}

async function loadAlerts() {
  const line = $("live-alerts");
  try {
    const res = await fetch("/live-alerts");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { alerts, unavailable, checked_at } = await res.json();
    HubMap.setAlerts(alerts);
    const hit = HubMap.entries.filter((e) => e.alerts.length);
    const time = new Date(checked_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const nodes = [];
    if (hit.length) {
      nodes.push("NOAA alerts now: ");
      hit.forEach((e, i) => nodes.push(i ? ", " : "",
        el("button", { type: "button", onclick: () => HubMap.select(e.hub.id) }, e.hub.name)));
      nodes.push(". ");
    } else if (!unavailable.length) {
      nodes.push("No NOAA alerts at any hub. ");
    }
    // Never let "couldn't check" look like "all clear".
    if (unavailable.length) nodes.push(`Couldn't check ${unavailable.length} of ${HubMap.entries.length} hubs. `);
    nodes.push(`Checked ${time}.`);
    line.replaceChildren(...nodes);
  } catch (_) {
    HubMap.setAlerts({});  // don't keep showing alerts we can no longer confirm
    line.textContent = "Live NOAA alerts aren't available right now.";
  }
  line.hidden = false;
}

// ------------------------------------------------------------------ what-if weights
WhatIf.onChange = () => {
  const custom = WhatIf.isCustom();
  for (const e of HubMap.entries) {
    if (!custom) { e.scores.composite = e.standard; continue; }
    const scores = Object.fromEntries(HubMap.HAZARDS.map(([k]) => [k, e.scores[k].score]));
    const { score, tier, driver } = WhatIf.score(scores);
    e.scores.composite = { score, tier, top_driver: HAZARD_LABELS[driver] };
  }
  $("whatif-reset").disabled = !custom;
  $("whatif-toggle").classList.toggle("custom", custom);
  $("whatif-toggle").textContent = custom ? "Your weights are on" : "Adjust weights";
  $("whatif-top").replaceChildren(...whatIfRows("").slice(0, 5).map((r) =>
    el("li", {}, `${r.rank}. ${r.name} ${r.score.toFixed(1)} `, movedMark(r.moved))));
  if (hazard !== "composite") { setHazard("composite"); return; }  // the weights only affect Overall
  HubMap.refresh();
  updateTitle();
  loadRanking();
};

function setWhatIfOpen(open) {
  $("whatif").hidden = !open;
  $("whatif-toggle").hidden = open;
  $("whatif-toggle").setAttribute("aria-expanded", String(open));
  if (open) {
    HubMap.select(null);  // the hub card would sit on top of the map we want to watch
    if (hazard !== "composite") setHazard("composite");
    $("sliders").querySelector("input").focus();
  }
}
$("whatif-toggle").addEventListener("click", () => setWhatIfOpen(true));
$("whatif-close").addEventListener("click", () => { setWhatIfOpen(false); $("whatif-toggle").focus(); });
$("whatif-reset").addEventListener("click", () => WhatIf.reset());

// The ranking is hidden by default; this button opens and closes it.
const isNarrow = () => window.matchMedia("(max-width: 900px)").matches;
const rankingToggle = $("ranking-toggle");
function setRankingOpen(open) {
  $("ranking-panel").hidden = !open;
  rankingToggle.setAttribute("aria-expanded", String(open));
  rankingToggle.textContent = open ? "Hide hub ranking" : "Show hub ranking";
}
rankingToggle.addEventListener("click", () => setRankingOpen($("ranking-panel").hidden));
$("ranking-close").addEventListener("click", () => { setRankingOpen(false); rankingToggle.focus(); });
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { setRankingOpen(false); HubMap.select(null); }
});

// Phones only: bring the map back during a conversation.
$("map-toggle").addEventListener("click", () => {
  const open = $("layout").classList.toggle("map-open");
  $("map-toggle").setAttribute("aria-expanded", String(open));
});

async function loadStatus() {
  try {
    const h = await (await fetch("/health")).json();
    $("data-status").textContent =
      `${h.hubs} hubs, daily weather from ${h.history_window.replace("..", " to ")}.` +
      (h.llm_configured ? "" : " No API key is set, so questions can't be answered yet.");
  } catch (_) {}
}

// ------------------------------------------------------------------ voice (bonus)
// Speech-to-text uses the browser's Web Speech API (Chrome, Edge, Safari). No server changes.
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (Recognition) {
  const mic = $("mic");
  mic.hidden = false;
  const rec = new Recognition();
  rec.lang = "en-US";
  rec.interimResults = true;
  let listening = false;
  rec.onresult = (e) => {
    inputEl.value = Array.from(e.results).map((r) => r[0].transcript).join("");
    autoGrow();
    // Send automatically when the browser marks the phrase as final.
    if (e.results[e.results.length - 1].isFinal) ask(inputEl.value);
  };
  rec.onend = () => { listening = false; mic.classList.remove("listening"); };
  rec.onerror = () => { listening = false; mic.classList.remove("listening"); };
  mic.addEventListener("click", () => {
    if (listening) { rec.stop(); return; }
    listening = true;
    mic.classList.add("listening");
    rec.start();
  });
}

// Text-to-speech for answers, when "Read aloud" is ticked.
function speak(text) {
  if (!$("speak-toggle").checked || !window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(new SpeechSynthesisUtterance(text.replace(/\*+/g, "")));
}

// After a refresh, redraw the stored conversation so what's on screen matches what the
// agent remembers. Unknown or expired sessions simply start fresh.
async function restoreHistory() {
  if (!sessionId) return;
  try {
    const res = await fetch(`/chat/${encodeURIComponent(sessionId)}`);
    const turns = res.ok ? await res.json() : [];
    if (!turns.length) { setSession(null); return; }
    for (const t of turns) {
      renderUser(t.question);
      renderAgent({
        answer: t.answer,
        tool_calls: t.tools.map((name) => ({ name })),
        grounding_warnings: [],
        latency_ms: 0,
      }, { restored: true });
    }
  } catch (_) {}
}

// ------------------------------------------------------------------ start
async function start() {
  // The map first, so a restored conversation can highlight its hubs. The chat works without it.
  try {
    await HubMap.load();
    loadAlerts();
    // Refresh while the page is being looked at. The server asks NOAA at most every 5 minutes.
    setInterval(() => { if (!document.hidden) loadAlerts(); }, 5 * 60 * 1000);
    WhatIf.load($("sliders"), HubMap.HAZARDS)
      .then(() => { $("whatif-toggle").hidden = false; })
      .catch(() => {});  // the button stays hidden if the weights can't be loaded
  } catch (err) { $("legend-note").textContent = `Couldn't load the map: ${err.message}`; }
  restoreHistory();
}
setHazard("composite");
loadStatus();
start();
if (!isNarrow()) inputEl.focus();  // on phones this would pop up the keyboard

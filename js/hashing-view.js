import { Ring, assign, hash32, loadStats, moduloLookup, moved } from "./hashing.js";

const { Spring, animate, toast, reducedMotion } = window.UI;
const $ = (s) => document.querySelector(s);
const NS = "http://www.w3.org/2000/svg";
const KEYS = Array.from({ length: 2000 }, (_, i) => `user:${i}`);
const SHOWN = 500; // keys drawn on the ring (all 2,000 are counted)
const CX = 250, CY = 250, R = 200, TAU = Math.PI * 2;
const LETTERS = "ABCDEFGH";
const MAX = 8; // the palette has 8 validated slots; a 9th server would need a generated color

UI.stickyNav();
const ring = new Ring(40);
const slots = new Map(); // server name -> palette slot. A color follows its server for life.
let assignment = [];
let highlight = null;
const color = (server) => `var(--s${slots.get(server) + 1})`;

function addServer() {
  if (slots.size >= MAX) { toast(`This demo goes up to ${MAX} servers.`); return null; }
  const used = new Set(slots.values());
  const slot = [...Array(MAX).keys()].find((s) => !used.has(s));
  const name = `Server ${LETTERS[slot]}`;
  slots.set(name, slot);
  ring.add(name);
  return name;
}

function removeServer(name) {
  if (slots.size <= 1) { toast("Keep at least one server."); return false; }
  ring.remove(name);
  slots.delete(name);
  if (highlight === name) highlight = null;
  return true;
}

// ---------- Changes and their cost ----------
function servers() {
  return [...slots.keys()].sort();
}

function change(describe, mutate) {
  const before = assignment;
  const modBefore = assign(KEYS, (k) => moduloLookup(k, servers()));
  const nBefore = slots.size;
  if (mutate() === false) return;
  assignment = assign(KEYS, (k) => ring.lookup(k));
  const modAfter = assign(KEYS, (k) => moduloLookup(k, servers()));
  const ringMoved = moved(before, assignment);
  const modMoved = moved(modBefore, modAfter);
  const nAfter = slots.size;
  // When N changes by one, at least 1/max(N) of keys must move: the new (or departing) server's fair share.
  const ideal = nBefore === nAfter ? 0 : 1 / Math.max(nBefore, nAfter);
  report(describe, ringMoved, modMoved, ideal, nBefore !== nAfter);
  draw(before);
}

function pct(n) {
  return `${(n * 100).toFixed(1)}%`;
}

function report(describe, ringMoved, modMoved, ideal, membership) {
  $("#change").textContent = describe;
  $("#m-ring").textContent = pct(ringMoved / KEYS.length);
  $("#m-ring-n").textContent = `${ringMoved.toLocaleString()} keys`;
  $("#m-mod").textContent = membership ? pct(modMoved / KEYS.length) : "0%";
  $("#m-mod-n").textContent = membership ? `${modMoved.toLocaleString()} keys` : "N didn't change";
  $("#m-ideal").textContent = pct(ideal);
  $("#t-ring").classList.toggle("ok", membership);
  $("#t-mod").classList.toggle("bad", membership);
}

// ---------- Ring drawing ----------
const svg = $("#ring");
const mk = (tag, attrs = {}, parent = svg) => {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  parent.appendChild(e);
  return e;
};
mk("circle", { cx: CX, cy: CY, r: R, class: "track" });
const arcLayer = mk("g"), tickLayer = mk("g"), keyLayer = mk("g");
const center = mk("text", { x: CX, y: CY + 4, "text-anchor": "middle", class: "center-label" });
const centerSub = mk("text", { x: CX, y: CY + 26, "text-anchor": "middle", class: "center-sub" });

const angle = (h) => (h / 2 ** 32) * TAU - Math.PI / 2;
const at = (a, r) => [CX + r * Math.cos(a), CY + r * Math.sin(a)];

// Keys sit inside the ring at their hash angle, spread radially so they don't stack.
const keyDots = KEYS.slice(0, SHOWN).map((k, i) => {
  const a = angle(hash32(k));
  const r = 120 + (hash32(`r:${k}`) % 60);
  const [x, y] = at(a, r);
  return { el: mk("circle", { cx: x.toFixed(1), cy: y.toFixed(1), r: 2.6, class: "key" }, keyLayer), i };
});

function draw(previous = null) {
  arcLayer.textContent = "";
  tickLayer.textContent = "";
  const pts = ring.points;
  for (let i = 0; i < pts.length; i++) {
    const prev = i === 0 ? pts[pts.length - 1].hash - 2 ** 32 : pts[i - 1].hash;
    const a0 = angle(prev), a1 = angle(pts[i].hash);
    const [x0, y0] = at(a0, R), [x1, y1] = at(a1, R);
    const large = a1 - a0 > Math.PI ? 1 : 0;
    mk("path", {
      d: `M${x0.toFixed(2)},${y0.toFixed(2)}A${R},${R} 0 ${large} 1 ${x1.toFixed(2)},${y1.toFixed(2)}`,
      class: "arc", "data-server": pts[i].server,
      stroke: color(pts[i].server),
    }, arcLayer);
    // Each virtual node's position: a tick just outside the ring.
    const [tx0, ty0] = at(a1, R + 10), [tx1, ty1] = at(a1, R + 17);
    mk("line", { x1: tx0, y1: ty0, x2: tx1, y2: ty1, class: "tick", "data-server": pts[i].server, stroke: color(pts[i].server) }, tickLayer);
  }

  const movedNow = [];
  for (const dot of keyDots) {
    const owner = assignment[dot.i];
    dot.el.setAttribute("fill", color(owner));
    dot.el.dataset.server = owner;
    if (previous && previous[dot.i] !== undefined && previous[dot.i] !== owner) movedNow.push(dot.el);
  }
  // The keys that changed hands swell briefly, so you can see where on the ring the change landed.
  if (movedNow.length && !reducedMotion.matches) {
    const s = new Spring(1, { damping: 0.7, response: 0.35 });
    s.x = 2.6;
    s.target = 1;
    animate("moved", [s], () => movedNow.forEach((el) => el.setAttribute("r", (2.6 * s.x).toFixed(2))));
  }

  center.textContent = `${slots.size} ${slots.size === 1 ? "server" : "servers"}`;
  centerSub.textContent = `${ring.points.length.toLocaleString()} points on the ring`;
  drawServers();
  drawBars();
  applyHighlight();
}

// Highlighting only fades what's already drawn. It must not rebuild the server list:
// that would replace the Remove button under the pointer before the click lands.
function applyHighlight() {
  for (const el of svg.querySelectorAll("[data-server]")) el.classList.toggle("dim", highlight !== null && el.dataset.server !== highlight);
}

// ---------- Server list (legend + controls) ----------
function drawServers() {
  const ul = $("#servers");
  ul.textContent = "";
  const share = ring.ownership();
  for (const name of servers()) {
    const li = document.createElement("li");
    li.style.setProperty("--c", color(name));
    li.innerHTML = `<span class="sw" aria-hidden="true"></span><span class="name"></span><span class="share"></span><button type="button">Remove</button>`;
    li.querySelector(".name").textContent = name;
    li.querySelector(".share").textContent = pct(share[name] || 0);
    const btn = li.querySelector("button");
    btn.setAttribute("aria-label", `Remove ${name}`);
    btn.addEventListener("click", (e) => {
      const list = servers();
      change(`Removed ${name} (${list.length} → ${list.length - 1} servers)`, () => removeServer(name));
      // From the keyboard, keep focus in the list instead of dropping it with the button.
      if (e.detail === 0) {
        const buttons = [...ul.querySelectorAll("button")];
        buttons[Math.min(list.indexOf(name), buttons.length - 1)]?.focus();
      }
    });
    // Hover or focus a server to pick out its arcs and keys on the ring.
    const on = () => { highlight = name; applyHighlight(); };
    const off = () => { if (highlight === name) { highlight = null; applyHighlight(); } };
    li.addEventListener("pointerenter", on);
    li.addEventListener("pointerleave", off);
    btn.addEventListener("focus", on);
    btn.addEventListener("blur", off);
    ul.appendChild(li);
  }
}

// ---------- Load bars ----------
function drawBars() {
  const list = servers();
  const stats = loadStats(assignment, list);
  const max = Math.max(...Object.values(stats.counts), stats.mean) * 1.15;
  const root = $("#bars");
  const existing = new Map([...root.children].map((row) => [row.dataset.server, row]));
  root.textContent = "";
  for (const name of list) {
    let row = existing.get(name);
    if (!row) {
      row = document.createElement("div");
      row.className = "bar-row";
      row.dataset.server = name;
      row.innerHTML = `<span class="lbl"></span><span class="bar-track"><span class="mean" aria-hidden="true"></span><span class="bar"></span><span class="bar-val"></span></span>`;
      row.querySelector(".lbl").textContent = name;
    }
    const n = stats.counts[name];
    const w = (n / max) * 100;
    const bar = row.querySelector(".bar");
    bar.style.setProperty("--c", color(name));
    bar.style.width = `${w}%`;
    const val = row.querySelector(".bar-val");
    val.textContent = n.toLocaleString();
    val.style.left = `${w}%`;
    row.querySelector(".mean").style.left = `${(stats.mean / max) * 100}%`;
    root.appendChild(row);
  }
  $("#spread").textContent = `Busiest server: ${stats.peakToMean.toFixed(2)}× the average`;
  $("#mean-label").textContent = `Even split: ${Math.round(stats.mean).toLocaleString()} each`;
  const share = ring.ownership();
  const rows = $("#rows");
  rows.textContent = "";
  for (const name of list) {
    const tr = rows.insertRow();
    tr.insertCell().textContent = name;
    tr.insertCell().textContent = stats.counts[name].toLocaleString();
    tr.insertCell().textContent = pct(share[name] || 0);
  }
}

// ---------- Controls ----------
$("#add").addEventListener("click", () => {
  let name = null;
  change("", () => { name = addServer(); return name !== null; });
  if (name) $("#change").textContent = `Added ${name} (${slots.size - 1} → ${slots.size} servers)`;
});
$("#remove").addEventListener("click", () => {
  const list = servers();
  const name = list[Math.floor(Math.random() * list.length)];
  change(`Removed ${name} (${list.length} → ${list.length - 1} servers)`, () => removeServer(name));
});
let sliderTimer, dragStart = null;
$("#vnodes").addEventListener("input", (e) => {
  const v = Number(e.target.value);
  $("#vnodes-out").textContent = v;
  clearTimeout(sliderTimer);
  // Live while dragging: redraw at once, report what moved once the slider settles.
  dragStart ??= { vnodes: ring.vnodes, assignment };
  ring.setVnodes(v);
  assignment = assign(KEYS, (k) => ring.lookup(k));
  draw();
  sliderTimer = setTimeout(() => {
    const { vnodes: from, assignment: before } = dragStart;
    dragStart = null;
    report(`Virtual nodes ${from} → ${v}: the arcs reshuffle, but the number of servers didn't change`, moved(before, assignment), 0, 0, false);
  }, 150);
});

// ---------- Start: four servers ----------
for (let i = 0; i < 4; i++) addServer();
assignment = assign(KEYS, (k) => ring.lookup(k));
draw();

import { CANDIDATE, LEADER, Raft } from "./raft.js";

const { Spring, animate, segmented, toast, reducedMotion } = window.UI;
const $ = (s) => document.querySelector(s);
const NS = "http://www.w3.org/2000/svg";
const N = 5, CX = 300, CY = 240, RADIUS = 168, NODE_R = 38;
const AUTO_WRITE_EVERY = 900; // simulated ms between background client writes

UI.stickyNav();
const raft = new Raft({ seed: (Date.now() % 1_000_000) + 1 });
// Someone who asked for less motion starts paused, and can step or press Play.
let speed = 0.2, paused = reducedMotion.matches, nextAutoWrite = 1200;

const pos = Array.from({ length: N }, (_, i) => {
  const a = (-90 + i * (360 / N)) * (Math.PI / 180);
  return { x: CX + RADIUS * Math.cos(a), y: CY + RADIUS * Math.sin(a) };
});

// ---------- Build the stage ----------
const svg = $("#stage");
const el = (tag, attrs = {}, parent = svg) => {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  parent.appendChild(e);
  return e;
};
const linkLayer = el("g"), msgLayer = el("g"), nodeLayer = el("g");
const links = [];
for (let a = 0; a < N; a++) for (let b = a + 1; b < N; b++) {
  links.push({ a, b, line: el("line", { x1: pos[a].x, y1: pos[a].y, x2: pos[b].x, y2: pos[b].y, class: "link" }, linkLayer) });
}
const nodes = pos.map((p, i) => {
  const g = el("g", { class: "node", transform: `translate(${p.x} ${p.y})`, tabindex: "0", role: "button" }, nodeLayer);
  const pulse = el("circle", { r: NODE_R, class: "pulse" }, g);
  const timer = el("circle", { r: NODE_R + 8, class: "timer", pathLength: "100", transform: "rotate(-90)" }, g);
  el("circle", { r: NODE_R, class: "body" }, g);
  el("text", { class: "name", "text-anchor": "middle", y: 3 }, g).textContent = `S${i + 1}`;
  const term = el("text", { class: "term", "text-anchor": "middle", y: 20 }, g);
  const role = el("text", { class: "role", "text-anchor": "middle", y: p.y > CY ? NODE_R + 26 : -NODE_R - 16 }, g);
  g.addEventListener("click", () => openMenu(i));
  g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openMenu(i); } });
  return { g, pulse, timer, term, role };
});
const messages = new Map();

// ---------- Controls ----------
segmented($("#speed"), (v) => { speed = Number(v); });
function setPaused(value) {
  paused = value;
  $("#pause").textContent = paused ? "Play" : "Pause";
}
setPaused(paused);
$("#pause").addEventListener("click", () => setPaused(!paused));
$("#step").addEventListener("click", () => {
  setPaused(true);
  raft.step();
  afterTime();
  drawPanels();
});

// Clients write to whoever they believe leads. During a split that can be two servers,
// one on each side: exactly the case where Raft must not let both commit.
function clientWrites() {
  const leaders = raft.leaders();
  for (const leader of leaders) raft.request(undefined, leader.id);
  return leaders.length > 0;
}
const NEEDED = Math.floor(N / 2) + 1;
const upCount = () => raft.nodes.filter((n) => n.up).length;
function noLeader() {
  const canElect = raft.nodes.some((n) => n.up && raft.hasMajority(n.id));
  if (canElect) toast("No leader right now. One should be elected in a moment.");
  else if (upCount() < NEEDED) toast(`Only ${upCount()} of ${N} servers are up, and electing a leader takes ${NEEDED}. Restart one, or press Repair everything.`);
  else toast(`No group of ${NEEDED} servers can talk to each other, so no leader can be elected. Press Repair everything.`);
}
$("#write").addEventListener("click", () => { if (!clientWrites()) noLeader(); });
$("#crash-leader").addEventListener("click", () => {
  const leader = raft.leader();
  if (leader) raft.crash(leader.id);
  else noLeader();
});
$("#split").addEventListener("click", () => {
  // Put the leader on the small side: the interesting case.
  const leader = raft.leader();
  const first = leader ? leader.id : 0;
  const second = (first + 1) % N;
  const rest = [...Array(N).keys()].filter((i) => i !== first && i !== second);
  raft.partition([[first, second], rest]);
  // A client on the small side doesn't know about the split and keeps writing.
  if (leader) raft.request(undefined, leader.id);
});
$("#heal").addEventListener("click", () => {
  raft.heal();
  for (const node of raft.nodes) raft.restart(node.id);
});

// ---------- Per-server menu, anchored to the server it belongs to ----------
const menu = $("#popover");
let menuFor = null;
const menuSpring = new Spring(0, { damping: 1, response: 0.25 });

function isolated(id) {
  return raft.links[id].every((up, j) => j === id || !up);
}

function openMenu(id) {
  if (menuFor === id) return closeMenu();
  menuFor = id;
  const node = raft.nodes[id];
  menu.textContent = "";
  const item = (label, fn, cls = "") => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = label; b.className = cls; b.setAttribute("role", "menuitem");
    b.addEventListener("click", () => { fn(); closeMenu(); });
    menu.appendChild(b);
  };
  if (node.up) item(`Crash S${id + 1}`, () => raft.crash(id), "danger");
  else item(`Restart S${id + 1}`, () => raft.restart(id));
  if (isolated(id)) item("Reconnect to network", () => { for (let j = 0; j < N; j++) if (j !== id) raft.setLink(id, j, true); raft.say(`S${id + 1} reconnected`, "heal"); });
  else item("Cut off from network", () => { for (let j = 0; j < N; j++) if (j !== id) raft.setLink(id, j, false); raft.say(`S${id + 1} was cut off from the network`, "partition"); });

  // Place it beside the node, in page pixels, and grow it out of the node.
  const box = svg.getBoundingClientRect(), stage = svg.parentElement.getBoundingClientRect();
  const scale = box.width / 600;
  const nx = box.left - stage.left + pos[id].x * scale, ny = box.top - stage.top + pos[id].y * scale;
  menu.hidden = false;
  const w = menu.offsetWidth, h = menu.offsetHeight;
  const left = Math.min(Math.max(nx + (pos[id].x > CX ? -w - NODE_R * scale - 8 : NODE_R * scale + 8), 8), stage.width - w - 8);
  const top = Math.min(Math.max(ny - h / 2, 8), stage.height - h - 8);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menu.style.transformOrigin = `${nx - left}px ${ny - top}px`;
  menuSpring.jump(0);
  menuSpring.target = 1;
  animate(menu, [menuSpring], () => {
    menu.style.opacity = menuSpring.x;
    menu.style.transform = `scale(${0.85 + 0.15 * menuSpring.x})`;
  });
  menu.querySelector("button").focus();
}
function closeMenu() {
  if (menuFor === null) return;
  const id = menuFor;
  menuFor = null;
  menuSpring.target = 0; // shrink back into the node it came from
  animate(menu, [menuSpring], () => {
    menu.style.opacity = menuSpring.x;
    menu.style.transform = `scale(${0.85 + 0.15 * menuSpring.x})`;
  }, () => { menu.hidden = true; });
  nodes[id].g.focus({ preventScroll: true });
}
document.addEventListener("pointerdown", (e) => {
  if (menuFor !== null && !menu.contains(e.target) && !e.target.closest(".node")) closeMenu();
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });
menu.addEventListener("keydown", (e) => {
  const d = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (e.key === "Tab") closeMenu(); // focus goes back to the server, and Tab moves on from there
  if (!d) return;
  e.preventDefault();
  const items = [...menu.querySelectorAll("button")];
  items[(items.indexOf(document.activeElement) + d + items.length) % items.length].focus();
});

// ---------- Frame loop ----------
let last = performance.now(), lastPanels = 0, lastMatchCheck = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!paused) {
    raft.advance(dt * 1000 * speed);
    afterTime();
  }
  drawStage();
  if (now - lastPanels > 150) { lastPanels = now; drawPanels(); }
  requestAnimationFrame(frame);
}

function afterTime() {
  if (raft.now >= nextAutoWrite) {
    nextAutoWrite = raft.now + AUTO_WRITE_EVERY;
    clientWrites();
  }
  if (raft.now - lastMatchCheck > 250) { lastMatchCheck = raft.now; raft.checker.checkLogMatching(); }
}

/** A leader that can't reach a majority: it may not know yet, but it can't commit anything. */
const cutOff = (n) => n.role === LEADER && !raft.hasMajority(n.id);

function drawStage() {
  for (const l of links) l.line.classList.toggle("cut", !raft.links[l.a][l.b]);

  raft.nodes.forEach((n, i) => {
    const v = nodes[i];
    v.g.setAttribute("class", `node ${n.up ? n.role : "down"}${n.up && cutOff(n) ? " cut-off" : ""}`);
    v.term.textContent = n.up ? `term ${n.term}` : "down";
    const roleText = !n.up ? "Crashed" : n.role === LEADER ? (cutOff(n) ? "Leader (cut off)" : "Leader") : n.role === CANDIDATE ? `Candidate · ${n.votes.size} votes` : "Follower";
    v.role.textContent = roleText;
    v.g.setAttribute("aria-label", `Server ${i + 1}: ${roleText}, term ${n.term}. Press Enter for actions.`);
    // The ring drains toward the moment this server will start an election.
    const left = n.up && n.role !== LEADER ? Math.max(0, (n.deadline - raft.now) / (n.deadline - n.timerStart || 1)) : 0;
    v.timer.setAttribute("stroke-dasharray", `${(left * 100).toFixed(2)} 100`);
    // A leader radiates a soft pulse with each heartbeat round.
    if (n.up && n.role === LEADER && !reducedMotion.matches) {
      const p = (raft.now % raft.opts.heartbeat) / raft.opts.heartbeat;
      v.pulse.setAttribute("r", NODE_R + p * 14);
      v.pulse.style.opacity = (1 - p) * 0.45;
    } else v.pulse.style.opacity = 0;
  });

  const seen = new Set();
  for (const m of raft.inFlight.values()) {
    seen.add(m.id);
    let dot = messages.get(m.id);
    if (!dot) {
      const vote = m.type === "RequestVote" || m.type === "Vote";
      const reply = m.type === "Vote" || m.type === "AppendReply";
      const heartbeat = m.type === "AppendEntries" && m.body.entries.length === 0;
      dot = el("circle", { r: reply ? 3.5 : heartbeat ? 4 : 6, class: `msg ${vote ? "vote" : "append"}${reply ? " reply" : ""}${heartbeat ? " heartbeat" : ""}` }, msgLayer);
      messages.set(m.id, dot);
    }
    const t = Math.min(1, Math.max(0, (raft.now - m.sentAt) / (m.arriveAt - m.sentAt)));
    const a = pos[m.from], b = pos[m.to];
    const len = Math.hypot(b.x - a.x, b.y - a.y), ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
    // Travel edge to edge, offset slightly so requests and replies on one link don't overlap.
    const sx = a.x + ux * NODE_R, sy = a.y + uy * NODE_R, ex = b.x - ux * NODE_R, ey = b.y - uy * NODE_R;
    dot.setAttribute("cx", sx + (ex - sx) * t - uy * 5);
    dot.setAttribute("cy", sy + (ey - sy) * t + ux * 5);
  }
  for (const [id, dot] of messages) if (!seen.has(id)) { dot.remove(); messages.delete(id); }
  $("#clock").textContent = `${(raft.now / 1000).toFixed(1)} s`;
}

// ---------- Side panels ----------
const PROPERTIES = [
  ["Election safety", "At most one leader per term."],
  ["Leader append-only", "A leader never changes or deletes entries in its own log."],
  ["Log matching", "If two logs share an entry, they agree on everything before it."],
  ["Leader completeness", "Every new leader already has all committed entries."],
  ["State machine safety", "No two servers apply different entries at the same position."],
];
const checks = $("#checks");
for (const [name, desc] of PROPERTIES) {
  const li = document.createElement("li");
  li.innerHTML = `<span class="icon" aria-hidden="true">✓</span><b></b><p class="small"></p>`;
  li.querySelector("b").textContent = name;
  li.querySelector("p").textContent = desc;
  checks.appendChild(li);
}

// One line that answers "what am I looking at right now?"
function statusText() {
  const working = raft.nodes.find((n) => n.up && n.role === LEADER && !cutOff(n));
  const stuck = raft.nodes.find((n) => n.up && cutOff(n));
  if (working && stuck) return `The network is split. S${working.id + 1} leads the majority and can commit. S${stuck.id + 1} still thinks it leads, but it reaches only ${raft.reach(stuck.id)} of ${N} servers, so its writes can't commit.`;
  if (working) return `S${working.id + 1} is the leader. A write is safe once ${NEEDED} of the ${N} servers have it.`;
  if (raft.nodes.some((n) => n.up && raft.hasMajority(n.id))) return stuck
    ? `S${stuck.id + 1} can't reach a majority any more. The other side will elect its own leader.`
    : "No leader. The first server whose timer runs out will ask the others for votes.";
  return upCount() < NEEDED
    ? `Only ${upCount()} of ${N} servers are up. It takes ${NEEDED} to elect a leader or commit a write, so the cluster waits. Restart a server to continue.`
    : `No group of ${NEEDED} servers can talk to each other, so nothing can be committed until the network is repaired.`;
}

let lastNarration = null;
function drawPanels() {
  const status = statusText();
  if ($("#status").textContent !== status) $("#status").textContent = status;
  const v = raft.checker.violations;
  [...checks.children].forEach((li, i) => {
    const failed = v.filter((x) => x.property === PROPERTIES[i][0]);
    li.classList.toggle("fail", failed.length > 0);
    li.querySelector(".icon").textContent = failed.length ? "✕" : "✓";
    li.querySelector("b").textContent = failed.length ? `${PROPERTIES[i][0]}: violated` : `${PROPERTIES[i][0]}: holds`;
  });
  $("#n-term").textContent = Math.max(...raft.nodes.map((n) => n.term));
  $("#n-elections").textContent = raft.stats.elections;
  $("#n-committed").textContent = Math.max(...raft.nodes.map((n) => n.commitIndex));
  $("#n-dropped").textContent = raft.stats.dropped;

  if (raft.narration[0] !== lastNarration) {
    const feed = $("#feed");
    const known = raft.narration.indexOf(lastNarration);
    lastNarration = raft.narration[0];
    // Only add what's new, so the list doesn't jump under someone who is reading it.
    for (const item of raft.narration.slice(0, known === -1 ? 30 : known).reverse()) {
      const li = document.createElement("li");
      const t = document.createElement("time");
      t.textContent = `${(item.time / 1000).toFixed(1)}s`;
      const s = document.createElement("span");
      s.className = item.kind;
      s.textContent = item.text;
      li.append(t, s);
      feed.prepend(li);
    }
    while (feed.children.length > 30) feed.lastChild.remove();
  }
  drawLogs();
}

let drawnLogs = "";
function drawLogs() {
  // Rebuilding the table is only worth it when a log, a commit or a role changed.
  const now = JSON.stringify(raft.nodes.map((n) => [n.up, n.role, n.term, n.lastIndex, n.commitIndex]));
  if (now === drawnLogs) return;
  drawnLogs = now;
  const WINDOW = 16;
  const longest = Math.max(1, ...raft.nodes.map((n) => n.lastIndex));
  const start = Math.max(1, longest - WINDOW + 1);
  const table = $("#logs");
  table.textContent = "";
  const head = table.insertRow();
  head.appendChild(Object.assign(document.createElement("th"), { className: "row", textContent: "" }));
  for (let i = start; i <= start + WINDOW - 1; i++) head.appendChild(Object.assign(document.createElement("th"), { textContent: i }));
  raft.nodes.forEach((n, id) => {
    const row = table.insertRow();
    if (!n.up) row.className = "down";
    const th = document.createElement("th");
    th.className = "row";
    th.textContent = `S${id + 1}${n.up && n.role === LEADER ? " ★" : ""}`;
    row.appendChild(th);
    for (let i = start; i <= start + WINDOW - 1; i++) {
      const cell = row.insertCell();
      const entry = n.log[i - 1];
      if (!entry) { cell.className = "empty"; continue; }
      const committed = i <= n.commitIndex;
      cell.className = `entry${committed ? " committed" : ""}`;
      cell.textContent = entry.cmd === null ? "·" : entry.term;
      cell.title = `#${i} · term ${entry.term} · ${entry.cmd === null ? "no-op" : entry.cmd} · ${committed ? "committed" : "not committed"}`;
    }
  });
  $("#logs-note").textContent = start > 1 ? `Showing entries ${start}–${start + WINDOW - 1}` : "";
}

requestAnimationFrame(frame);

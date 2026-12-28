// Raft, as a deterministic discrete-event simulation.
//
// Follows Figure 2 of the Raft paper (Ongaro & Ousterhout, 2014): randomized
// election timeouts, RequestVote with the up-to-date log check, AppendEntries
// with the consistency check and conflict truncation, and the rule that a
// leader only counts replicas to commit entries from its own term.
// Two additions to Figure 2: a new leader appends a no-op, so entries from
// earlier terms get committed without waiting for the next client write (§8),
// and it skips straight to the end of a follower's log when that is shorter.
// Left out: snapshots, membership changes, client retries and linearizable reads.
//
// Time is virtual (milliseconds), so the visualizer can slow it down, pause
// it, and the tests can run thousands of seconds of chaos in a moment. An
// InvariantChecker watches every step for Raft's safety properties.
import { rng as makeRng } from "./rng.js";

export const FOLLOWER = "follower";
export const CANDIDATE = "candidate";
export const LEADER = "leader";

const DEFAULTS = {
  n: 5,
  seed: 1,
  electionMin: 150,
  electionMax: 300,
  heartbeat: 50,
  latencyMin: 8,
  latencyMax: 22,
  maxBatch: 8, // entries per AppendEntries
};

class Node {
  constructor(id, n) {
    this.id = id;
    this.up = true;
    // Persistent state: survives crashes.
    this.term = 0;
    this.votedFor = null;
    this.log = []; // 1-based in the paper; log[i - 1] here. Entries: { term, cmd }
    // Volatile state: lost on a crash.
    this.role = FOLLOWER;
    this.commitIndex = 0;
    this.lastApplied = 0;
    this.applied = [];
    this.votes = new Set();
    this.nextIndex = new Array(n).fill(1);
    this.matchIndex = new Array(n).fill(0);
    this.leaderId = null;
    // Timers. A generation number invalidates timer events scheduled before a reset.
    this.gen = 0;
    this.timerStart = 0;
    this.deadline = 0;
  }
  get lastIndex() { return this.log.length; }
  get lastTerm() { return this.log.length ? this.log[this.log.length - 1].term : 0; }
  termAt(index) { return index === 0 ? 0 : this.log[index - 1]?.term; }
}

export class Raft {
  constructor(options = {}) {
    this.opts = { ...DEFAULTS, ...options };
    const { n, seed } = this.opts;
    this.n = n;
    this.rand = makeRng(seed);
    this.now = 0;
    this.seq = 0;
    this.queue = []; // events sorted by (time, seq)
    this.inFlight = new Map(); // message id -> message, for drawing
    this.links = Array.from({ length: n }, () => new Array(n).fill(true));
    this.nodes = Array.from({ length: n }, (_, i) => new Node(i, n));
    this.narration = [];
    this.stats = { sent: 0, dropped: 0, elections: 0, committed: 0 };
    this.checker = new InvariantChecker(this);
    this.nextCmd = 1;
    for (const node of this.nodes) this.resetElectionTimer(node);
  }

  // ---------- Event loop ----------

  schedule(delay, event) {
    const e = { time: this.now + delay, seq: this.seq++, ...event };
    // Binary insertion keeps the queue ordered; n is small, so an array beats a heap here.
    let lo = 0, hi = this.queue.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const q = this.queue[mid];
      if (q.time < e.time || (q.time === e.time && q.seq < e.seq)) lo = mid + 1;
      else hi = mid;
    }
    this.queue.splice(lo, 0, e);
  }

  /** Advance virtual time by `ms`, processing every event that falls inside it. */
  advance(ms) {
    const until = this.now + ms;
    while (this.queue.length && this.queue[0].time <= until) {
      const e = this.queue.shift();
      this.now = e.time;
      this.dispatch(e);
    }
    this.now = until;
  }

  /** Would this event still do anything? Timers that were reset stay queued, but are ignored. */
  isLive(e) {
    if (e.kind === "deliver") return true;
    const node = this.nodes[e.node];
    return node.up && e.gen === node.gen && (e.kind === "heartbeat") === (node.role === LEADER);
  }

  /** Jump to the next thing that happens: one message arriving, or one timer firing. */
  step() {
    while (this.queue.length) {
      const e = this.queue.shift();
      this.now = Math.max(this.now, e.time);
      if (!this.isLive(e)) continue;
      this.dispatch(e);
      return true;
    }
    return false;
  }

  dispatch(e) {
    this.handle(e);
    this.checker.checkLeaderAppendOnly();
  }

  handle(e) {
    const node = this.nodes[e.node];
    if (e.kind === "election") {
      if (node.up && e.gen === node.gen && node.role !== LEADER) this.startElection(node);
    } else if (e.kind === "heartbeat") {
      if (node.up && e.gen === node.gen && node.role === LEADER) {
        this.broadcastAppend(node);
        this.schedule(this.opts.heartbeat, { kind: "heartbeat", node: node.id, gen: node.gen });
      }
    } else if (e.kind === "deliver") {
      const msg = this.inFlight.get(e.msg);
      this.inFlight.delete(e.msg);
      const to = this.nodes[msg.to];
      if (!to.up || !this.links[msg.from][msg.to]) {
        this.stats.dropped++;
        return;
      }
      this.receive(to, msg);
    }
  }

  say(text, kind = "info") {
    this.narration.unshift({ time: this.now, text, kind });
    if (this.narration.length > 60) this.narration.pop();
  }

  // ---------- Timers ----------

  resetElectionTimer(node) {
    node.gen++;
    node.timerStart = this.now;
    // Randomized so that two followers rarely time out together and split the vote.
    const timeout = this.rand.between(this.opts.electionMin, this.opts.electionMax);
    node.deadline = this.now + timeout;
    this.schedule(timeout, { kind: "election", node: node.id, gen: node.gen });
  }

  // ---------- Messaging ----------

  send(from, to, type, body) {
    if (!this.nodes[from].up) return;
    this.stats.sent++;
    const id = this.seq++;
    const latency = this.rand.between(this.opts.latencyMin, this.opts.latencyMax);
    this.inFlight.set(id, { id, from, to, type, body, sentAt: this.now, arriveAt: this.now + latency });
    this.schedule(latency, { kind: "deliver", msg: id });
  }

  receive(node, msg) {
    const { body } = msg;
    // Any message from a newer term means we're behind: adopt it and step down.
    if (body.term > node.term) {
      const wasLeader = node.role === LEADER;
      node.term = body.term;
      node.votedFor = null;
      node.role = FOLLOWER;
      node.votes.clear();
      if (wasLeader) {
        this.say(`S${node.id + 1} saw term ${body.term} and stepped down`, "step-down");
        this.resetElectionTimer(node);
      }
    }
    switch (msg.type) {
      case "RequestVote": return this.onRequestVote(node, msg.from, body);
      case "Vote": return this.onVote(node, msg.from, body);
      case "AppendEntries": return this.onAppendEntries(node, msg.from, body);
      case "AppendReply": return this.onAppendReply(node, msg.from, body);
    }
  }

  // ---------- Elections ----------

  startElection(node) {
    node.role = CANDIDATE;
    node.term += 1;
    node.votedFor = node.id;
    node.votes = new Set([node.id]);
    node.leaderId = null;
    this.stats.elections++;
    this.resetElectionTimer(node);
    this.say(`S${node.id + 1} timed out and started an election for term ${node.term}`, "election");
    for (const peer of this.nodes) {
      if (peer.id !== node.id) {
        this.send(node.id, peer.id, "RequestVote", {
          term: node.term, lastLogIndex: node.lastIndex, lastLogTerm: node.lastTerm,
        });
      }
    }
    this.maybeWin(node); // a 1-node cluster wins immediately
  }

  onRequestVote(node, from, req) {
    let granted = false;
    if (req.term === node.term && (node.votedFor === null || node.votedFor === from)) {
      // The election restriction: only vote for a candidate whose log is at least
      // as up to date as ours, so a new leader always has every committed entry.
      const upToDate = req.lastLogTerm > node.lastTerm || (req.lastLogTerm === node.lastTerm && req.lastLogIndex >= node.lastIndex);
      if (upToDate) {
        granted = true;
        node.votedFor = from;
        this.resetElectionTimer(node);
      }
    }
    this.send(node.id, from, "Vote", { term: node.term, granted });
  }

  onVote(node, from, reply) {
    if (node.role !== CANDIDATE || reply.term !== node.term || !reply.granted) return;
    node.votes.add(from);
    this.maybeWin(node);
  }

  maybeWin(node) {
    if (node.role === CANDIDATE && node.votes.size > this.n / 2) this.becomeLeader(node);
  }

  becomeLeader(node) {
    node.role = LEADER;
    node.leaderId = node.id;
    node.nextIndex.fill(node.lastIndex + 1);
    node.matchIndex.fill(0);
    // A no-op in our own term, so entries from earlier terms commit promptly (Raft §8).
    node.log.push({ term: node.term, cmd: null });
    node.matchIndex[node.id] = node.lastIndex;
    node.gen++; // cancel the election timer
    this.say(`S${node.id + 1} won term ${node.term} with ${node.votes.size} of ${this.n} votes`, "leader");
    this.checker.onLeader(node);
    this.broadcastAppend(node);
    this.schedule(this.opts.heartbeat, { kind: "heartbeat", node: node.id, gen: node.gen });
  }

  // ---------- Log replication ----------

  broadcastAppend(leader) {
    for (const peer of this.nodes) if (peer.id !== leader.id) this.sendAppend(leader, peer.id);
  }

  sendAppend(leader, to) {
    const next = leader.nextIndex[to];
    const prevLogIndex = next - 1;
    this.send(leader.id, to, "AppendEntries", {
      term: leader.term,
      prevLogIndex,
      prevLogTerm: leader.termAt(prevLogIndex),
      entries: leader.log.slice(prevLogIndex, prevLogIndex + this.opts.maxBatch),
      leaderCommit: leader.commitIndex,
    });
  }

  onAppendEntries(node, from, req) {
    if (req.term < node.term) {
      this.send(node.id, from, "AppendReply", { term: node.term, success: false, length: node.lastIndex });
      return;
    }
    // A current leader exists: candidates fall back to follower, and everyone resets their timer.
    if (node.role !== FOLLOWER) node.role = FOLLOWER;
    node.leaderId = from;
    this.resetElectionTimer(node);

    // Consistency check: our log must contain the entry just before the new ones.
    if (req.prevLogIndex > node.lastIndex || node.termAt(req.prevLogIndex) !== req.prevLogTerm) {
      this.send(node.id, from, "AppendReply", { term: node.term, success: false, length: node.lastIndex });
      return;
    }
    let index = req.prevLogIndex;
    for (const entry of req.entries) {
      index += 1;
      if (node.lastIndex >= index && node.termAt(index) !== entry.term) {
        const lost = node.log.slice(index - 1).filter((e) => e.cmd !== null).length;
        node.log.length = index - 1; // conflicting suffix: never committed, safe to discard
        if (lost) this.say(`S${node.id + 1} discarded ${lost === 1 ? "a write" : `${lost} writes`} that never reached a majority`, "discard");
      }
      if (node.lastIndex < index) node.log.push(entry);
    }
    // Commit up to what the leader has committed, but only as far as this message
    // proved our log matches, and never backwards (a delayed message may be stale).
    const commit = Math.min(req.leaderCommit, req.prevLogIndex + req.entries.length);
    if (commit > node.commitIndex) {
      node.commitIndex = commit;
      this.apply(node);
    }
    this.send(node.id, from, "AppendReply", { term: node.term, success: true, match: req.prevLogIndex + req.entries.length });
  }

  onAppendReply(leader, from, reply) {
    if (leader.role !== LEADER || reply.term !== leader.term) return;
    if (reply.success) {
      leader.matchIndex[from] = Math.max(leader.matchIndex[from], reply.match);
      leader.nextIndex[from] = leader.matchIndex[from] + 1;
      this.advanceCommit(leader);
      if (leader.nextIndex[from] <= leader.lastIndex) this.sendAppend(leader, from); // more to send
    } else {
      // Back off, jumping straight to the end of the follower's log when it's shorter.
      leader.nextIndex[from] = Math.max(1, Math.min(leader.nextIndex[from] - 1, reply.length + 1));
      this.sendAppend(leader, from);
    }
  }

  advanceCommit(leader) {
    for (let index = leader.lastIndex; index > leader.commitIndex; index--) {
      // Only entries from the current term commit by counting replicas.
      if (leader.termAt(index) !== leader.term) break;
      const replicas = leader.matchIndex.filter((m) => m >= index).length;
      if (replicas > this.n / 2) {
        const first = leader.commitIndex + 1;
        leader.commitIndex = index;
        this.stats.committed += index - first + 1;
        const real = leader.log.slice(first - 1, index).filter((e) => e.cmd !== null).length;
        if (real) this.say(`Committed ${real === 1 ? "an entry" : `${real} entries`} up to #${index} (on ${replicas} of ${this.n} servers)`, "commit");
        this.apply(leader);
        break;
      }
    }
  }

  apply(node) {
    while (node.lastApplied < node.commitIndex) {
      node.lastApplied += 1;
      const entry = node.log[node.lastApplied - 1];
      node.applied.push(entry.cmd);
      this.checker.onApply(node, node.lastApplied, entry);
    }
  }

  // ---------- Things a person (or a fuzzer) can do ----------

  leader() {
    let best = null;
    for (const node of this.nodes) if (node.up && node.role === LEADER && (!best || node.term > best.term)) best = node;
    return best;
  }

  /**
   * Every server that currently believes it leads. During a split there can be two,
   * in different terms: the old one doesn't know it has been replaced.
   */
  leaders() {
    return this.nodes.filter((node) => node.up && node.role === LEADER);
  }

  /** How many servers this one can exchange messages with right now, itself included. */
  reach(id) {
    return this.nodes.filter((peer) => peer.up && (peer.id === id || (this.links[id][peer.id] && this.links[peer.id][id]))).length;
  }

  hasMajority(id) {
    return this.reach(id) > this.n / 2;
  }

  /** A client writes to a leader: the current one, or `to` (which may be out of date). */
  request(cmd = `x=${this.nextCmd}`, to = this.leader()?.id) {
    const leader = this.nodes[to];
    if (!leader || !leader.up || leader.role !== LEADER) return { ok: false };
    this.nextCmd += 1;
    leader.log.push({ term: leader.term, cmd });
    leader.matchIndex[leader.id] = leader.lastIndex;
    const stuck = this.hasMajority(leader.id) ? "" : `. It can only reach ${this.reach(leader.id)} of ${this.n} servers, so it can't commit it`;
    this.say(`A client wrote "${cmd}" to S${leader.id + 1} (entry #${leader.lastIndex})${stuck}`, "request");
    this.broadcastAppend(leader);
    this.advanceCommit(leader); // a 1-node cluster commits at once
    return { ok: true, leader: leader.id, index: leader.lastIndex };
  }

  crash(id) {
    const node = this.nodes[id];
    if (!node.up) return;
    node.up = false;
    node.gen++;
    this.say(`S${id + 1} crashed`, "crash");
  }

  restart(id) {
    const node = this.nodes[id];
    if (node.up) return;
    // Persistent state (term, vote, log) survives; everything volatile starts over.
    node.up = true;
    node.role = FOLLOWER;
    node.commitIndex = 0;
    node.lastApplied = 0;
    node.applied = [];
    node.votes.clear();
    node.leaderId = null;
    this.resetElectionTimer(node);
    this.say(`S${id + 1} restarted (term ${node.term}, ${node.lastIndex} log entries kept)`, "restart");
  }

  /** Split the cluster: nodes can only talk within their group. */
  partition(groups) {
    for (let a = 0; a < this.n; a++) {
      for (let b = 0; b < this.n; b++) {
        this.links[a][b] = groups.some((g) => g.includes(a) && g.includes(b));
      }
    }
    this.say(`Network split: ${groups.map((g) => `{${g.map((i) => i + 1).join(", ")}}`).join(" | ")}`, "partition");
  }

  heal() {
    for (const row of this.links) row.fill(true);
    this.say("Network healed: every node can reach every other", "heal");
  }

  setLink(a, b, up) {
    this.links[a][b] = this.links[b][a] = up;
  }
}

/**
 * Raft's safety properties, checked as the simulation runs. In a correct
 * implementation these never fire, under any schedule of crashes and partitions.
 */
export class InvariantChecker {
  constructor(raft) {
    this.raft = raft;
    this.leaders = new Map(); // term -> node id
    this.committed = new Map(); // index -> { entry, term }: first applied by a server in that term
    this.violations = [];
    this.leading = new Map(); // node id -> { term, log } as last seen while leading
  }

  fail(property, detail) {
    this.violations.push({ property, detail, time: this.raft.now });
  }

  // Election safety: at most one leader per term.
  onLeader(node) {
    const existing = this.leaders.get(node.term);
    if (existing !== undefined && existing !== node.id) {
      this.fail("Election safety", `S${existing + 1} and S${node.id + 1} both led term ${node.term}`);
    }
    this.leaders.set(node.term, node.id);
    // Leader completeness: an entry committed in some term is in the log of every leader of
    // a later term. (A delayed win in an earlier term may legally lack it.)
    for (const [index, { entry, term }] of this.committed) {
      if (node.term <= term) continue;
      const mine = node.log[index - 1];
      if (!mine || mine.term !== entry.term || mine.cmd !== entry.cmd) {
        this.fail("Leader completeness", `S${node.id + 1}, leader of term ${node.term} is missing committed entry #${index}`);
        break;
      }
    }
  }

  // State machine safety: no two nodes apply different entries at the same index.
  onApply(node, index, entry) {
    const known = this.committed.get(index)?.entry;
    if (known && (known.term !== entry.term || known.cmd !== entry.cmd)) {
      this.fail("State machine safety", `S${node.id + 1} applied a different entry at #${index}`);
    } else if (!known) {
      this.committed.set(index, { entry, term: node.term });
    }
  }

  // Leader append-only: a leader never overwrites or deletes entries in its own log.
  checkLeaderAppendOnly() {
    for (const node of this.raft.nodes) {
      if (!node.up || node.role !== LEADER) { this.leading.delete(node.id); continue; }
      const seen = this.leading.get(node.id);
      if (!seen || seen.term !== node.term) {
        this.leading.set(node.id, { term: node.term, log: [...node.log] });
        continue;
      }
      const changed = seen.log.findIndex((entry, i) => node.log[i] !== entry);
      if (changed !== -1) {
        this.fail("Leader append-only", `S${node.id + 1} changed entry #${changed + 1} while leading term ${node.term}`);
        seen.log = [...node.log];
      } else {
        for (let i = seen.log.length; i < node.log.length; i++) seen.log.push(node.log[i]);
      }
    }
  }

  // Log matching: if two logs share an entry's index and term, they agree up to it.
  checkLogMatching() {
    const nodes = this.raft.nodes;
    for (let a = 0; a < nodes.length; a++) {
      for (let b = a + 1; b < nodes.length; b++) {
        const la = nodes[a].log, lb = nodes[b].log;
        const len = Math.min(la.length, lb.length);
        for (let i = len - 1; i >= 0; i--) {
          if (la[i].term === lb[i].term) {
            for (let j = 0; j <= i; j++) {
              if (la[j].term !== lb[j].term || la[j].cmd !== lb[j].cmd) {
                this.fail("Log matching", `S${a + 1} and S${b + 1} agree at #${i + 1} but differ at #${j + 1}`);
                return false;
              }
            }
            break;
          }
        }
      }
    }
    return true;
  }
}

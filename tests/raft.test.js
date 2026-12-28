// Run: node --test "tests/*.test.js"
import { test } from "node:test";
import assert from "node:assert/strict";
import { LEADER, Raft } from "../js/raft.js";
import { rng } from "../js/rng.js";
import { commitAnyTerm } from "./mutants.js";

const leaders = (r) => r.nodes.filter((n) => n.up && n.role === LEADER);
const applied = (r) => r.nodes.map((n) => n.applied.filter((c) => c !== null));

function settle(r, ms = 1500) {
  r.advance(ms);
  assert.deepEqual(r.checker.violations, []);
}

test("a healthy cluster elects exactly one leader", () => {
  const r = new Raft({ seed: 7 });
  settle(r, 1000);
  assert.equal(leaders(r).length, 1);
  const term = leaders(r)[0].term;
  for (const n of r.nodes) assert.equal(n.term, term);
});

test("requests are replicated to every node and applied in order", () => {
  const r = new Raft({ seed: 3 });
  settle(r, 800);
  for (let i = 0; i < 5; i++) assert.equal(r.request(`set k${i}`).ok, true);
  settle(r, 500);
  for (const log of applied(r)) assert.deepEqual(log, ["set k0", "set k1", "set k2", "set k3", "set k4"]);
});

test("when the leader crashes, a new one takes over and nothing committed is lost", () => {
  const r = new Raft({ seed: 11 });
  settle(r, 800);
  r.request("a"); r.request("b");
  settle(r, 400);
  const old = r.leader();
  r.crash(old.id);
  settle(r, 1500);
  const next = r.leader();
  assert.ok(next && next.id !== old.id && next.term > old.term);
  r.request("c");
  settle(r, 400);
  r.restart(old.id);
  settle(r, 800);
  for (const log of applied(r)) assert.deepEqual(log, ["a", "b", "c"]);
});

test("during a split a client can still write to the old leader, and healing discards it out loud", () => {
  const r = new Raft({ seed: 9 });
  settle(r, 800);
  const old = r.leader();
  const others = r.nodes.map((n) => n.id).filter((id) => id !== old.id);
  r.partition([[old.id, others[0]], others.slice(1)]);
  settle(r, 1500);
  assert.equal(r.leaders().length, 2);
  assert.equal(r.hasMajority(old.id), false);
  assert.equal(r.reach(old.id), 2);
  assert.equal(r.request("stuck", old.id).ok, true);
  assert.equal(r.request("safe").ok, true);
  settle(r, 500);
  assert.ok(r.narration.some((n) => n.text.includes("can't commit it")));
  r.heal();
  settle(r, 1500);
  assert.ok(r.narration.some((n) => n.kind === "discard" && n.text.startsWith(`S${old.id + 1} discarded a write`)));
  for (const log of applied(r)) assert.deepEqual(log, ["safe"]);
  assert.equal(r.request("x", others.find((id) => id !== r.leader().id)).ok, false, "followers don't take writes");
});

test("step() moves to one event at a time and never skips backwards", () => {
  const a = new Raft({ seed: 4 }), b = new Raft({ seed: 4 });
  for (let i = 0; i < 400; i++) {
    const before = a.now;
    assert.equal(a.step(), true);
    assert.ok(a.now >= before);
  }
  b.advance(a.now);
  assert.deepEqual(a.nodes.map((n) => [n.term, n.role, n.commitIndex]), b.nodes.map((n) => [n.term, n.role, n.commitIndex]));
});

test("a leader cut off in a minority cannot commit; its uncommitted entries are overwritten", () => {
  const r = new Raft({ seed: 5 });
  settle(r, 800);
  const old = r.leader();
  const others = r.nodes.map((n) => n.id).filter((id) => id !== old.id);
  r.partition([[old.id, others[0]], others.slice(1)]); // old leader + one follower vs three
  r.request("lost write"); // accepted by the old leader, but it can only reach 2 of 5
  settle(r, 1500);
  assert.ok(!applied(r).some((log) => log.includes("lost write")));
  const majorityLeader = r.leader();
  assert.ok(majorityLeader.term > old.term && others.slice(1).includes(majorityLeader.id));
  r.request("kept write");
  settle(r, 500);
  r.heal();
  settle(r, 1500);
  assert.equal(leaders(r).length, 1);
  for (const log of applied(r)) assert.deepEqual(log, ["kept write"]);
});

test("same seed, same actions, same history", () => {
  const run = () => {
    const r = new Raft({ seed: 42 });
    r.advance(600); r.request("x"); r.crash(0); r.advance(900); r.restart(0); r.advance(900);
    return JSON.stringify(r.nodes.map((n) => [n.term, n.role, n.log]));
  };
  assert.equal(run(), run());
});

// The important one: random chaos, then check every safety property held throughout,
// and that the cluster recovers once the chaos stops.
test("safety holds under randomized crashes, restarts and partitions (fuzz)", () => {
  for (let seed = 1; seed <= 150; seed++) {
    const r = new Raft({ seed });
    const chaos = rng(seed * 7919);
    for (let step = 0; step < 120; step++) {
      r.advance(chaos.between(20, 160));
      const roll = chaos();
      if (roll < 0.35) r.request();
      else if (roll < 0.47) r.crash(chaos.int(0, 4));
      else if (roll < 0.62) r.restart(chaos.int(0, 4));
      else if (roll < 0.72) {
        const ids = [0, 1, 2, 3, 4].sort(() => chaos() - 0.5);
        const cut = chaos.int(1, 4);
        r.partition([ids.slice(0, cut), ids.slice(cut)]);
      } else if (roll < 0.8) r.heal();
      if (step % 10 === 0) r.checker.checkLogMatching();
    }
    r.checker.checkLogMatching();
    assert.deepEqual(r.checker.violations, [], `seed ${seed}`);

    // Liveness after the storm: heal, bring everyone back, and one new write commits everywhere.
    r.heal();
    for (let i = 0; i < 5; i++) r.restart(i);
    r.advance(2000);
    assert.equal(leaders(r).length, 1, `seed ${seed}: one leader after healing`);
    assert.equal(r.request("final").ok, true);
    r.advance(1000);
    const logs = applied(r);
    for (const log of logs) {
      assert.equal(log[log.length - 1], "final", `seed ${seed}: "final" applied everywhere`);
      assert.deepEqual(log, logs[0], `seed ${seed}: identical state machines`);
    }
    r.checker.checkLogMatching();
    assert.deepEqual(r.checker.violations, [], `seed ${seed}`);
  }
});

// The same, on a worse network than the page can show: other cluster sizes, lost and duplicated
// messages, links that work one way only, and delays longer than an election timeout.
test("safety holds on a hostile network (fuzz)", () => {
  for (let seed = 1; seed <= 80; seed++) {
    const n = [3, 4, 5, 7][seed % 4];
    const r = new Raft({ seed, n, latencyMax: seed % 3 ? 60 : 400 });
    const chaos = rng(seed * 104729);
    const send = r.send;
    let hostile = true;
    r.send = function (...message) {
      const roll = hostile ? chaos() : 1;
      if (roll < 0.1) return; // lost
      send.apply(this, message);
      if (roll < 0.2) send.apply(this, message); // arrives twice
    };
    for (let step = 0; step < 100; step++) {
      r.advance(chaos.between(20, 200));
      const roll = chaos();
      if (roll < 0.4) r.request();
      else if (roll < 0.5) r.crash(chaos.int(0, n - 1));
      else if (roll < 0.65) r.restart(chaos.int(0, n - 1));
      else if (roll < 0.8) r.links[chaos.int(0, n - 1)][chaos.int(0, n - 1)] = false;
      else if (roll < 0.9) r.heal();
      r.checker.checkLogMatching();
    }
    assert.deepEqual(r.checker.violations, [], `seed ${seed}`);
    hostile = false;
    r.opts.latencyMax = 22;
    r.heal();
    for (let i = 0; i < n; i++) r.restart(i);
    r.advance(3000);
    assert.equal(r.request("final").ok, true, `seed ${seed}`);
    r.advance(1000);
    for (const log of applied(r)) assert.equal(log[log.length - 1], "final", `seed ${seed}`);
    assert.deepEqual(r.checker.violations, [], `seed ${seed}`);
  }
});

// Rules that random schedules rarely put to the test, checked one message at a time.
function quiet(entries = 0) {
  const r = new Raft({ seed: 1, electionMin: 1e6, electionMax: 2e6 });
  for (const node of r.nodes) for (let i = 0; i < entries; i++) node.log.push({ term: 1, cmd: `e${i + 1}` });
  return r;
}
const lastSent = (r) => [...r.inFlight.values()].pop();

test("a vote survives a crash: no second vote in the same term", () => {
  const r = quiet(), [voter] = r.nodes;
  const ask = { term: 1, lastLogIndex: 0, lastLogTerm: 0 };
  r.receive(voter, { from: 1, type: "RequestVote", body: ask });
  assert.equal(lastSent(r).body.granted, true);
  r.crash(0); r.restart(0);
  r.receive(voter, { from: 2, type: "RequestVote", body: ask });
  assert.equal(lastSent(r).body.granted, false);
});

test("a follower commits only as far as the message proved its log matches", () => {
  const r = quiet(3), [follower] = r.nodes;
  follower.term = 1;
  r.receive(follower, { from: 1, type: "AppendEntries", body: { term: 2, prevLogIndex: 1, prevLogTerm: 1, entries: [], leaderCommit: 3 } });
  assert.equal(follower.commitIndex, 1);
});

test("votes from an earlier election don't count", () => {
  const r = quiet(), [candidate] = r.nodes;
  r.startElection(candidate); // term 1
  r.startElection(candidate); // term 2
  for (const from of [1, 2, 3]) r.receive(candidate, { from, type: "Vote", body: { term: 1, granted: true } });
  assert.equal(candidate.role, "candidate");
  for (const from of [1, 2]) r.receive(candidate, { from, type: "Vote", body: { term: 2, granted: true } });
  assert.equal(candidate.role, LEADER);
});

test("a late win in an old term is not a false alarm", () => {
  const r = quiet(), [late, current] = r.nodes;
  current.term = 5; current.log.push({ term: 5, cmd: "x" }); current.commitIndex = 1;
  r.apply(current);
  late.term = 3; late.votes = new Set([0, 2, 3]);
  r.becomeLeader(late);
  assert.deepEqual(r.checker.violations, []);
});

// Guards the guard: if the checker ever stopped detecting real bugs, every other
// test here would pass vacuously. Break the election restriction on purpose and
// make sure the fuzzer notices.
test("the checker catches a broken election restriction (mutation test)", () => {
  const original = Raft.prototype.onRequestVote;
  Raft.prototype.onRequestVote = function (node, from, req) {
    let granted = false;
    if (req.term === node.term && (node.votedFor === null || node.votedFor === from)) {
      granted = true; // votes for anyone, however stale their log
      node.votedFor = from;
      this.resetElectionTimer(node);
    }
    this.send(node.id, from, "Vote", { term: node.term, granted });
  };
  try {
    let violations = 0;
    for (let seed = 1; seed <= 60 && violations === 0; seed++) {
      const r = new Raft({ seed });
      const chaos = rng(seed * 7919);
      for (let step = 0; step < 120; step++) {
        r.advance(chaos.between(20, 160));
        const roll = chaos();
        if (roll < 0.35) r.request();
        else if (roll < 0.47) r.crash(chaos.int(0, 4));
        else if (roll < 0.62) r.restart(chaos.int(0, 4));
        else if (roll < 0.72) {
          const ids = [0, 1, 2, 3, 4].sort(() => chaos() - 0.5);
          const cut = chaos.int(1, 4);
          r.partition([ids.slice(0, cut), ids.slice(cut)]);
        } else if (roll < 0.8) r.heal();
      }
      violations += r.checker.violations.length;
    }
    assert.ok(violations > 0, "a deliberately broken Raft went unnoticed");
  } finally {
    Raft.prototype.onRequestVote = original;
  }
});

// Figure 8 of the Raft paper, scripted. Random schedules almost never line this up
// (see tests/figure8-experiment.mjs), so the crashes and elections are placed by hand.
// Elections never start on their own here, and every message takes exactly 10 ms.
function figure8() {
  const r = new Raft({ seed: 1, maxBatch: 1, electionMin: 1e6, electionMax: 2e6, latencyMin: 10, latencyMax: 10 });
  const [S1, S2, S3, S4, S5] = [0, 1, 2, 3, 4];
  const alone = () => r.partition([[S1], [S2], [S3], [S4], [S5]]);
  const elect = (id, voters) => {
    r.partition([[id, ...voters]]);
    // The first tries may land in a term where the voters already voted.
    for (let tries = 0; tries < 3 && r.nodes[id].role !== LEADER; tries++) {
      r.startElection(r.nodes[id]);
      for (let ms = 0; ms < 30 && r.nodes[id].role !== LEADER; ms++) r.advance(1);
    }
    assert.equal(r.nodes[id].role, LEADER, `S${id + 1} should win`);
  };

  // (a) S1 leads and gets an entry onto S2 only, then crashes.
  elect(S1, [S2, S3, S4, S5]);
  r.advance(200);
  r.partition([[S1, S2]]);
  r.request("old");
  r.advance(100);
  alone(); r.crash(S1);
  assert.equal(r.nodes[S2].log[1].cmd, "old");

  // (b) S5 wins with S3 and S4, writes a different entry at the same index, and crashes.
  elect(S5, [S3, S4]);
  alone(); r.advance(50); r.crash(S5);
  assert.equal(r.nodes[S3].lastIndex, 1);

  // (c) S1 is back, wins again, and copies "old" to S3: now on a majority, but from an old term.
  r.restart(S1);
  elect(S1, [S2, S3, S4]);
  r.partition([[S1, S2, S3]]);
  for (let ms = 0; ms < 100 && r.nodes[S1].matchIndex[S3] < 2; ms++) r.advance(1);
  assert.equal(r.nodes[S1].matchIndex.filter((m) => m >= 2).length, 3);
  const committedOld = r.nodes[S1].applied.includes("old");

  // (d) S1 crashes. S5 can still win, because its last entry is from a later term than S3's and S4's.
  alone(); r.crash(S1); r.restart(S5);
  elect(S5, [S3, S4]);
  r.advance(300);
  assert.ok(!r.nodes[S3].log.some((e) => e.cmd === "old"), "S5 overwrote the entry");
  return { committedOld, violations: r.checker.violations };
}

test("Figure 8: an old-term entry on a majority is not committed by counting copies", () => {
  assert.deepEqual(figure8(), { committedOld: false, violations: [] });
});

test("the checker catches the Figure 8 bug (mutation test)", () => {
  const original = Raft.prototype.advanceCommit;
  Raft.prototype.advanceCommit = commitAnyTerm;
  try {
    const { committedOld, violations } = figure8();
    assert.equal(committedOld, true);
    assert.ok(violations.some((v) => v.property === "Leader completeness"));
    assert.ok(violations.some((v) => v.property === "State machine safety"));
  } finally {
    Raft.prototype.advanceCommit = original;
  }
});

test("the checker catches a leader that rewrites its own log", () => {
  const r = new Raft({ seed: 7 });
  settle(r, 1000);
  r.request("a");
  settle(r, 100);
  const { log } = r.leader();
  log[log.length - 1] = { ...log[log.length - 1], cmd: "b" };
  r.advance(100);
  assert.equal(r.checker.violations[0].property, "Leader append-only");
});

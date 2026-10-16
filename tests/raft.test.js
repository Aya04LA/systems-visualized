// Run: node --test "tests/*.test.js"
import { test } from "node:test";
import assert from "node:assert/strict";
import { LEADER, Raft } from "../js/raft.js";
import { rng } from "../js/rng.js";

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

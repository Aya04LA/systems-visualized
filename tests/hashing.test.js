import { test } from "node:test";
import assert from "node:assert/strict";
import { Ring, assign, hash32, loadStats, moduloLookup, moved } from "../js/hashing.js";

const KEYS = Array.from({ length: 10000 }, (_, i) => `user:${i}`);
const servers = (n) => Array.from({ length: n }, (_, i) => `node-${i + 1}`);

test("hash32 is deterministic and spreads similar inputs", () => {
  assert.equal(hash32("abc"), hash32("abc"));
  const buckets = new Array(16).fill(0);
  for (let i = 0; i < 16000; i++) buckets[hash32(`node-1#${i}`) % 16]++;
  for (const b of buckets) assert.ok(b > 800 && b < 1200, `bucket ${b}`);
});

test("adding a server moves about 1/(N+1) of keys; modulo moves almost all", () => {
  const ring = new Ring(200);
  servers(4).forEach((s) => ring.add(s));
  const before = assign(KEYS, (k) => ring.lookup(k));
  const modBefore = assign(KEYS, (k) => moduloLookup(k, servers(4)));
  ring.add("node-5");
  const ringMoved = moved(before, assign(KEYS, (k) => ring.lookup(k))) / KEYS.length;
  const modMoved = moved(modBefore, assign(KEYS, (k) => moduloLookup(k, servers(5)))) / KEYS.length;
  assert.ok(ringMoved > 0.14 && ringMoved < 0.26, `ring moved ${ringMoved}`); // ideal 0.20
  assert.ok(modMoved > 0.75, `modulo moved ${modMoved}`); // ideal 0.80
});

test("only keys that now belong to the new server move", () => {
  const ring = new Ring(100);
  servers(3).forEach((s) => ring.add(s));
  const before = assign(KEYS, (k) => ring.lookup(k));
  ring.add("node-4");
  const after = assign(KEYS, (k) => ring.lookup(k));
  for (let i = 0; i < KEYS.length; i++) if (before[i] !== after[i]) assert.equal(after[i], "node-4");
});

test("removing a server moves only its own keys", () => {
  const ring = new Ring(100);
  servers(5).forEach((s) => ring.add(s));
  const before = assign(KEYS, (k) => ring.lookup(k));
  ring.remove("node-3");
  const after = assign(KEYS, (k) => ring.lookup(k));
  for (let i = 0; i < KEYS.length; i++) if (before[i] !== after[i]) assert.equal(before[i], "node-3");
});

test("more virtual nodes even out the load", () => {
  const spread = (v) => {
    const ring = new Ring(v);
    servers(6).forEach((s) => ring.add(s));
    return loadStats(assign(KEYS, (k) => ring.lookup(k)), servers(6)).peakToMean;
  };
  assert.ok(spread(1) > spread(200));
  assert.ok(spread(200) < 1.15, `peak/mean with 200 vnodes: ${spread(200)}`);
});

test("ownership shares sum to one", () => {
  const ring = new Ring(50);
  servers(4).forEach((s) => ring.add(s));
  const total = Object.values(ring.ownership()).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(total - 1) < 1e-9);
});

// Consistent hashing with virtual nodes, next to the naive `hash(key) % N`.
//
// Each server is placed on a 32-bit ring at many pseudo-random points (virtual
// nodes). A key belongs to the first server point clockwise from the key's
// hash. Adding or removing a server only moves the keys in the arcs it gains
// or loses, about 1/N of them, where modulo hashing reshuffles almost all.

// FNV-1a, then MurmurHash3's finalizer so that similar strings ("node-1#1",
// "node-1#2") still land far apart on the ring.
export function hash32(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

export class Ring {
  constructor(vnodes = 100) {
    this.vnodes = vnodes;
    this.servers = [];
    this.points = []; // sorted: { hash, server }
  }

  add(server) {
    if (this.servers.includes(server)) return;
    this.servers.push(server);
    for (let v = 0; v < this.vnodes; v++) this.points.push({ hash: hash32(`${server}#${v}`), server });
    this.points.sort((a, b) => a.hash - b.hash);
  }

  remove(server) {
    this.servers = this.servers.filter((s) => s !== server);
    this.points = this.points.filter((p) => p.server !== server);
  }

  setVnodes(vnodes) {
    const servers = [...this.servers];
    this.vnodes = vnodes;
    this.servers = [];
    this.points = [];
    for (const s of servers) this.add(s);
  }

  /** First point clockwise from the key's hash (wrapping around): O(log points). */
  lookup(key) {
    if (!this.points.length) return null;
    const h = typeof key === "number" ? key : hash32(key);
    let lo = 0, hi = this.points.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.points[mid].hash < h) lo = mid + 1;
      else hi = mid;
    }
    return this.points[lo === this.points.length ? 0 : lo].server;
  }

  /** Fraction of the ring each server owns (its share of the keyspace). */
  ownership() {
    const share = Object.fromEntries(this.servers.map((s) => [s, 0]));
    const pts = this.points;
    for (let i = 0; i < pts.length; i++) {
      const prev = i === 0 ? pts[pts.length - 1].hash - 2 ** 32 : pts[i - 1].hash;
      share[pts[i].server] += (pts[i].hash - prev) / 2 ** 32;
    }
    return share;
  }
}

export function moduloLookup(key, servers) {
  if (!servers.length) return null;
  return servers[hash32(key) % servers.length];
}

export function assign(keys, lookup) {
  return keys.map((k) => lookup(k));
}

export function moved(before, after) {
  let n = 0;
  for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) n++;
  return n;
}

export function loadStats(assignment, servers) {
  const counts = Object.fromEntries(servers.map((s) => [s, 0]));
  for (const s of assignment) if (s in counts) counts[s]++;
  const values = Object.values(counts);
  const mean = values.reduce((a, b) => a + b, 0) / (values.length || 1);
  const variance = values.reduce((a, v) => a + (v - mean) ** 2, 0) / (values.length || 1);
  const max = Math.max(0, ...values);
  return { counts, mean, stdev: Math.sqrt(variance), peakToMean: mean ? max / mean : 0 };
}

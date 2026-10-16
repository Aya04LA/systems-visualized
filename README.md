# Systems, Visualized

![CI](https://github.com/Aya04LA/systems-visualized/actions/workflows/ci.yml/badge.svg)

**Live → https://aya04la.github.io/systems-visualized/**

Interactive simulations of distributed-systems algorithms that you can break on purpose:

- **[Raft consensus](https://aya04la.github.io/systems-visualized/raft.html)**: five servers agreeing on one log. Crash any of them, split the network, send writes, and watch elections, replication and commitment happen message by message. A live panel checks Raft's four safety properties the whole time.
- **[Consistent hashing](https://aya04la.github.io/systems-visualized/hashing.html)**: add or remove servers and count the keys that move. About 1/N on a hash ring versus ~80% with `hash % N`, with a virtual-node slider that shows load evening out.

Pure static site: vanilla JS and SVG, no build step, no dependencies, hosted on GitHub Pages.

<!-- Add a GIF: split the network with the leader on the small side, then heal: docs/raft.gif -->

## What it shows

| | |
|---|---|
| **A real Raft implementation** | Follows Figure 2 of the paper: randomized election timeouts, the election restriction (no votes for candidates with stale logs), `AppendEntries` consistency checks with conflict truncation, and committing only current-term entries by counting replicas (with a leader no-op so earlier entries commit too). Crashes keep persistent state (term, vote, log) and lose volatile state, exactly as specified. |
| **Live safety checking** | Election safety, log matching, leader completeness and state-machine safety are checked continuously in the page, and in the tests. |
| **Fuzz testing** | 150 random schedules of crashes, restarts, partitions and writes: every safety property must hold throughout, and once the chaos stops the cluster must elect one leader and apply a new write identically everywhere. |
| **Testing the tests** | A mutation test deliberately breaks the election restriction; the fuzzer must catch it (it finds thousands of violations). If the checker ever went blind, CI would fail. |
| **Deterministic simulation** | Discrete-event simulation on virtual time with a seeded PRNG: the same seed and actions replay the same history, so any failure is reproducible. Slow it down to watch, or run 30 seconds of chaos in milliseconds in a test. |
| **Consistent hashing, measured** | Binary-search ring lookup, virtual nodes, and the exact number of keys each change moves, next to modulo hashing. Tests check the moved fraction is about 1/(N+1), and that only keys belonging to the added or removed server move. |
| **Interface craft** | Election timers drain as rings around each server, messages fly as dots, menus grow out of the server you tapped, colors from a validated colorblind-safe palette with direct labels and a table view, light/dark, reduced-motion and reduced-transparency support. |

## A finding worth sharing

Mutation testing turned up something I didn't expect. Breaking the **election restriction** is caught immediately (thousands of violations across 150 runs). But the bug from the paper's Figure 8, **committing an old-term entry by counting replicas**, went *undetected* even across 1,500 hostile schedules with one entry per message. The reason is the leader's no-op: it's replicated in the same round as the old entries, so the dangerous window almost never opens. That's exactly why production Raft implementations append that no-op. Proving the Figure 8 bug needs a hand-scripted scenario, not random fuzzing, and that's a good lesson in what random testing can and can't find.

## How it's built

```
js/
├── raft.js          Raft as a discrete-event simulation + the invariant checker
├── raft-view.js     SVG stage, controls, logs table, live narration
├── hashing.js       hash function, ring with virtual nodes, modulo baseline, stats
├── hashing-view.js  ring, moved-keys comparison, load bars
├── rng.js           seeded PRNG (mulberry32)
└── ui.js            springs, segmented control, toasts (shared with my other projects)
tests/
├── raft.test.js     scenarios, determinism, fuzz, mutation test
├── hashing.test.js  movement and balance properties
└── browser.html     runs the same test files in a browser (no Node needed)
```

**Simulation design.** A single priority queue of timestamped events (election timeouts, heartbeats, message deliveries) drives everything. Timer resets bump a per-node generation number, so stale timer events are ignored instead of removed. Messages carry send and arrival times, which the view interpolates to draw them in flight, and a message is dropped if its link is cut or its target is down when it arrives.

**What the checker verifies**

| Property | Meaning | How it's checked |
|---|---|---|
| Election safety | At most one leader per term | Record the leader of each term on election |
| Log matching | Logs sharing an (index, term) agree on everything before it | Pairwise comparison of all logs, periodically |
| Leader completeness | A new leader has every committed entry | On election, compare against every entry applied anywhere |
| State machine safety | No two servers apply different entries at one index | On every apply |

## Running it

Any static file server works:

```bash
python -m http.server 8000
# → http://localhost:8000
```

**Tests:** `node --test "tests/*.test.js"` (Node 22+), or open `/tests/browser.html` in the served site.

**Deploy:** every push to `main` runs the tests, then publishes to GitHub Pages.

## References

- Diego Ongaro and John Ousterhout, *In Search of an Understandable Consensus Algorithm* (2014)
- David Karger et al., *Consistent Hashing and Random Trees* (1997)

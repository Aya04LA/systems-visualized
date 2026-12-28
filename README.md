# Systems, Visualized

![CI](https://github.com/Aya04LA/systems-visualized/actions/workflows/ci.yml/badge.svg)

**Live → https://aya04la.github.io/systems-visualized/**

Interactive simulations of distributed-systems algorithms that you can break on purpose:

- **[Raft consensus](https://aya04la.github.io/systems-visualized/raft.html)**: five servers agreeing on one log. Crash any of them, split the network, send writes, and watch elections, replication and commitment happen message by message. A live panel checks Raft's five safety properties while you do it.
- **[Consistent hashing](https://aya04la.github.io/systems-visualized/hashing.html)**: add or remove servers and count the keys that move. About 1/N on a hash ring versus ~80% with `hash % N`, with a virtual-node slider that shows load evening out.

Pure static site: vanilla JS and SVG, no build step, no dependencies, hosted on GitHub Pages.

![The network splits. The old leader keeps taking writes it cannot commit, the other side elects a new leader, and repairing the network discards the stuck writes.](docs/raft.gif)

## What it shows

- **A Raft implementation, not an animation.** It follows Figure 2 of the paper: randomized election timeouts, no votes for candidates with stale logs, conflict repair, and counting replicas only for entries of the leader's own term. A crash keeps the term, vote and log, and loses everything else.
- **Safety checked live.** The five safety properties from the paper are checked in the page while you break things, and in the tests.
- **Random failures.** 150 random schedules of crashes, restarts, splits and writes. No safety property may break, and once the chaos stops, the cluster must elect one leader and apply a new write everywhere. 80 more runs add lost and duplicated messages, one-way links, long delays and clusters of 3 to 7.
- **Tests for the tests.** Three tests break something on purpose. The checker has to notice, or CI fails.
- **Replayable.** Time is simulated and randomness is seeded, so the same seed and actions give the same history.
- **Consistent hashing, measured.** The exact number of keys each change moves, next to `hash % N`.

**Scope.** This is core Raft (elections, replication, commitment) on a simulated network. It leaves out snapshots, membership changes, client retries and deduplication, linearizable reads, and real disks and networks. Replication is not optimized: a leader may send the same entries more than once while it waits for a reply.

## What random testing missed

I broke the algorithm in two ways to see whether the random tests would notice.

| Bug | Runs that caught it |
|---|---|
| Voting for candidates with stale logs | Caught quickly: thousands of violations over 150 runs |
| Committing an old-term entry because a majority has it (Figure 8 of the paper) | 0 of 1,500 runs with 8 entries per message, 1 of 1,500 with one entry per message |

The second bug makes the unsafe commit all the time, but it only does damage if the right servers then crash and win elections in the right order. Random schedules almost never produce that. So Figure 8 has its own test, with every crash and election placed by hand, and it catches the bug every time. Rare bugs need a targeted test as well as random ones.

Run the experiment yourself: `npm run figure8` (about 15 seconds).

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
├── raft.test.js     scenarios, determinism, random failures, Figure 8, mutation tests
├── mutants.js       deliberately broken rules
├── figure8-experiment.mjs  how often random testing finds the Figure 8 bug
├── pages.mjs        clicks through the real pages in a browser
├── hashing.test.js  movement and balance properties
└── browser.html     runs the same test files in a browser (no Node needed)
```

**Simulation design.** A single priority queue of timestamped events (election timeouts, heartbeats, message deliveries) drives everything. Timer resets bump a per-node generation number, so stale timer events are ignored instead of removed. Messages carry send and arrival times, which the view interpolates to draw them in flight, and a message is dropped if its link is cut or its target is down when it arrives.

**What the checker verifies**

| Property | Meaning | How it's checked |
|---|---|---|
| Election safety | At most one leader per term | Record the leader of each term on election |
| Leader append-only | A leader never changes or deletes its own entries | Compare each leader's log with its earlier copy, after every event |
| Log matching | Logs sharing an (index, term) agree on everything before it | Pairwise comparison of all logs, periodically |
| Leader completeness | A new leader has every committed entry | On election, compare against every entry applied anywhere |
| State machine safety | No two servers apply different entries at one index | On every apply |

## Running it

Any static file server works:

```bash
python -m http.server 8000
# → http://localhost:8000
```

**Tests:** `node --test "tests/*.test.js"` (Node 22+), or open `/tests/browser.html` in the served site. The page tests need Playwright: `npm install --no-save playwright && npx playwright install chromium && node --test tests/pages.mjs`.

**Deploy:** every push to `main` runs the tests, then publishes to GitHub Pages.

## References

- Diego Ongaro and John Ousterhout, *In Search of an Understandable Consensus Algorithm* (2014)
- David Karger et al., *Consistent Hashing and Random Trees* (1997)
- Related visualizations of Raft: [RaftScope](https://raft.github.io) and [The Secret Lives of Data](https://thesecretlivesofdata.com/raft/)

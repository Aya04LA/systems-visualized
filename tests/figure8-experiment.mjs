// How often does random chaos find the Figure 8 bug? Run: npm run figure8
// Same schedule as the fuzz test, on a Raft that commits old-term entries by counting copies.
import { Raft } from "../js/raft.js";
import { rng } from "../js/rng.js";
import { commitAnyTerm } from "./mutants.js";

const RUNS = Number(process.argv[2]) || 1500;

function brokenRuns(options) {
  const seeds = [];
  for (let seed = 1; seed <= RUNS; seed++) {
    const r = new Raft({ seed, ...options });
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
    if (r.checker.violations.length) seeds.push(seed);
  }
  return seeds;
}

const report = (label, options) => {
  const seeds = brokenRuns(options);
  console.log(`${label}: ${seeds.length} of ${RUNS} runs broke a safety rule${seeds.length ? ` (seeds ${seeds.slice(0, 10).join(", ")})` : ""}`);
};

for (const [name, mutate] of [["Correct Raft", false], ["With the Figure 8 bug", true]]) {
  if (mutate) Raft.prototype.advanceCommit = commitAnyTerm;
  report(`${name}, 8 entries per message`, {});
  report(`${name}, 1 entry per message`, { maxBatch: 1 });
}

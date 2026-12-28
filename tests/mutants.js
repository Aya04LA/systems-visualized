// Deliberately wrong versions of Raft's rules, to check that the checks work.

/** The Figure 8 bug: commit anything on a majority, even entries from an earlier term. */
export function commitAnyTerm(leader) {
  for (let index = leader.lastIndex; index > leader.commitIndex; index--) {
    if (leader.matchIndex.filter((m) => m >= index).length > this.n / 2) {
      leader.commitIndex = index;
      this.apply(leader);
      break;
    }
  }
}

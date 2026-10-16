// Minimal stand-in for node:test, so the test files also run in a browser (tests/browser.html).
const tests = [];

export function test(name, fn) {
  tests.push({ name, fn });
}

export async function run() {
  const results = [];
  for (const { name, fn } of tests) {
    const start = performance.now();
    try {
      await fn();
      results.push({ name, ok: true, ms: Math.round(performance.now() - start) });
    } catch (e) {
      results.push({ name, ok: false, error: e.message, ms: Math.round(performance.now() - start) });
    }
  }
  return results;
}

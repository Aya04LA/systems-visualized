// Minimal stand-in for node:assert/strict (just what the tests use).
const show = (v) => JSON.stringify(v);

function fail(message, fallback) {
  throw new Error(message || fallback);
}

function equal(actual, expected, message) {
  if (!Object.is(actual, expected)) fail(message, `expected ${show(expected)}, got ${show(actual)}`);
}

function deepEqual(actual, expected, message) {
  if (show(actual) !== show(expected)) fail(message, `expected ${show(expected)}, got ${show(actual)}`);
}

function ok(value, message) {
  if (!value) fail(message, `expected a truthy value, got ${show(value)}`);
}

export default { equal, deepEqual, ok };
export { deepEqual, equal, ok };

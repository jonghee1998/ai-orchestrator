import test from "node:test";
import assert from "node:assert/strict";
import { ARCH_OPEN_KEY, readArchOpen, toggleArchOpen, writeArchOpen } from "./archOpen";

test("readArchOpen: bad values or blocked storage → all collapsed", () => {
  const mk = (v: string | null) => () => ({ getItem: () => v, setItem: () => {} });
  assert.deepEqual(readArchOpen(mk(null)), []);
  assert.deepEqual(readArchOpen(mk("{oops")), []);
  assert.deepEqual(readArchOpen(mk("5")), []);
  assert.deepEqual(readArchOpen(mk('["self",3,"","self","x/y"]')), ["self", "x/y"]);
  assert.deepEqual(readArchOpen(() => { throw new Error("blocked"); }), []);
});

test("writeArchOpen / toggleArchOpen", () => {
  const got: string[] = [];
  assert.equal(writeArchOpen(() => ({ getItem: () => null, setItem: (k, v) => { got.push(k, v); } }), ["a", "a"]), true);
  assert.deepEqual(got, [ARCH_OPEN_KEY, '["a"]']);
  assert.equal(writeArchOpen(() => { throw new Error("x"); }, ["a"]), false);
  assert.deepEqual(toggleArchOpen(["a"], "b"), ["a", "b"]);
  assert.deepEqual(toggleArchOpen(["a", "b"], "a"), ["b"]);
});

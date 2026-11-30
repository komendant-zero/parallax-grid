import test from "node:test";
import assert from "node:assert/strict";
import { costFor } from "../server/economy.js";
import { RateLimiter, round, truncate, estimateTokens, sha256 } from "../server/utils.js";

test("costFor prices prompt and completion tokens", () => {
  const inactive = costFor({ promptTokens: 1000, completionTokens: 1000 }, false);
  assert.equal(inactive.raw, 1.08);
  assert.equal(inactive.cost, 1.08);
  assert.equal(inactive.multiplier, 1);

  const active = costFor({ promptTokens: 1000, completionTokens: 1000 }, true);
  assert.equal(active.raw, 1.08);
  assert.equal(active.cost, 0.054);
  assert.equal(active.multiplier, 0.05);
});

test("costFor enforces the 0.01 GC minimum", () => {
  assert.equal(costFor({ promptTokens: 0, completionTokens: 0 }, false).cost, 0);
  assert.equal(costFor({ promptTokens: 1, completionTokens: 0 }, false).cost, 0.01);
  assert.equal(costFor({ promptTokens: 0, completionTokens: 1 }, true).cost, 0.01);
});

test("costFor accepts snake_case usage", () => {
  const usage = costFor({ prompt_tokens: 2000, completion_tokens: 500 }, false);
  assert.equal(usage.prompt, 2000);
  assert.equal(usage.completion, 500);
  assert.equal(usage.raw, 0.66);
});

test("rate limiter opens and closes windows", () => {
  const limiter = new RateLimiter(2, 60_000);
  assert.equal(limiter.take("a").ok, true);
  assert.equal(limiter.take("a").ok, true);
  const blocked = limiter.take("a");
  assert.equal(blocked.ok, false);
  assert.equal(blocked.remaining, 0);
  assert.equal(limiter.take("b").ok, true);
});

test("utility helpers round and truncate predictably", () => {
  assert.equal(round(1.23456, 3), 1.235);
  assert.equal(estimateTokens("abcd"), 2);
  assert.match(truncate("abcdef", 3), /^abc\n…\[truncated 3 chars\]$/);
  assert.equal(sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

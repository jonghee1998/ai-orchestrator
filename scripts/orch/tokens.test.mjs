import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeTokens, formatTokens } from "./tokens.mjs";

const result = {
  type: "result",
  num_turns: 12,
  duration_ms: 95400,
  usage: { input_tokens: 1200, output_tokens: 34567, cache_read_input_tokens: 890000, cache_creation_input_tokens: 45000 },
  modelUsage: { "claude-opus-5-5": {}, "bad model<script>": {} },
};

test("토큰: result 메시지의 숫자만 읽고 이상한 모델 이름은 버림", () => {
  const s = summarizeTokens("step-review", [{ type: "assistant" }, result]);
  assert.deepEqual(s, { role: "step-review", models: ["claude-opus-5-5"], input: 1200, output: 34567, cacheRead: 890000, cacheWrite: 45000, turns: 12, seconds: 95 });
  assert.equal(formatTokens(s), "🔢 토큰(step-review, claude-opus-5-5): 입력 1200 · 출력 35k · 캐시 읽기 890k · 캐시 쓰기 45k · 턴 12 · 95초");
});

test("토큰: 기록이 없거나 깨져도 null(워크플로를 멈추지 않음)", () => {
  assert.equal(summarizeTokens("x", []), null);
  assert.equal(summarizeTokens("x", null), null);
  assert.equal(summarizeTokens("x", [{ type: "result" }]), null);
  assert.equal(formatTokens(null), "");
  const s = summarizeTokens("a b;c", [{ type: "result", usage: { input_tokens: -5, output_tokens: "9" } }]);
  assert.equal(s.role, "abc");
  assert.equal(s.input, 0);
  assert.equal(s.output, 0);
});

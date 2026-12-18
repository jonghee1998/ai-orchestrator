import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { summarizeTokens, formatTokens, modelFamily } from "./tokens.mjs";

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

test("모델 묶음: 보조 haiku가 아닌 첫 모델(2.90.0)", () => {
  assert.equal(modelFamily(["claude-haiku-5-5", "claude-sonnet-5-5"]), "sonnet");
  assert.equal(modelFamily(["claude-fable-5-2"]), "fable");
  assert.equal(modelFamily(["claude-haiku-5-5"]), "haiku");
  assert.equal(modelFamily([]), "other");
});

test("토큰 기록을 남기는 워크플로는 모두 아티팩트로 올림(2.90.0, 매일 속도·토큰 기록이 모음)", () => {
  const files = fs.readdirSync(".github/workflows").filter((f) => f.endsWith(".yml"));
  let n = 0;
  for (const f of files) {
    const y = fs.readFileSync(`.github/workflows/${f}`, "utf8");
    const calls = (y.match(/tokens\.mjs" ?[\w-]+ |tokens\.mjs [\w-]+ /g) ?? []).length;
    if (!calls) continue;
    n++;
    // 2.107.0: 한 잡에 Claude 실행이 둘(경우 표 채우기)이면 두 번째는 id: tokens_cases — 단계 id는 잡 안에서 겹치면 안 됨.
    const ids = [...y.matchAll(/\n\s+id: (tokens(?:_\w+)?)\n/g)].map((m) => m[1]);
    assert.equal(ids.length, calls, `${f}: Token use 단계에 id: tokens`);
    for (const id of ids) assert.ok(y.includes(`name: \${{ steps.${id}.outputs.artifact }}`), `${f}: ${id} 올리기 단계`);
    assert.match(y, /path: \$\{\{ runner\.temp \}\}\/orch-tokens\.json/);
  }
  assert.ok(n >= 9, `토큰 기록 워크플로 ${n}개`);
});

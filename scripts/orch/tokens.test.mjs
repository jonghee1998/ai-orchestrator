import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { summarizeTokens, formatTokens, modelFamily, readReport, formatRead } from "./tokens.mjs";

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

test("2.195.0 1시간 보관으로 쓴 몫을 따로 적음(기록에 구분이 있을 때만, 전체보다 크지 않게)", () => {
  const w = (cc) => summarizeTokens("x", [{ ...result, usage: { ...result.usage, cache_creation: cc } }]).cacheWrite1h;
  assert.equal(w({ ephemeral_5m_input_tokens: 45000, ephemeral_1h_input_tokens: 0 }), 0);
  assert.equal(w({ ephemeral_1h_input_tokens: 45000 }), 45000);
  assert.equal(w({ ephemeral_1h_input_tokens: 99000 }), 45000);
  // 아주 큰 값·아주 작은 값: 더하지 않고 비교만 해 넘침 없음
  assert.equal(w({ ephemeral_1h_input_tokens: 1e308 }), 45000);
  assert.equal(w({ ephemeral_1h_input_tokens: Number.MAX_VALUE }), 45000);
  assert.equal(w({ ephemeral_1h_input_tokens: 1e-300 }), 0);
  assert.equal(w({ ephemeral_1h_input_tokens: -1 }), 0);
  assert.equal(w({ ephemeral_1h_input_tokens: Infinity }), undefined);
  for (const bad of [undefined, null, {}, { ephemeral_1h_input_tokens: "9" }]) assert.equal(w(bad), undefined);
});

test("2.195.0 [버그] Claude 단계가 시작 못 해 앞 단계 기록이 남아 있으면 두 번 적지 않음", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-tok-"));
  const file = path.join(dir, "claude-execution-output.json"), out = path.join(dir, "out");
  const run = (role, msgs) => {
    if (msgs) fs.writeFileSync(file, JSON.stringify(msgs));
    fs.writeFileSync(out, "");
    const r = spawnSync(process.execPath, ["scripts/orch/tokens.mjs", role, file], { encoding: "utf8", env: { PATH: process.env.PATH, RUNNER_TEMP: dir, GITHUB_OUTPUT: out, GITHUB_JOB: "work" } });
    assert.equal(r.status, 0);
    return { log: r.stdout, artifact: /orch-tokens_[\w-]+/.exec(fs.readFileSync(out, "utf8"))?.[0] ?? "" };
  };
  assert.match(run("step-impl", [result]).artifact, /^orch-tokens_step-impl_/);
  const again = run("step-review", null);
  assert.equal(again.artifact, "", "같은 기록이면 아티팩트를 안 올림");
  assert.match(again.log, /앞 단계와 같은 기록/);
  // 이어 붙인 기록(join): 마지막 실행이 새것이면 적고, 다시 부르면 안 적음
  const second = { ...result, duration_ms: 1000 };
  assert.match(run("step-impl", [result, second]).artifact, /_12_1_work_1/);
  assert.equal(run("step-review", null).artifact, "");
  assert.equal(run("step-review", []).artifact, "", "빈 기록");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("2.195.0 무엇을 읽느라 썼나: 도구 결과 글자 수를 파일·명령 모양별로, 값·밖 경로는 안 남김", () => {
  const use = (id, name, input, mid = id) => ({ type: "assistant", message: { id: mid, content: [{ type: "tool_use", id, name, input }] } });
  const res = (id, content) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content }] } });
  const r = readReport([
    use("a", "Read", { file_path: "/w/repo/docs/PM.md" }), res("a", "가".repeat(3000)),
    use("b", "Read", { file_path: "/w/repo/docs/PM.md" }), res("b", [{ type: "text", text: "x".repeat(2000) }, { type: "image" }]),
    use("c", "Bash", { command: "cat /etc/secret-name | head" }), res("c", "y".repeat(100)),
    use("d", "Read", { file_path: "/home/user/private.txt" }), res("d", "z"),
    use("e", "Read", { file_path: "../x/private.txt" }), res("e", "z"),
    use("f", "Read", { file_path: "/w/repo/../../home/u/private.txt" }), res("f", "z"),
    use("g", "Read", { file_path: "docs/../../private" }), res("g", "z"),
    use("h", "Read", { file_path: "~/private" }), res("h", "z"),
    use("i", "Read", { file_path: "docs/../docs/PM.md" }), res("i", "z"),
    use("j", "Bash", { command: "npm test \\\n private-value@x" }), res("j", "k".repeat(60)),
    use("k", "Bash", { command: "echo it's\nprivate-line two" }), res("k", "k".repeat(50)),
    res("없는 호출", "w".repeat(10)), res("a", null),
    { ...result, permission_denials: [{ tool_name: "Bash", tool_input: { command: "git show HEAD" } }] },
  ], { cwd: "/w/repo" });
  assert.equal(r.requests, 11);
  assert.deepEqual(r.rows[0], { label: "Read docs/PM.md", n: 4, chars: 5001 });
  const line = formatRead(r);
  assert.match(line, /요청 11번 · 도구 결과 5천자 · 큰 것: Read docs\/PM\.md 5천자\(4번\), Bash\(cat\|head\[밖 경로\]\) 100자, Bash\(npm\) 60자, Bash\(echo\) 50자/);
  assert.match(line, /Read \(저장소 밖\) 5자\(5번\)/);
  assert.match(line, /막힌 호출: Bash\(git show\)/);
  assert.doesNotMatch(line, /secret|private|\/etc|\/home/);
  for (const bad of [null, {}, [], [null], [{ type: "user" }]]) assert.equal(formatRead(readReport(bad)), "");
});

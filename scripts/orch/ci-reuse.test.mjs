// 2.162.0: 최종 PR 검사 재사용 — 스텝 PR 검사가 같은 코드로 전체 테스트를 통과했으면 최종 PR 검사가 전체 테스트를 다시 돌리지 않는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync as run } from "node:child_process";
import { fileURLToPath } from "node:url";
import { noticeLine, noticeFrom, stepCoversFinal, screensCoverFinal, reuseMarker, reuseFromEvent, passedPrNumbers, NOTICE_TITLE, SCREENS_REUSE } from "./ci-reuse.mjs";

const T = "a".repeat(40), T2 = "b".repeat(40), H = "c".repeat(40);
const msgOf = (line) => line.replace(`::notice title=${NOTICE_TITLE}::`, "").replace(/%0A/g, "\n").replace(/%0D/g, "\r").replace(/%25/g, "%");

test("2.162.0 [순서] 알림 왕복: tests-needed가 찍은 줄 → annotation 글 → 판단·tree, 마지막 알림을 씀", () => {
  const line = noticeLine({ full: true, tree: T });
  assert.match(line, /^::notice title=orch-tests-needed::\{/);
  const anns = [{ title: "다른 알림", message: "x" }, { title: NOTICE_TITLE, message: msgOf(noticeLine({ full: false, tree: T2 })) }, { title: NOTICE_TITLE, message: msgOf(line) }];
  assert.deepEqual(noticeFrom(anns), { full: true, tree: T });
});

test("2.162.0 [빈 값]·[실패] 알림: 없음·깨진 JSON·버전 다름·tree 모양 틀림·full이 글자", () => {
  assert.equal(noticeFrom(null), null);
  assert.equal(noticeFrom([]), null);
  assert.equal(noticeFrom([{ title: NOTICE_TITLE, message: "{깨짐" }]), null);
  assert.equal(noticeFrom([{ title: NOTICE_TITLE, message: '{"v":2,"full":true}' }]), null);
  assert.equal(noticeFrom([{ title: NOTICE_TITLE, message: '{"v":1,"full":"true","tree":"' + T + '"}' }]), null);
  assert.deepEqual(noticeFrom([{ title: NOTICE_TITLE, message: '{"v":1,"full":true,"tree":"zz"}' }]), { full: true, tree: null });
  // 알림 줄: tree를 모르면 null, %·줄바꿈은 막음
  assert.match(noticeLine({ full: true, tree: null }), /"tree":null/);
  assert.match(noticeLine({ full: "yes", tree: T }), /"full":false/);
});

test("2.162.0 [경계] 엔진 판단: 통과·전체 테스트·같은 tree일 때만 표식", () => {
  const n = { full: true, tree: T };
  assert.equal(stepCoversFinal({ notice: n, conclusion: "success", finalTree: T }).ok, true);
  assert.equal(stepCoversFinal({ notice: null, conclusion: "success", finalTree: T }).ok, false);
  for (const c of ["failure", "cancelled", "skipped", null]) assert.equal(stepCoversFinal({ notice: n, conclusion: c, finalTree: T }).ok, false, String(c));
  assert.match(stepCoversFinal({ notice: { full: false, tree: T }, conclusion: "success", finalTree: T }).why, /가벼운/);
  assert.match(stepCoversFinal({ notice: n, conclusion: "success", finalTree: T2 }).why, /다름/);
  assert.equal(stepCoversFinal({ notice: { full: true, tree: null }, conclusion: "success", finalTree: T }).ok, false);
  assert.equal(stepCoversFinal({ notice: n, conclusion: "success", finalTree: "short" }).ok, false);
  assert.equal(reuseMarker({ head: H, tree: T, pr: 9 }).startsWith("<!-- orch-ci-reuse:v1 "), true);
  assert.equal(reuseMarker({ head: "x", tree: T, pr: 9 }), "");
  assert.equal(reuseMarker({ head: H, tree: T, pr: "9" }), "");
});

const ev = (over = {}) => ({
  repository: { default_branch: "main" },
  pull_request: { base: { ref: "main" }, head: { ref: "orch/run-12", sha: H, repo: { full_name: "o/r" } }, user: { login: "o" }, body: `보고서\n\n${reuseMarker({ head: H, tree: T, pr: 34 })}`, ...over },
});

test("2.162.0 [실패] 최종 PR 검사 판단: 믿는 조건 하나라도 어긋나면 전체 테스트", () => {
  const args = { tree: T, repo: "o/r", owner: "o" };
  const ok = reuseFromEvent({ event: ev(), ...args });
  assert.equal(ok.ok, true);
  assert.equal(ok.pr, 34);
  const bad = [
    [{ event: null }, /PR 검사가 아님/],
    [{ event: { ...ev(), pull_request: { ...ev().pull_request, base: { ref: "dev" } } } }, /기본 갈래/],
    [{ event: ev({ head: { ref: "orch/run-12", sha: H, repo: { full_name: "fork/r" } } }) }, /다른 저장소/],
    [{ event: ev({ head: { ref: "feature", sha: H, repo: { full_name: "o/r" } } }) }, /최종 PR이 아님/],
    [{ event: ev({ head: { ref: "orch/run-12-s1", sha: H, repo: { full_name: "o/r" } } }) }, /최종 PR이 아님/],
    [{ event: ev({ user: { login: "someone" } }) }, /소유자/],
    [{ event: ev({ body: "표식 없음" }) }, /표식 없음/],
    [{ event: ev({ head: { ref: "orch/run-12", sha: "d".repeat(40), repo: { full_name: "o/r" } } }) }, /커밋이 더/],
    [{ tree: T2 }, /다름/],
    [{ tree: null }, /다름/],
    [{ owner: "" }, /소유자/],
  ];
  for (const [over, re] of bad) {
    const r = reuseFromEvent({ event: ev(), ...args, ...over });
    assert.equal(r.ok, false, JSON.stringify(over).slice(0, 80));
    assert.match(r.why, re);
  }
});

test("2.162.0 [되풀이] 본문에 표식이 여럿이면 마지막 것 — 수정 뒤 새로 쓴 표식이 이김", () => {
  const body = `${reuseMarker({ head: "d".repeat(40), tree: T2, pr: 1 })}\n${reuseMarker({ head: H, tree: T, pr: 2 })}`;
  const r = reuseFromEvent({ event: ev({ body }), tree: T, repo: "o/r", owner: "o" });
  assert.equal(r.ok, true);
  assert.equal(r.pr, 2);
});

// tests-needed CLI를 진짜 git 저장소로 — 데이터 파일을 바꾼 최종 PR이 표식으로 전체 테스트를 건너뛰는지.
const CLI = fileURLToPath(new URL("./tests-needed.mjs", import.meta.url));
function repo() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "reuse-"));
  const g = (...a) => run("git", a, { cwd: d, encoding: "utf8" }).trim();
  g("init", "-q", "-b", "main"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
  fs.mkdirSync(path.join(d, "docs"), { recursive: true });
  fs.writeFileSync(path.join(d, "docs/impact-map.json"), JSON.stringify({ lightTestPaths: ["public/**"] }));
  fs.mkdirSync(path.join(d, "data"), { recursive: true });
  fs.writeFileSync(path.join(d, "data/a.json"), "{}");
  g("add", "-A"); g("commit", "-qm", "base"); g("checkout", "-qb", "orch/run-12");
  fs.writeFileSync(path.join(d, "data/a.json"), '{"x":1}');
  g("add", "-A"); g("commit", "-qm", "step");
  return { d, g };
}
function cli(d, event) {
  const out = path.join(d, ".out"), evf = path.join(d, ".event.json");
  fs.writeFileSync(out, "");
  if (event) fs.writeFileSync(evf, JSON.stringify(event));
  const stdout = run("node", [CLI, "main"], { cwd: d, encoding: "utf8", env: { ...process.env, GITHUB_EVENT_NAME: "pull_request", GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: "", GITHUB_EVENT_PATH: event ? evf : "", GITHUB_REPOSITORY: "o/r", GITHUB_REPOSITORY_OWNER: "o" } });
  const lines = fs.readFileSync(out, "utf8").split("\n"), o = {};
  for (let i = 0; i < lines.length; i++) {
    const m = /^([\w-]+)<<(.+)$/.exec(lines[i]);
    if (m) { const v = []; for (i++; i < lines.length && lines[i] !== m[2]; i++) v.push(lines[i]); o[m[1]] = v.join("\n"); }
  }
  return { o, stdout };
}

test("2.162.0 [경로] tests-needed: 같은 tree 표식이면 전체 테스트 건너뜀, 표식 없거나 tree 다르면 그대로 전체, 알림은 언제나 찍음", () => {
  const { d, g } = repo();
  const head = g("rev-parse", "HEAD"), tree = g("rev-parse", "HEAD^{tree}");
  const event = (t) => ({ repository: { default_branch: "main" }, pull_request: { base: { ref: "main" }, head: { ref: "orch/run-12", sha: head, repo: { full_name: "o/r" } }, user: { login: "o" }, body: reuseMarker({ head, tree: t, pr: 5 }) } });
  const plain = cli(d, null);
  assert.equal(plain.o.full, "true", "표식 없으면 데이터 변경이라 전체");
  assert.match(plain.stdout, /::notice title=orch-tests-needed::\{"v":1,"full":true,"tree":"[0-9a-f]{40}"\}/);
  const same = cli(d, event(tree));
  assert.equal(same.o.full, "false");
  assert.equal(same.o.tests, "");
  assert.match(same.stdout, /스텝 PR #5이 전체 테스트로 이미 통과/);
  const diff = cli(d, event(T2));
  assert.equal(diff.o.full, "true");
  assert.match(diff.stdout, /재사용 안 함: 검사하는 코드가 스텝 PR이 통과한 코드와 다름/);
});

test("2.162.0 [경계] 통과 기록의 PR 번호: 아주 큰 값(1e308·MAX_VALUE·안전 범위 밖)·Infinity·NaN·소수·글자·음수·0은 뺌", () => {
  assert.deepEqual(passedPrNumbers({ 1: 12, 2: 1e308, 3: Number.MAX_VALUE, 4: Infinity, 5: NaN, 6: 2 ** 53, 7: 1.5, 8: "9", 9: -3, 10: 0, 11: null, 12: Number.MAX_SAFE_INTEGER }), [12, Number.MAX_SAFE_INTEGER]);
  assert.deepEqual(passedPrNumbers(null), []);
  assert.deepEqual(passedPrNumbers(undefined), []);
  assert.deepEqual(passedPrNumbers("12"), []);
});

// 2.228.0: 화면 검사도 같은 방식으로
test("2.228.0 [겹침] 전체 테스트와 화면 검사의 알림·표식은 서로 섞이지 않는다", () => {
  const both = [{ title: NOTICE_TITLE, message: msgOf(noticeLine({ full: false, tree: T })) }, { title: "orch-screens-needed", message: JSON.stringify({ v: 1, full: true, tree: T2 }) }];
  assert.deepEqual([noticeFrom(both), noticeFrom(both, SCREENS_REUSE)], [{ full: false, tree: T }, { full: true, tree: T2 }]);
  assert.equal(noticeLine({ full: true, tree: T }, SCREENS_REUSE), `::notice title=orch-screens-needed::{"v":1,"full":true,"tree":"${T}"}`);
  const ev = (body) => ({ event: { repository: { default_branch: "main" }, pull_request: { base: { ref: "main" }, head: { ref: "orch/run-1", sha: H, repo: { full_name: "o/r" } }, user: { login: "o" }, body } }, tree: T, repo: "o/r", owner: "o" });
  const only = reuseMarker({ head: H, tree: T, pr: 3 }), shots = reuseMarker({ head: H, tree: T, pr: 4 }, SCREENS_REUSE);
  assert.deepEqual([reuseFromEvent(ev(only)).ok, reuseFromEvent(ev(only), SCREENS_REUSE).why], [true, "재사용 표식 없음"]);
  assert.deepEqual([reuseFromEvent(ev(shots)).why, reuseFromEvent(ev(shots), SCREENS_REUSE).pr], ["재사용 표식 없음", 4]);
  assert.deepEqual([reuseFromEvent(ev(`${only}\n${shots}`)).pr, reuseFromEvent(ev(`${only}\n${shots}`), SCREENS_REUSE).pr], [3, 4]);
});

test("2.228.0 [경계] 나눠 도는 화면 검사는 모든 잡이 같은 코드로 통과해야 재사용", () => {
  const ok = { conclusion: "success", notice: { full: true, tree: T } };
  const v = (...checks) => screensCoverFinal({ checks, finalTree: T });
  assert.equal(v(ok, { conclusion: "failure", notice: null }, ok).ok, true, "화면 검사가 아닌 잡은 보지 않음");
  for (const [bad, why] of [
    [{ ...ok, conclusion: "failure" }, /통과가 아님/], [{ ...ok, conclusion: "unknown", notice: { full: false, tree: null } }, /통과가 아님/],
    [{ conclusion: "success", notice: { full: false, tree: T } }, /화면 검사를 돌지 않음/], [{ conclusion: "success", notice: { full: true, tree: T2 } }, /코드가 다름/], [{ conclusion: "success", notice: { full: true, tree: null } }, /tree를 모름/],
  ]) for (const list of [[ok, bad], [bad, ok]]) { const r = v(...list); assert.equal(r.ok, false); assert.match(r.why, why); }
  for (const none of [[], null, [{ conclusion: "success", notice: null }]]) assert.equal(screensCoverFinal({ checks: none, finalTree: T }).ok, false, "알림 없음(옛 엔진)");
});

const SCREENS_CLI = fileURLToPath(new URL("./screens-needed.mjs", import.meta.url));
test("2.228.0 [경로] screens-needed: 같은 코드의 화면 검사 표식이면 건너뜀, 전체 테스트 표식뿐이거나 코드가 다르거나 이벤트를 못 읽으면 그대로 돎", () => {
  const { d, g } = repo();
  const head = g("rev-parse", "HEAD"), tree = g("rev-parse", "HEAD^{tree}");
  const go = (body, raw) => {
    const out = path.join(d, ".out"), evf = path.join(d, ".event.json");
    fs.writeFileSync(out, "");
    fs.writeFileSync(evf, raw ?? JSON.stringify({ repository: { default_branch: "main" }, pull_request: { base: { ref: "main" }, head: { ref: "orch/run-12", sha: head, repo: { full_name: "o/r" } }, user: { login: "o" }, body } }));
    const stdout = run("node", [SCREENS_CLI, "main"], { cwd: d, encoding: "utf8", env: { ...process.env, GITHUB_EVENT_NAME: "pull_request", GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: "", GITHUB_EVENT_PATH: evf, GITHUB_REPOSITORY: "o/r", GITHUB_REPOSITORY_OWNER: "o" } });
    return { run: /run(?:=|<<\S+\n)(true|false)/.exec(fs.readFileSync(out, "utf8"))?.[1], stdout };
  };
  const same = go(reuseMarker({ head, tree, pr: 5 }, SCREENS_REUSE));
  assert.equal(same.run, "false");
  assert.match(same.stdout, /건너뜀: 같은 코드\(tree [0-9a-f]{7}\)를 스텝 PR #5이 화면 검사로 이미 통과/);
  assert.match(same.stdout, new RegExp(`::notice title=orch-screens-needed::\\{"v":1,"full":false,"tree":"${tree}"\\}`));
  for (const r of [go(reuseMarker({ head, tree, pr: 5 })), go(reuseMarker({ head, tree: T2, pr: 5 }, SCREENS_REUSE)), go(""), go("", "{깨짐")]) {
    assert.equal(r.run, "true");
    assert.match(r.stdout, new RegExp(`::notice title=orch-screens-needed::\\{"v":1,"full":true,"tree":"${tree}"\\}`));
  }
});

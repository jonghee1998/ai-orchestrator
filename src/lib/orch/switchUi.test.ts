import assert from "node:assert/strict";
import test from "node:test";
import type { SwitchKey, Switches } from "./model";
import { alignResultMessage, alignSwitches, differsText, switchHintLines, switchResultMessage, SWITCH_HINT, SWITCH_LABEL, type SwitchAllResponse } from "./switchUi";
import { FLAG_KEYS } from "./model";

const OK = (repo: string) => ({ repo, saved: true, woke: true });
const ALL_OK = /^\d+개 프로젝트에 적용$/;
const r200 = (results: unknown[]) => ({ status: 200, body: { ok: true, results } });

// ---------------------------------------------------------------- switchResultMessage

test("switchResultMessage: every repo saved and woke → '{n}개 프로젝트에 적용' (ok tone)", () => {
  assert.deepEqual(switchResultMessage(r200([OK("o/a"), OK("o/b"), OK("o/c")])), { tone: "ok", text: "3개 프로젝트에 적용" });
});

test("switchResultMessage: saved but a wake failed → count only, no success or timing wording", () => {
  const m = switchResultMessage(r200([OK("o/a"), { repo: "o/b", saved: true, woke: false }]));
  assert.deepEqual(m, { tone: "warn", text: "저장 2개 · 즉시 실행 요청 실패 1개" });
  assert.doesNotMatch(m.text, ALL_OK);
  assert.doesNotMatch(m.text, /분|반영/);
});

test("switchResultMessage: a save failure → warn '일부 실패: 저장소 · 오류', never the full-success text", () => {
  const m = switchResultMessage({ status: 200, body: { ok: false, results: [OK("o/a"), { repo: "o/b", saved: false, woke: false, error: "GitHub 403" }] } });
  assert.equal(m.tone, "warn");
  assert.equal(m.text, "일부 실패: b · GitHub 403");
  assert.doesNotMatch(m.text, ALL_OK);
});

test("switchResultMessage: save failure plus wake failure names both repos", () => {
  const m = switchResultMessage(r200([{ repo: "o/a", saved: true, woke: false }, { repo: "o/b", saved: false, woke: false, error: "GitHub 500" }]));
  assert.equal(m.text, "일부 실패: b · GitHub 500 / 즉시 실행 요청 실패 a");
});

test("switchResultMessage: every repo failed → '모두 실패'", () => {
  const m = switchResultMessage(r200([{ repo: "o/a", saved: false, woke: false, error: "GitHub 403" }]));
  assert.deepEqual(m, { tone: "warn", text: "모두 실패: a · GitHub 403" });
});

test("switchResultMessage: no target repos → '적용할 프로젝트 없음'", () => {
  const m = switchResultMessage({ status: 200, body: { ok: false, results: [] } });
  assert.deepEqual(m, { tone: "warn", text: "적용할 프로젝트 없음" });
});

test("switchResultMessage: 503 → existing write-token wording; other errors and network failure → '저장 실패'", () => {
  const m503 = switchResultMessage({ status: 503, body: { error: "write_unconfigured" } });
  assert.equal(m503.tone, "warn");
  assert.match(m503.text, /쓰기 토큰\(ORCH_GITHUB_TOKEN\)이 없어/);
  assert.deepEqual(switchResultMessage({ status: 400, body: { error: "bad_window" } }), { tone: "warn", text: "저장 실패 · bad_window" });
  assert.deepEqual(switchResultMessage({ status: 0, body: null }), { tone: "warn", text: "저장 실패 · 네트워크 오류" });
  assert.deepEqual(switchResultMessage({ status: 200, body: { ok: true } }), { tone: "warn", text: "저장 실패 · HTTP 200" });
  for (const m of [m503]) assert.doesNotMatch(m.text, ALL_OK);
});

// ---------------------------------------------------------------- differsText

test("differsText: key labels with short repo names; none → null", () => {
  assert.equal(differsText([]), null);
  assert.equal(differsText([{ key: "codex", repos: ["o/b"] }, { key: "auto", repos: ["o/b", "o/c"] }]), "일부 프로젝트 값이 다름: Codex 검수(b) · 자동 모드(b, c)");
});

// ---------------------------------------------------------------- alignSwitches / alignResultMessage

const VALUE: Switches = { sonnet: true, opus: true, fable: true, codex: false, paused: false, auto: false, codexDev: true };

test("alignSwitches: only differing keys, in FLAG_KEYS order, with the reference value", async () => {
  const calls: [SwitchKey, boolean][] = [];
  const out = await alignSwitches(VALUE, [{ key: "auto", repos: ["o/b"] }, { key: "codex", repos: ["o/b"] }], async (k, v) => { calls.push([k, v]); return r200([OK("o/a"), OK("o/b")]); });
  assert.deepEqual(calls, [["codex", false], ["auto", false]]);
  assert.deepEqual(out.map((k) => k.key), ["codex", "auto"]);
  assert.deepEqual(alignResultMessage(out), { tone: "ok", text: "모두 맞춤 · Codex 검수, 자동 모드" });
});

test("alignSwitches mixed: first key request fails → next keys continue; one key save failure, another wake failure, all identified", async () => {
  const differs = [{ key: "sonnet" as const, repos: ["o/b"] }, { key: "opus" as const, repos: ["o/b"] }, { key: "codex" as const, repos: ["o/c"] }];
  const replies: Record<string, () => Promise<SwitchAllResponse>> = {
    sonnet: async () => { throw new Error("offline"); }, // 요청 실패
    opus: async () => ({ status: 200, body: { ok: false, results: [OK("o/a"), { repo: "o/b", saved: false, woke: false, error: "GitHub 403" }] } }),
    codex: async () => r200([OK("o/a"), { repo: "o/c", saved: true, woke: false }]),
  };
  const calls: string[] = [];
  const out = await alignSwitches(VALUE, differs, (k) => { calls.push(k); return replies[k](); });
  assert.deepEqual(calls, ["sonnet", "opus", "codex"]); // 앞 키 실패에도 계속
  assert.deepEqual(out, [
    { key: "sonnet", rejected: "네트워크 오류", results: [] },
    { key: "opus", results: [OK("o/a"), { repo: "o/b", saved: false, woke: false, error: "GitHub 403" }] },
    { key: "codex", results: [OK("o/a"), { repo: "o/c", saved: true, woke: false }] },
  ]);
  const m = alignResultMessage(out);
  assert.equal(m.tone, "warn");
  assert.equal(m.text, "일부 실패: Claude Sonnet: 거부(네트워크 오류) / Claude Opus: b(저장 실패) / Codex 검수: c(즉시 실행 실패)");
  assert.doesNotMatch(m.text, /모두 맞춤|프로젝트에 적용/);
});

test("alignSwitches: HTTP error, 503 and empty targets are per-key rejections", async () => {
  const replies: Record<string, SwitchAllResponse> = {
    sonnet: { status: 502, body: { error: "github_error" } },
    opus: { status: 503, body: { error: "write_unconfigured" } },
    codex: { status: 200, body: { ok: false, results: [] } },
  };
  const out = await alignSwitches(VALUE, [{ key: "sonnet", repos: ["o/b"] }, { key: "opus", repos: ["o/b"] }, { key: "codex", repos: ["o/b"] }], async (k) => replies[k]);
  assert.deepEqual(out.map((k) => k.rejected), ["github_error", "쓰기 토큰 없음", "적용할 프로젝트 없음"]);
  assert.equal(alignResultMessage(out).tone, "warn");
});

test("fable: differsText names Fable(repo); alignSwitches posts fable then codex in FLAG_KEYS order", async () => {
  const differs = [{ key: "fable" as const, repos: ["o/b"] }, { key: "codex" as const, repos: ["o/b"] }];
  assert.match(differsText(differs)!, /Fable\(b\)/);
  const calls: [SwitchKey, boolean][] = [];
  const out = await alignSwitches(VALUE, [...differs].reverse(), async (k, v) => { calls.push([k, v]); return r200([OK("o/a"), OK("o/b")]); });
  assert.deepEqual(calls, [["fable", true], ["codex", false]]);
  assert.match(alignResultMessage(out).text, /Fable/);
});


// 2.104.0 재발 방지: 스위치마다 '켜짐: … / 꺼짐: …' 한 줄(사용자가 정한 문구), 엔진 대체 순서와 같은지.
test("2.104.0 SWITCH_HINT: 모든 스위치에 한 줄, 켜짐/꺼짐(일시정지는 운영 중/멈춤), 엔진 대체와 같은 말", () => {
  for (const k of FLAG_KEYS) {
    assert.ok(SWITCH_LABEL[k], k);
    const want = k === "paused" ? /^운영 중: .+ \/ 멈춤: .+$/ : /^켜짐: .+ \/ 꺼짐: .+$/;
    assert.match(SWITCH_HINT[k], want, k);
    assert.ok(!SWITCH_HINT[k].includes("\n"), k);
  }
  // 엔진: resolveModel(Sonnet OFF → Opus, Opus OFF → Sonnet, Fable OFF → Opus), reviewRoute(Codex OFF → Opus), pickImpl(대체 개발 OFF → 한도 동안 대기)
  assert.match(SWITCH_HINT.sonnet, /꺼짐: Opus가 대신 구현/);
  assert.match(SWITCH_HINT.opus, /꺼짐: Sonnet이 대신 구현/);
  assert.match(SWITCH_HINT.fable, /꺼짐: Opus가 대신 분석/);
  assert.match(SWITCH_HINT.codex, /꺼짐: Opus가 대신 검수/);
  assert.match(SWITCH_HINT.codexDev, /꺼짐: Claude 한도 차면 멈춤/);
  assert.equal(Object.keys(SWITCH_HINT).length, FLAG_KEYS.length);
});

test("2.104.0 SWITCH_HINT 의 '꺼짐' 대체 = 엔진이 실제로 하는 일(core.mjs 직접 호출)", async () => {
  const { pathToFileURL } = await import("node:url");
  const path = await import("node:path");
  type Sw = Record<string, boolean>;
  type Pick = { model: string; why: string };
  const C = await (new Function("p", "return import(p)") as (p: string) => Promise<{
    resolveModel: (p: Pick, sw: Sw) => { model?: string; hold?: string };
    reviewRoute: (sw: Sw, unavailable: boolean) => string | null;
    pickImpl: (st: unknown, sw: Sw, now: number) => string;
    MODEL_HEAVY: string; MODEL_LIGHT: string;
  }>)(pathToFileURL(path.resolve("scripts/orch/core.mjs")).href);
  const ON: Sw = { sonnet: true, opus: true, fable: true, codex: true, codexDev: true };
  assert.equal(C.resolveModel({ model: C.MODEL_LIGHT, why: "" }, { ...ON, sonnet: false }).model, C.MODEL_HEAVY, "Sonnet 꺼짐 → Opus");
  assert.equal(C.resolveModel({ model: C.MODEL_HEAVY, why: "" }, { ...ON, opus: false }).model, C.MODEL_LIGHT, "Opus 꺼짐 → Sonnet");
  assert.equal(C.resolveModel({ model: "claude-fable-5-2", why: "" }, { ...ON, fable: false }).model, C.MODEL_HEAVY, "Fable 꺼짐 → Opus");
  assert.equal(C.reviewRoute({ ...ON, codex: false }, false), "claude", "Codex 검수 꺼짐 → Opus(claude)가 검수");
  const now = Date.now();
  const limited = { claudeLimitedUntil: new Date(now + 3600_000).toISOString() };
  assert.equal(C.pickImpl(limited, ON, now), "codex", "대체 개발 켜짐: Claude 한도면 Codex가 구현");
  assert.equal(C.pickImpl(limited, { ...ON, codexDev: false }, now), "claude", "대체 개발 꺼짐: Claude가 풀릴 때까지(멈춤)");
});

// 2.104.4 재발 방지: 화면은 켜짐 한 줄·꺼짐 한 줄(사용자 12-18). 원본 문구가 ' / ' 하나로 정확히 두 조각이어야 한다.
test("2.104.4 switchHintLines: 모든 스위치가 정확히 두 줄(켜짐/꺼짐, 일시정지는 운영 중/멈춤)", () => {
  for (const k of FLAG_KEYS) {
    assert.equal(SWITCH_HINT[k].split(" / ").length, 2, k);
    const [on, off] = switchHintLines(k);
    assert.match(on, k === "paused" ? /^운영 중: \S/ : /^켜짐: \S/, k);
    assert.match(off, k === "paused" ? /^멈춤: \S/ : /^꺼짐: \S/, k);
  }
});

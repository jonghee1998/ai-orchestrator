import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { OLD_NOTES, groupByMajor, mergeNotes, softBreakParts, type PatchNote } from "./patchnotes";

// 2.196.0: docs/changes(형식은 changes.test가 봄) + 옛 배열
const fresh = readdirSync("docs/changes").filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(`docs/changes/${f}`, "utf8")) as PatchNote);
const PATCH_NOTES = mergeNotes(JSON.stringify(fresh), OLD_NOTES);
const CURRENT_VERSION = PATCH_NOTES[0].version;

const parse = (v: string) => v.split(".").map(Number);
function cmp(a: string, b: string) {
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

test("patch notes are well-formed", () => {
  for (const n of PATCH_NOTES) {
    assert.match(n.version, /^\d+\.\d+\.\d+$/);
    assert.match(n.date, /^\d{4}-\d{2}-\d{2}$/);
    if (n.pr !== undefined) assert.ok(Number.isInteger(n.pr) && n.pr > 0);
    assert.ok(n.items.length >= 1);
    assert.ok(n.title.length > 0);
  }
});

test("patch notes are strictly descending by version", () => {
  for (let i = 1; i < PATCH_NOTES.length; i++) {
    assert.ok(cmp(PATCH_NOTES[i - 1].version, PATCH_NOTES[i].version) > 0, PATCH_NOTES[i].version);
  }
});

test("current version and first/last entries", () => {
  assert.equal(PATCH_NOTES[PATCH_NOTES.length - 1].version, "1.0.0");
  // 항목 수는 고정하지 않는다: 새 릴리스마다 맨 앞에 추가된다.
  assert.ok(PATCH_NOTES.length >= 11);
});

// 2.196.0: 새 항목은 docs/changes에만. 옛 배열에 또 쓰면 동시 PR이 다시 같은 줄에서 부딪힌다.
test("2.196.0 [구조] 옛 패치노트 배열에는 2.196.0 이상이 없고, 새 기록은 모두 2.196.0 이상, 번호가 겹치지 않음", () => {
  assert.deepEqual(OLD_NOTES.filter((n) => cmp(n.version, "2.196.0") >= 0).map((n) => n.version), [], "docs/changes/<번호>.json으로");
  assert.ok(fresh.length >= 1);
  assert.deepEqual(fresh.filter((n) => cmp(n.version, "2.196.0") < 0).map((n) => n.version), []);
  assert.equal(new Set(PATCH_NOTES.map((n) => n.version)).size, PATCH_NOTES.length);
});

test("2.196.0 [빈 값·순서] mergeNotes: 넣은 값이 없으면 옛 목록 그대로, 있으면 숫자 순서로 합침", () => {
  assert.deepEqual(mergeNotes(undefined, OLD_NOTES), OLD_NOTES);
  assert.deepEqual(mergeNotes("", OLD_NOTES), OLD_NOTES);
  const n = (version: string): PatchNote => ({ version, date: "2026-12-24", title: "t", items: ["i"] });
  assert.deepEqual(mergeNotes(JSON.stringify([n("2.9.0"), n("2.1000.0"), n("3.0.0")]), [n("2.10.0")]).map((x) => x.version), ["3.0.0", "2.1000.0", "2.10.0", "2.9.0"]);
});

test("2.9.1 entry (#416) is kept right before 2.9.0", () => {
  const i = PATCH_NOTES.findIndex((n) => n.version === "2.9.1");
  assert.ok(i >= 0);
  assert.equal(PATCH_NOTES[i].pr, 416);
  assert.equal(PATCH_NOTES[i + 1]?.version, "2.9.0");
});

test("groupByMajor: newest major first, every note kept in order", () => {
  const g = groupByMajor(PATCH_NOTES);
  assert.equal(g[0].major, Number(CURRENT_VERSION.split(".")[0]));
  assert.deepEqual(g.map((x) => x.major), [...g.map((x) => x.major)].sort((a, b) => b - a));
  assert.deepEqual(g.flatMap((x) => x.notes), PATCH_NOTES);
  assert.deepEqual(groupByMajor([{ version: "2.0.0", date: "2026-01-01", title: "t", items: ["a"] }, { version: "1.2.0", date: "2026-01-01", title: "t", items: ["a"] }, { version: "1.0.0", date: "2026-01-01", title: "t", items: ["a"] }]).map((x) => [x.major, x.notes.length]), [[2, 1], [1, 2]]);
});

test("3.0 준비: 큰 번호 묶음은 3 → 2 순서, 3.0.0과 2.x가 섞여도 묶음이 둘", () => {
  const g = groupByMajor([{ version: "3.0.0", date: "2026-12-20", title: "t", items: ["i"] }, { version: "2.132.0", date: "2026-12-19", title: "t", items: ["i"] }, { version: "2.131.0", date: "2026-12-19", title: "t", items: ["i"] }]);
  assert.deepEqual(g.map((x) => [x.major, x.notes.length]), [[3, 1], [2, 2]]);
});

// ── 줄바꿈 자리(softBreakParts)와 폭 넘는 덩어리 데이터 검사 (상황판 2.146.8) ──
function checkParts(text: string, expected: string[]) {
  const parts = softBreakParts(text);
  assert.deepEqual(parts, expected);
  assert.equal(parts.join(""), text);
}

test("softBreakParts: 경우 표 (1) '·'로 이어 붙인 영문", () => {
  checkParts("countRuns·failGroups·fixedFailIds·deniedTexts·checkRepo 테스트.", ["countRuns·", "failGroups·", "fixedFailIds·", "deniedTexts·", "checkRepo 테스트."]);
});
test("softBreakParts: 경우 표 (2)(3) '/'와 ','", () => {
  checkParts("scripts/screens/run.mjs", ["scripts/", "screens/", "run.mjs"]);
  checkParts("a,b", ["a,", "b"]);
});
test("softBreakParts: 경우 표 (4) 나눌 문자 없는 글", () => {
  checkParts("건강검진 고침", ["건강검진 고침"]);
});
test("softBreakParts: 경우 표 (5) 빈 글", () => {
  checkParts("", [""]);
});
test("softBreakParts: 경우 표 (6) 끝이 나눌 문자", () => {
  checkParts("a·", ["a·"]);
});
test("softBreakParts: 경우 표 (7) 연속", () => {
  checkParts("a··b", ["a·", "·", "b"]);
});
test("softBreakParts: 경우 표 (8) 주소는 '/'에서만 나눈다", () => {
  checkParts("https://x.y/a", ["https:/", "/", "x.y/", "a"]);
});
test("softBreakParts: 지원하지 않는 자리는 나누지 않는다", () => {
  for (const t of ["a~b", "a(b)c", "a+b", "a=b", "a-b", "a_b", "a.b", "a:b", "a b", "  ", "checkRepo가", "a".repeat(40), "ai-orchestrator-beryl-five.vercel.app"]) checkParts(t, [t]);
});

// 검사 helper (화면 코드에 넣지 않는다)
function naturalBreak(chunk: string): string[] {
  return chunk.split(/(?<=[\p{L}\p{N}]-)(?=\p{L})/u);
}
function estWidth(piece: string, fontPx: number): number {
  let w = 0;
  for (const ch of piece) {
    const c = ch.codePointAt(0)!;
    const wide = (c >= 0x1100 && c <= 0x11ff) || (c >= 0x3000 && c <= 0x303f) || (c >= 0x3130 && c <= 0x318f) || (c >= 0x4e00 && c <= 0x9fff) || (c >= 0xac00 && c <= 0xd7af);
    w += wide ? fontPx : fontPx * 0.62;
  }
  return w;
}
function hasRiskyRun(piece: string): boolean {
  for (const m of piece.matchAll(/[\p{L}\p{N}]+/gu)) if (m[0].length >= 2 && m[0].length <= 15) return true;
  return false;
}
/** 글 하나를 공백 → softBreakParts → naturalBreak로 나눠, 한도를 넘는 위험 덩어리를 돌려준다. */
function overwide(text: string, fontPx: number, limit: number): string[] {
  const out: string[] = [];
  for (const word of text.split(/\s+/)) {
    for (const part of softBreakParts(word)) {
      for (const chunk of naturalBreak(part)) {
        if (hasRiskyRun(chunk) && estWidth(chunk, fontPx) > limit) out.push(chunk);
      }
    }
  }
  return out;
}

test("hasRiskyRun 경계", () => {
  assert.equal(hasRiskyRun("a"), false);
  assert.equal(hasRiskyRun("ab"), true);
  assert.equal(hasRiskyRun("a".repeat(15)), true);
  assert.equal(hasRiskyRun("a".repeat(16)), false);
  assert.equal(hasRiskyRun("a".repeat(40)), false);
  assert.equal(hasRiskyRun("a-b"), false);
});

test("naturalBreak", () => {
  assert.deepEqual(naturalBreak("ai-orchestrator-beryl-five.vercel.app)를"), ["ai-", "orchestrator-", "beryl-", "five.vercel.app)를"]);
  assert.deepEqual(naturalBreak("5-2"), ["5-2"]);
  assert.deepEqual(naturalBreak("a-"), ["a-"]);
  assert.deepEqual(naturalBreak("-a"), ["-a"]);
});

test("폭 검사 함수 경계: 위험 연속 한도 같음·이하·초과", () => {
  // 위험 연속(길이 2~15)이 든 입력으로 비교 조건(>)을 직접 확인한다.
  const kr = "가나다"; // 13px → 39
  assert.equal(estWidth(kr, 13), 39);
  assert.deepEqual(overwide(kr, 13, 39), []); // 한도와 같은 폭 = 통과
  assert.deepEqual(overwide(kr, 13, 100), []); // 한도 이하 = 통과
  assert.deepEqual(overwide(kr, 13, 38), [kr]); // 한도 -1 = 실패
  const en = "ab";
  assert.deepEqual(overwide(en, 13, estWidth(en, 13)), []);
  assert.deepEqual(overwide(en, 13, estWidth(en, 13) - 0.01), [en]);
  assert.deepEqual(overwide(en, 15, estWidth(en, 15)), []);
  assert.deepEqual(overwide(en, 15, estWidth(en, 15) - 0.01), [en]);
  assert.deepEqual(overwide("가나다라마바사아자차카타파하", 13, 150), ["가나다라마바사아자차카타파하"]); // 한도 초과 + 위험 연속 = 실패
  assert.deepEqual(overwide("a".repeat(40), 13, 100), []); // 한도 초과 + 해시뿐 = 통과
  assert.deepEqual(overwide("a=b=c=d=e=f=g=h=i=j=k=l=m=n=o=p=q=r=s=t=u=v=w=x=y=z", 13, 100), []); // 한도 초과 + 길이 1 연속뿐 = 통과
});

test("폭 검사 함수: 빈 글·공백만", () => {
  assert.deepEqual(overwide("", 13, 0), []);
  assert.deepEqual(overwide("   ", 13, 0), []);
});

test("폭 검사 함수: 초과 덩어리 위치", () => {
  const long = "가나다라마바사아자차카타파하"; // 182px
  assert.deepEqual(overwide(`${long} 가나`, 13, 100), [long]);
  assert.deepEqual(overwide(`가나 ${long}`, 13, 100), [long]);
  assert.deepEqual(overwide(`${long} 가나 ${long}`, 13, 100), [long, long]);
  assert.deepEqual(overwide(long, 13, 182), []); // 한도와 같음 = 통과
  assert.deepEqual(overwide(long, 13, 181), [long]);
});

test("패치노트 데이터: 폭 넘는 덩어리가 없다", () => {
  const bad: string[] = [];
  for (const n of PATCH_NOTES) {
    for (const c of overwide(n.title, 15, 290)) bad.push(`v${n.version} 제목: ${c}`);
    for (const it of n.items) for (const c of overwide(it, 13, 270)) bad.push(`v${n.version} 항목: ${c}`);
  }
  assert.deepEqual(bad, []);
});

test("회귀 증명: softBreakParts·naturalBreak 없이는 검사가 실패한다", () => {
  // 2.147.1에서 main이 패치노트 원문의 '·' 덩어리를 고쳐 쓰므로, 데이터가 아니라 고정 글자로 증명한다.
  const chunk = "countRuns·failGroups·fixedFailIds·deniedTexts·checkRepo·parseRuns·readGuards·loadPatrols·scanCalls";
  assert.ok(estWidth(chunk, 13) > 270);
  assert.ok(hasRiskyRun(chunk));
  for (const p of softBreakParts(chunk)) assert.ok(estWidth(p, 13) <= 270, p);

  const dom = PATCH_NOTES.find((n) => n.version === "2.104.13")?.items.flatMap((it) => it.split(/\s+/)).find((w) => w.includes("ai-orchestrator-beryl-five.vercel.app"));
  assert.ok(dom);
  assert.ok(estWidth(dom, 13) > 270);
  for (const c of naturalBreak(dom)) assert.ok(estWidth(c, 13) <= 270, c);
});

test("NoteItem이 softBreakParts와 wbr를 쓴다", () => {
  const src = readFileSync("src/components/workspace/LiveScreens.tsx", "utf8");
  assert.match(src, /softBreakParts/);
  assert.match(src, /<wbr \/>/);
  assert.match(src, /<Breakable text=\{n\.title\} \/>/);
  assert.match(src, /<Breakable text=\{it\} \/>/);
});

// 2.147.1: '·'로 붙인 영문 이름 줄(예: countRuns·failGroups·…·checkRepo)은 줄바꿈 자리가 없어 폰 폭(390px)에서
// 단어 중간에서 끊겼다(화면 검사 'checkRepo', main CI 12-20부터 실패). 패치노트 글에 공백 없이 '·'로 이은 30자 넘는 덩어리 금지.
test("2.147.1 patch notes have no long '·'-joined chunk without spaces (breaks mid-word at 390px)", () => {
  const bad: string[] = [];
  for (const n of PATCH_NOTES) {
    for (const t of [n.title, ...n.items]) {
      for (const chunk of t.match(/[^\s\u3131-\uD7A3]+/g) ?? []) if (chunk.includes("·") && chunk.length > 30) bad.push(`${n.version}: ${chunk}`);
    }
  }
  assert.deepEqual(bad, []);
});

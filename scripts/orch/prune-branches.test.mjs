// 2.86.0 재발 방지: 옛 갈래 정리가 안 합쳐진 갈래·열린 PR 갈래·엔진 갈래를 지우지 않고, 시험 모드가 기본인지.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { prunable, readTsv, landedRuns } from "./prune-branches.mjs";

const HUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const T = (h) => `2026-12-10T${String(h).padStart(2, "0")}:00:00Z`;
const pr = (number, head, sha, base, mergedAt = null, state = "closed") => ({ number, state, head, sha, base, mergedAt });
const br = (name, sha, prot = false) => ({ name, sha, protected: prot });
const names = (r) => r.del.map((d) => d.name).sort();

test("main에 합쳐진 갈래만 지우고, 합친 뒤 새 커밋·안 합쳐짐·닫힘(안 합침)은 남김", () => {
  const r = prunable({
    branches: [br("a", "1"), br("b", "9"), br("c", "3"), br("d", "4")],
    prs: [pr(1, "a", "1", "main", T(1)), pr(2, "b", "2", "main", T(1)), pr(4, "d", "4", "main", null)],
  });
  assert.deepEqual(names(r), ["a"]);
  assert.equal(r.kept["합친 뒤 새 커밋·main에 안 닿음"], 1, "b: 합친 뒤 새 커밋");
  assert.equal(r.kept["안 합쳐짐"], 2, "c: PR 없음, d: 닫았지만 안 합침");
});

test("main·engine*·보호·keep 목록·열린 PR(head와 base)은 합쳐졌어도 남김", () => {
  const r = prunable({
    branches: [br("main", "0"), br("engine-stable", "1"), br("engine/fable-model", "2"), br("prot", "3", true), br("orch/run-9", "4"), br("head-open", "5"), br("base-open", "6")],
    prs: [pr(1, "engine/fable-model", "2", "main", T(1)), pr(2, "prot", "3", "main", T(1)), pr(3, "orch/run-9", "4", "main", T(1)),
      pr(4, "head-open", "5", "main", T(1)), pr(5, "head-open", "5", "main", null, "open"), pr(6, "base-open", "6", "main", T(1)), pr(7, "x", "7", "base-open", null, "open")],
    keep: ["orch/run-9"],
  });
  assert.deepEqual(r.del, []);
  assert.equal(r.kept["main·엔진·보호·진행 중"], 5);
  assert.equal(r.kept["열린 PR"], 2);
});

test("작업 묶음(run)에 합쳐진 스텝 갈래는 그 묶음이 나중에 main에 합쳐졌을 때만 지움", () => {
  const r = prunable({
    branches: [br("orch/run-1-step-1", "s1"), br("orch/run-2-step-1", "s2"), br("orch/run-3-step-1", "s3")],
    prs: [
      pr(10, "orch/run-1-step-1", "s1", "orch/run-1", T(1)), pr(11, "orch/run-1", "r1", "main", T(2)),   // 묶음이 뒤에 main으로 → 지움
      pr(20, "orch/run-2-step-1", "s2", "orch/run-2", T(1)),                                             // 묶음이 main에 안 감 → 남김
      pr(30, "orch/run-3-step-1", "s3", "orch/run-3", T(5)), pr(31, "orch/run-3", "r3", "main", T(2)),   // 묶음이 main에 간 뒤에 합쳐짐 → 남김
    ],
  });
  assert.deepEqual(names(r), ["orch/run-1-step-1"]);
  assert.equal(r.del[0].via, "orch/run-1");
  assert.equal(r.kept["합친 뒤 새 커밋·main에 안 닿음"], 2);
});

test("2.252.0 마지막 스텝 PR이 그대로 main에 들어간 계획: 통합 갈래가 그 PR 안에 다 있으면 통합 갈래와 앞 스텝 갈래도 지우고, 아니거나 못 읽으면 남김", async () => {
  const branches = [br("orch/run-7", "r7"), br("orch/run-7-step-1", "s1"), br("orch/run-7-step-2-a2", "s2")];
  const prs = [pr(1, "orch/run-7-step-1", "s1", "orch/run-7", T(1)), pr(2, "orch/run-7-step-2-a2", "s2", "main", T(3))];
  const asked = [], go = async (n, b = branches, p = prs, keep = []) => { const inside = await landedRuns({ branches: b, prs: p, ahead: async (...a) => { asked.push(a); if (n === "x") throw new Error("404"); return n; } }); return names(prunable({ branches: b, prs: p, keep, inside })); };
  assert.deepEqual(await go(0), ["orch/run-7", "orch/run-7-step-1", "orch/run-7-step-2-a2"]);
  assert.deepEqual(asked, [["s2", "orch/run-7"]]);
  for (const n of [1, null, "x"]) assert.deepEqual(await go(n), ["orch/run-7-step-2-a2"], String(n));
  assert.deepEqual(await go(0, branches, prs, branches.map((b) => b.name)), [], "진행 중인 계획은 남김");
  assert.deepEqual(await go(0, branches, [...prs, pr(3, "orch/run-7-step-3", "s3", "orch/run-7", T(5))].concat(pr(4, "orch/run-7-step-1", "s1", "orch/run-7", null, "open"))), ["orch/run-7-step-2-a2"], "열린 PR이 쓰는 갈래는 남김");
  assert.deepEqual(await go(0, [br("orch/run-8", "r8")], [pr(5, "orch/run-8-step-1", "z", "orch/run-8", T(1))]), [], "main에 안 들어감");
});

test("readTsv: 빈 줄을 건너뛰고 탭으로 나눔", () => {
  assert.deepEqual(readTsv("a\t1\ttrue\n\nb\t2\tfalse\n"), [["a", "1", "true"], ["b", "2", "false"]]);
});

test("명령줄: 지울 갈래만 출력하고 요약에 남긴 이유별 수를 적음", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "prune-"));
  fs.writeFileSync(path.join(d, "b.tsv"), "main\tm\ttrue\na\t1\tfalse\nc\t3\tfalse\norch/run-7\tr\tfalse\n");
  fs.writeFileSync(path.join(d, "p.tsv"), "1\tclosed\ta\t1\tmain\t2026-12-10T01:00:00Z\n2\tclosed\torch/run-7-step-1\ts\tmain\t2026-12-10T01:00:00Z\n");
  fs.writeFileSync(path.join(d, "k.txt"), "main\nengine-stable\n");
  const sum = path.join(d, "sum.md");
  const out = execFileSync("node", [path.join(HUB, "scripts/orch/prune-branches.mjs"), ...["b.tsv", "p.tsv", "k.txt"].map((f) => path.join(d, f))], { encoding: "utf8", env: { ...process.env, GH_TOKEN: "", GITHUB_STEP_SUMMARY: sum } });
  assert.equal(out, "a\n");
  const s = fs.readFileSync(sum, "utf8");
  assert.match(s, /지울 갈래\(이미 main에 합쳐짐\) 1개 · 남길 갈래 3개/);
  assert.match(s, /남김\(안 합쳐짐\) 2개/);
});

test("워크플로: 기본은 시험 모드, 지우기는 이 스크립트가 고른 목록만, 시험 모드면 지우기 전에 끝남", () => {
  const caller = fs.readFileSync(path.join(HUB, ".github/workflows/cleanup-branches.yml"), "utf8");
  assert.match(caller, /workflow_dispatch:/);
  assert.doesNotMatch(caller, /schedule:|push:|pull_request/, "수동 실행만");
  assert.match(caller, /dry_run: \{[^}]*default: true/, "기본 시험 모드");
  const body = fs.readFileSync(path.join(HUB, ".github/workflows/engine-cleanup-branches.yml"), "utf8");
  assert.match(body, /node "\$RUNNER_TEMP\/orch\/prune-branches\.mjs" "\$br" "\$prs" "\$keep" > "\$del"/);
  const deletes = body.split("\n").filter((l) => /-X DELETE/.test(l));
  assert.equal(deletes.length, 1, "지우는 곳은 한 곳");
  assert.match(body, /done < "\$del"/, "지우기는 고른 목록에서만 읽음");
  const dry = body.indexOf('if [ "$DRY" = "true" ]'), exit0 = body.indexOf("exit 0", dry), del = body.indexOf("-X DELETE");
  assert.ok(dry > 0 && exit0 > dry && del > exit0, "시험 모드 검사와 끝내기가 지우기보다 먼저");
});

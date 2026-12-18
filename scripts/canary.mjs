#!/usr/bin/env node
// 엔진 카나리 (엔진 2.16.0, docs/IMPROVE_2026-12.md PR2 2번). 허브 전용 — canary.yml이 main 반영·20분마다 부르고, 한 번 부르면 시험을 15분까지 지켜본다(2.90.2).
// 프로젝트는 엔진을 허브의 engine-stable에서 가져다 쓴다. main의 엔진이 바뀌면 바로 프로젝트로 가지 않고:
//   1) engine-canary를 그 커밋에 두고, 엔진 시험장(orch-sandbox, 호출 파일이 @engine-canary)에 1스텝 계획을 연다.
//   2) 그 계획이 끝까지(done) 가면 engine-stable을 그 커밋으로 옮긴다 → 그때부터 모든 프로젝트가 새 엔진을 쓴다.
//   3) 중단·취소되거나 2시간 안에 안 끝나면 허브에 "[canary] 중단" Issue를 열고, 그 커밋은 다시 시험하지 않는다(새 커밋을 기다림).
// 기록: 허브의 orch:canary Issue 본문 표식 <!-- orch-canary:v1 {...} --> (진행 중인 시험·실패한 커밋·마지막 통과).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { client } from "./orch/github.mjs";
import { readState } from "./orch/core.mjs";
import { probeWrite } from "./orch/token-check.mjs";

export const ENGINE_PATH_RE = /^(scripts\/orch\/|\.github\/workflows\/engine-|\.github\/actions\/)/;
export const TIMEOUT_MIN = 120;
export const KICK_AFTER_MIN = 15;   // 계획이 시작 안 됐으면(orch:go 이벤트를 놓침) 라벨을 다시 붙인다
// 2.90.2: 한 번 부를 때 시험을 이만큼 지켜보며 끝나면 바로 옮긴다. 전에는 시험장 계획이 5분 만에 끝나도
// 다음 정기 실행(:11·:31·:51, GitHub이 늦추면 더)까지 평균 11분, 길게 17분을 기다려야 모든 프로젝트에 새 엔진이 갔다.
export const FOLLOW_MIN = 15;
export const FOLLOW_EVERY_MS = 30_000;

/** 2.90.2: 이번 차례가 끝난 뒤 다시 볼지. 다시 보면 기다릴 ms, 그만이면 null. pass 뒤에는 바로 다시 봐서 쌓인 다음 엔진 시험을 연다. */
export function followNext(action, nowMs, untilMs) {
  if (nowMs >= untilMs) return null;
  if (action === "pass") return 0;
  if (action === "wait" || action === "start" || action === "kick") return FOLLOW_EVERY_MS;
  return null;
}
export const LABEL = "orch:canary";
const MARK_RE = /<!-- orch-canary:v1 (\{[^<>\n]*\}) -->/;

export function readCanary(body) {
  const m = MARK_RE.exec(body ?? "");
  if (!m) return { failed: [] };
  try { const s = JSON.parse(m[1]); return { failed: [], ...s }; } catch { return { failed: [] }; }
}
export const canaryMarker = (st) => `<!-- orch-canary:v1 ${JSON.stringify(st).replace(/</g, "\\u003c").replace(/>/g, "\\u003e")} -->`;

/**
 * 이번 차례에 할 일.
 * @param st       기록(readCanary)
 * @param mainSha  허브 main 커밋
 * @param changed  engine-stable…main 사이에 바뀐 엔진 파일(없으면 []), engine-stable이 없으면 ["(engine-stable 없음)"]
 * @param sandbox  진행 중인 시험의 시험장 Issue {state, labels, open} (시험이 없으면 null)
 * @param ready    시험장 호출 파일이 @engine-canary를 쓰는지
 */
export function decide({ st, mainSha, changed, sandbox, ready, nowMs }) {
  const t = st.trial;
  if (t) {
    const min = (nowMs - Date.parse(t.startedAt)) / 60_000;
    const status = sandbox?.state?.status;
    // 2.23.3: 동시 실행(기본 2)으로 돌지 않았으면 통과가 아니다 — 동시 실행 경로를 안 거친 엔진이 모든 프로젝트로 가지 않게.
    if (status === "done" && !(sandbox.state.parallel >= 2)) return { action: "fail", reason: `시험장 #${t.issue}이 스텝 동시 실행 없이 끝남(시험장 ORCH_PARALLEL이 1이거나 엔진이 동시 실행을 고르지 않음)` };
    if (status === "done") return { action: "pass", reason: `시험장 #${t.issue} 완료(동시 실행 ${sandbox.state.parallel})` };
    if (status === "blocked" || status === "cancelled") return { action: "fail", reason: `시험장 #${t.issue} ${status === "blocked" ? "중단" : "취소"}${sandbox.state.reason ? `: ${String(sandbox.state.reason).slice(0, 200)}` : ""}` };
    if (sandbox && !sandbox.open) return { action: "fail", reason: `시험장 #${t.issue}이 끝나지 않고 닫힘` };
    if (min > TIMEOUT_MIN) return { action: "fail", reason: `${TIMEOUT_MIN / 60}시간 안에 안 끝남 (상태 ${status ?? "시작 전"})` };
    const started = status || (sandbox?.labels ?? []).some((l) => l === "orch:run" || l === "orch:wait");
    if (!started && min > KICK_AFTER_MIN * ((t.kicks ?? 0) + 1) && (t.kicks ?? 0) < 2) return { action: "kick", reason: "시작 신호를 놓쳐 orch:go를 다시 붙임" };
    return { action: "wait", reason: `시험 중 (#${t.issue}, ${Math.round(min)}분, ${status ?? "시작 전"})` };
  }
  if (!changed.length) return { action: "idle", reason: "engine-stable이 main의 엔진과 같음" };
  if (st.failed.includes(mainSha)) return { action: "idle", reason: `이 커밋(${mainSha.slice(0, 7)})은 카나리에서 실패함 — 새 커밋을 기다림` };
  if (!ready) return { action: "not-ready", reason: "엔진 시험장이 아직 @engine-canary 호출 파일이 아님 — 시험장 전환 PR을 먼저 반영" };
  return { action: "start", reason: `엔진 파일 ${changed.length}개 바뀜` };
}

/**
 * 2.23.1: 시험장에 계획을 못 연 이유가 권한(토큰) 문제면 사람이 고칠 안내 문장, 아니면 null(그대로 실패).
 * 08:49 카나리가 403으로 죽었는데 Actions 실패로만 남아 30분 동안 아무도 몰랐던 일의 재발 방지.
 */
export function permissionHint(e, canaryRepo) {
  if (e?.rateLimited || ![401, 403, 404].includes(e?.status)) return null;   // 2.100.7: 사용량 제한은 권한 문제가 아님
  return `허브 \`BOT_PAT\`이 엔진 시험장(${canaryRepo})에 Issue를 쓸 수 없습니다(HTTP ${e.status}). 토큰 설정(https://github.com/settings/personal-access-tokens)에서 허브용 토큰의 Repository access에 ${canaryRepo.split("/")[1]}를 넣고 Contents·Issues·Pull requests를 읽기·쓰기로 주세요. 고치면 다음 카나리 차례에 자동으로 다시 시도합니다.`;
}

/**
 * 시험장에 여는 계획 본문(위험 낮음·자동 반영). 2.23.3: 경로가 다른 두 스텝(needs 없음)이라 기본 동시 실행(2)으로
 * 두 스텝이 함께 돈다 — 새 엔진은 매번 동시 실행까지 거쳐야 engine-stable이 된다.
 */
export function trialBody(sha, hub) {
  const s7 = sha.slice(0, 7);
  const plan = {
    goal: `엔진 카나리: 허브 엔진 ${s7}이 계획을 처음부터 끝까지(스텝 동시 실행 포함) 돌리는지 확인`,
    auto_merge: true,
    max_retries: 1,
    steps: [{
      id: 1,
      title: "카나리 기록 한 줄 추가",
      task: `canary/LOG.md 파일 끝에 "- ${s7}" 한 줄을 추가한다(파일이 없으면 "# 카나리 기록" 제목과 함께 만든다). 다른 파일은 건드리지 않는다.`,
      done_when: [`canary/LOG.md 마지막 줄이 "- ${s7}"`, "다른 파일 변경 없음"],
      paths: ["canary/LOG.md"],
      needs: [],
    }, {
      id: 2,
      title: "동시 실행 기록 한 줄 추가",
      task: `canary/LANE.md 파일 끝에 "- ${s7}" 한 줄을 추가한다(파일이 없으면 "# 동시 실행 기록" 제목과 함께 만든다). 다른 파일은 건드리지 않는다.`,
      done_when: [`canary/LANE.md 마지막 줄이 "- ${s7}"`, "다른 파일 변경 없음"],
      paths: ["canary/LANE.md"],
      needs: [],
    }],
  };
  return `허브 엔진 카나리 시험입니다. 허브 https://github.com/${hub}/commit/${sha} 의 엔진을 engine-canary로 받아 돌립니다. 끝까지 가면 engine-stable이 이 커밋으로 옮겨져 모든 프로젝트가 새 엔진을 씁니다.\n\n\`\`\`json\n${JSON.stringify(plan, null, 2)}\n\`\`\``;
}

// ---------------------------------------------------------------- CLI

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function tick() {
  const env = process.env;
  const reg = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/projects.json"), "utf8"));
  const { stableRef, canaryRef, canaryRepo } = reg.engine;
  const hub = client(env.BOT_PAT, reg.hub);
  const box = client(env.BOT_PAT, canaryRepo);
  const nowMs = Date.now();
  const log = (s) => console.log(`[canary] ${s}`);

  // 기록 Issue
  let rec = (await hub.all(`/issues?labels=${encodeURIComponent(LABEL)}&state=open`)).find((i) => !i.pull_request) ?? null;
  if (!rec) {
    try { await hub.post("/labels", { name: LABEL, color: "c5def5", description: "엔진 카나리 기록" }); } catch (e) { if (e.status !== 422) throw e; }
    rec = await hub.post("/issues", { title: "엔진 카나리 기록", body: `허브 엔진이 엔진 시험장에서 끝까지 돈 뒤에만 engine-stable로 옮겨집니다(docs/ORCH_MANUAL.md 11장).\n\n${canaryMarker({ failed: [] })}`, labels: [LABEL] });
  }
  const st = readCanary(rec.body);
  const save = async (next, line) => {
    const body = `${rec.body.replace(MARK_RE, "").trimEnd()}\n\n${canaryMarker(next)}`;
    await hub.patch(`/issues/${rec.number}`, { body });
    if (line) await hub.post(`/issues/${rec.number}/comments`, { body: line });
  };

  const mainSha = (await hub.get("/git/ref/heads/main")).object.sha;
  const stable = await hub.get(`/git/ref/heads/${stableRef}`, { allow404: true });
  let changed = [];
  if (!stable) changed = [`(${stableRef} 없음)`];
  else if (stable.object.sha !== mainSha) {
    const cmp = await hub.get(`/compare/${stable.object.sha}...${mainSha}`);
    changed = (cmp.files ?? []).map((f) => f.filename).filter((f) => ENGINE_PATH_RE.test(f));
    if (cmp.status === "diverged" || cmp.status === "behind") changed = [`(${stableRef}가 main 뒤가 아님: ${cmp.status})`];
  }
  let sandbox = null;
  if (st.trial) {
    const is = await box.get(`/issues/${st.trial.issue}`, { allow404: true });
    sandbox = is ? { state: readState(is.body), labels: (is.labels ?? []).map((l) => l.name ?? l), open: is.state === "open" } : { state: null, labels: [], open: false };
  }
  const caller = await box.get(`/contents/.github/workflows/orchestrator.yml`, { allow404: true });
  const ready = !!caller && Buffer.from(caller.content ?? "", "base64").toString("utf8").includes(`@${canaryRef}`);

  const d = decide({ st, mainSha, changed, sandbox, ready, nowMs });
  log(`${d.action}: ${d.reason}`);
  const t = st.trial;
  const short = (s) => s.slice(0, 7);

  if (d.action === "pass") {
    if (stable) await hub.patch(`/git/refs/heads/${stableRef}`, { sha: t.sha, force: false });
    else await hub.post("/git/refs", { ref: `refs/heads/${stableRef}`, sha: t.sha });
    await save({ failed: st.failed, passed: t.sha, passedAt: new Date(nowMs).toISOString() },
      `✅ 카나리 통과 (${canaryRepo}#${t.issue}) → \`${stableRef}\` = \`${short(t.sha)}\`. 이제 모든 프로젝트가 이 엔진을 씁니다.`);
  } else if (d.action === "fail") {
    if (sandbox?.open && !["done", "cancelled"].includes(sandbox.state?.status)) {
      await box.post(`/issues/${t.issue}/labels`, { labels: ["orch:cancel"] }).catch((e) => log(`시험장 취소 실패: ${e.message}`));
    }
    const issue = await hub.post("/issues", {
      title: `[canary] 중단: 엔진 ${short(t.sha)}`,
      body: `엔진 시험장에서 허브 엔진 ${t.sha} 이 끝까지 가지 못했습니다. \`${stableRef}\`는 그대로라 프로젝트는 지금까지 엔진을 계속 씁니다.\n\n- 이유: ${d.reason}\n- 시험장 계획: https://github.com/${canaryRepo}/issues/${t.issue}\n- 다음: 원인을 고쳐 main에 반영하면 카나리가 새 커밋으로 다시 시험합니다.`,
    });
    await save({ failed: [...st.failed, t.sha].slice(-20), passed: st.passed, passedAt: st.passedAt },
      `❌ 카나리 중단 (${d.reason}) → #${issue.number}. \`${stableRef}\`는 그대로.`);
  } else if (d.action === "kick") {
    await box.del(`/issues/${t.issue}/labels/${encodeURIComponent("orch:go")}`).catch(() => {});
    await box.post(`/issues/${t.issue}/labels`, { labels: ["orch:go"] });
    await save({ ...st, trial: { ...t, kicks: (t.kicks ?? 0) + 1 } });
  } else if (d.action === "start" || d.action === "not-ready") {
    // 2.23.2: 시작 전에 허브 토큰이 시험장에 쓸 수 있는지 먼저 본다(틀린 본문 POST → 422면 권한 있음, 아무것도 안 만들어짐).
    if (d.action === "start") {
      const { missing } = await probeWrite(box);
      if (missing.length) {
        const hint = permissionHint({ status: 403 }, canaryRepo).replace("Issue를 쓸 수 없습니다(HTTP 403)", `${missing.join("·")}를 쓸 수 없습니다`);
        log(`시작 전 권한 점검 실패: ${hint}`);
        if (st.blocked?.sha !== mainSha || st.blocked?.status !== 403) {
          await save({ ...st, blocked: { sha: mainSha, status: 403, at: new Date(nowMs).toISOString() } }, `⚠️ 카나리를 시작하지 못했습니다. ${hint}`);
        }
        return;
      }
    }
    // engine-canary는 시험장이 아직 준비 전이어도 후보 커밋에 둔다(시험장 전환 PR의 CI가 이 ref의 액션을 쓴다).
    const cur = await hub.get(`/git/ref/heads/${canaryRef}`, { allow404: true });
    if (!cur) await hub.post("/git/refs", { ref: `refs/heads/${canaryRef}`, sha: mainSha });
    else if (cur.object.sha !== mainSha) await hub.patch(`/git/refs/heads/${canaryRef}`, { sha: mainSha, force: true });
    if (d.action === "start") {
      let is;
      try {
        is = await box.post("/issues", { title: `[plan] 엔진 카나리 ${short(mainSha)}`, body: trialBody(mainSha, reg.hub), labels: ["orch:go"] });
      } catch (e) {
        const hint = permissionHint(e, canaryRepo);
        if (!hint) throw e;
        log(`시험장에 계획을 못 엶: ${hint}`);
        // 같은 커밋·같은 이유는 한 번만 알린다(20분마다 같은 댓글이 쌓이지 않게). 기록 Issue 댓글은 소유자에게 알림이 간다.
        if (st.blocked?.sha !== mainSha || st.blocked?.status !== e.status) {
          await save({ ...st, blocked: { sha: mainSha, status: e.status, at: new Date(nowMs).toISOString() } }, `⚠️ 카나리를 시작하지 못했습니다. ${hint}`);
        }
        return;
      }
      const { blocked, ...rest } = st;
      await save({ ...rest, trial: { sha: mainSha, issue: is.number, startedAt: new Date(nowMs).toISOString(), kicks: 0 } },
        `🐤 카나리 시작: 엔진 \`${short(mainSha)}\` → ${canaryRepo}#${is.number}`);
    }
  }
  return d.action;
}

async function main() {
  const until = Date.now() + Number(process.env.CANARY_FOLLOW_MIN ?? FOLLOW_MIN) * 60_000;
  for (;;) {
    const wait = followNext(await tick(), Date.now(), until);
    if (wait === null) return;
    if (wait) await new Promise((r) => setTimeout(r, wait));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().catch((e) => { console.error(e); process.exit(1); });

// 같은 이유 반복 중단 알림 (엔진 2.25.0).
// 2026-12-06~10 퀀트: 계획 10개가 하나씩 같은 이유("Claude 대체 검수가 판정을 내지 못했습니다")로 멈췄는데
// 아무도 몰랐다 — run마다 ⛔ 댓글만 남고, 자동 모드는 다음 계획을 계속 시작해 같은 곳에서 또 멈췄다.
// 그래서 run이 멈출 때마다(main.mjs block) 이 저장소에서 24시간 안에 같은 이유로 멈춘 적이 있는지 본다.
// 두 번째부터는:
//   1) orch:alert Issue 하나를 열거나 고친다(주인 @멘션 → GitHub 알림). 같은 이유는 한 줄로 모으고 run 번호를 붙인다.
//   2) 이 Issue가 열려 있는 동안 자동 모드는 새 계획을 쓰지도(plan-next gate) 기다리던 계획을 시작하지도(startWaiting) 않는다.
//      사람이 원인을 보고 Issue를 닫으면 다음 순찰이 다시 시작한다. 사람이 직접 붙이는 orch:go는 막지 않는다.
// (2.88.0) 사람이 안 닫아도: 알림에 적힌 run이 모두 끝까지 통과(orch:done)하면 원인이 고쳐진 것이라 순찰(G8)이 닫는다
//   (사용자 결정 2026-12-12 "추천대로" 1번 — ai-teaching #291은 원인 run #287이 20:43에 끝났는데 아침까지 새 계획을 막았다).
// 이유 비교는 reasonKey로: 주소·#번호·숫자·커밋 해시를 지운 문장. 창 길이는 reconcile.mjs TIMERS.repeatWindowMin.
import * as C from "./core.mjs";
import { TIMERS } from "./reconcile.mjs";
import { writeMarker, readMarker } from "./markers.mjs";   // 2.159.0 표식 한 곳(멈춘 이유에 -->가 있어도 읽힘)

export const ALERT_LABEL = "orch:alert";
export const ALERT_MARK = "<!-- orch-repeat-alert -->";
const DATA_KIND = "orch-repeat-alert-data";   // 옛 이름(:v1 없음) 그대로
const KEEP = 5;   // run마다 남기는 최근 중단 기록 수

/** 중단 이유 → 비교용 열쇠. 같은 원인이면 PR·스텝 번호나 주소가 달라도 같은 열쇠. */
export function reasonKey(reason) {
  return String(reason ?? "")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/#\d+/g, " ")
    .replace(/\b[0-9a-f]{7,40}\b/gi, " ")
    .replace(/\d+/g, "N")
    .replace(/[`*_"'()[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

/** run 상태에 남길 중단 기록(최근 KEEP개). */
export const nextBlocks = (st, key, at) => [...(Array.isArray(st?.blocks) ? st.blocks : []), { key, at }].slice(-KEEP);

/** Issue 목록에서 중단 기록 [{n, key, at}]. state.blocks가 없는 예전 run은 blockedAt·reason 하나로 본다. */
export function blockRecords(issues) {
  const out = [];
  for (const i of issues ?? []) {
    if (i.pull_request) continue;
    const st = C.readState(i.body, i.number);
    if (!st) continue;
    const list = Array.isArray(st.blocks) && st.blocks.length ? st.blocks
      : st.blockedAt && st.reason ? [{ key: reasonKey(st.reason), at: st.blockedAt }] : [];
    for (const b of list) if (b?.key && b?.at) out.push({ n: i.number, key: b.key, at: b.at });
  }
  return out;
}

/** 창 안에서 같은 열쇠로 멈춘 기록(지금 것 포함). 2개 이상이면 반복. */
export function repeatsOf(records, key, nowMs = Date.now(), windowMin = TIMERS.repeatWindowMin) {
  if (!key) return [];
  return records.filter((r) => r.key === key && nowMs - Date.parse(r.at) <= windowMin * 60000 && Date.parse(r.at) <= nowMs + 60000);
}

/** 열린 반복 알림 Issue(없으면 null). plan-next·startWaiting이 이것으로 멈춘다. */
export const openAlert = (issues) => (issues ?? []).find((i) => !i.pull_request && i.state !== "closed"
  && (i.labels ?? []).some((l) => (typeof l === "string" ? l : l.name) === ALERT_LABEL)) ?? null;

export function readAlertData(body) {
  const d = readMarker(body, DATA_KIND);
  return d && Array.isArray(d.items) ? d : { items: [] };
}

/** 알림 본문. items: [{key, reason, runs:[n], first, last}] */
export function alertBody({ owner, repo, items, windowMin = TIMERS.repeatWindowMin }) {
  const hours = Math.round(windowMin / 60);
  const lines = items.map((it) => `- **${it.reason}** — ${it.runs.map((n) => `#${n}`).join(", ")} (마지막 ${it.last.slice(0, 16).replace("T", " ")} UTC)`);
  return [
    ALERT_MARK,
    writeMarker(DATA_KIND, { items }),
    `${owner ? `@${owner} ` : ""}같은 이유로 ${hours}시간 안에 두 번 이상 멈췄습니다. 그냥 두면 다음 계획도 같은 곳에서 멈출 가능성이 큽니다.`,
    "",
    ...lines,
    "",
    "**지금 멈춘 것**: 이 Issue가 열려 있는 동안 자동 모드는 새 계획을 쓰지 않고, 자동으로 쓴 계획도 시작하지 않습니다. 사람이 쓴 계획이나 직접 `orch:go`로 재개하는 것은 막지 않습니다.",
    "",
    "**다시 움직이게 하려면**: 위 run의 ⛔ 댓글에서 원인을 확인해 고친 뒤 이 Issue를 닫으면, 다음 순찰(20분 안)이 기다리던 계획부터 다시 시작합니다.",
    "",
    `엔진 설명서: https://github.com/jonghee1998/ai-orchestrator/blob/main/docs/ORCH_MANUAL.md (${repo})`,
  ].join("\n");
}

/** 알림 목록에 이번 반복을 더한다(같은 열쇠는 run 번호만 합침). */
export function mergeItems(items, { key, reason, runs, at }) {
  const out = (items ?? []).map((x) => ({ ...x, runs: [...x.runs] }));
  const hit = out.find((x) => x.key === key);
  if (hit) { hit.runs = [...new Set([...hit.runs, ...runs])].sort((a, b) => a - b); hit.last = at; }
  else out.push({ key, reason: String(reason).slice(0, 200), runs: [...new Set(runs)].sort((a, b) => a - b), first: at, last: at });
  return out;
}

/**
 * main.mjs block()에서 부른다. 이번 중단(n, reason, blocks=이 run의 최근 기록)이 반복이면 알림 Issue를 열거나 고친다.
 * 읽기·쓰기 실패는 run을 막지 않는다(로그만).
 * @returns {Promise<{repeat:boolean, runs:number[]}>}
 */
export async function noteBlock({ gh, repo, owner, n, reason, blocks, nowMs = Date.now(), log = console.log }) {
  const key = reasonKey(reason);
  const at = new Date(nowMs).toISOString();
  let others = [];
  try {
    const since = new Date(nowMs - TIMERS.repeatWindowMin * 60000).toISOString();
    others = blockRecords(await gh.all(`/issues?state=all&since=${encodeURIComponent(since)}`)).filter((r) => r.n !== n);
  } catch (e) { log(`repeat guard: issue read failed: ${e.message}`); return { repeat: false, runs: [] }; }
  const mine = (blocks ?? []).map((b) => ({ n, ...b }));
  const hits = repeatsOf([...others, ...mine], key, nowMs);
  if (hits.length < 2) return { repeat: false, runs: [] };
  const runs = [...new Set(hits.map((h) => h.n))];
  console.log(`::error::같은 이유로 ${hits.length}번째 중단 (${runs.map((x) => `#${x}`).join(", ")}): ${reason}`);
  try {
    const open = (await gh.get(`/issues?labels=${encodeURIComponent(ALERT_LABEL)}&state=open&per_page=10`)) ?? [];
    const mineIssue = open.find((i) => !i.pull_request && String(i.body ?? "").includes(ALERT_MARK));
    const items = mergeItems(mineIssue ? readAlertData(mineIssue.body).items : [], { key, reason, runs, at });
    const body = alertBody({ owner, repo, items });
    if (mineIssue) await gh.patch(`/issues/${mineIssue.number}`, { body });
    else {
      try { await gh.post("/labels", { name: ALERT_LABEL, color: "b60205", description: "같은 이유로 반복 중단 — 닫으면 자동 모드 재개" }); } catch (e) { if (e.status !== 422) throw e; }
      await gh.post("/issues", { title: `[알림] 같은 이유로 또 멈춤: ${String(reason).slice(0, 60)}`, body, labels: [ALERT_LABEL] });
    }
  } catch (e) { log(`repeat guard: alert issue failed: ${e.message}`); }
  return { repeat: true, runs };
}

/**
 * 2.88.0 G8: 열린 알림을 닫아도 되나. 알림에 적힌 run이 하나 이상이고 모두 orch:done이면 그 run들이 다시 이어서 끝까지 통과한 것.
 * 하나라도 아직 열려 있거나(멈춤·진행 중), 끝나지 않고 닫혔거나(취소), 읽지 못했으면 닫지 않는다.
 * 2.207.0: 취소된 run은 고쳐졌다는 증거가 아니지만, 그것 때문에 알림이 영영 안 닫혀 자동 계획이 멈춰 있었다(시험장 #686, 12-18부터 5일).
 * 적힌 run이 모두 닫혔고(ended), 마지막 반복(last) 뒤에 다른 run이 PROOF개 이상 끝까지 통과했으면(proof) 같은 원인이 없어진 것으로 보고 닫는다.
 * 같은 이유로 또 멈추면 다시 센다: 24시간 안이면 noteBlock이 last를 새로 적고, 그보다 뒤에 한 번 멈춘 것은 stuck(지금 멈춰 있는 run)에서 본다.
 * @param alert   열린 알림 Issue(REST)
 * @param runsOf  run 번호 → Issue(REST) 또는 null(못 읽음)
 * @param later   last 뒤에 고쳐진 orch:done Issue 목록(REST). 안 읽었거나 못 읽었으면 null
 * @param stuck   지금 멈춰 있는 run 목록(REST, orch:blocked). 못 읽었으면 null → 닫지 않는다
 * @returns {{close: boolean, runs: number[], ended: boolean, last: string|null, proof: number[]|null}}
 */
export const PROOF = 2;
export function alertSettled(alert, runsOf, later = null, stuck = null) {
  const items = readAlertData(alert?.body).items;
  const runs = [...new Set(items.flatMap((x) => Array.isArray(x.runs) ? x.runs : []))].filter(Number.isInteger);
  const last = items.map((x) => x.last).filter((t) => Number.isFinite(Date.parse(t))).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? null;
  const isDone = (i) => i && !i.pull_request && i.state === "closed" && (i.labels ?? []).some((l) => (typeof l === "string" ? l : l.name) === C.LABELS.done);
  if (!runs.length) return { close: false, runs, ended: false, last, proof: null };
  if (runs.every((n) => isDone(runsOf[n]))) return { close: true, runs, ended: true, last, proof: null };
  const ended = !!last && runs.every((n) => runsOf[n]?.state === "closed");
  const passed = ended ? (later ?? []).filter((i) => isDone(i) && !runs.includes(i.number) && Date.parse(i.created_at) > Date.parse(last)).map((i) => i.number) : [];
  // run마다 마지막 중단만: 지금은 다른 이유로 멈춘 run의 옛 기록은 '같은 이유로 지금 멈춤'이 아니다
  const keys = new Set(items.map((x) => x.key)), now = new Map(blockRecords(stuck).map((r) => [r.n, r.key]));
  const again = !Array.isArray(stuck) || [...now.values()].some((k) => keys.has(k));
  const close = passed.length >= PROOF && !again;
  return { close, runs, ended, last, proof: close ? passed.slice(0, 5) : null };
}

export const SETTLED_NOTE = (runs, proof = null) => proof
  ? `원인이 된 run(${runs.map((n) => `#${n}`).join(", ")})은 모두 닫혔고, 그 뒤 다른 계획(${proof.map((n) => `#${n}`).join(", ")})이 끝까지 통과해 순찰이 이 알림을 닫았어요(엔진 2.207.0). 같은 이유로 다시 멈추면 알림이 다시 열려요.`
  : `원인이 된 run(${runs.map((n) => `#${n}`).join(", ")})이 모두 다시 이어서 끝까지 통과해 순찰이 이 알림을 닫았어요(엔진 2.88.0). 같은 이유로 다시 멈추면 알림이 다시 열려요.`;

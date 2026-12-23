// 2.104.6 상황판이 본 Claude 실시간 주간 사용량을 허브 메모(orch:claude-week)에 확실히 남긴다(서버 프로세스마다 따로).
//   - 쓰기가 실패하면 다음 요청이 올 때 다시 쓴다(같은 checkedAt 값은 첫 시도 포함 최대 WEEK_MEMO_MAX_ATTEMPTS번, 타이머 없음).
//   - 이 프로세스의 쓰기는 일꾼 하나가 하나씩만 한다 — 라벨 PATCH 는 취소할 수 없으니 낡은 값이 늦게 끝나 새 값을 덮지 않게(2.132.0 구조).
//   - 더 새 checkedAt 이 등록되면 낡은 값은 쓰지 않는다('stale', 실행 직전에도 다시 확인).
//   - 생략(skipped)은 성공(done)이 아니다. skip="newer"(더 새 허브 메모)는 절대 덮어쓰지 않는다.
//     skip="same" 은 이 프로세스가 쓴 적이 없거나 마지막 쓰기가 같은 값으로 성공했을 때만 생략한다.
//   - 재시도 횟수는 실시간 checkedAt(r.checkedAt) 기준이고, 저장할 메모 시각은 따로(opts.memo 로 본 같은 값의 더 새 메모 시각) —
//     허브 메모 시각이 바뀌어도 같은 실시간 값의 총 쓰기는 WEEK_MEMO_MAX_ATTEMPTS 번 이내.
//   - 본 적 있는 더 새(값이 다른) 메모는 skip 이 없거나 "same" 이어도 덮지 않고, 다음 칸에서 기다리는 동안 그런 메모를 확인하면
//     write 직전에 쓰지 않는다('skipped', 횟수는 write 를 부를 때만 세므로 되돌릴 것이 없음). 같은 값 메모의 늦은 시각은 쓸 때 지킨다(run 666 a2 검수 ①②③).
import type { WeekReading } from "./weeklyLock";

export const WEEK_MEMO_MAX_ATTEMPTS = 3;

export type WeekMemoSyncOutcome = "written" | "reused" | "failed" | "stale" | "skipped";

// 2.132.0 구조 바꿈(사람 결정 2026-12-19 "구조 바꿔"): 손으로 짠 쓰기 줄(chain)·시작한 쓰기 목록(issued)·취소 되돌리기를 없애고
// '쓰는 사람 하나 + 다음에 쓸 값 한 칸' 구조로 바꿨다. 그래서 겹치는 순서 문제가 구조상 생기지 않는다:
//   - 실제 쓰기는 일꾼(pump) 하나만 하고, 한 번에 하나만 돈다(동시 쓰기 없음).
//   - 기다리는 값은 '다음 칸(next)' 하나뿐: 더 새 값이 오면 그 칸을 바꾸고, 밀려난 값은 'stale'로 끝난다(취소 되돌리기 없음).
//   - 횟수(attempts)는 실제로 write 를 부르기 직전에만 센다 → 쓰기 전에 끝난(취소·생략) 값은 횟수·마지막 쓴 값(last)을 바꾸지 않는다.
//   - 마지막 쓴 값(last)은 write 가 끝난 뒤에만 바뀐다(진행 중이면 inFlight) → 쓰기 전 실패가 기록을 바꿀 수 없다.
//   - 생략 판단(skip)은 부른 때 상태로 한 번 하고, 일꾼은 쓰기 바로 앞에 '이 값이 아직 가장 새 값인지·더 새 다른 메모를 봤는지'만 다시 본다.
type Job = { r: WeekReading; t: number; write: (r: WeekReading) => Promise<boolean>; out: Promise<WeekMemoSyncOutcome>; resolve: (o: WeekMemoSyncOutcome) => void; epoch: number };

let cur: number | null = null; // 지금 다루는 가장 새 실시간 값의 checkedAt(ms)
let done = false; // cur 값의 실제 쓰기 성공(생략으로는 true 가 되지 않음)
let attempts = 0; // cur 값의 실제 write 호출 횟수
let next: Job | null = null; // 다음에 쓸 값(한 칸)
let inFlight: Job | null = null; // 지금 write 중인 값(하나)
let last: { r: WeekReading; ok: boolean | null } | null = null; // 이 프로세스가 부른 마지막 write(진행 중이면 ok=null)
let pumping: Promise<void> | null = null; // 일꾼(하나)
let epoch = 0; // resetWeekMemoSyncForTest 이전 쓰기가 새 상태를 건드리지 않게
// 저장할 메모 시각은 재시도 기준(cur = 실시간 checkedAt)과 따로 둔다(Codex 지적, run 666 수정 2회차):
//   sameFloor — 호출자가 본 '실시간과 같은 값·더 새 시각' 메모 중 가장 새 것. 쓸 때 같은 값이면 이 시각으로 써서 메모 시각을 되돌리지 않는다.
//   newestMemo — 호출자가 본 메모 중 가장 새 것. 이보다 이전 시각이고 값이 다른 실시간 값은 메모 정보가 없어도(조회 실패) 쓰지 않는다.
let sameFloor: WeekReading | null = null;
let newestMemo: WeekReading | null = null;

const sameValue = (a: WeekReading, b: WeekReading) => a.pct === b.pct && Date.parse(a.resetsAt) === Date.parse(b.resetsAt);

/** 호출자가 읽어 둔 메모(opts.memo)를 기억한다. 시각은 앞으로만 간다. */
function noteMemo(r: WeekReading, t: number, memo: WeekReading | undefined): void {
  const m = memo ? Date.parse(memo.checkedAt) : NaN;
  if (!memo || !Number.isFinite(m)) return;
  if (!newestMemo || m > Date.parse(newestMemo.checkedAt)) newestMemo = memo;
  if (sameValue(memo, r) && m > t && (!sameFloor || !sameValue(sameFloor, memo) || m > Date.parse(sameFloor.checkedAt))) sameFloor = memo;
}

/** 본 적 있는 더 새(같은 시각 포함) 메모가 r 과 값이 다르다 = r 로 쓰면 더 새 메모를 덮는다. */
const behindNewerMemo = (r: WeekReading, t: number) => !!newestMemo && t <= Date.parse(newestMemo.checkedAt) && !sameValue(newestMemo, r);

/**
 * 실제로 쓸 내용: 값은 r 그대로, 시각은 r·sameFloor·newestMemo 중 r 과 값이 같은 것의 가장 늦은 시각.
 * (검수 ③: 60% 때 본 더 새 80% 메모는 sameFloor 에 없으니, 이른 실시간 80% 를 쓸 때 newestMemo 시각도 본다.)
 * 재시도 기준(cur)은 원본 실시간 checkedAt 그대로다.
 */
function toWrite(r: WeekReading): WeekReading {
  let best = r;
  for (const m of [sameFloor, newestMemo]) {
    if (m && sameValue(m, r) && Date.parse(m.checkedAt) > Date.parse(best.checkedAt)) best = m;
  }
  return best === r ? r : { ...r, checkedAt: best.checkedAt };
}

/** 일꾼이 쉴 때까지(진행 중·대기 중인 모든 메모 쓰기가 끝날 때까지) 기다린다. reject 없음. */
export async function awaitWeekMemoIdle(): Promise<void> {
  while (pumping) await pumping;
}

function job(r: WeekReading, t: number, write: Job["write"]): Job {
  let resolve!: (o: WeekMemoSyncOutcome) => void;
  const out = new Promise<WeekMemoSyncOutcome>((res) => { resolve = res; });
  return { r, t, write, out, resolve, epoch };
}

/** 일꾼: next 칸이 빌 때까지 하나씩 쓴다. 한 번에 하나뿐(pumping 이 있으면 새로 띄우지 않음). */
function startPump(): void {
  if (pumping) return;
  pumping = (async () => {
    await null; // 한 박자 뒤에 시작: 같은 순간 들어온 여러 값은 가장 새 값 하나로 모인다(낡은 값을 쓰고 바로 덮는 일 없음)
    while (next) {
      const j = next;
      next = null;
      j.resolve(await runJob(j));
    }
  })().finally(() => {
    // 일꾼 고리를 빠져나온 뒤 이 줄 사이(한 박자)에 새 값이 next 에 들어왔을 수 있다 — 그때 startPump 는 pumping 이 있어 그냥 돌아갔으니
    // 여기서 다시 띄운다(무작위 순서 시험이 찾은 틈, 2.132.0).
    pumping = null;
    if (next) startPump();
  });
}

async function runJob(j: Job): Promise<WeekMemoSyncOutcome> {
  // 쓰기 바로 앞 확인: 초기화됐거나 더 새 값이 왔으면 쓰지 않는다. 더 새(값이 다른) 메모를 그새 봤으면 덮지 않는다(검수 ②).
  if (j.epoch !== epoch || cur !== j.t) return "stale";
  if (behindNewerMemo(j.r, j.t)) return "skipped";
  if (done) return "reused";
  if (attempts >= WEEK_MEMO_MAX_ATTEMPTS) return "failed";
  attempts++;
  inFlight = j;
  const mine = { r: j.r, ok: null as boolean | null };
  last = mine;
  let ok = false;
  try { ok = (await j.write(toWrite(j.r))) === true; } catch { ok = false; }
  inFlight = null;
  if (j.epoch !== epoch) return ok ? "written" : "failed";
  mine.ok = ok;
  if (ok && cur === j.t) done = true;
  return ok ? "written" : "failed";
}

export async function syncWeekMemo(
  r: WeekReading,
  write: (r: WeekReading) => Promise<boolean>,
  opts: { skip?: "same" | "newer"; memo?: WeekReading } = {},
): Promise<WeekMemoSyncOutcome> {
  const t = Date.parse(r.checkedAt);
  if (Number.isFinite(t)) noteMemo(r, t, opts.memo);
  // (가) 최신 확인 시각 등록. 낡은 값은 쓰지 않되, 진행·대기 중인 더 새 값의 쓰기가 끝날 때까지 기다린다.
  if (!Number.isFinite(t) || (cur !== null && t < cur)) {
    await awaitWeekMemoIdle();
    return "stale";
  }
  if (cur === null || t > cur) {
    cur = t;
    done = false;
    attempts = 0;
    if (next) { next.resolve("stale"); next = null; } // 밀려난 낡은 값: 쓰지 않음(횟수·last 를 건드린 적 없음)
  }
  // (나) 생략 판단 — 부른 때 상태로. 다른 값의 더 새 메모를 이미 봤으면(메모 조회 실패로 skip 이 없거나, 낡은 같은 값 메모만
  // 다시 읽혀 skip="same" 이어도 — 검수 ①) 그 이전 시각의 실시간 값은 쓰지 않는다.
  if (opts.skip === "newer" || behindNewerMemo(r, t)) {
    await awaitWeekMemoIdle();
    return "skipped";
  }
  if (opts.skip === "same" && (!last || (last.ok === true && sameValue(last.r, r)))) {
    await awaitWeekMemoIdle();
    return "skipped";
  }
  // (다) 같은 checkedAt 의 쓰기 규칙: 성공했으면 재사용, 진행·대기 중이면 합류, 상한이면 실패.
  if (done) return "reused";
  if (inFlight && inFlight.t === t) return inFlight.out;
  if (next && next.t === t) return next.out;
  if (attempts >= WEEK_MEMO_MAX_ATTEMPTS) return "failed";
  // (라) 다음 칸에 넣고 일꾼을 깨운다.
  next = job(r, t, write);
  const out = next.out;
  startPump();
  return out;
}

export function resetWeekMemoSyncForTest(): void {
  epoch++;
  if (next) next.resolve("stale");
  cur = null;
  done = false;
  attempts = 0;
  next = null;
  inFlight = null;
  last = null;
  pumping = null;
  sameFloor = null;
  newestMemo = null;
}

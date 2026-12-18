// 2.104.6 상황판이 본 Claude 실시간 주간 사용량을 허브 메모(orch:claude-week)에 확실히 남긴다(서버 프로세스마다 따로).
//   - 쓰기가 실패하면 다음 요청이 올 때 다시 쓴다(같은 checkedAt 값은 첫 시도 포함 최대 WEEK_MEMO_MAX_ATTEMPTS번, 타이머 없음).
//   - 이 프로세스의 모든 쓰기는 한 줄(chain)로 순서대로 실행한다 — 라벨 PATCH 는 취소할 수 없으니 낡은 값이 늦게 끝나 새 값을 덮지 않게.
//   - 더 새 checkedAt 이 등록되면 낡은 값은 쓰지 않는다('stale', 실행 직전에도 다시 확인).
//   - 생략(skipped)은 성공(done)이 아니다. skip="newer"(더 새 허브 메모)는 절대 덮어쓰지 않는다.
//     skip="same" 은 이 프로세스가 쓴 적이 없거나 마지막 쓰기가 같은 값으로 성공했을 때만 생략한다.
//   - 재시도 횟수는 실시간 checkedAt(r.checkedAt) 기준이고, 저장할 메모 시각은 따로(opts.memo 로 본 같은 값의 더 새 메모 시각) —
//     허브 메모 시각이 바뀌어도 같은 실시간 값의 총 쓰기는 WEEK_MEMO_MAX_ATTEMPTS 번 이내.
//   - 본 적 있는 더 새(값이 다른) 메모는 skip 이 없거나 "same" 이어도 덮지 않고, chain 에서 기다리는 동안 그런 메모를 확인하면
//     write 직전에 취소한다('skipped', 횟수·진행 중 표시를 되돌림). 같은 값 메모의 늦은 시각은 쓸 때 지킨다(run 666 a2 검수 ①②③).
import type { WeekReading } from "./weeklyLock";

export const WEEK_MEMO_MAX_ATTEMPTS = 3;

export type WeekMemoSyncOutcome = "written" | "reused" | "failed" | "stale" | "skipped";

/** 이 프로세스가 시작한 쓰기 하나: ok 는 진행 중이면 null, 끝나면 성공 여부(= lastIssued·lastOk). */
type Issued = { r: WeekReading; ok: boolean | null };

let cur: number | null = null; // 지금 다루는 가장 새 실시간 값의 checkedAt(ms)
let done = false; // cur 값의 실제 쓰기 성공(생략으로는 true 가 되지 않음)
let attempts = 0; // cur 값의 쓰기 시도 횟수
let inflight: Promise<WeekMemoSyncOutcome> | null = null; // cur 값의 진행 중 쓰기
// 시작한 쓰기들(오래된 것 → 새 것). 실행 직전 stale 로 취소된 쓰기는 빼고, 끝난 쓰기 앞의 것은 정리한다.
// 마지막 원소가 lastIssued·lastOk — 취소가 여러 개 연달아 나도 마지막 '실제' 쓰기(또는 대기 중인 쓰기)로 되돌아간다.
let issued: Issued[] = [];
const lastIssued = (): Issued | null => issued[issued.length - 1] ?? null;
let chain: Promise<unknown> = Promise.resolve(); // 모든 쓰기를 한 줄로(실패해도 끊기지 않음)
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

/** 지금 chain(이미 시작·대기 중인 모든 메모 쓰기)이 성공이든 실패든 끝날 때까지 기다린다. reject 없음. */
export async function awaitWeekMemoIdle(): Promise<void> {
  // 기다리는 동안 더 새 쓰기가 줄에 들어오면(chain 이 바뀜) 그것도 끝날 때까지 되풀이한다.
  for (let c = chain; ; c = chain) {
    await c.then(() => undefined, () => undefined);
    if (c === chain) return;
  }
}

export async function syncWeekMemo(
  r: WeekReading,
  write: (r: WeekReading) => Promise<boolean>,
  opts: { skip?: "same" | "newer"; memo?: WeekReading } = {},
): Promise<WeekMemoSyncOutcome> {
  const t = Date.parse(r.checkedAt);
  if (Number.isFinite(t)) noteMemo(r, t, opts.memo);
  // (가) 최신 확인 시각 등록. 낡은 값은 쓰지 않되, 이미 시작·대기 중인 더 새 값의 쓰기가 끝날 때까지 기다린다.
  if (!Number.isFinite(t) || (cur !== null && t < cur)) {
    await awaitWeekMemoIdle();
    return "stale";
  }
  if (cur === null || t > cur) {
    cur = t;
    done = false;
    attempts = 0;
    inflight = null; // 이전 값의 쓰기는 chain 에 남아 순서대로 끝난다
  }
  // (나) 쓸 필요 판단
  // 다른 값의 더 새 메모를 이미 봤으면(메모 조회 실패로 skip 이 없거나, 낡은 같은 값 메모만 다시 읽혀 skip="same" 이어도 — 검수 ①)
  // 그 이전 시각의 실시간 값은 쓰지 않는다.
  if (opts.skip === "newer" || behindNewerMemo(r, t)) {
    await awaitWeekMemoIdle();
    return "skipped";
  }
  const last = lastIssued();
  if (opts.skip === "same" && (!last || (last.ok === true && sameValue(last.r, r)))) {
    await awaitWeekMemoIdle();
    return "skipped";
  }
  // (다) 같은 checkedAt 에서의 쓰기 규칙
  if (done) return "reused";
  if (inflight) return inflight;
  if (attempts >= WEEK_MEMO_MAX_ATTEMPTS) return "failed";
  // (라) 쓰기 실행(한 줄로)
  attempts++;
  const myEpoch = epoch;
  const mine: Issued = { r, ok: null };
  issued.push(mine);
  const run = chain.then(async (): Promise<WeekMemoSyncOutcome> => {
    if (myEpoch !== epoch) return "stale";
    if (cur !== t) {
      // 그새 더 새 값이 등록됨: 쓰지 않는다. cur 가 바뀌며 attempts 는 이미 새 값 기준으로 초기화됐다(이 값의 횟수는 남지 않음).
      // 실제로 쓰지 않았으니 lastIssued 기록에서 뺀다(뒤에 시작한 쓰기가 있으면 그것이 그대로 마지막).
      const i = issued.indexOf(mine);
      if (i >= 0) issued.splice(i, 1);
      return "stale";
    }
    if (behindNewerMemo(r, t)) {
      // 검수 ②: 대기하는 동안 같은 실시간 값보다 더 새(값이 다른) 메모를 확인했다 → 쓰지 않고 취소.
      // 실제로 쓰지 않았으니 lastIssued 기록에서 빼고, 이 값의 횟수를 되돌리고, 진행 중 표시를 비운다.
      const i = issued.indexOf(mine);
      if (i >= 0) issued.splice(i, 1);
      if (myEpoch === epoch && cur === t) {
        if (attempts > 0) attempts--;
        if (inflight === run) inflight = null;
      }
      return "skipped";
    }
    let ok = false;
    try { ok = (await write(toWrite(r))) === true; } catch { ok = false; }
    mine.ok = ok;
    // 쓰기는 한 줄이라 이 앞의 쓰기는 모두 끝났거나 취소됐다: 기록을 이 쓰기부터로 줄인다.
    const i = issued.indexOf(mine);
    if (i > 0) issued = issued.slice(i);
    if (myEpoch === epoch && cur === t) {
      if (ok) done = true;
      inflight = null;
    }
    return ok ? "written" : "failed";
  });
  inflight = run;
  chain = run.catch(() => undefined);
  return run;
}

export function resetWeekMemoSyncForTest(): void {
  epoch++;
  cur = null;
  done = false;
  attempts = 0;
  inflight = null;
  issued = [];
  chain = Promise.resolve();
  sameFloor = null;
  newestMemo = null;
}

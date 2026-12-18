// 2.104.6 상황판이 본 Claude 실시간 주간 사용량을 허브 메모(orch:claude-week)에 확실히 남긴다(서버 프로세스마다 따로).
//   - 쓰기가 실패하면 다음 요청이 올 때 다시 쓴다(같은 checkedAt 값은 첫 시도 포함 최대 WEEK_MEMO_MAX_ATTEMPTS번, 타이머 없음).
//   - 이 프로세스의 모든 쓰기는 한 줄(chain)로 순서대로 실행한다 — 라벨 PATCH 는 취소할 수 없으니 낡은 값이 늦게 끝나 새 값을 덮지 않게.
//   - 더 새 checkedAt 이 등록되면 낡은 값은 쓰지 않는다('stale', 실행 직전에도 다시 확인).
//   - 생략(skipped)은 성공(done)이 아니다. skip="newer"(더 새 허브 메모)는 절대 덮어쓰지 않는다.
//     skip="same" 은 이 프로세스가 쓴 적이 없거나 마지막 쓰기가 같은 값으로 성공했을 때만 생략한다.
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

const sameValue = (a: WeekReading, b: WeekReading) => a.pct === b.pct && Date.parse(a.resetsAt) === Date.parse(b.resetsAt);

/** 지금 chain(이미 시작·대기 중인 모든 메모 쓰기)이 성공이든 실패든 끝날 때까지 기다린다. reject 없음. */
export function awaitWeekMemoIdle(): Promise<void> {
  return chain.then(() => undefined, () => undefined);
}

export async function syncWeekMemo(
  r: WeekReading,
  write: (r: WeekReading) => Promise<boolean>,
  opts: { skip?: "same" | "newer" } = {},
): Promise<WeekMemoSyncOutcome> {
  const t = Date.parse(r.checkedAt);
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
  if (opts.skip === "newer") {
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
    let ok = false;
    try { ok = (await write(r)) === true; } catch { ok = false; }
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
}

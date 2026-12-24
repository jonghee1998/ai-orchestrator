// 2.104.6 재발 방지: 상황판이 본 실시간 주간 사용량을 허브 메모에 확실히 남긴다.
// 실패하면 다음 요청에서 다시(같은 값은 첫 시도 포함 최대 3번), 쓰기는 한 줄로 순서대로, 낡은 값은 새 값을 덮지 않고,
// 생략(skip)은 성공(done)이 아니며, 더 새 허브 메모(skip=newer)는 절대 덮어쓰지 않는다.
import assert from "node:assert/strict";
import test from "node:test";
import { WEEK_MEMO_MAX_ATTEMPTS, awaitWeekMemoIdle, resetWeekMemoSyncForTest, syncWeekMemo, type WeekMemoSyncOutcome } from "./weekMemoSync";
import type { WeekReading } from "./weeklyLock";

const RESET = "2026-12-24T15:00:00.000Z";
const at = (min: number) => new Date(Date.parse("2026-12-18T06:00:00Z") + min * 60_000).toISOString();
const R = (pct: number, min: number): WeekReading => ({ pct, resetsAt: RESET, checkedAt: at(min) });

type Deferred = { promise: Promise<boolean>; resolve: (v: boolean) => void };
function deferred(): Deferred {
  let resolve!: (v: boolean) => void;
  const promise = new Promise<boolean>((r) => { resolve = r; });
  return { promise, resolve };
}

/** 가짜 허브 저장소 + 쓰기 기록. plan 에 값을 넣으면 그 순서대로 결과(boolean | Deferred | "throw")를 쓴다(없으면 true). */
function fakeWriter(initial: WeekReading | null = null) {
  const store = { memo: initial };
  const calls: WeekReading[] = [];
  const plan: (boolean | Deferred | "throw")[] = [];
  let running = 0;
  let maxRunning = 0;
  const write = async (r: WeekReading): Promise<boolean> => {
    calls.push(r);
    running++;
    maxRunning = Math.max(maxRunning, running);
    try {
      const p = plan.length ? plan.shift()! : true;
      if (p === "throw") throw new Error("boom");
      const ok = typeof p === "boolean" ? p : await p.promise;
      if (ok) store.memo = r;
      return ok;
    } finally {
      running--;
    }
  };
  return { write, store, calls, plan, maxRunning: () => maxRunning };
}

const tick = () => new Promise((r) => setImmediate(r));
function track<T>(p: Promise<T>) {
  const s = { settled: false, value: undefined as T | undefined };
  p.then((v) => { s.settled = true; s.value = v; });
  return s;
}

test.beforeEach(() => resetWeekMemoSyncForTest());

test("2.104.6 실패 뒤 같은 값을 다시 부르면 다시 쓰고, 성공 뒤에는 쓰기 0회 'reused'", async () => {
  const w = fakeWriter();
  const b = R(63, 0);
  w.plan.push(false);
  assert.equal(await syncWeekMemo(b, w.write), "failed");
  assert.equal(await syncWeekMemo(b, w.write), "written");
  assert.equal(w.calls.length, 2);
  assert.equal(await syncWeekMemo(b, w.write), "reused");
  assert.equal(w.calls.length, 2, "성공 뒤 추가 쓰기 없음");
  assert.deepEqual(w.store.memo, b);
});

test("2.104.6 같은 값은 첫 시도 포함 최대 3번: 3번 실패 뒤 4번째는 쓰기 0회 'failed', 새 checkedAt 은 다시 3번", async () => {
  assert.equal(WEEK_MEMO_MAX_ATTEMPTS, 3);
  const w = fakeWriter();
  const b = R(63, 0);
  w.plan.push(false, false, false);
  for (let i = 0; i < 3; i++) assert.equal(await syncWeekMemo(b, w.write), "failed");
  assert.equal(w.calls.length, 3);
  assert.equal(await syncWeekMemo(b, w.write), "failed");
  assert.equal(w.calls.length, 3, "4번째는 쓰기 0회");
  const c = R(63, 1);
  assert.equal(await syncWeekMemo(c, w.write), "written", "더 새 checkedAt 은 횟수 새로 시작");
  assert.equal(w.calls.length, 4);
});

test("2.104.6 write 가 throw 해도 'failed' 이고 다음 호출에서 다시 쓴다", async () => {
  const w = fakeWriter();
  const b = R(63, 0);
  w.plan.push("throw");
  assert.equal(await syncWeekMemo(b, w.write), "failed");
  assert.equal(await syncWeekMemo(b, w.write), "written");
  assert.equal(w.calls.length, 2);
});

test("2.104.6 같은 값 동시 호출 두 번 → 쓰기 1회, 둘 다 'written'", async () => {
  const w = fakeWriter();
  const b = R(63, 0);
  const out = await Promise.all([syncWeekMemo(b, w.write), syncWeekMemo({ ...b }, w.write)]);
  assert.deepEqual(out, ["written", "written"]);
  assert.equal(w.calls.length, 1);
});

test("2.104.6 순서 보장: 낡은 A 쓰기가 지연된 동안 새 B 가 오면 A→B 순서, 최종 B, 동시 실행 없음", async () => {
  const w = fakeWriter();
  const a = R(61, 0), b = R(60, 1);
  const dA = deferred();
  w.plan.push(dA);
  const pA = syncWeekMemo(a, w.write);
  await tick();
  assert.equal(w.calls.length, 1, "A 쓰기 시작");
  const pB = syncWeekMemo(b, w.write);
  await tick();
  assert.equal(w.calls.length, 1, "B 는 A 가 끝나기 전에는 쓰지 않음");
  dA.resolve(true);
  assert.equal(await pA, "written");
  assert.equal(await pB, "written");
  assert.deepEqual(w.calls, [a, b]);
  assert.deepEqual(w.store.memo, b);
  assert.equal(w.maxRunning(), 1);
});

test("2.104.6 낡은 값 배제: B 뒤의 A 는 쓰기 0회 'stale', 대기 중인 A 도 새 B 가 오면 쓰지 않음", async () => {
  const w = fakeWriter();
  const a = R(61, 0), b = R(60, 1);
  assert.equal(await syncWeekMemo(b, w.write), "written");
  assert.equal(await syncWeekMemo(a, w.write), "stale");
  assert.equal(w.calls.length, 1);
  assert.deepEqual(w.store.memo, b);

  resetWeekMemoSyncForTest();
  const w2 = fakeWriter();
  const z = R(50, -5);
  const dZ = deferred();
  w2.plan.push(dZ);
  const pZ = syncWeekMemo(z, w2.write); // 앞선 쓰기(지연)
  await tick();
  const pA = syncWeekMemo(a, w2.write); // chain 대기
  const pB = syncWeekMemo(b, w2.write); // 더 새 값 등록 → A 는 실행 직전 stale
  dZ.resolve(true);
  assert.deepEqual(await Promise.all([pZ, pA, pB]), ["written", "stale", "written"]);
  assert.deepEqual(w2.calls, [z, b], "A 는 write 호출 없음");
  assert.deepEqual(w2.store.memo, b);
});

test("2.104.6 상한: B 가 3번 실패한 뒤 낡은 A 가 와도 B 의 횟수·상태는 그대로, A 는 'stale'", async () => {
  const w = fakeWriter();
  const a = R(61, 0), b = R(60, 1);
  w.plan.push(false, false, false);
  for (let i = 0; i < 3; i++) assert.equal(await syncWeekMemo(b, w.write), "failed");
  assert.equal(await syncWeekMemo(a, w.write), "stale");
  assert.equal(await syncWeekMemo(b, w.write), "failed", "B 는 여전히 상한");
  assert.equal(w.calls.length, 3);
});

for (const ok of [true, false]) {
  test(`2.104.6 stale 도 최신 쓰기를 기다림: B 쓰기(${ok ? "성공" : "실패"})가 풀리기 전엔 A·awaitWeekMemoIdle 이 끝나지 않음`, async () => {
    const w = fakeWriter();
    const a = R(61, 0), b = R(60, 1);
    const dB = deferred();
    w.plan.push(dB);
    const pB = syncWeekMemo(b, w.write);
    await tick();
    const sA = track(syncWeekMemo(a, w.write));
    const sIdle = track(awaitWeekMemoIdle());
    await tick();
    await tick();
    assert.equal(sA.settled, false, "B 가 끝나기 전 A 는 settle 하지 않음");
    assert.equal(sIdle.settled, false, "B 가 끝나기 전 idle 은 settle 하지 않음");
    dB.resolve(ok);
    assert.equal(await pB, ok ? "written" : "failed");
    await tick();
    assert.equal(sA.settled, true);
    assert.equal(sA.value as WeekMemoSyncOutcome, "stale");
    assert.equal(sIdle.settled, true);
    assert.equal(w.calls.length, 1, "A 는 write 호출 없음");
  });
}

test("2.104.6 awaitWeekMemoIdle: 쓰기가 없으면 바로 끝남", async () => {
  const s = track(awaitWeekMemoIdle());
  await tick();
  assert.equal(s.settled, true);
});

test("2.104.6 skip=same (i): 처음 본 같은 값은 생략, 뒤의 낡은 A 는 'stale', 생략은 done 을 만들지 않음", async () => {
  const w = fakeWriter(R(60, -10)); // 허브 메모 60%
  const a = R(61, 0), b = R(60, 1);
  assert.equal(await syncWeekMemo(b, w.write, { skip: "same" }), "skipped");
  assert.equal(w.calls.length, 0);
  assert.equal(await syncWeekMemo(a, w.write), "stale");
  assert.equal(w.calls.length, 0);
  assert.equal(await syncWeekMemo(b, w.write), "written", "생략 뒤 skip 없이 오면 'reused' 가 아니라 쓴다");
  assert.equal(w.calls.length, 1);
});

test("2.104.6 skip=same (ii): A(61%) 쓰기가 지연된 중에 B(60%, same)가 오면 B 도 써서 최종 B", async () => {
  const w = fakeWriter(R(60, -10));
  const a = R(61, 0), b = R(60, 1);
  const dA = deferred();
  w.plan.push(dA);
  const pA = syncWeekMemo(a, w.write);
  await tick();
  const pB = syncWeekMemo(b, w.write, { skip: "same" });
  dA.resolve(true);
  assert.equal(await pA, "written");
  assert.equal(await pB, "written");
  assert.deepEqual(w.calls, [a, b]);
  assert.deepEqual(w.store.memo, b);
});

test("2.104.6 skip=same (iii): A(61%) 쓰기 성공 뒤 B(60%, same)는 마지막 쓴 값과 달라 쓴다", async () => {
  const w = fakeWriter(R(60, -10));
  const a = R(61, 0), b = R(60, 1);
  assert.equal(await syncWeekMemo(a, w.write), "written");
  assert.equal(await syncWeekMemo(b, w.write, { skip: "same" }), "written");
  assert.deepEqual(w.calls, [a, b]);
  assert.deepEqual(w.store.memo, b);
});

test("2.104.6 skip=same (iv): 복구 쓰기 실패 뒤 같은 B(same)를 다시 넣으면 다시 쓴다, 진행 중이면 합류", async () => {
  const w = fakeWriter(R(60, -10));
  const a = R(61, 0), b = R(60, 1);
  assert.equal(await syncWeekMemo(a, w.write), "written");
  w.plan.push(false);
  assert.equal(await syncWeekMemo(b, w.write, { skip: "same" }), "failed");
  assert.deepEqual(w.store.memo, a);
  assert.equal(await syncWeekMemo(b, w.write, { skip: "same" }), "written", "실패한 복구는 성공으로 치지 않음");
  assert.equal(w.calls.length, 3);
  assert.deepEqual(w.store.memo, b);

  resetWeekMemoSyncForTest();
  const w2 = fakeWriter(R(60, -10));
  const dB = deferred();
  w2.plan.push(dB);
  const p1 = syncWeekMemo(b, w2.write);
  await tick();
  const s2 = track(syncWeekMemo(b, w2.write, { skip: "same" }));
  await tick();
  assert.equal(s2.settled, false, "진행 중(lastOk=null)이면 생략으로 끝나지 않고 합류");
  dB.resolve(true);
  assert.equal(await p1, "written");
  await tick();
  assert.equal(s2.value as WeekMemoSyncOutcome, "written");
  assert.equal(w2.calls.length, 1, "합류라 쓰기 1회");
});

// Codex 지적 #2(run 666): 대기 중 쓰기가 연달아 취소되면 lastIssued 는 마지막 '실제' 쓰기로 돌아가야 한다.
// 앞선 실제 쓰기 없음 / 60% 성공 / 60% 실패 × 취소된 대기 쓰기 2개·3개.
for (const prior of ["none", "ok", "fail"] as const) {
  for (const pending of [2, 3]) {
    test(`2.104.6 연속 취소(${pending}개, 앞선 실제 쓰기 ${prior}) 뒤 lastIssued 는 마지막 실제 쓰기`, async () => {
      const w = fakeWriter(R(60, -20));
      const p0 = R(60, -10);
      if (prior !== "none") {
        w.plan.push(prior === "ok");
        assert.equal(await syncWeekMemo(p0, w.write), prior === "ok" ? "written" : "failed");
      }
      const before = w.calls.length;
      const ps = Array.from({ length: pending }, (_, i) => syncWeekMemo(R(61 + i, i), w.write)); // 모두 chain 대기
      const pc = syncWeekMemo(R(80, 10), w.write, { skip: "newer" }); // 더 새 값 등록 → 대기 쓰기 전부 취소
      assert.deepEqual(await Promise.all(ps), Array(pending).fill("stale"));
      assert.equal(await pc, "skipped");
      assert.equal(w.calls.length, before, "취소된 쓰기는 write 호출 없음");
      const d = R(60, 11);
      const out = await syncWeekMemo(d, w.write, { skip: "same" });
      if (prior === "fail") {
        assert.equal(out, "written", "마지막 실제 쓰기가 실패면 생략하지 않고 쓴다");
        assert.equal(w.calls.length, before + 1);
      } else {
        assert.equal(out, "skipped", "실제로 쓴 적 없음·같은 값 성공이면 쓰기 0회");
        assert.equal(w.calls.length, before);
      }
    });
  }
}

test("2.104.6 대기 쓰기 일부만 취소: 뒤의 실제 쓰기가 lastIssued 로 남음", async () => {
  const w = fakeWriter();
  const z = R(50, -5), a = R(61, 0), b = R(62, 1);
  const dZ = deferred();
  w.plan.push(dZ);
  const pZ = syncWeekMemo(z, w.write);
  await tick();
  const pA = syncWeekMemo(a, w.write); // B 가 오면 취소
  const pB = syncWeekMemo(b, w.write); // 실제로 씀
  dZ.resolve(true);
  assert.deepEqual(await Promise.all([pZ, pA, pB]), ["written", "stale", "written"]);
  assert.equal(await syncWeekMemo(R(62, 2), w.write, { skip: "same" }), "skipped", "마지막 실제 쓰기 B(62%) 성공 = 같은 값");
  assert.equal(await syncWeekMemo(R(61, 3), w.write, { skip: "same" }), "written", "취소된 A(61%)는 마지막 쓰기로 치지 않음 → 마지막 실제 쓰기 B(62%)와 값이 달라 쓴다");
  assert.deepEqual(w.calls, [z, b, R(61, 3)]);
});

// Codex 지적(run 666 수정 2회차): 재시도 횟수는 실시간 checkedAt 기준, 저장할 메모 시각은 따로(opts.memo).
// 같은 실시간 값이면 메모 시각이 어떻게 바뀌어도 총 쓰기 3회 이내, 쓸 때는 본 적 있는 같은 값의 더 새 메모 시각을 지킨다.
for (const k of [1, 2, 3]) {
  test(`2.104.6 같은 실시간 값 ${k}번 실패 뒤 같은 값·더 새 메모 시각이 계속 바뀌어도 총 쓰기 3회(추가 ${3 - k}회)`, async () => {
    const w = fakeWriter();
    const b = R(63, 0);
    w.plan.push(...Array(10).fill(false));
    for (let i = 0; i < k; i++) assert.equal(await syncWeekMemo(b, w.write), "failed");
    for (let i = 1; i <= 5; i++) assert.equal(await syncWeekMemo(b, w.write, { skip: "same", memo: R(63, i) }), "failed");
    assert.equal(w.calls.length, 3, "메모 시각이 바뀌어도 횟수는 실시간 checkedAt 기준");
    for (const c of w.calls.slice(k)) assert.ok(Date.parse(c.checkedAt) > Date.parse(b.checkedAt), "복구 쓰기는 더 새 메모 시각으로");
  });
}

test("2.104.6 남은 횟수 안의 복구 쓰기는 본 적 있는 같은 값의 가장 새 메모 시각으로 쓰고, 그 뒤 생략", async () => {
  const w = fakeWriter();
  const b = R(63, 0);
  w.plan.push(false);
  assert.equal(await syncWeekMemo(b, w.write), "failed");
  w.plan.push(false);
  assert.equal(await syncWeekMemo(b, w.write, { skip: "same", memo: R(63, 3) }), "failed");
  // 메모 조회 실패(메모 정보 없음)·더 낡은 메모 시각이 와도 시각을 되돌리지 않는다
  assert.equal(await syncWeekMemo(b, w.write, { skip: "same", memo: R(63, 2) }), "written");
  assert.equal(w.calls.length, 3);
  assert.equal(w.calls[2].checkedAt, at(3), "본 적 있는 가장 새 메모 시각(+3분)");
  assert.equal(await syncWeekMemo(b, w.write, { skip: "same", memo: R(63, 3) }), "skipped");
  assert.equal(w.calls.length, 3);
});

test("2.104.6 메모 조회 실패로 메모 정보가 없어도 앞서 본 같은 값의 더 새 메모 시각을 지킨다", async () => {
  const w = fakeWriter();
  const b = R(63, 0);
  w.plan.push(false, false);
  assert.equal(await syncWeekMemo(b, w.write), "failed");
  assert.equal(await syncWeekMemo(b, w.write, { skip: "same", memo: R(63, 4) }), "failed");
  assert.equal(await syncWeekMemo(b, w.write), "written");
  assert.equal(w.calls[2].checkedAt, at(4));
  assert.deepEqual(w.store.memo, R(63, 4));
});

test("2.104.6 실제 실시간 checkedAt 이 새로 오면 다시 3회, 메모가 더 새로우면 메모 시각을 지킴", async () => {
  const w = fakeWriter();
  w.plan.push(false, false, false);
  for (let i = 0; i < 3; i++) await syncWeekMemo(R(63, 0), w.write);
  assert.equal(await syncWeekMemo(R(63, 0), w.write, { skip: "same", memo: R(63, 5) }), "failed");
  assert.equal(w.calls.length, 3);
  assert.equal(await syncWeekMemo(R(63, 1), w.write, { skip: "same", memo: R(63, 5) }), "written", "새 실시간 값은 다시 시작");
  assert.equal(w.calls.length, 4);
  assert.equal(w.calls[3].checkedAt, at(5));
  // 실시간이 메모보다 새로우면 실시간 시각 그대로
  assert.equal(await syncWeekMemo(R(64, 6), w.write, { memo: R(63, 5) }), "written");
  assert.deepEqual(w.calls[4], R(64, 6));
});

test("2.104.6 다른 값의 더 새 메모(skip=newer)를 본 뒤 메모 정보 없이 같은 실시간 값이 와도 덮지 않음", async () => {
  const w = fakeWriter();
  const b = R(60, 0), c = R(80, 2);
  w.plan.push(false);
  assert.equal(await syncWeekMemo(b, w.write), "failed");
  w.store.memo = c;
  assert.equal(await syncWeekMemo(b, w.write, { skip: "newer", memo: c }), "skipped");
  assert.equal(await syncWeekMemo(b, w.write), "skipped", "메모 조회 실패로 skip 이 없어도 C 를 덮지 않음");
  assert.equal(await syncWeekMemo(R(60, 1), w.write), "skipped", "C 보다 이전 시각의 실시간 값도 덮지 않음");
  assert.equal(w.calls.length, 1);
  assert.deepEqual(w.store.memo, c);
  assert.equal(await syncWeekMemo(R(61, 3), w.write), "written", "C 보다 새 실시간 값은 쓴다");
  assert.deepEqual(w.store.memo, R(61, 3));
});

// PM 지시(run 666 a2, PR #668 9476689 검수 세 경우)
test("2.104.6 검수 ①: 60% 쓰기 실패 뒤 더 새 80% 메모를 봤으면, 낡은 60% 메모만 다시 읽혀(skip=same) 와도 복구 쓰기로 80%를 덮지 않음", async () => {
  const w = fakeWriter(R(60, -10));
  const b = R(60, 0), c = R(80, 2);
  w.plan.push(false);
  assert.equal(await syncWeekMemo(b, w.write), "failed");
  w.store.memo = c; // 엔진이 더 새 80% 기록
  assert.equal(await syncWeekMemo(b, w.write, { skip: "newer", memo: c }), "skipped");
  assert.equal(await syncWeekMemo(b, w.write, { skip: "same", memo: R(60, -10) }), "skipped", "낡은 60% 메모만 읽혀도 덮지 않음");
  assert.equal(w.calls.length, 1);
  assert.deepEqual(w.store.memo, c);

  // 쓸 필요 판단 단계에서 막는다(쓰기 규칙으로 넘어가지 않음): 3번 실패해 상한에 닿은 뒤에도 'failed' 가 아니라 'skipped'
  resetWeekMemoSyncForTest();
  const w2 = fakeWriter(R(60, -10));
  w2.plan.push(false, false, false);
  for (let i = 0; i < 3; i++) assert.equal(await syncWeekMemo(b, w2.write), "failed");
  w2.store.memo = c;
  assert.equal(await syncWeekMemo(b, w2.write, { skip: "newer", memo: c }), "skipped");
  assert.equal(await syncWeekMemo(b, w2.write, { skip: "same", memo: R(60, -10) }), "skipped", "복구 대상이 아님(덮지 않음)");
  assert.equal(w2.calls.length, 3);
  assert.deepEqual(w2.store.memo, c);
});

test("2.104.6 검수 ②: 같은 실시간 60% 쓰기가 대기 중에 더 새 80% 메모를 확인하면 write 직전에 취소(횟수·진행 중 정리)", async () => {
  const w = fakeWriter();
  const z = R(50, -5), b = R(60, 0), c = R(80, 2);
  const dZ = deferred();
  w.plan.push(dZ);
  const pZ = syncWeekMemo(z, w.write); // 앞선 쓰기(지연)
  await tick();
  const pB = syncWeekMemo(b, w.write); // chain 대기
  const pB2 = syncWeekMemo(b, w.write, { skip: "newer", memo: c }); // 같은 실시간 값, 더 새 80% 메모 확인
  dZ.resolve(true);
  assert.equal(await pZ, "written");
  assert.equal(await pB, "skipped", "대기 중이던 60% 쓰기는 write 직전에 취소");
  assert.equal(await pB2, "skipped");
  assert.deepEqual(w.calls, [z], "60% 는 write 호출 없음");
  w.store.memo = c;
  assert.equal(await syncWeekMemo(b, w.write), "skipped", "취소 뒤에도 같은 값은 80% 를 덮지 않음");
  assert.deepEqual(w.store.memo, c);
  // 취소된 60% 는 lastIssued 로 치지 않음: 마지막 실제 쓰기 z(50%, 성공)와 같은 값이면 생략
  assert.equal(await syncWeekMemo(R(50, 3), w.write, { skip: "same" }), "skipped");
  assert.deepEqual(w.calls, [z]);
});

test("2.104.6 검수 ③: 60% 때 본 더 새 80% 메모보다 이른 실시간 80% 가 메모 조회 실패로 와도 80% 메모의 늦은 시각으로 씀", async () => {
  const w = fakeWriter();
  const b = R(60, 0), c = R(80, 5), live80 = R(80, 3);
  assert.equal(await syncWeekMemo(b, w.write, { skip: "newer", memo: c }), "skipped");
  assert.equal(await syncWeekMemo(live80, w.write), "written");
  assert.equal(w.calls.length, 1);
  assert.equal(w.calls[0].checkedAt, c.checkedAt, "메모 시각을 되돌리지 않음(+5분)");
  assert.equal(w.calls[0].pct, 80);
  // 재시도 기준은 원본 실시간 checkedAt: 같은 live80 은 'reused'
  assert.equal(await syncWeekMemo(live80, w.write), "reused");
  assert.equal(w.calls.length, 1);
});

test("2.104.6 skip=newer (v): 엔진이 쓴 더 새 값 C(80%)는 lastIssued 가 있어도 덮어쓰지 않음", async () => {
  const w = fakeWriter();
  const a = R(60, 0), b = R(61, 1), c = R(80, 2);
  assert.equal(await syncWeekMemo(a, w.write), "written");
  w.store.memo = c; // 엔진이 기록
  assert.equal(await syncWeekMemo(b, w.write, { skip: "newer" }), "skipped");
  assert.equal(w.calls.length, 1);
  assert.deepEqual(w.store.memo, c);
  // 실패 뒤(lastOk=false)와 처음(lastIssued 없음)에도 항상 쓰기 0회
  w.plan.push(false);
  assert.equal(await syncWeekMemo(R(62, 3), w.write), "failed");
  w.store.memo = c;
  assert.equal(await syncWeekMemo(R(63, 4), w.write, { skip: "newer" }), "skipped");
  resetWeekMemoSyncForTest();
  assert.equal(await syncWeekMemo(R(64, 5), w.write, { skip: "newer" }), "skipped");
  assert.equal(w.calls.length, 2);
  assert.deepEqual(w.store.memo, c);
});

// 2.132.0 구조 바꿈(사람 결정 "구조 바꿔") 재발 방지: 시험장 재현 1~7차에서 검수가 순서를 바꿔 가며 구멍을 찾았다(A→B→A, 쓰기 전 실패,
// 늦은 생략 판단, 기다림 뒤 틈). 구조상 생길 수 없는지 무작위 순서 수백 가지로 돌린다(같은 씨앗이면 같은 순서 — 실패하면 그대로 재현).
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}
test("2.132.0 모든 순서(무작위 400가지): 동시 쓰기 없음, 쓴 시각은 뒤로 가지 않음, 더 새 다른 메모를 덮지 않음, 같은 값 3번 상한, 모든 호출이 끝남", async () => {
  for (let seed = 1; seed <= 400; seed++) {
    resetWeekMemoSyncForTest();
    const rand = rng(seed);
    const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
    const w = fakeWriter();
    const pend: Deferred[] = [];
    const violations: string[] = [];
    const write = async (r: WeekReading) => {
      // 쓰기를 시작하는 순간까지 본 메모 중 가장 새 것이 이 값과 다르고 시각이 같거나 더 새면 '더 새 메모를 덮음'.
      const newest = seen.reduce<WeekReading | null>((a, m) => (!a || Date.parse(m.checkedAt) > Date.parse(a.checkedAt) ? m : a), null);
      if (newest && Date.parse(newest.checkedAt) >= Date.parse(r.checkedAt) && newest.pct !== r.pct) violations.push(`${r.pct}@${r.checkedAt} < ${newest.pct}@${newest.checkedAt}`);
      const k = rand();
      w.plan.push(k < 0.15 ? false : k < 0.22 ? "throw" : k < 0.45 ? (() => { const d = deferred(); pend.push(d); return d; })() : true);
      return w.write(r);
    };
    const seen: WeekReading[] = [];
    const outs: Promise<WeekMemoSyncOutcome>[] = [];
    const submitted = new Set<number>();
    for (let i = 0; i < 9; i++) {
      const r = R(pick([60, 61, 80]), pick([0, 1, 2, 3, 4]));
      const memo = rand() < 0.4 ? R(pick([60, 80]), pick([1, 3, 5])) : undefined;
      if (memo) seen.push(memo);
      submitted.add(Date.parse(r.checkedAt));
      outs.push(syncWeekMemo(r, write, { skip: pick([undefined, undefined, "same", "newer"] as const), memo }));
      for (let k = Math.floor(rand() * 3); k > 0; k--) await Promise.resolve();
      if (rand() < 0.3) await tick();
      if (pend.length && rand() < 0.5) pend.shift()!.resolve(rand() < 0.7);
    }
    while (pend.length || !(await Promise.race([awaitWeekMemoIdle().then(() => true), tick().then(() => false)]))) {
      pend.shift()?.resolve(true);
      await tick();
    }
    const results = await Promise.all(outs);
    assert.ok(results.every((x) => ["written", "reused", "failed", "stale", "skipped"].includes(x)), `씨앗 ${seed}: 끝나지 않은 호출`);
    assert.ok(w.maxRunning() <= 1, `씨앗 ${seed}: 동시 쓰기 ${w.maxRunning()}개`);
    const times = w.calls.map((c) => Date.parse(c.checkedAt));
    assert.ok(times.every((t, i) => i === 0 || t >= times[i - 1]), `씨앗 ${seed}: 쓴 시각이 뒤로 감 ${w.calls.map((c) => c.checkedAt).join(",")}`);
    assert.deepEqual(violations, [], `씨앗 ${seed}: 본 적 있는 더 새 다른 메모를 덮음`);
    assert.ok(w.calls.length <= WEEK_MEMO_MAX_ATTEMPTS * submitted.size, `씨앗 ${seed}: 쓰기 ${w.calls.length}번이 상한을 넘음`);
  }
});

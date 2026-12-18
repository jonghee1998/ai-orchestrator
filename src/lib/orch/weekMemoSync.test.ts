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

// Per-repo 60-second cache for the dashboard's GitHub reads (GET /api/orch). Server-only, module memory.
//
// 보장 범위:
//   - 같은 서버 인스턴스에서는 쓰기(POST /api/orch) 뒤 모든 GET 이 새로 읽는다(clearRepoCache 가 세대를 올려
//     무효화 전에 시작한 조회도 캐시를 덮지 못함).
//   - Vercel 처럼 인스턴스가 여러 개면 다른 인스턴스의 캐시는 최대 60초 남을 수 있다. 그래서 쓰기를 한 화면은
//     ?fresh=1 로 다시 읽고(저장소 조회와 Codex 실시간 조회 모두 캐시·이전 조회 재사용 없이 새로), 응답의 저장소별
//     readAt 으로 그 화면이 이미 본 저장소 값보다 오래된 값을 버린다.
//   - 다른 사용자·다른 탭의 일반 폴링은 최대 60초 늦을 수 있다.
//   - 인스턴스 간 공유 무효화(외부 저장소)와 인스턴스 시계 차이는 범위 밖이다.
//   - 일부 조회가 실패한 결과(complete=false)는 저장하지 않는다. ?fresh=1 읽기가 그렇게 끝나면 그보다 먼저 시작한
//     저장 값도 지워, 다음 일반 폴링이 새로 읽게 한다(2.92.2).
//   - 다만 GitHub 한 시간 몫이 차서 실패한 결과(limitedUntil)는 풀리는 시각까지, 길어도 10분 저장해 그동안 묻지 않는다.
import type { RepoView } from "./model";
import { readRepoDetailed, readWeeklyLock } from "./github";
import type { WeekReading } from "./weeklyLock";

type Env = Readonly<Record<string, string | undefined>>;
type Read = (repo: string, env: Env) => Promise<{ view: RepoView; complete: boolean; limitedUntil?: number | null }>;

export const REPO_CACHE_MS = 60_000;
/** GitHub 몫이 찬 결과를 다시 쓰는 가장 긴 시간. */
export const LIMITED_CACHE_MS = 10 * 60_000;

/** ms: at부터 이만큼 다시 쓴다. */
type Entry = { at: number; ms: number; readAt: number; ticket: number; value: RepoView };
type Result = { view: RepoView; readAt: number };

let entries = new Map<string, Entry>();
let inflight = new Map<string, { gen: number; promise: Promise<Result> }>();
/** Invalidation generation: reads started before the latest clearRepoCache() never store. */
let gen = 0;
/** Read start number: a read that started earlier never overwrites one that started later. */
let nextTicket = 0;

export async function readRepoCached(
  repo: string,
  env: Env,
  opts: { force?: boolean; nowMs?: () => number; read?: Read } = {},
): Promise<Result> {
  const force = Boolean(opts.force);
  const nowMs = opts.nowMs ?? Date.now;
  const read: Read = opts.read ?? ((r, e) => readRepoDetailed(r, e));
  if (!force) {
    const hit = entries.get(repo);
    if (hit) {
      const age = nowMs() - hit.at;
      if (age >= 0 && age < hit.ms) return { view: hit.value, readAt: hit.readAt };
    }
    const running = inflight.get(repo);
    if (running && running.gen === gen) return running.promise;
  }
  const myGen = gen;
  const myTicket = ++nextTicket;
  const myReadAt = nowMs();
  const promise = (async (): Promise<Result> => {
    const { view, complete, limitedUntil } = await read(repo, env);
    const at = nowMs();
    const ms = complete ? REPO_CACHE_MS : limitedUntil ? Math.min(limitedUntil - at, LIMITED_CACHE_MS) : 0;
    const cur = entries.get(repo);
    if (ms > 0 && myGen === gen && (!cur || myTicket > cur.ticket)) {
      entries.set(repo, { at, ms, readAt: myReadAt, ticket: myTicket, value: view });
    } else if (force && ms <= 0 && myGen === gen && cur && cur.ticket < myTicket) {
      // 2.92.2: 화면은 이 새 읽기(readAt)를 이미 봤으니 그보다 오래된 저장 값은 버린다. 남겨 두면 다음 일반 폴링이
      // 그 오래된 값을 돌려주고 화면은 그걸 버려, 최대 60초 동안 화면이 멈춘 듯 보였다.
      entries.delete(repo);
    }
    return { view, readAt: myReadAt };
  })();
  if (!force) {
    const mine = { gen: myGen, promise };
    inflight.set(repo, mine);
    promise.then(
      () => { if (inflight.get(repo) === mine) inflight.delete(repo); },
      () => { if (inflight.get(repo) === mine) inflight.delete(repo); },
    );
  }
  return promise;
}

/**
 * 2.103.0 주간 잠금 기록(허브 잠금 % + 저장소별 사용량 메모)도 같은 60초 캐시. 매 폴링마다 저장소 수+1번씩 더 읽지 않게.
 * ?fresh=1·쓰기 뒤(clearRepoCache)에는 새로 읽는다.
 */
type WeekLock = { capRaw: string; readings: WeekReading[] };
let weekEntry: { at: number; gen: number; value: WeekLock } | null = null;
export async function readWeeklyLockCached(
  repos: readonly string[],
  env: Env,
  opts: { force?: boolean; nowMs?: () => number; read?: (repos: readonly string[], env: Env) => Promise<WeekLock> } = {},
): Promise<WeekLock> {
  const nowMs = opts.nowMs ?? Date.now;
  const read = opts.read ?? ((r, e) => readWeeklyLock(r, e));
  if (!opts.force && weekEntry && weekEntry.gen === gen) {
    const age = nowMs() - weekEntry.at;
    if (age >= 0 && age < REPO_CACHE_MS) return weekEntry.value;
  }
  const myGen = gen;
  const value = await read(repos, env);
  if (myGen === gen) weekEntry = { at: nowMs(), gen: myGen, value };
  return value;
}

/** Called after every dashboard write on this instance. */
export function clearRepoCache(): void {
  weekEntry = null;
  entries = new Map();
  inflight = new Map();
  gen++;
}

export function resetRepoCacheForTest(): void {
  weekEntry = null;
  entries = new Map();
  inflight = new Map();
  gen = 0;
  nextTicket = 0;
}

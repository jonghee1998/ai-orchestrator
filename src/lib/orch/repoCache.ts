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
//   - 일부 조회가 실패한 결과(complete=false)는 저장하지 않는다.
import type { RepoView } from "./model";
import { readRepoDetailed } from "./github";

type Env = Readonly<Record<string, string | undefined>>;
type Read = (repo: string, env: Env) => Promise<{ view: RepoView; complete: boolean }>;

export const REPO_CACHE_MS = 60_000;

type Entry = { at: number; readAt: number; ticket: number; value: RepoView };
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
      if (age >= 0 && age < REPO_CACHE_MS) return { view: hit.value, readAt: hit.readAt };
    }
    const running = inflight.get(repo);
    if (running && running.gen === gen) return running.promise;
  }
  const myGen = gen;
  const myTicket = ++nextTicket;
  const myReadAt = nowMs();
  const promise = (async (): Promise<Result> => {
    const { view, complete } = await read(repo, env);
    const cur = entries.get(repo);
    if (complete && myGen === gen && (!cur || myTicket > cur.ticket)) {
      entries.set(repo, { at: nowMs(), readAt: myReadAt, ticket: myTicket, value: view });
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

/** Called after every dashboard write on this instance. */
export function clearRepoCache(): void {
  entries = new Map();
  inflight = new Map();
  gen++;
}

export function resetRepoCacheForTest(): void {
  entries = new Map();
  inflight = new Map();
  gen = 0;
  nextTicket = 0;
}

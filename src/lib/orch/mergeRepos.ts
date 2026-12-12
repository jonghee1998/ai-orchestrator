// 화면 전용(서버 코드에서 import 하지 않음): GET /api/orch 응답을 이미 보여 준 값과 저장소별 readAt 으로 합친다.
// 서버 인스턴스마다 캐시가 따로라, 나중에 도착한 응답이라도 어떤 저장소는 이미 본 값보다 오래된 조회일 수 있다.
// 그런 저장소만 이전 항목을 유지하고 나머지는 새 값을 쓴다(인스턴스 간 시계 차이는 보장 범위 밖).

export type OrchReposLike = { mode?: string; repos: { repo: string; readAt?: number }[] };

/**
 * next 의 repos 순서·목록이 기준. 같은 repo 가 prev 에 있고 두 readAt 이 모두 숫자이며 next 가 더 이르면 prev 항목,
 * 아니면 next 항목. 최상위 필드는 next. stale = next 에 저장소가 있고 모두 prev 항목으로 대체됐을 때만 true.
 * 어느 쪽이든 mode 가 'live' 가 아니면 next 를 그대로 쓴다.
 */
export function mergeOrchRepos<T extends OrchReposLike>(prev: T, next: T): { data: T; stale: boolean } {
  if (prev?.mode !== "live" || next?.mode !== "live" || !Array.isArray(prev.repos) || !Array.isArray(next.repos)) return { data: next, stale: false };
  const before = new Map(prev.repos.map((r) => [r.repo, r]));
  let kept = 0;
  const repos = next.repos.map((n) => {
    const p = before.get(n.repo);
    if (p && typeof p.readAt === "number" && typeof n.readAt === "number" && Number.isFinite(p.readAt) && Number.isFinite(n.readAt) && n.readAt < p.readAt) {
      kept++;
      return p;
    }
    return n;
  });
  const stale = next.repos.length > 0 && kept === next.repos.length;
  return { data: { ...next, repos } as T, stale };
}

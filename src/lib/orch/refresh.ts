// 프로젝트 탭 새로고침 성공 판정. reload() 반환값은 다른 요청에 밀리면 false 일 수 있어 쓰지 않는다.
// reload 가 끝난 뒤의 error·state 만 본다: error 가 있거나 state.kind 가 'ok' 가 아니면 실패.
export function refreshSucceeded(latest: { state: { kind: string }; error: unknown }): boolean {
  return !latest.error && latest.state.kind === "ok";
}

type UsageRefreshBody = {
  ok?: boolean;
  error?: string;
  results?: { result: string }[];
  claudeLive?: { ok: boolean; error?: string } | null;
  codexLive?: { ok: boolean } | null;
} | null;

// '지금 확인' 결과 안내. 실제로 일어난 반영만 알린다: 'running' 은 최근 실행이 있다는 뜻일 뿐이라 반영 시점을 예고하지 않고,
// 'requested' 의 1~2분도 보장이 아니라 예상이다.
export function usageRefreshMessage(httpOk: boolean, status: number, body: UsageRefreshBody): string {
  if (!httpOk || body?.ok !== true) return `요청 실패 · ${body?.error ?? status}`;
  const requested = body.results?.some((x) => x.result === "requested") ?? false;
  const running = body.results?.some((x) => x.result === "running") ?? false;
  const codexOk = body.codexLive?.ok === true;
  if (body.claudeLive?.ok) {
    const codex = codexOk ? "Codex 바로 반영" : requested ? "Codex는 확인 요청함 · 1~2분 뒤 반영 예상" : running ? "Codex는 최근 확인 있음" : null;
    return codex ? `Claude 바로 반영 · ${codex}` : "Claude 바로 반영";
  }
  const parts: string[] = [];
  if (body.claudeLive && !body.claudeLive.ok) parts.push(`Claude 실시간 실패(${body.claudeLive.error ?? "알 수 없음"})`);
  if (codexOk) parts.push("Codex 바로 반영");
  else if (requested) parts.push("확인 요청함 · 1~2분 뒤 반영 예상");
  else if (running) parts.push("최근 확인 있음");
  return parts.length ? parts.join(" · ") : "반영된 값 없음 · 마지막 스냅샷 유지";
}

// 사용량 패널의 자동 재확인 줄. GET /api/orch 의 usageRefresh 가 'running' 이면 이미 끝났거나 실패한 실행일 수 있어 시점을 약속하지 않는다.
export function usageRefreshingNote(repos: { usageRefresh?: string }[], live: { claudeLive?: boolean; codexLive?: boolean } = {}): string | null {
  // 2.104.0 재발 방지: 이 문구는 GitHub에 남은 백업 값(orch:usage)이 1시간 넘었을 때 뜬다. 화면이 Claude·Codex를
  // 실시간으로 읽고 있으면 보여 주는 값은 최신이므로 문구를 숨긴다(12-18 실시간 값인데도 떠서 헷갈림).
  if (live.claudeLive && live.codexLive) return null;
  const what = live.claudeLive ? "Codex 값이" : live.codexLive ? "Claude 값이" : "값이";
  if (repos.some((r) => r.usageRefresh === "requested")) return `${what} 1시간 넘게 지나 새로 확인을 요청했어요. 1~2분 뒤 새로고침하면 반영될 것으로 예상돼요.`;
  if (repos.some((r) => r.usageRefresh === "running")) return `${what} 1시간 넘게 지났어요. 최근 시작된 확인 실행이 있어요(반영 시점은 알 수 없어요).`;
  return null;
}

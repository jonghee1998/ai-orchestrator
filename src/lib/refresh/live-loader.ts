// 공용 라이브 로더 코어 (#83) — React 와 분리된 순수 로직. useAuthedJson 이 이 모듈을 감싼다.
// - 오류·네트워크 실패 시 마지막 정상 데이터를 유지하고 `error` 로 실패를 별도 노출한다 (자동 폴링 포함, 같은 경로).
// - 401/토큰 없음만 상태를 교체한다. 오래된 응답(stale race)은 seq 로 폐기한다.
// - 생명주기: dispose() 뒤 도착한 응답은 종류와 상관없이 반영하지 않는다(seq 와 별개인 disposed 표시).
// - load({ fresh: true }) (새로고침·쓰기 직후): 경로에 fresh=1 을 붙이고 진행 중 GET 에 합류하지 않는다.
//   fresh 는 마지막 fresh 요청이면 나중에 시작한 일반 폴링이 있어도 유효하고, 일반 요청은 fresh 가 진행 중이었거나
//   자기가 시작한 뒤 fresh 응답이 반영됐으면 버린다(성공·오류 모두 같은 판정).
// - merge(prev, next): 보여 주는 정상 데이터가 있으면 새 데이터와 합친다(저장소별 readAt 순서 등). stale 이면 바꾸지 않는다.
import type { SharedResponse } from "./center";

export type Live<T> =
  | { kind: "loading" } | { kind: "notoken" } | { kind: "unauth" } | { kind: "unconfigured" }
  | { kind: "error"; detail: string } | { kind: "ok"; data: T };
export type LiveView<T> = { state: Live<T>; error: string | null };
export type Accept<T> = (status: number, body: unknown) => T | "unconfigured" | null;
export type Merge<T> = (prev: T, next: T) => { data: T; stale: boolean };
export type LoadOpts = { fresh?: boolean };

/** path 에 fresh=1 을 붙인다 ('?' 가 이미 있으면 '&'). */
export function freshPath(path: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}fresh=1`;
}

export function createLiveLoader<T>(opts: {
  path: string;
  accept: () => Accept<T>;
  getToken: () => string;
  get: (path: string, token: string, opts?: { join?: boolean }) => Promise<SharedResponse>;
  onChange: (v: LiveView<T>) => void;
  merge?: Merge<T>;
}) {
  let seq = 0;
  let disposed = false;
  let freshPending = 0;
  let lastFresh = 0;
  /** 유효한 fresh 응답이 반영될 때마다 오른다. 일반 요청은 시작 때 값과 달라졌으면 버린다. */
  let freshEpoch = 0;
  let good = false;
  let view: LiveView<T> = { state: { kind: "loading" }, error: null };
  const emit = (v: LiveView<T>) => { view = v; opts.onChange(v); };
  type Req = { my: number; fresh: boolean; sawFresh: boolean; epoch: number };
  const valid = (q: Req): boolean => {
    if (disposed) return false;
    if (q.fresh) return q.my === lastFresh;
    return q.my === seq && !q.sawFresh && freshPending === 0 && freshEpoch === q.epoch;
  };
  const fail = (next: Live<T>, detail: string) => {
    if (good) emit({ state: view.state, error: detail }); else emit({ state: next, error: null });
    return false;
  };
  return {
    getView: () => view,
    /** 이후 도착하는 응답을 모두 폐기한다 (언마운트·세션 변경). */
    dispose() { disposed = true; seq++; },
    /** 성공 여부를 반환한다 (전역 새로고침이 부분 실패를 집계). fresh 는 자기 응답이 실제로 반영됐을 때만 true. */
    async load(lo?: LoadOpts): Promise<boolean> {
      if (disposed) return false;
      const fresh = lo?.fresh === true;
      const q: Req = { my: ++seq, fresh, sawFresh: freshPending > 0, epoch: freshEpoch };
      const token = opts.getToken().trim();
      if (!token) { good = false; emit({ state: { kind: "notoken" }, error: null }); return false; }
      if (fresh) { freshPending++; lastFresh = q.my; }
      let r: SharedResponse | null = null;
      try {
        r = fresh ? await opts.get(freshPath(opts.path), token, { join: false }) : await opts.get(opts.path, token);
      } catch { r = null; }
      if (fresh) freshPending--;
      if (!valid(q)) return false;
      if (fresh) freshEpoch++;
      if (r === null) return fail({ kind: "error", detail: "네트워크 오류" }, "네트워크 오류");
      try {
        if (r.status === 401) { good = false; emit({ state: { kind: "unauth" }, error: null }); return false; }
        if (r.status === 503) return fail({ kind: "unconfigured" }, "서버 설정 없음 (unconfigured)");
        const v = opts.accept()(r.status, r.body);
        if (v === "unconfigured") return fail({ kind: "unconfigured" }, "서버 설정 없음 (unconfigured)");
        if (v === null) return fail({ kind: "error", detail: `HTTP ${r.status}` }, `HTTP ${r.status}`);
        let data: T = v;
        if (opts.merge && view.state.kind === "ok") {
          const m = opts.merge(view.state.data, v);
          if (m.stale) return false;
          data = m.data;
        }
        good = true; emit({ state: { kind: "ok", data }, error: null });
        return true;
      } catch { return fail({ kind: "error", detail: "네트워크 오류" }, "네트워크 오류"); }
    },
  };
}

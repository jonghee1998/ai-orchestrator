"use client";
import { ChevronIcon } from "@/components/icons";
// PM 브리핑 탭: 아이디어함. 일자·항목·내 의견·원문 링크를 보여 주고, 관리자는 새 아이디어를 적을 수 있다.
// Data: GET /api/orch (repo.ideas). 등록: POST /api/orch {action:'idea'} (admin session + CSRF) → '[idea] 항목' Issue.
import { useState } from "react";
import { csrfHeaders, useSession } from "@/components/live/session";
import { formatKstShort } from "@/lib/time/kst";
import { defaultIdeaRepo, filterIdeas, ideaFilterChips, type Idea } from "@/lib/orch/model";
import { BUTTON, CARD_TITLE, Card, FIELD, ROW } from "@/components/ui";
import { useOrch } from "./OrchPanels";

const short = (repo: string) => repo.split("/")[1] ?? repo;
const MAX_TITLE = 80;
const MAX_MINE = 4000;

/** 본문 앞 이름: 내가 쓰지 않은 아이디어를 누가 올렸는지. */
const BY_TEXT = { found: "자동 모드가 찾은 일", retro: "주간 회고 제안" } as const;

const LONG_LINES = 3;
const LONG_CHARS = 120;
const isLong = (s: string) => s.split("\n").length > LONG_LINES || s.length > LONG_CHARS;

function createErrorText(status: number, body: { error?: string; detail?: string } | null): string {
  const e = body?.error;
  if (e === "bad_title") return `등록 실패 · 항목은 한 줄, 1~${MAX_TITLE}자로 적어 주세요`;
  if (e === "bad_body") return `등록 실패 · 내 의견은 ${MAX_MINE}자까지입니다`;
  if (e === "write_unconfigured") return "등록 실패 · 서버에 쓰기 토큰(ORCH_GITHUB_TOKEN)이 없습니다";
  if (e === "unknown_repo") return "등록 실패 · 알 수 없는 프로젝트입니다";
  if (status === 401 || status === 403) return "등록 실패 · 관리자 로그인이 필요합니다 (다시 로그인해 보세요)";
  return `등록 실패 · ${body?.detail ?? e ?? status}`;
}

/** 아이디어 한 줄 (시안 '아이디어함'): 제목 · '날짜 · 프로젝트' 한 줄 · 오른쪽 '#번호'(원문 링크), 그 아래 내 의견. */
function IdeaCard({ i }: { i: Idea }) {
  const by = i.by ? BY_TEXT[i.by] : "내 의견";
  return (
    <article className={`${ROW} ${i.closed ? "opacity-60" : ""}`} data-testid={`orch-idea-${short(i.repo)}-${i.number}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="break-words text-sm font-bold">{i.title}</p>
          <p className="mt-[3px] text-xs tabular-nums text-text-muted">
            {formatKstShort(i.createdAt)} · {short(i.repo)}
            {i.closed && " · 정리됨"}
          </p>
        </div>
        <a href={i.url} target="_blank" rel="noreferrer" aria-label={`#${i.number} 원문 보기`} title="원문 보기"
          className="-my-2 inline-flex min-h-11 shrink-0 items-center text-[13px] font-semibold tabular-nums text-accent">#{i.number}</a>
      </div>

      <div className="mt-2 text-sm">
        {!i.mine.trim() ? <p className="text-xs text-text-muted">내 의견 없음</p>
          : isLong(i.mine) ? (
            <details>
              <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-xs text-text-muted"><span className="shrink-0">{by}</span><span className="min-w-0 flex-1 truncate">{i.mine.split("\n")[0]}</span><ChevronIcon className="h-4 w-4" /></summary>
              <p className="whitespace-pre-wrap break-words pb-2">{i.mine}</p>
            </details>
          ) : <p className="whitespace-pre-wrap break-words"><span className="text-xs text-text-muted">{by} · </span>{i.mine}</p>}
      </div>
    </article>
  );
}

/** PM 브리핑 탭: 아이디어함. 프로젝트(저장소)가 2개 이상이면 필터 칩과 등록 대상 선택이 나온다. */
export function OrchIdeasPanel() {
  const { state, reload } = useOrch();
  const session = useSession();
  const [filter, setFilter] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [mine, setMine] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (state.kind !== "ok") return null; // OrchDecisionsPanel shows the loading / error note
  const repos = state.data.repos;
  const total = repos.reduce((n, v) => n + (v.ideas?.length ?? 0), 0);
  const withIdeas = repos.map((v) => ({ repo: v.repo, ideas: v.ideas ?? [] }));
  const many = repos.length > 1;
  const active = filter !== null && repos.some((v) => v.repo === filter) ? filter : null;
  const shown = filterIdeas(withIdeas, active);
  const canWrite = session.role === "admin" && state.data.canWrite;
  const target = picked !== null && repos.some((v) => v.repo === picked) ? picked : defaultIdeaRepo(repos, active);
  const errors = repos.filter((v) => v.ideasError);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !title.trim()) return;
    setBusy(true); setMsg(null);
    try {
      const r = await fetch("/api/orch", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", ...csrfHeaders() }, body: JSON.stringify({ action: "idea", repo: target, title: title.trim(), body: mine }) });
      const j = (await r.json().catch(() => null)) as { ok?: boolean; error?: string; detail?: string } | null;
      if (r.ok && j?.ok) {
        setTitle(""); setMine("");
        setMsg({ ok: true, text: "등록됨" });
        await reload({ fresh: true });
      } else setMsg({ ok: false, text: createErrorText(r.status, j) });
    } catch { setMsg({ ok: false, text: "등록 실패 · 네트워크 오류" }); }
    finally { setBusy(false); }
  }

  return (
    <Card>
    <section aria-label="아이디어함" className="space-y-2" data-testid="orch-ideas">
      <h2 className={CARD_TITLE}>아이디어함 <span className="font-medium tabular-nums text-text-muted">· {total}</span></h2>
      {many && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="프로젝트 필터">
          {ideaFilterChips(withIdeas).map((c) => {
            const on = c.repo === active;
            return (
              <button key={c.repo ?? "all"} type="button" aria-pressed={on} onClick={() => setFilter(c.repo)}
                className={`min-h-11 rounded-full px-3 text-xs tabular-nums ${on ? "bg-accent-dim font-semibold text-accent" : "bg-bg text-text-muted"}`}>
                {c.repo === null ? "전체" : short(c.repo)} {c.count}
              </button>
            );
          })}
        </div>
      )}
      {errors.map((v) => <p key={v.repo} className="text-xs text-danger">{short(v.repo)} 아이디어 불러오기 실패 · {v.ideasError}</p>)}
      {canWrite && (
        <form onSubmit={submit} className="space-y-2 pb-3" aria-label="아이디어 적기" data-testid="orch-idea-form">
          <p className="text-sm font-semibold">아이디어 적기</p>
          {many && (
            <div>
              <label htmlFor="idea-repo" className="block text-xs text-text-muted">프로젝트</label>
              <select id="idea-repo" value={target} onChange={(e) => setPicked(e.target.value)} className={`${FIELD} min-h-11`}>
                {repos.map((v) => <option key={v.repo} value={v.repo}>{short(v.repo)}</option>)}
              </select>
            </div>
          )}
          <div>
            <label htmlFor="idea-title" className="block text-xs text-text-muted">항목 (한 줄, {MAX_TITLE}자)</label>
            <input id="idea-title" value={title} maxLength={MAX_TITLE} onChange={(e) => setTitle(e.target.value.replace(/[\r\n]+/g, " "))} className={`${FIELD} min-h-11`} />
          </div>
          <div>
            <label htmlFor="idea-mine" className="block text-xs text-text-muted">내 의견 ({MAX_MINE}자까지)</label>
            <textarea id="idea-mine" value={mine} maxLength={MAX_MINE} rows={4} onChange={(e) => setMine(e.target.value)} className={`${FIELD} py-2`} />
          </div>
          <button type="submit" disabled={busy || !title.trim()} className={`${BUTTON} px-4`}>{busy ? "등록 중…" : "등록"}</button>
          {msg && <p role="status" className={`text-xs ${msg.ok ? "" : "text-danger"}`}>{msg.text}</p>}
        </form>
      )}
      {shown.length > 0 && <div className="-mb-3">{shown.map((i) => <IdeaCard key={`${i.repo}#${i.number}`} i={i} />)}</div>}
      {!shown.length && !errors.length && <p className="text-sm text-text-muted">아이디어 없음</p>}
    </section>
    </Card>
  );
}

"use client";
// 프로젝트 탭의 프로젝트 카드(고른 시안 docs/design/projects-mock.html): 머리, 작업 칸들, 줄 셋(직접 할 일·로드맵·아이디어), 누르면 하단 탭 위에 뜨는 판.
// 단계 이름과 거치는 길은 모두 구조 탭이 읽는 엔진 그림(/api/engine-figure)에서 온다. 여기서는 그리기만 한다.
import { useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { Card } from "@/components/ui";
import { ChevronIcon } from "@/components/icons";
import { BottomSheet, SHEET_GAP, SheetHead } from "@/components/workspace/BottomSheet";
import { useEngineFigure } from "@/components/workspace/EngineFigure";
import { barOf, cellOf, lit, nowText, stepName, typeName, usageText, type BarCell, type Figure } from "@/lib/orch/figure";
import { IDEA_STATUS_TEXT, deployLabel, phaseStatus, roadmapLine, type OrchRun, type RepoView, type RoadmapItem } from "@/lib/orch/model";

const short = (repo: string) => repo.split("/")[1] ?? repo;

const ROAD_TEXT: Record<RoadmapItem["status"], string> = { done: "완료", doing: "진행 중", todo: "예정", na: "해당 없음" };
type Line = { head?: true; text: string; small?: string; note?: string | null };
type Row = { key: string; title: string; small: string; tone?: "warn" | "danger"; lines: Line[]; error?: string };

/** 프로젝트 카드 아래 줄 셋(있을 때만). */
function rowsOf(v: RepoView): Row[] {
  const rows: Row[] = [], rm = v.roadmap;
  const todo = (rm?.setup ?? []).filter((i) => i.status === "doing" || i.status === "todo");
  if (todo.length) rows.push({ key: "todo", title: "직접 할 일", small: `${todo.length}개`, tone: "warn", lines: todo.map((i) => ({ text: `${i.id} ${i.title}`, note: i.note })) });
  if (v.roadmapError) rows.push({ key: "road", title: "로드맵", small: "읽기 실패", tone: "danger", lines: [], error: `로드맵 읽기 실패 · ${v.roadmapError}` });
  else if (rm && (rm.phases.length || rm.setup.length || rm.expansion.length)) {
    const phases = phaseStatus(rm.phases, v.runs), item = (i: RoadmapItem): Line => ({ text: `${i.id} ${i.title}`, small: ROAD_TEXT[i.status], note: i.note });
    const lines: Line[] = [];
    if (phases.length) lines.push({ head: true, text: "진행 단계" }, ...phases.flatMap((p) => [item(p), ...p.tasks.map((t): Line => ({ text: `${t.owner === "me" ? "나" : "AI"} · ${t.title}`, small: t.status === "done" ? "완료" : "할 일" }))]));
    if (rm.setup.length) lines.push({ head: true, text: "인프라" }, ...rm.setup.map(item));
    if (rm.expansion.length) lines.push({ head: true, text: "확장" }, ...rm.expansion.map(item));
    rows.push({ key: "road", title: "로드맵", small: roadmapLine(rm, v.runs), lines });
  }
  if (v.ideasError) rows.push({ key: "idea", title: "아이디어", small: "확인 불가", tone: "danger", lines: [], error: `아이디어 불러오기 실패 · ${v.ideasError}` });
  else if (v.ideas.some((i) => !i.closed)) rows.push({ key: "idea", title: "아이디어", small: `${v.ideas.filter((i) => !i.closed).length}개`, lines: v.ideas.filter((i) => !i.closed).map((i) => ({ text: i.title, small: IDEA_STATUS_TEXT[i.status] })) });
  return rows;
}

/** 진행 중인 작업: 답이 필요한 것 먼저, 그다음 최근 것. 끝난 일은 완료 기록(패치노트) 탭에만 있다. */
const worksOf = (v: RepoView): OrchRun[] =>
  v.runs.filter((r) => r.status !== "done" && r.status !== "cancelled")
    .sort((a, b) => Number(b.show === "ask") - Number(a.show === "ask") || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));

/** 지금 칸까지 검정, 지금 칸은 파랑(답이 필요하면 갈색), 나머지는 빈 칸. */
function Bar({ r, cells }: { r: OrchRun; cells: BarCell[] }) {
  const now = lit(r) ? cellOf(cells, r.at) : -1;
  return (
    <span className="mt-[7px] flex gap-[3px]" role="img" aria-label={now >= 0 ? `${cells.length}단계 중 ${now + 1}번째` : `${cells.length}단계`} data-testid="orch-bar">
      {cells.map((c, i) => <i key={c.ids.join()} className={`h-[5px] flex-1 rounded-[3px] ${i < now ? "bg-text" : i === now ? (r.show === "ask" ? "bg-warn" : "bg-accent") : "bg-text-faint/30"}`} />)}
    </span>
  );
}

function Work({ r, f, open, sheetId, onOpen }: { r: OrchRun; f: Figure | null; open: boolean; sheetId: string; onOpen: () => void }) {
  const cells = f && r.kinds && r.show !== "unknown" ? barOf(f, r.kinds) : null, usage = usageText(r), ask = r.show === "ask";
  const tone = ask ? "text-warn" : r.show === "unknown" ? "text-danger" : ["work", "got"].includes(r.show) ? "text-accent" : "text-text-muted";
  return (
    <button type="button" data-key={workKey(r)} data-testid={`orch-run-${short(r.repo)}-${r.number}`} onClick={onOpen} aria-expanded={open} aria-controls={sheetId}
      className={`mb-2 block w-full rounded-[14px] p-3 text-left ${ask ? "bg-warn/10" : "bg-bg"} ${open ? "shadow-[0_0_0_2px_var(--accent)]" : ""}`}>
      <b data-testid="orch-work-name" className="block break-words text-[15px] font-[650] leading-5">{r.name}</b>
      <span className="mt-2 flex items-baseline justify-between gap-2 text-[13px]">
        <b className={`font-[650] ${tone}`} data-testid="orch-work-now">{nowText(r, f && lit(r) ? stepName(f, r.at) : null)}</b>
        {usage && <span className="whitespace-nowrap text-[12px] text-text-muted" data-testid="orch-work-usage">{usage}</span>}
      </span>
      {cells && <Bar r={r} cells={cells} />}
    </button>
  );
}

const workKey = (r: OrchRun) => `w:${r.repo}#${r.number}`;
const rowKey = (repo: string, key: string) => `r:${repo}:${key}`;

const CHECK = <svg viewBox="0 0 16 16" fill="none" stroke="white" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="h-4 w-4"><path d="M4.5 8.3l2.3 2.3 4.6-5" /></svg>;

/** 작업 칸을 누르면 뜨는 판: 유형 칩, 물은 것, 단계 목록, 시간·비용·수정, 진행 기록. */
function WorkSheet({ r, f, why, onClose }: { r: OrchRun; f: Figure | null; why: string | null; onClose: () => void }) {
  const cells = f && r.kinds && r.show !== "unknown" ? barOf(f, r.kinds) : null, now = cells && lit(r) ? cellOf(cells, r.at) : -1, ask = r.show === "ask";
  const usage = usageText(r), more = [usage, lit(r) ? `수정 ${r.retries}번` : null].filter(Boolean).join(" · ");
  return (
    <>
      <SheetHead top title={r.name} onClose={onClose} />
      {f && r.kinds && r.show !== "unknown" && r.kinds.length > 0 && (
        <div className="mb-2.5 mt-1 flex gap-1" data-testid="orch-kinds">
          {r.kinds.map((k) => <span key={k} className="rounded-[7px] bg-text px-1.5 text-[11px] font-[650] leading-[19px] text-white">{typeName(f, k)}</span>)}
        </div>
      )}
      {ask && (
        <div className="mb-2.5 mr-2 mt-0.5 rounded-xl bg-warn/10 px-3 py-2.5 text-[14px] leading-5" data-testid="orch-ask">
          <b className="break-words">{r.reason}</b>
          <small className="mt-[3px] block text-[12px] text-text-muted">{r.next}</small>
        </div>
      )}
      {!ask && r.show === "limit" && <p className="mb-2.5 mr-2 text-[13px] leading-5" data-testid="orch-note">한도가 풀리면 자동으로 이어감</p>}
      {!ask && r.show !== "limit" && r.show !== "work" && (
        <p className={`mb-2.5 mr-2 text-[13px] leading-5 ${r.show === "unknown" ? "text-danger" : ""}`} data-testid="orch-note">
          {r.held && r.show === "queue" ? `${r.held} · ` : ""}{r.show === "unknown" ? r.reason : r.next}
        </p>
      )}
      {cells ? (
        <ol className="mb-3 mr-2 mt-0.5 grid" data-testid="orch-steps">
          {cells.map((c, i) => {
            const cur = i === now, done = i < now;
            return (
              <li key={c.ids.join()} data-state={cur ? "now" : done ? "done" : "todo"} className={`flex min-h-8 items-center gap-[9px] text-[14px] ${cur ? "font-[650] text-text" : done ? "text-text" : "text-text-muted"}`}>
                <span aria-hidden="true" className={`grid h-4 w-4 shrink-0 place-items-center rounded-full ${done ? "bg-text" : cur ? `border-[5px] bg-bg-card ${ask ? "border-warn" : "border-accent"}` : "border-[1.5px] border-text-faint/50"}`}>{done && CHECK}</span>
                <span className="min-w-0 break-words">{c.name}</span>
                {cur && <small className="ml-auto whitespace-nowrap text-[12px] font-normal text-text-muted">{ask ? "답 기다리는 중" : "진행 중"}</small>}
              </li>
            );
          })}
        </ol>
      ) : why && r.show !== "unknown" ? <p className="mb-2.5 mr-2 text-[13px] leading-5 text-danger" data-testid="orch-steps-error">단계 읽기 실패 · {why}</p> : null}
      {more && <p className="mb-2.5 mr-2 text-[13px] leading-5" data-testid="orch-usage"><b>{more}</b></p>}
      {r.log.length > 0 && <p className="mb-2.5 mr-2 text-[13px] leading-5 text-text-muted" data-testid="orch-log">{r.log.map((l, i) => <span key={i}>{i > 0 && <br />}{l}</span>)}</p>}
    </>
  );
}

/** 줄(직접 할 일·로드맵·아이디어)을 누르면 뜨는 판: 목록. */
function RowSheet({ repo, row, onClose }: { repo: string; row: Row; onClose: () => void }) {
  return (
    <>
      <SheetHead title={row.title} sub={short(repo)} onClose={onClose} />
      {row.error ? <p className="mb-2.5 mr-2 text-[13px] leading-5 text-danger" data-testid="orch-row-error">{row.error}</p> : (
        <ul className="pr-2" data-testid="orch-list">
          {row.lines.map((l, i) => (
            <li key={i} className={`flex min-h-10 flex-wrap items-center border-border text-[14px] ${i ? "border-t" : ""} ${l.head ? "min-h-8 pt-1 text-[12px] font-[650] text-text-muted" : ""}`}>
              <span className="min-w-0 break-words">{l.text}</span>
              {l.small && <small className="ml-auto whitespace-nowrap pl-2.5 text-[12px] text-text-muted">{l.small}</small>}
              {l.note && <span className="block w-full pb-1.5 text-[12px] leading-4 text-text-muted">{l.note}</span>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ProjectCard({ v, f, open, sheetId, onOpen }: { v: RepoView; f: Figure | null; open: string | null; sheetId: string; onOpen: (key: string) => void }) {
  const works = worksOf(v), rows = rowsOf(v), app = v.app;
  return (
    <Card className="!px-3 !pb-1 !pt-3.5">
      <section aria-label={`${short(v.repo)} 작업`} data-testid={`orch-project-${short(v.repo)}`}>
        <header className="flex items-start justify-between gap-2 px-1 pb-2">
          <div className="min-w-0">
            <h2 className="break-words text-[17px] font-[750] leading-6 tracking-[-0.02em]">{short(v.repo)}</h2>
            <p className="text-[12px] text-text-muted" data-testid="orch-deploy-pending">{deployLabel(v.deployMode, v.deployPending)}</p>
          </div>
          <span className="flex shrink-0 gap-3.5 text-[12px] font-semibold text-accent">
            {app && <a href={app.url} target="_blank" rel="noreferrer" data-testid="orch-app-link" className="flex min-h-11 items-center">앱 열기</a>}
            <Link href="/patch-notes" className="flex min-h-11 items-center">완료 기록</Link>
          </span>
        </header>
        {v.runsError ? <p className="px-1 pb-3 text-[12px] text-danger" data-testid="orch-runs-error">작업 불러오기 실패 · {v.runsError}</p>
          : works.length ? works.map((r) => <Work key={r.number} r={r} f={f} open={open === workKey(r)} sheetId={sheetId} onOpen={() => onOpen(workKey(r))} />)
          : <p className="px-1 pb-3 text-[12px] text-text-muted" data-testid="orch-idle">진행 중인 작업 없음</p>}
        {rows.map((r) => (
          <button key={r.key} type="button" data-key={rowKey(v.repo, r.key)} data-testid={`orch-row-${r.key}`} onClick={() => onOpen(rowKey(v.repo, r.key))} aria-expanded={open === rowKey(v.repo, r.key)} aria-controls={sheetId}
            className="flex min-h-12 w-full items-center gap-2 border-t border-border px-1 text-left">
            <b className="font-[650]">{r.title}</b>
            <small className={`ml-auto text-[12px] ${r.tone === "warn" ? "font-[650] text-warn" : r.tone === "danger" ? "text-danger" : "text-text-muted"}`}>{r.small}</small>
            <ChevronIcon className="h-[15px] w-[15px]" />
          </button>
        ))}
      </section>
    </Card>
  );
}

/** 프로젝트 탭의 프로젝트 카드들과 판 하나. */
export function ProjectCards({ repos }: { repos: RepoView[] }): ReactNode {
  const [open, setOpen] = useState<string | null>(null);
  const sheetId = useId();
  const { figure, why } = useEngineFigure();
  const toggle = (key: string) => setOpen(open === key ? null : key);
  const close = () => {
    const back = open ? document.querySelector<HTMLElement>(`[data-key="${CSS.escape(open)}"]`) : null;
    setOpen(null);
    back?.focus({ preventScroll: true });
  };
  const run = repos.flatMap((v) => v.runs.map((r) => ({ v, r }))).find(({ r }) => workKey(r) === open)?.r;
  const row = repos.flatMap((v) => rowsOf(v).map((x) => ({ v, x }))).find(({ v, x }) => rowKey(v.repo, x.key) === open);
  const shown = run ? open : row ? open : null;
  return (
    <>
      {repos.map((v) => <ProjectCard key={v.repo} v={v} f={figure} open={open} sheetId={sheetId} onOpen={toggle} />)}
      {shown && <div aria-hidden="true" className={SHEET_GAP} />}
      <BottomSheet id={sheetId} testId="orch-sheet" tall open={shown} onClose={close} anchor={() => (open ? document.querySelector<HTMLElement>(`[data-key="${CSS.escape(open)}"]`) : null)}>
        {run ? <WorkSheet r={run} f={figure} why={why} onClose={close} /> : row ? <RowSheet repo={row.v.repo} row={row.x} onClose={close} /> : null}
      </BottomSheet>
    </>
  );
}

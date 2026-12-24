"use client";
// Orchestrator engine panels for the live mobile tabs (프로젝트 / AI 팀 / PM 브리핑).
// Data: GET /api/orch. Switch changes: POST /api/orch (admin session + CSRF) → GitHub repository variables.
import { useEffect, useId, useRef, useState } from "react";
import { BUTTON, CARD_TITLE, Card, FIELD, ICON_BUTTON, PRIMARY_BUTTON, PageTitle, ROW, STATUS_BOX } from "@/components/ui";
import { useAuthedJson } from "@/components/live/useAuthedJson";
import { csrfHeaders, useSession } from "@/components/live/session";
import { formatKst, formatKstShort, formatKstTime } from "@/lib/time/kst";
import { refreshSucceeded, usageRefreshMessage, usageRefreshingNote } from "@/lib/orch/refresh";
import Link from "next/link";
import { AlertIcon, ArrowRightIcon, CheckIcon, ChevronIcon, EditIcon, KeyIcon, PauseIcon, RefreshIcon, StateIcon, StopIcon, type StateKind } from "@/components/icons";
import { FLAG_KEYS, heldLaneText, runStepText, stepRef, approveMessage, deployLabel, latestUsage, mergedSwitches, type SwitchKey, phaseStatus, planReviewBadge, roadmapCount, type OrchRun, type PendingPlan, type PlanBadgeTone, type RepoView, type RoadmapItem, type RoadmapStatus, type RunStep, type UsageWindow, type ClaudeLiveView, withClaudeLive, expireClaude, type CodexLiveView, withCodexLive } from "@/lib/orch/model";
import { activeAgents, agentMeta, projectWorks, type AgentId, type AgentItem } from "@/lib/orch/agents";
import { agentsReadLines, columnUnknown, decisionRuns,phaseHeadText, phaseUpcomingText, remainingHeadText, decisionsCountText, decisionsEmptyText, hiddenPlansText, idleGroups, idleProjectText, plansEmpty, plansUnknown, retroEmptyText, runsReadLines, usageEmptyText, usageReadLines } from "@/lib/orch/readNotes";
import { WRITE_UNCONFIGURED_TEXT, alignResultMessage, alignSwitches, differsText, switchHintLines, switchResultMessage, SWITCH_LABEL, type SwitchAllResponse, type SwitchMessage } from "@/lib/orch/switchUi";
import { readCollapsed, toggleCollapsed, writeCollapsed } from "@/lib/orch/collapse";
import { mergeOrchRepos } from "@/lib/orch/mergeRepos";
import { WEEKLY_CAP_STEPS, weeklyCapSaveText, weeklyLockLines, type WeeklyLockView } from "@/lib/orch/weeklyLock";
import { LIFECYCLE, boardNeedsUser, boardRemaining, columnRemaining, itemProgress, phaseBoard, stageBoard, type BoardColumn, type BoardItem, type DonePhase, type PhaseColumn, type PhaseGroup } from "@/lib/orch/lifecycle";

// readAt: 서버가 그 저장소를 읽기 시작한 시각(ms). 저장소별로 이미 보여 준 값보다 오래된 응답은 mergeOrchRepos 가 버린다.
type OrchData = { mode?: string; generatedAt: string; canWrite: boolean; repos: (RepoView & { readAt?: number })[]; claudeLive?: ClaudeLiveView | null; codexLive?: CodexLiveView | null; canRefreshUsage?: boolean; weeklyLock?: WeeklyLockView | null };

export function useOrch() {
  return useAuthedJson<OrchData>("/api/orch", (status, body) => {
    const j = body as OrchData | null;
    return j?.mode === "unconfigured" ? "unconfigured" : status === 200 && j?.mode === "live" && Array.isArray(j.repos) ? j : null;
  }, undefined, { merge: mergeOrchRepos });
}

/** 작업 상태 배지 색 (같은 상태 = 같은 상태색). 카드 안 한 줄이므로 테두리 대신 배지로 표시한다. */
const tone = (r: OrchRun) =>
  r.status === "blocked" && r.blockedWait ? "bg-unknown/10 text-text-muted"
  : r.status === "blocked" ? "bg-danger/10 text-danger"
  : r.status === "awaiting_merge" ? "bg-warn/10 text-warn"
  : r.held ? "bg-unknown/10 text-text-muted"
  : r.status === "done" ? "bg-ok/10 text-ok"
  : "bg-accent-dim text-accent";
const short = (repo: string) => repo.split("/")[1] ?? repo;

/** '짧은 고정 제목 + 길이가 변하는 배지' 머리. 제목은 한 줄로 두고, 배지가 한 줄에 안 들어가면 제목 아래로 내려가며 배지 안에서만 줄바꿈한다(배지에 min-w-0 break-words). */
const TITLE_BADGE_ROW = "flex flex-wrap items-start justify-between gap-x-2 gap-y-1";
const TITLE_FIXED = `${CARD_TITLE} whitespace-nowrap shrink-0`;
function TitleWithBadge({ title, testId, children }: { title: string; testId: string; children?: React.ReactNode }) {
  return (
    <div className={TITLE_BADGE_ROW} data-testid={`${testId}-head`}>
      <h3 className={TITLE_FIXED} data-testid={testId}>{title}</h3>
      {children}
    </div>
  );
}

function StateNote({ kind }: { kind: string }) {
  const text: Record<string, string> = {
    loading: "엔진 상태를 불러오는 중입니다.",
    notoken: "로그인이 필요합니다.",
    unauth: "로그인이 만료되었습니다.",
    unconfigured: "엔진 연결이 설정되지 않았습니다 (ORCH_REPOS, ORCH_GITHUB_TOKEN).",
    error: "엔진 상태를 불러오지 못했습니다.",
  };
  return <p className="text-sm text-text-muted" data-testid="orch-state">{text[kind] ?? text.error}</p>;
}

/** 작업 이름(계획의 쉬운 설명 → Issue 제목 → 목표, workName.ts). 여러 줄로 끝까지 보인다 — 자르는 클래스를 쓰지 않는다. '지금 일하는 AI'만 한 줄이고 누르면 다 보인다(workName.test.ts). */
function WorkName({ className = "", children }: { className?: string; children: React.ReactNode }) {
  return <span data-testid="orch-work-name" className={`min-w-0 break-words ${className}`}>{children}</span>;
}

function RunCard({ r }: { r: OrchRun }) {
  const heldLane = heldLaneText(r);
  const stepText = runStepText(r);
  return (
    <a href={r.url} target="_blank" rel="noreferrer" className={`block ${ROW} text-sm`} data-testid={`orch-run-${short(r.repo)}-${r.number}`}>
      <div className="flex items-start justify-between gap-2">
        <WorkName className="font-semibold">{r.name}</WorkName>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${tone(r)}`}>{r.statusLabel}</span>
      </div>
      <p className="mt-[3px] text-xs tabular-nums text-text-muted">{short(r.repo)} #{r.number} · {stepText}{r.retries ? ` · 수정 ${r.retries}회` : ""}</p>
      {r.held && <p className="mt-1 text-xs text-warn"><PauseIcon className="mr-1 h-3.5 w-3.5 align-text-bottom" />{r.held}</p>}
      {heldLane && <p className="mt-1 text-xs text-warn"><PauseIcon className="mr-1 h-3.5 w-3.5 align-text-bottom" />{heldLane}</p>}
      {r.reason && <p className="mt-1 break-words text-xs text-danger"><StopIcon className="mr-1 h-3.5 w-3.5 align-text-bottom" />{r.reason}</p>}
      <p className="mt-1 text-xs">다음 · {r.next}</p>
      {r.updatedAt && <p className="mt-1 text-[11px] text-text-muted">갱신 {formatKst(r.updatedAt)}</p>}
    </a>
  );
}

const SUMMARY = "flex min-h-11 cursor-pointer items-center gap-2 py-2";

function StepDetails({ s, blocked }: { s: RunStep; blocked: boolean }) {
  const icon: StateKind = s.state === "passed" ? "done" : s.state === "current" ? (blocked ? "blocked" : "doing") : "todo";
  const label = s.state === "passed" ? "통과" : s.state === "current" ? (blocked ? "멈춤" : "진행 중") : "대기";
  return (
    <details open={s.state === "current"} className="rounded-lg border border-border" data-testid={`orch-step-${s.id}`}>
      <summary className={`${SUMMARY} px-2 text-sm`}>
        <span aria-label={label} role="img" className="shrink-0"><StateIcon kind={icon} /></span>
        <span className="min-w-0 flex-1 break-words">Step {s.id}. {s.title}</span>
        <ChevronIcon className="h-4 w-4" />
      </summary>
      <ul className="space-y-1 px-2 pb-2 text-xs">
        {s.checks.map((c, i) => (
          <li key={i} className="flex gap-1.5">
            <span aria-label={c.done ? "완료" : "미완료"} role="img" className="shrink-0"><StateIcon kind={c.done ? "done" : "todo"} className="h-3.5 w-3.5 translate-y-px" /></span>
            <span className="min-w-0 break-words">{c.text}</span>
          </li>
        ))}
        {!s.checks.length && <li className="text-text-muted">세부 할 일 없음</li>}
      </ul>
    </details>
  );
}

/** Run details (item card '스텝 보기'): status, step progress, next action, steps → checks. */
function RunDetails({ r }: { r: OrchRun }) {
  const heldLane = heldLaneText(r);
  const stepText = runStepText(r);
  const pct = r.total ? Math.round((r.passed / r.total) * 100) : 0;
  return (
    <div className="space-y-1 pb-3">
      {r.goal !== r.name && <p className="break-words text-xs text-text-muted">목표 · {r.goal}</p>}
      <p className="flex items-center justify-between gap-2 text-xs">
        <span className="min-w-0 text-text-muted">{stepText}{r.retries ? ` · 수정 ${r.retries}회` : ""}</span>
        <span className="shrink-0 rounded-full bg-current/10 px-2 py-0.5">{r.statusLabel}</span>
      </p>
      {!r.planError && (
        <span className="block h-1.5 overflow-hidden rounded-full bg-border" role="progressbar" aria-label="통과한 스텝" aria-valuemin={0} aria-valuemax={r.total} aria-valuenow={r.passed}>
          <span className="block h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
        </span>
      )}
      <p className="text-xs"><a href={r.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center underline">#{r.number} 열기</a>{r.finalPr ? ` · 최종 PR #${r.finalPr}` : ""}</p>
      {r.held && <p className="text-xs text-warn"><PauseIcon className="mr-1 h-3.5 w-3.5 align-text-bottom" />{r.held}</p>}
      {heldLane && <p className="text-xs text-warn"><PauseIcon className="mr-1 h-3.5 w-3.5 align-text-bottom" />{heldLane}</p>}
      {r.reason && <p className="break-words text-xs text-danger"><StopIcon className="mr-1 h-3.5 w-3.5 align-text-bottom" />{r.reason}</p>}
      <p className="text-xs">다음 · {r.next}</p>
      {r.updatedAt && <p className="text-[11px] text-text-muted">갱신 {formatKst(r.updatedAt)}</p>}
      <div className="space-y-1 pt-1">
        {r.steps.map((s) => <StepDetails key={s.id} s={s} blocked={r.status === "blocked"} />)}
      </div>
    </div>
  );
}

const ROADMAP_ICON: Record<RoadmapStatus, [StateKind, string]> = { done: ["done", "완료"], doing: ["doing", "진행 중"], todo: ["todo", "할 일"], na: ["na", "해당 없음"] };

/**
 * One roadmap line: status icon · id · title, note below in small gray. With `repo`, a positive-integer ref becomes a
 * '#번호' link to that repo's Issue (new tab), and a 'doing' item is bold (진행 단계 목록).
 */
function RoadmapRow({ i, repo }: { i: RoadmapItem; repo?: string }) {
  const link = repo && typeof i.ref === "number" ? i.ref : null;
  const bold = repo !== undefined && i.status === "doing";
  return (
    <li className="min-w-0" data-status={repo ? i.status : undefined}>
      <p className={`flex gap-1.5${bold ? " font-semibold" : ""}`}>
        <span aria-label={ROADMAP_ICON[i.status][1]} role="img" className="shrink-0"><StateIcon kind={ROADMAP_ICON[i.status][0]} className="h-3.5 w-3.5 translate-y-0.5" /></span>
        <span className="min-w-0 break-words"><span className="tabular-nums font-normal text-text-muted">{i.id}</span> {i.title}
          {link !== null && <>{" "}<a href={`https://github.com/${repo}/issues/${link}`} target="_blank" rel="noreferrer"
            className="-my-3 inline-flex min-h-11 items-center font-normal tabular-nums text-accent">#{link}</a></>}
        </span>
      </p>
      {i.note && <p className="truncate pl-6 text-[11px] text-text-muted" title={i.note}>{i.note}</p>}
    </li>
  );
}

/** Roadmap checklist (펼친 '인프라 · 확장' 줄 안): one line per item. */
function RoadmapList({ title, items, testid }: { title: string; items: RoadmapItem[]; testid: string }) {
  return (
    <div className="pt-1" data-testid={testid}>
      <p className="text-xs font-semibold">{title} <span className="font-normal tabular-nums text-text-muted">{roadmapCount(items).text}</span></p>
      <ul className="space-y-1 py-1 text-xs">
        {items.map((i) => <RoadmapRow key={i.id} i={i} />)}
        {!items.length && <li className="text-text-muted">항목 없음</li>}
      </ul>
    </div>
  );
}

/** '인프라 a/b ─── 확장 c/d' 한 줄 (막대 = 인프라 완료 비율). 펼치면 두 체크리스트. */
function RoadmapLine({ setup, expansion }: { setup: RoadmapItem[]; expansion: RoadmapItem[] }) {
  const s = roadmapCount(setup);
  const e = roadmapCount(expansion);
  const pct = s.total ? Math.round((s.done / s.total) * 100) : 0;
  return (
    <details className="mt-2" data-testid="orch-roadmap">
      <summary className="flex min-h-11 cursor-pointer items-center gap-2.5 text-[13px] text-text-muted">
        <span className="shrink-0 tabular-nums"><b className="font-semibold text-text">인프라</b> {s.text}</span>{" "}
        <span className="block h-1 flex-1 overflow-hidden rounded-sm bg-border" role="progressbar" aria-label="인프라 완료 항목" aria-valuemin={0} aria-valuemax={s.total} aria-valuenow={s.done}>
          <span className="block h-full bg-text" style={{ width: `${pct}%` }} />
        </span>{" "}
        <span className="shrink-0 tabular-nums"><b className="font-semibold text-text">확장</b> {e.text}</span>
        <ChevronIcon className="h-4 w-4" />
      </summary>
      <div className="pb-2">
        <RoadmapList title="인프라" items={setup} testid="orch-roadmap-setup" />
        <RoadmapList title="확장" items={expansion} testid="orch-roadmap-expansion" />
      </div>
    </details>
  );
}

const itemNumber = (item: BoardItem) => item.run?.number ?? Number(item.key.split("-")[1]);
const subTitle = (sub: string) => LIFECYCLE.flatMap((s) => s.sub).find((x) => x.id === sub)?.title ?? "";
const subK = (sub: string) => Number(sub.split(".")[1] ?? 0);

/**
 * One item in an open stage row (연한 파랑 카드): '#번호 제목' + 열기, '지금 S.K 세부이름 · Step k/N'.
 * A run also shows the whole-flow bar (검토·계획·개발·통합 = 6:9:16:8), '전체 39과정 중 …' and its steps (RunDetails).
 */
function ItemCard({ item, repo }: { item: BoardItem; repo: string }) {
  const r = item.run;
  const number = itemNumber(item);
  const step = r && r.nowSteps.length > 1 ? stepRef(r.nowSteps.join("·"), r.total) : r && typeof r.step === "number" && r.step > 0 ? stepRef(r.step, r.total) : null;
  const now = [`지금 ${item.sub} ${subTitle(item.sub)}`, r ? step : item.label].filter(Boolean).join(" · ");
  const prog = r ? itemProgress(item.sub) : null;
  const testid = r ? `orch-run-${short(repo)}-${r.number}` : `orch-${item.kind}-${short(repo)}-${number}`;
  return (
    <div className="ml-[22px] mt-2.5 rounded-xl bg-accent-dim px-3.5 py-3 text-sm" data-testid={testid}>
      <div className="flex items-start justify-between gap-2">
        <WorkName className="font-semibold">#{number} {item.title}</WorkName>
        <a href={item.url} target="_blank" rel="noreferrer" className="-my-3 inline-flex min-h-11 shrink-0 items-center text-[13px] font-semibold text-accent">열기</a>
      </div>
      <p className="mt-[3px] text-xs tabular-nums text-text-muted">{now}</p>
      {(r?.needsUser || item.blocked) && (
        <p className="mt-1.5 flex flex-wrap gap-1.5">
          {r?.needsUser && <span className="rounded-full bg-warn/10 px-2 py-0.5 text-[11px] font-medium text-warn">사용자 확인 필요</span>}
          {item.blocked && <span className="inline-flex items-center gap-1 rounded-full bg-danger/10 px-2 py-0.5 text-[11px] font-medium text-danger"><StopIcon className="h-3 w-3" />멈춤</span>}
        </p>
      )}
      {prog && (
        <>
          <div className="mt-2.5 grid gap-[3px]" style={{ gridTemplateColumns: prog.parts.map((p) => `${p.count}fr`).join(" ") }}
            role="progressbar" aria-label="전체 과정" aria-valuemin={0} aria-valuemax={prog.total} aria-valuenow={prog.done}>
            {prog.parts.map((p) => (
              <span key={p.n} className="block h-1.5 overflow-hidden rounded-[3px] bg-[#D5DEEE]">
                <span className="block h-full bg-accent" style={{ width: `${Math.round((p.done / p.count) * 100)}%` }} />
              </span>
            ))}
          </div>
          <div className="mt-[3px] grid gap-[3px] text-[10.5px] text-text-muted" style={{ gridTemplateColumns: prog.parts.map((p) => `${p.count}fr`).join(" ") }} aria-hidden="true">
            {prog.parts.map((p) => <span key={p.n}>{p.title}</span>)}
          </div>
          <p className="mt-[3px] text-xs font-semibold tabular-nums" data-testid="orch-item-total">
            전체 {prog.total}과정 중 {prog.done} 완료 · 남은 {prog.remaining}{prog.left.length ? ` (${prog.left.map((x) => `${x.title} ${x.n}`).join(" · ")})` : ""}
          </p>
        </>
      )}
      {r && (
        <details className="mt-1" data-testid={`orch-run-steps-${short(repo)}-${r.number}`}>
          <summary className={`${SUMMARY} text-xs font-semibold text-accent`}>스텝 보기<ChevronIcon className="h-3.5 w-3.5 text-accent" /></summary>
          <RunDetails r={r} />
        </details>
      )}
    </div>
  );
}

/**
 * The stage's process (LIFECYCLE subs, 2 columns): done = blue check, where an item sits now = blue dot + bold + '#번호' tag,
 * still to do = hollow gray circle. A stage with no items has nothing left there, so every sub shows as done.
 */
function StageProcess({ c }: { c: BoardColumn }) {
  const step = LIFECYCLE[c.n - 1];
  const at = new Map<string, number[]>();
  for (const i of c.items) at.set(i.sub, [...(at.get(i.sub) ?? []), itemNumber(i)]);
  const empty = c.items.length === 0;
  const passed = empty ? Infinity : Math.min(...c.items.map((i) => subK(i.sub)));
  return (
    <ol className="ml-[22px] mt-2.5 grid grid-flow-col grid-cols-2 gap-x-2.5" style={{ gridTemplateRows: `repeat(${Math.ceil(step.sub.length / 2)}, auto)` }}
      aria-label={`${step.title} 세부 과정`} data-testid={`orch-stage-process-${c.n}`}>
      {step.sub.map((x) => {
        const here = at.get(x.id);
        const done = !here && subK(x.id) < passed;
        return (
          <li key={x.id} data-state={here ? "now" : done ? "done" : "todo"} className={`relative py-[3px] pl-[18px] text-[12.5px] ${here ? "font-bold text-text" : done ? "text-text-muted" : "text-text"}`}>
            {done ? (
              <svg aria-label="완료" role="img" viewBox="0 0 16 16" className="absolute left-0 top-[6px] h-3 w-3 text-accent" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 8.5l3.2 3L13 4.5" /></svg>
            ) : here ? (
              <span aria-label="지금" role="img" className="absolute left-[1px] top-[7px] h-2.5 w-2.5 rounded-full bg-accent" />
            ) : (
              <span aria-label="남음" role="img" className="absolute left-[1px] top-[7px] h-2.5 w-2.5 rounded-full border-[1.5px] border-text-faint" />
            )}
            <span className="text-[10.5px] font-normal tabular-nums text-text-muted">{x.id}</span> {x.title}
            {here?.map((n) => <span key={n} className="ml-[3px] rounded-md bg-accent px-[5px] py-px text-[10.5px] text-white">#{n}</span>)}
          </li>
        );
      })}
    </ol>
  );
}

const issueLink = (repo: string, n: number) => (
  <a href={`https://github.com/${repo}/issues/${n}`} target="_blank" rel="noreferrer"
    className="-my-3 inline-flex min-h-11 items-center tabular-nums text-accent">#{n}</a>
);

/** 단계 줄 안 phase 묶음: '{id} {title}' 머리 · 세부 할 일(항목 줄) · tasks(나/AI 칩). 묶음 사이 얇은 구분. */
function PhaseGroupView({ g, colN, repo, runsError }: { g: PhaseGroup; colN: number; repo: string; runsError?: string | null }) {
  const p = g.phase;
  const upcoming = p !== null && g.items.length === 0;
  return (
    <li className="border-t border-border py-2 first:border-t-0" data-testid={`orch-phase-group-${colN}-${p ? p.id : "none"}`} data-status={p?.status}>
      <p className={`flex flex-wrap items-baseline gap-x-1.5 text-[13px] ${p?.status === "doing" ? "font-semibold" : "font-medium"}`}>
        {p ? <><span className="font-normal tabular-nums text-text-muted">{p.id}</span><span className="min-w-0 break-words">{p.title}</span></>
          : <span className="text-text-muted">단계 미지정</span>}
        {upcoming && <span className="text-xs font-normal text-text-muted">{phaseUpcomingText({ runsError })}</span>}
      </p>
      {g.items.length > 0 && (
        <ul className="mt-0.5 space-y-0.5 text-xs">
          {g.items.map((item) => (
            <li key={item.key} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5" data-testid={`orch-phase-item-${itemNumber(item)}`}>
              <span className="shrink-0 text-text-muted">{item.label}</span>
              {item.kind === "idea" ? <span className="tabular-nums">#{itemNumber(item)}</span> : issueLink(repo, itemNumber(item))}
              <WorkName>{item.title}</WorkName>
              {item.blocked && <span className="inline-flex items-center gap-1 text-danger"><StopIcon className="h-3 w-3" />멈춤</span>}
            </li>
          ))}
        </ul>
      )}
      {g.tasks.length > 0 && (
        <ul className="mt-0.5 space-y-0.5 text-xs" data-testid="orch-phase-tasks">
          {g.tasks.map((t, i) => (
            <li key={i} className="flex min-w-0 items-baseline gap-1.5">
              <span className={`shrink-0 rounded-full px-1.5 py-px text-[11px] font-medium ${t.owner === "me" ? "bg-warn/10 text-warn" : "bg-bg text-text-muted"}`}>{t.owner === "me" ? "나" : "AI"}</span>
              <span className="min-w-0 break-words">{t.title}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** 통합 줄 아래 '완료' 줄(단계 번호 없음, 기본 접힘): 끝난 phase '{id} {title}' + 끝난 run 번호 링크. */
function DoneRow({ done, repo }: { done: DonePhase[]; repo: string }) {
  return (
    <details className="group border-t border-border" data-testid="orch-stage-done">
      <summary className="flex min-h-11 cursor-pointer items-baseline gap-2 py-[13px] text-[15px]">
        <b className="shrink-0 font-bold">완료</b>{" "}
        <span className="ml-auto shrink-0 font-bold tabular-nums"><span className="sr-only"> · </span>{done.length}</span>
        <ChevronIcon className="h-4 w-4 self-center" />
      </summary>
      <ul className="ml-[22px] pb-3 text-[13px]">
        {done.map(({ phase, runs }) => (
          <li key={phase.id} className="flex flex-wrap items-baseline gap-x-1.5 border-t border-border py-1.5 first:border-t-0" data-testid={`orch-done-phase-${phase.id}`}>
            <span className="tabular-nums text-text-muted">{phase.id}</span>
            <span className="min-w-0 break-words">{phase.title}</span>
            {runs.map((n) => <span key={n} className="text-xs">{issueLink(repo, n)}</span>)}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** One stage row ('번호 단계 · #번호 상태 · 개수'), collapsed by default (card height limit); opening it shows desc, process, items (phase groups when `pc`). */
function StageRow({ c, repo, pc, v }: { c: BoardColumn; repo: string; pc?: PhaseColumn; v: RepoView }) {
  const needs = boardNeedsUser(c);
  const empty = c.items.length === 0 && !(pc && pc.groups.length > 0);
  // 읽지 못한 칸에 항목이 0개면 '없음'이 아니라 '모름'
  const unknown = columnUnknown(v, c.n) && c.items.length === 0;
  const note = unknown ? "확인 불가" : c.items.length === 0 ? (empty ? "지금 없음" : "예정 단계") :`${c.items.map((i) => `#${itemNumber(i)}`).join(" · ")} ${c.items[0].label}`;
  return (
    <details className="group border-t border-border" data-testid={`orch-stage-${c.n}`}>
      <summary className="flex min-h-11 cursor-pointer items-baseline gap-2 py-[13px] text-[15px]">
        <span className="w-3.5 shrink-0 text-[13px] font-semibold tabular-nums text-text-muted">{c.n}</span>{" "}
        <b className="shrink-0 font-bold">{c.title}</b>{" "}
        <small className="min-w-0 truncate text-xs text-text-muted group-open:hidden">{note}</small>{" "}
        {needs > 0 && <span className="shrink-0 self-center rounded-full bg-warn/10 px-2 py-0.5 text-[11px] font-medium text-warn">확인 필요 {needs}</span>}
        <span className={`ml-auto shrink-0 tabular-nums ${empty ? "font-medium text-text-faint" : "font-bold"}`}><span className="sr-only"> · </span>{unknown ? "?" : c.items.length}</span>
        <ChevronIcon className="h-4 w-4 self-center" />
      </summary>
      <div className="pb-3">
        <p className="ml-[22px] text-xs text-text-muted">{LIFECYCLE[c.n - 1].desc}</p>
        {!unknown && <StageProcess c={c} />}
        {unknown ? <p className="ml-[22px] mt-2 text-xs text-text-muted">읽지 못해 확인할 수 없습니다</p>
          : empty && <p className="ml-[22px] mt-2 text-xs text-text-muted">이 단계에서 남은 일 없음</p>}
        {pc ? (
          <ul className="ml-[22px] mt-2" data-testid={`orch-phase-groups-${c.n}`}>
            {pc.groups.map((g) => <PhaseGroupView key={g.phase?.id ?? "none"} g={g} colN={c.n} repo={repo} runsError={v.runsError} />)}
          </ul>
        ) : c.items.map((item) => <ItemCard key={item.key} item={item} repo={repo} />)}
      </div>
    </details>
  );
}

/** Stage cell: big '남은 과정' (largest among its items) + small '/세부 개수'; no items → 0 (nothing left there). 0 is gray. */
function StageCell({ c, phaseCount, v }: { c: BoardColumn; phaseCount?: number; v: RepoView }) {
  const n = columnRemaining(c);
  const unknown = columnUnknown(v, c.n) && c.items.length === 0;
  return (
    <div className="rounded-xl bg-bg px-2 py-2.5" data-testid={`orch-cell-${c.n}`}>
      <span className="block text-xs text-text-muted">{c.title}</span>
      <b className={`text-xl font-bold tabular-nums ${n ? "text-text" : "text-text-faint"}`}>
        {unknown ? "?" : n ?? 0}<small className="ml-0.5 text-[13px] font-medium text-text-faint">/{LIFECYCLE[c.n - 1].sub.length}</small>
      </b>
      {phaseCount ? <span className="block text-[11px] tabular-nums text-text-muted" data-testid={`orch-cell-phases-${c.n}`}>{phaseCount}단계</span> : null}
    </div>
  );
}

/**
 * 프로젝트 카드. 머리(저장소 이름 · [단계 a/b 완료] · 남은 할 일 · 확인 필요)는 접기 버튼이고, 본문([진행 단계] · 남은 할 일 요약 · 칸 · 인프라/확장 · 단계 줄)이 접힌다.
 * [ ] 는 roadmap.json 'phases' 가 있을 때만.
 * 다른 프로젝트는 앱 주소(서버 변수 ORCH_APP_URLS > roadmap.json 'app', 서버가 v.app 으로 줌)가 있으면 머리 오른쪽에 '대시보드 열기' 링크(라벨과 상관없이 문구 통일) (버튼 밖, 새 탭).
 * 자기 저장소(isSelf, 서버 판정)는 링크 없음. 머리 문구는 deployLabel: 반영분이 모두 배포됨(direct, 또는 batch 대기 0)은 '배포 완료', 대기는 '배포 대기 N', 읽기 실패는 '배포 대기 ?'.
 */
function ProjectCard({ v, open, onToggle }: { v: RepoView; open: boolean; onToggle: () => void }) {
  const bodyId = useId();
  const board = stageBoard({ runs: v.runs, plans: v.plans ?? [], ideas: v.ideas ?? [] });
  const broken = v.brokenPlans ?? [];
  const needs = board.reduce((n, c) => n + boardNeedsUser(c), 0) + broken.length;
  const app = v.app;
  // 검토(아이디어)는 개발할지 정하기 전이라 본 흐름(계획·개발·통합)과 따로 보인다
  const flow = board.filter((c) => c.n > 1);
  const review = board[0];
  const left = boardRemaining(flow);
  const readUnknown = plansUnknown(v);
  // 직접 할 일: 인프라 체크리스트 중 아직 안 끝난 것 (사람이 확인·설정할 항목, 확장은 제외)
  const todo = (v.roadmap?.setup ?? []).filter((i) => i.status === "doing" || i.status === "todo");
  // 진행 단계: roadmap.json 'phases' + 연결된 run 상태로 자동 완료/진행 (없으면 화면은 그대로)
  const phases = phaseStatus(v.roadmap?.phases ?? [], v.runs);
  const phaseCount = roadmapCount(phases);
  const pb = phases.length > 0 ? phaseBoard(board, phases, v.runs) : null;
  const roadmapNote = v.roadmapError ? `로드맵 읽기 실패 · ${v.roadmapError}` : !v.roadmap ? "로드맵 없음(docs/roadmap.json)" : null;
  return (
    <Card>
      <section aria-label={`${short(v.repo)} 작업`} data-testid={`orch-project-${short(v.repo)}`}>
        <div className="flex items-start justify-between gap-2">
          <h3 className="min-w-0 flex-1">
            <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={bodyId} data-testid="orch-project-toggle"
              className="flex min-h-11 w-full items-center gap-1.5 rounded-lg text-left">
              <span className="min-w-0">
                <span className="block truncate text-lg font-bold tracking-[-0.02em]">{short(v.repo)}</span>
                <span className={`block text-xs tabular-nums text-text-muted${phases.length > 0 ? " break-keep" : ""}`} data-testid="orch-project-summary">
                  {phaseHeadText(phaseCount, phases.length > 0, v)}
                  {remainingHeadText(left, v)}
                  {needs > 0 && <> · <span className="font-semibold text-warn">확인 필요 {needs}</span></>}
                </span>
              </span>
              <ChevronIcon className={`ml-auto h-4 w-4 ${open ? "rotate-90" : ""}`} />
            </button>
          </h3>
          <div className="flex shrink-0 flex-col items-end text-xs tabular-nums text-text-muted">
            {app && (
              <a href={app.url} target="_blank" rel="noreferrer" data-testid="orch-app-link"
                className="inline-flex min-h-11 max-w-[9.5rem] items-center gap-0.5 font-semibold text-accent">
                <span className="truncate">대시보드 열기</span><ArrowRightIcon className="h-3 w-3 shrink-0" />
              </a>
            )}
            <span className={app ? "" : "pt-1.5"} data-testid="orch-deploy-pending">
              {deployLabel(v.deployMode, v.deployPending)} ·{" "}
              <Link href="/patch-notes" className="-my-3 inline-flex min-h-11 items-center gap-0.5 text-accent">완료 기록<ArrowRightIcon className="h-3 w-3" /></Link>
            </span>
          </div>
        </div>
        <div id={bodyId} hidden={!open} data-testid="orch-project-body">
        <p className="mt-3 text-[13px] tabular-nums text-text-muted" data-testid="orch-remaining">
          {left === null ? (readUnknown ? "개발 남은 일 확인 불가" : "개발 남은 일 없음") : <>남은 할 일 <b className="font-semibold text-text">{left}과정</b> · 단계별{readUnknown && " · 일부 확인 불가"}</>}
          {todo.length > 0 && <> · 직접 할 일 <b className="font-semibold text-text">{todo.length}건</b></>}
        </p>
        <div className="mt-2 grid grid-cols-3 gap-1.5">
          {flow.map((c) => <StageCell key={c.n} c={c} v={v} phaseCount={pb?.columns.find((x) => x.n === c.n)?.groups.filter((g) => g.phase).length} />)}
        </div>
        {todo.length > 0 && (
          <div className="mt-3 rounded-xl bg-warn/10 px-3 py-2" data-testid="orch-todo">
            <p className="text-xs font-semibold text-warn">직접 할 일 {todo.length}</p>
            <ul className="mt-1 space-y-1">
              {todo.map((i) => (
                <li key={i.id} className="grid grid-cols-[0.875rem_1fr] gap-x-1.5 text-[12.5px]">
                  <span aria-hidden="true" className="mt-[5px] h-2.5 w-2.5 rounded-full border-[1.5px] border-warn" />
                  <span className="min-w-0"><span className="tabular-nums text-text-muted">{i.id}</span> {i.title}{i.note && <span className="block text-[11.5px] text-text-muted">{i.note}</span>}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {roadmapNote ? <p className={`mt-3 text-xs ${v.roadmapError ? "text-danger" : "text-text-muted"}`} data-testid="orch-roadmap-note">{roadmapNote}</p>
          : <RoadmapLine setup={v.roadmap!.setup} expansion={v.roadmap!.expansion} />}
        <section aria-label="작업 흐름" className="mt-2" data-testid="orch-flow">
          {v.runsError && <p className="pb-1 text-xs text-danger">작업 불러오기 실패 · {v.runsError}</p>}
          {v.plansError && <p className="pb-1 text-xs text-danger">계획 불러오기 실패 · {v.plansError}</p>}
          {broken.map((b) => <p key={`${b.repo}#${b.number}`} className="pb-1 text-xs text-danger">계획 #{b.number} 형식을 읽지 못함 · PM 브리핑에서 확인</p>)}
          {v.ideasError && <p className="pb-1 text-xs text-danger">아이디어 불러오기 실패 · {v.ideasError}</p>}
          {flow.map((c) => <StageRow key={c.n} c={c} v={v} repo={v.repo} pc={pb?.columns.find((x) => x.n === c.n)} />)}
          {pb && <DoneRow done={pb.done} repo={v.repo} />}
        </section>
        <section aria-label="추가 검토" className="mt-4" data-testid="orch-review">
          <p className="pb-1 text-xs font-semibold text-text-muted">추가 검토 · 개발 여부를 정하기 전 아이디어 <span className="tabular-nums">{v.ideasError && review.items.length === 0 ? "확인 불가" : `${review.items.length}건`}</span></p>
          <StageRow c={review} v={v} repo={v.repo} />
        </section>
        </div>
      </section>
    </Card>
  );
}

/** 프로젝트 탭: 프로젝트마다 남은 할 일 · 3칸(계획·개발·통합) · 인프라/확장 한 줄 · 단계 줄 3개 · 추가 검토(아이디어) 줄 (모두 접고 펼 수 있음). */
const AGENT_NAME: Record<AgentId, string> = { sonnet: "Sonnet", opus: "Opus", fable: "Fable", codex: "Codex", user: "나" };

/** '지금 일하는 AI'의 작업 하나: 이름 한 줄 + 작은 글 한 줄(사용자가 고른 시안, 12-24). 자세한 설명과 원문 링크는 눌렀을 때만 보인다. */
function AgentWork({ it, agent }: { it: AgentItem; agent: AgentId }) {
  return (
    <details className="group" data-testid="orch-agent-work">
      <summary className="flex cursor-pointer flex-col pt-[9px]">
        <WorkName className="truncate text-sm font-normal text-text group-open:whitespace-normal">{it.name}</WorkName>
        <span className={`truncate pt-0.5 text-xs tabular-nums ${agent === "user" ? "text-warn" : "text-text-muted"}`}>{agentMeta(it, AGENT_NAME[agent])}</span>
      </summary>
      <p className="break-words pt-1.5 text-xs text-text-muted">{it.goal}</p>
      <a href={it.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-xs font-semibold text-accent">{it.label ? "실행 기록 열기" : `#${it.number} 열기`}</a>
    </details>
  );
}

/** AI 팀 탭 맨 위: 지금 어떤 AI가 어떤 일을 맡고 있는지 (엔진과 같은 규칙으로 화면에서 계산). 프로젝트별로 묶고 이름은 저장소 이름 그대로 쓴다. 일이 없는 프로젝트도 '쉬는 중'으로 보이고, 쉬는 AI는 한 줄로 모은다. */
function ActiveAgentsCard({ repos }: { repos: RepoView[] }) {
  const rows = activeAgents(repos.flatMap((v) => v.runs), Object.fromEntries(repos.map((v) => [v.repo, v.switches])),
    repos.flatMap((v) => (v.aiJobs ?? []).map((j) => ({ ...j, repo: v.repo }))));
  const idle = idleGroups(rows, repos);
  return (
    <Card>
      <h2 className={CARD_TITLE}>지금 일하는 AI</h2>
      {agentsReadLines(repos).map((t) => <p key={t} className="mt-1 text-xs text-danger">{t}</p>)}
      <ul className="mt-2 text-sm" data-testid="orch-agents">
        {projectWorks(rows, repos.map((v) => v.repo)).map((p) => (
          <li key={p.repo} className={`${ROW} first:border-t-0`} data-testid={`orch-agents-project-${short(p.repo)}`}>
            <div className="flex items-baseline justify-between gap-3 font-semibold">
              <span className="min-w-0 break-words">{short(p.repo)}</span>{" "}
              <span className="shrink-0 font-normal tabular-nums text-text-muted">{p.items.length ? `${p.items.length}개` : idleProjectText(repos.find((v) => v.repo === p.repo))}</span>
            </div>
            {p.items.map(({ agent, it }) => <AgentWork key={`${it.repo}#${it.number}#${it.url}#${it.step}`} it={it} agent={agent} />)}
          </li>
        ))}
        {idle.length > 0 && (
          <li className={`${ROW} space-y-1 text-text-muted first:border-t-0`} data-testid="orch-agents-idle">
            {idle.map((g) => (
              <p key={g.text} className="flex items-baseline justify-between gap-3">
                <span className="shrink-0">{g.text}</span>{" "}
                <span className="min-w-0 text-right">{g.agents.map((a) => AGENT_NAME[a]).join(" · ")}</span>
              </p>
            ))}
          </li>
        )}
      </ul>
    </Card>
  );
}

export function OrchAgentsNowPanel() {
  const { state } = useOrch();
  if (state.kind !== "ok") return <section aria-label="지금 일하는 AI" className="space-y-2"><h2 className={SECTION_TITLE}>지금 일하는 AI</h2><Card><StateNote kind={state.kind} /></Card></section>;
  return <ActiveAgentsCard repos={state.data.repos} />;
}

export function OrchRunsPanel({ pmChatUrl }: { pmChatUrl?: string } = {}) {
  const { state, reload, error } = useOrch();
  const latest = useRef({ state, error }); latest.current = { state, error };
  const [busy, setBusy] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  // 프로젝트 카드 접힘: 기본은 모두 펼침, 저장소별로 localStorage 에 기억 (읽기·쓰기 실패 시 기본값)
  const [collapsed, setCollapsed] = useState<string[]>([]);
  useEffect(() => { setCollapsed(readCollapsed(() => window.localStorage)); }, []);
  function toggleProject(repo: string) {
    setCollapsed((prev) => {
      const next = toggleCollapsed(prev, repo);
      writeCollapsed(() => window.localStorage, next);
      return next;
    });
  }
  async function refresh() {
    setBusy(true);
    try {
      // 캐시를 건너뛰고 새로 읽는다. 자기 응답이 실제로 반영됐고(반환값) 반영 뒤 상태도 정상일 때만 '방금 갱신'.
      const applied = await reload({ fresh: true });
      await new Promise((r) => setTimeout(r, 0)); // 상태 반영(렌더) 뒤 latest 를 읽기 위해 한 틱 양보
      const ok = applied && refreshSucceeded(latest.current);
      setFailed(!ok);
      if (ok) setUpdatedAt(Date.now());
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  const meta = updatedAt !== null ? `방금 갱신 ${formatKstTime(updatedAt)}`
    : state.kind === "ok" && state.data.generatedAt ? `${formatKstShort(state.data.generatedAt)} 갱신`
    : "실제 GitHub 기록 기준";
  return (
    <>
      <PageTitle title="AI Orchestrator" subtitle={meta} subtitleTestId={updatedAt !== null ? "orch-refreshed" : "orch-generated"} actions={<>
        <button type="button" onClick={refresh} disabled={busy} aria-label="새로고침" aria-busy={busy} title={busy ? "불러오는 중…" : "새로고침"} data-testid="orch-refresh" className={ICON_BUTTON}>
          <RefreshIcon className={`h-[18px] w-[18px] ${busy ? "motion-safe:animate-spin" : ""}`} />
        </button>
        {pmChatUrl && <a href={pmChatUrl} target="_blank" rel="noreferrer" className={PRIMARY_BUTTON}>PM에게 말하기</a>}
      </>} />
      <section aria-label="자동 진행 작업" className="space-y-3" data-testid="orch-runs">
        {failed && <p role="status" className="px-1 text-xs text-danger">새로고침 실패 · 잠시 후 다시</p>}
        {state.kind !== "ok" ? <Card><StateNote kind={state.kind} /></Card> : <>
          {state.data.repos.map((v) => <ProjectCard key={v.repo} v={v} open={!collapsed.includes(v.repo)} onToggle={() => toggleProject(v.repo)} />)}
        </>}
      </section>
    </>
  );
}

const BADGE_TONE: Record<PlanBadgeTone, string> = {
  ok: "bg-ok/10 text-ok",
  warn: "bg-warn/10 text-warn",
  danger: "bg-danger/10 text-danger",
  muted: "bg-unknown/10 text-text-muted",
};

function PlanCard({ p, canApprove, busy, armed, onArm, onApprove }: { p: PendingPlan; canApprove: boolean; busy: boolean; armed: boolean; onArm(): void; onApprove(): void }) {
  const badge = planReviewBadge(p.review);
  return (
    <div className={`${ROW} pb-1 text-sm`} data-testid={`orch-plan-${short(p.repo)}-${p.number}`}>
      <div className="flex items-start justify-between gap-2">
        <WorkName className="font-semibold">{p.name}</WorkName>
        <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${BADGE_TONE[badge.tone]}`}>{badge.tone === "ok" ? <CheckIcon className="h-3 w-3" /> : badge.revise ? <EditIcon className="h-3 w-3" /> : badge.tone === "danger" ? <AlertIcon className="h-3 w-3" /> : null}{badge.text}</span>
      </div>
      {p.goal !== p.name && <p className="mt-[3px] break-words text-xs text-text-muted">목표 · {p.goal}</p>}
      <p className="mt-[3px] text-xs tabular-nums text-text-muted">{short(p.repo)} #{p.number} · 스텝 {p.steps}개</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        {canApprove && (
          <button type="button" disabled={busy} onClick={armed ? onApprove : onArm}
            className={armed ? "inline-flex min-h-11 items-center rounded-xl bg-warn/15 px-3 text-[13px] font-semibold text-warn disabled:opacity-50" : BUTTON}>
            {busy ? "승인 중…" : armed ? "정말 시작할까요? 승인" : "승인"}
          </button>
        )}
        {canApprove && badge.revise && <span className="text-xs text-warn">감사에서 수정 필요 상태입니다</span>}
        <a href={p.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-[13px] font-semibold text-accent">계획 보기</a>
      </div>
    </div>
  );
}

/** PM 브리핑 탭: orch:go 전의 '[plan]' Issue와 계획 감사 결과. 관리자는 2단계 탭으로 승인(orch:go). */
export function OrchPlansPanel() {
  const { state, reload } = useOrch();
  const session = useSession();
  const [armed, setArmed] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  if (state.kind !== "ok") return null; // OrchDecisionsPanel shows the loading / error note
  const plans = state.data.repos.flatMap((v) => v.plans ?? []);
  const repos = state.data.repos;
  const broken = repos.flatMap((v) => v.brokenPlans ?? []);
  const hidden = repos.reduce((n, v) => n + (v.plansHidden && v.plansHidden > 0 ? v.plansHidden : 0), 0);
  const errors = state.data.repos.filter((v) => v.plansError);
  const canApprove = session.role === "admin" && state.data.canWrite;

  async function approve(p: PendingPlan) {
    const key = `${p.repo}#${p.number}`;
    setBusy(key); setMsg(null);
    try {
      const r = await fetch("/api/orch", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", ...csrfHeaders() }, body: JSON.stringify({ action: "approve", repo: p.repo, issue: p.number, hash: p.hash }) });
      const res = approveMessage(r.status, await r.json().catch(() => null));
      setMsg(res.text);
      if (res.ok) await reload({ fresh: true });
    } catch { setMsg("승인 실패 · 네트워크 오류"); }
    finally { setBusy(null); setArmed(null); }
  }

  const status = msg && <p role="status" className={STATUS_BOX}>{msg}</p>;
  const errorLines = errors.map((v) => <p key={v.repo} className="text-xs text-danger">{short(v.repo)} 계획 불러오기 실패 · {v.plansError}</p>);
  // 읽지 못한 계획·상한에 가려진 계획: 이른 return 갈래와 본문이 같은 줄을 쓴다. 깨진 계획은 제목 옆 숫자에 세지 않는다.
  const brokenLines = broken.map((b) => (
    <div key={`${b.repo}#${b.number}`} className={`${ROW} pb-1 text-sm`} data-testid={`orch-broken-plan-${short(b.repo)}-${b.number}`}>
      <div className="flex items-start justify-between gap-2">
        <WorkName className="font-semibold">{b.name}</WorkName>
        <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${BADGE_TONE.danger}`}><AlertIcon className="h-3 w-3" />형식 오류</span>
      </div>
      <p className="mt-[3px] break-words text-xs tabular-nums text-text-muted">{short(b.repo)} #{b.number} · {b.error}</p>
      <p className="mt-[3px] text-xs text-text-muted">Issue 본문의 계획을 고쳐야 감사와 승인을 할 수 있어요</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <a href={b.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-[13px] font-semibold text-accent">계획 보기</a>
      </div>
    </div>
  ));
  const hiddenLines = state.data.repos.map((v) => {
    const text = hiddenPlansText(v.repo, v.plansHidden);
    if (!text) return null;
    return (
      <div key={v.repo} className={`${ROW} text-sm`} data-testid={`orch-plans-hidden-${short(v.repo)}`}>
        <p className="text-xs tabular-nums text-text-muted">{text}</p>
        <a href={`https://github.com/${v.repo}/issues?q=is%3Aissue+is%3Aopen+in%3Atitle+plan`} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-[13px] font-semibold text-accent">GitHub에서 보기</a>
      </div>
    );
  });
  const plansTitle = <h2 className={CARD_TITLE}>승인 대기 계획 <span className="font-medium tabular-nums text-text-muted">· {plans.length + hidden}</span></h2>;
  if (!plans.length) return <Card><div className="space-y-2" data-testid="orch-plans">{(broken.length > 0 || hidden > 0) && plansTitle}{status}{errorLines}{brokenLines}{hiddenLines}{!errors.length && plansEmpty(repos) && <p className="text-sm text-text-muted">승인 대기 계획 없음</p>}</div></Card>;
  return (
    <Card>
      <section aria-label="승인 대기 계획" className="space-y-2" data-testid="orch-plans">
        {plansTitle}
        {status}
        {errorLines}
        <div>
          {plans.map((p) => {
            const key = `${p.repo}#${p.number}`;
            return <PlanCard key={key} p={p} canApprove={canApprove} busy={busy !== null} armed={armed === key} onArm={() => { setArmed(key); setMsg(null); }} onApprove={() => approve(p)} />;
          })}
        </div>
        {brokenLines}
        {hiddenLines}
        {!canApprove && <p className="text-xs text-text-muted">{session.role !== "admin" ? "관리자 로그인에서만 승인할 수 있습니다." : "서버에 쓰기 토큰(ORCH_GITHUB_TOKEN)이 없어 승인할 수 없습니다."}</p>}
      </section>
    </Card>
  );
}

/** 카드 밖 구역 제목 (AI 사용량 · AI ON/OFF). */
const SECTION_TITLE = "px-1 text-lg font-[750] tracking-[-0.02em]";

/** PM 브리핑 탭: 사용자 판단이 필요한 작업만. */
export function OrchDecisionsPanel() {
  const { state } = useOrch();
  if (state.kind !== "ok") return <Card><section aria-label="엔진 결정 필요" className="space-y-2"><h2 className={CARD_TITLE}>엔진 · 결정 필요</h2><StateNote kind={state.kind} /></section></Card>;
  const repos = state.data.repos;
  const runs = decisionRuns(repos.flatMap((v) => v.runs));
  return (
    <Card>
      <section aria-label="엔진 결정 필요" data-testid="orch-decisions">
        <h2 className={CARD_TITLE}>엔진 · 결정 필요 <span className="font-medium tabular-nums text-text-muted">· {decisionsCountText(runs.filter((r) => r.needsUser).length, repos)}</span></h2>
        {runsReadLines(repos).map((t) => <p key={t} className="mt-2 text-xs text-danger">{t}</p>)}
        {runs.length > 0 && <div className="mt-2 -mb-3">{runs.map((r) => <RunCard key={`${r.repo}#${r.number}`} r={r} />)}</div>}
        {!runs.length && <p className="mt-2 text-sm text-text-muted">{decisionsEmptyText(repos)}</p>}
      </section>
    </Card>
  );
}

/** PM 브리핑 탭: 최근 주간 회고([retro], 매주 일요일 01:00). 요약·개선안·아이디어함 등록 번호와 원문 링크. */
export function OrchRetroPanel() {
  const { state } = useOrch();
  if (state.kind !== "ok") return null;
  const r = state.data.repos.map((v) => v.retro).find((x) => x) ?? null;
  const emptyText = retroEmptyText(state.data.repos);
  const retroFailed = state.data.repos.some((v) => v.retroError);
  return (
    <Card>
      <section aria-label="주간 회고" data-testid="orch-retro">
        <div className="flex items-start justify-between gap-2">
          <h2 className={CARD_TITLE}>주간 회고{r ? <span className="font-medium tabular-nums text-text-muted"> · {r.week}</span> : null}</h2>
          {r?.url && <a href={r.url} target="_blank" rel="noreferrer" className="shrink-0 text-xs font-medium text-accent">원문 보기</a>}
        </div>
        {!r ? <p className={`mt-2 text-sm ${retroFailed ? "text-danger" : "text-text-muted"}`}>{emptyText}</p> : <>
          {r.pending && <p className="mt-2 text-sm text-text-muted">작성 대기 중 (한도·일시정지가 풀리면 자동으로 씁니다)</p>}
          {r.summary && <p className="mt-2 whitespace-pre-line text-sm">{r.summary}</p>}
          {!r.dataEnough && <p className="mt-1.5 text-xs text-text-muted">데이터 부족 — 개선안은 참고만 합니다</p>}
          {r.proposals.length > 0 ? (
            <ol className="mt-2.5 space-y-1.5 text-sm" data-testid="orch-retro-proposals">
              {r.proposals.map((p, i) => <li key={i} className="flex gap-2"><span className="tabular-nums text-text-muted">{i + 1}.</span><span className="min-w-0">{p.title} <span className="text-xs text-text-muted">· {p.role}{p.priority === "now" ? " · 지금" : ""}</span></span></li>)}
            </ol>
          ) : !r.pending && <p className="mt-2 text-sm text-text-muted">이번 주는 개선할 병목이 없습니다.</p>}
          {r.ideas.length > 0 && <p className="mt-2 text-xs text-text-muted">아이디어함 등록: {r.ideas.map((n) => `#${n}`).join(", ")}</p>}
        </>}
      </section>
    </Card>
  );
}

/** AI 팀 탭: 스위치 한 벌을 등록된 모든 프로젝트에 한 번에 적용(POST scope all). 관리자 세션에서만 조작 가능. */
export function OrchSwitchesPanel() {
  const { state, reload } = useOrch();
  const session = useSession();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<SwitchMessage | null>(null);
  const aligning = useRef(false); // '모두 맞추기' 중복 실행 막기 (상태 갱신 전 두 번 눌러도 한 번만)
  const canEdit = session.role === "admin" && state.kind === "ok" && state.data.canWrite;
  const merged = state.kind === "ok" ? mergedSwitches(state.data.repos) : null;
  const value = merged?.value ?? null;
  const locked = !canEdit || busy !== null || !value;
  const differs = merged ? differsText(merged.differs) : null;

  async function postAll(key: SwitchKey, v: boolean): Promise<SwitchAllResponse> {
    try {
      const r = await fetch("/api/orch", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", ...csrfHeaders() }, body: JSON.stringify({ key, value: v, scope: "all" }) });
      return { status: r.status, body: await r.json().catch(() => null) };
    } catch { return { status: 0, body: null }; }
  }

  async function change(key: SwitchKey, v: boolean) {
    if (locked) return;
    setBusy(key); setMsg(null);
    try { setMsg(switchResultMessage(await postAll(key, v))); await reload({ fresh: true }); }
    finally { setBusy(null); }
  }

  async function alignAll() {
    if (locked || !value || !merged?.differs.length || aligning.current) return;
    aligning.current = true; setBusy("align"); setMsg(null);
    try { setMsg(alignResultMessage(await alignSwitches(value, merged.differs, postAll))); await reload({ fresh: true }); }
    finally { aligning.current = false; setBusy(null); }
  }

  return (
    <section aria-label="엔진 ON/OFF" className="space-y-2" data-testid="orch-switches">
      <h2 className={SECTION_TITLE}>AI ON/OFF</h2>
      {msg && <p role="status" className={`${STATUS_BOX} ${msg.tone === "warn" ? "text-warn" : ""}`} data-testid="orch-switch-msg">{msg.text}</p>}
      {differs && (
        <div className="flex items-center gap-2 px-1" data-testid="orch-switch-differs">
          <p className="min-w-0 flex-1 text-xs text-warn">{differs}</p>
          <button type="button" onClick={alignAll} disabled={locked} className={`${BUTTON} shrink-0`}>{busy === "align" ? "맞추는 중…" : "모두 맞추기"}</button>
        </div>
      )}
      {merged && merged.unreadable.length > 0 && <p className="px-1 text-xs text-text-muted" data-testid="orch-switch-unreadable">읽지 못함: {merged.unreadable.map(short).join(", ")}</p>}
      {state.kind !== "ok" ? <Card><StateNote kind={state.kind} /></Card> : (
        <div data-testid="orch-switch-card">
          <Card>
            <h3 className={CARD_TITLE}>모든 프로젝트</h3>
            <p className="mt-[3px] text-xs text-text-muted">등록된 모든 프로젝트에 한 번에 적용</p>
            {!value && <p className="mt-2 text-xs text-danger">스위치를 읽지 못했습니다</p>}
            <div className="mt-2">
              {/* 2.104.0: 주간 잠금은 AI 사용량 카드에서 이 목록 맨 위로 옮김(사용자 결정 12-18). */}
              {state.data.weeklyLock && <WeeklyLockControl lock={state.data.weeklyLock} canEdit={canEdit} onSaved={() => reload({ fresh: true })} />}
              {FLAG_KEYS.map((k) => {
                const on = value?.[k] ?? false;
                const label = !value ? "—" : k === "paused" ? (on ? "정지됨" : "운영 중") : on ? "ON" : "OFF";
                const active = !!value && (k === "paused" ? !on : on);
                return (
                  <div key={k} className={`flex items-center justify-between gap-3 ${ROW} py-2`}>
                    <div className="min-w-0"><p className="text-sm font-medium">{SWITCH_LABEL[k]}</p><div className="mt-[3px] space-y-px text-xs text-text-muted" data-testid={`orch-switch-hint-${k}`}>{switchHintLines(k).map((line) => <p key={line}>{line}</p>)}</div></div>
                    <button type="button" role="switch" aria-checked={active} aria-label={SWITCH_LABEL[k]} disabled={locked}
                      onClick={() => change(k, !on)}
                      className={`min-h-11 min-w-20 shrink-0 rounded-full px-3 text-[13px] font-semibold disabled:opacity-50 ${active ? "bg-accent text-white" : "bg-bg text-text-muted ring-1 ring-inset ring-border"}`}>
                      {busy === k ? "…" : label}
                    </button>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>
      )}
      {state.kind === "ok" && !canEdit && <p className="px-1 text-xs text-text-muted">{session.role !== "admin" ? "관리자 로그인에서만 바꿀 수 있습니다." : WRITE_UNCONFIGURED_TEXT}</p>}
    </section>
  );
}

function Bar({ label, w }: { label: string; w: UsageWindow | null }) {
  const p = w?.pct ?? null;
  const left = p === null ? null : Math.max(0, Math.round((100 - p) * 10) / 10);
  const color = p === null ? "bg-text-faint" : p >= 90 ? "bg-danger" : p >= 70 ? "bg-warn" : "bg-accent";
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="text-text-muted">{label}</span>
        <span className={`font-semibold tabular-nums ${p === null ? "text-text-muted" : ""}`}>{p === null ? "확인 불가" : `${p}% 사용 · ${left}% 남음`}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-border"><div className={`h-full rounded-full ${color}`} style={{ width: `${Math.min(100, p ?? 0)}%` }} /></div>
      <p className="text-[11px] tabular-nums text-text-muted">리셋 {w?.resetsAt ? formatKst(w.resetsAt) : "확인 불가"}</p>
    </div>
  );
}

/**
 * Claude 주간 사용량 잠금(엔진 2.103.0): 이 %에 닿으면 Claude·Codex 모두 새 작업을 멈춘다(하던 작업 하나는 끝냄).
 * 10단위만 고를 수 있고, 주간 한도가 초기화되면 엔진·화면 모두 다시 50%. 표시 값 = 저장 값(서버가 같은 규칙으로 계산).
 */
function WeeklyLockControl({ lock, canEdit, onSaved }: { lock: WeeklyLockView; canEdit: boolean; onSaved: () => Promise<unknown> | void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const id = useId();
  async function save(v: number) {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch("/api/orch", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", ...csrfHeaders() }, body: JSON.stringify({ action: "claude-cap", value: v }) });
      const j = (await r.json().catch(() => null)) as { ok?: boolean; cap?: number; error?: string } | null;
      setMsg(weeklyCapSaveText(r.ok, j, WRITE_UNCONFIGURED_TEXT));
      await onSaved();
    } catch { setMsg("저장 실패 · 네트워크 오류"); }
    finally { setBusy(false); }
  }
  const { state, hint } = weeklyLockLines(lock);
  return (
    <div className={`${ROW} py-2`} data-testid="weekly-lock">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="shrink-0 whitespace-nowrap text-sm font-medium" data-testid="weekly-lock-label">주간 잠금</label>
        {canEdit ? (
          // 2.106.2: 높이 40px(48px·44px도 높다는 사용자 12-18). 2.104.14: 아이폰 사파리는 기본 select 모양을 쓰면 min-height·padding을 무시해 얇은 알약이 됨 → 기본 모양을 끄고(appearance-none) 높이·화살표를 직접 그림.
          <span className="relative inline-flex shrink-0">
            <select id={id} className={`${FIELD.replace("w-full ", "")} h-10 min-w-28 appearance-none pr-9 leading-[2.5rem]`} value={lock.cap} disabled={busy} onChange={(e) => save(Number(e.target.value))} data-testid="weekly-lock-cap">
              {WEEKLY_CAP_STEPS.map((v) => <option key={v} value={v}>{v}%</option>)}
            </select>
            <svg aria-hidden="true" viewBox="0 0 16 16" className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M5 6.5 8 3.5l3 3M5 9.5l3 3 3-3" /></svg>
          </span>
        ) : <span className="text-sm font-semibold tabular-nums" data-testid="weekly-lock-cap-text">{lock.cap}%</span>}
      </div>
      <p className={`mt-[3px] text-[13px] ${lock.locked ? "font-medium text-danger" : ""}`} data-testid="weekly-lock-state">{state}</p>
      <p className="mt-2 rounded-lg bg-bg px-2.5 py-1.5 text-xs text-text-muted" data-testid="weekly-lock-hint">{hint}</p>
      {msg && <p role="status" className={`${STATUS_BOX} mt-2`}>{msg}</p>}
    </div>
  );
}

/** 상황판 전용 Codex 로그인(기기 코드). 승인될 때까지 interval 마다 서버에 확인을 요청한다(최대 15분). */
function CodexLiveLogin({ onDone }: { onDone: () => Promise<unknown> | void }) {
  const [step, setStep] = useState<{ kind: "idle" } | { kind: "code"; userCode: string; url: string } | { kind: "msg"; text: string }>({ kind: "idle" });
  const [busy, setBusy] = useState(false);
  const stop = useRef(false);
  useEffect(() => () => { stop.current = true; }, []);
  const post = async (body: unknown) => {
    const r = await fetch("/api/orch", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", ...csrfHeaders() }, body: JSON.stringify(body) });
    return (await r.json().catch(() => null)) as Record<string, unknown> | null;
  };
  async function start() {
    setBusy(true); stop.current = false;
    try {
      const s = await post({ action: "codex-login-start" });
      if (!s?.ok || typeof s.deviceAuthId !== "string" || typeof s.userCode !== "string" || typeof s.url !== "string") { setStep({ kind: "msg", text: `시작 실패 · ${String(s?.error ?? "알 수 없음")}` }); return; }
      setStep({ kind: "code", userCode: s.userCode, url: s.url });
      const wait = Math.max(3, Number(s.interval) || 5) * 1000;
      const until = Date.now() + 15 * 60_000;
      while (!stop.current && Date.now() < until) {
        await new Promise((res) => setTimeout(res, wait));
        if (stop.current) return;
        const p = await post({ action: "codex-login-poll", deviceAuthId: s.deviceAuthId, userCode: s.userCode });
        if (p?.ok && p.status === "done") { setStep({ kind: "msg", text: "연결됨 · Codex 사용량을 실시간으로 읽어요" }); await onDone(); return; }
        if (!p?.ok) { setStep({ kind: "msg", text: `연결 실패 · ${String(p?.error ?? "알 수 없음")}` }); return; }
      }
      if (!stop.current) setStep({ kind: "msg", text: "15분이 지나 코드가 만료됐어요 · 다시 시도" });
    } catch { setStep({ kind: "msg", text: "연결 실패 · 네트워크 오류" }); }
    finally { setBusy(false); }
  }
  return (
    <div className="space-y-2 rounded-xl bg-accent-dim px-3.5 py-2.5 text-[13px]" data-testid="codex-live-login">
      {step.kind === "code" ? <>
        <p>아래 주소를 열고 ChatGPT로 로그인한 뒤 코드를 넣어 승인하세요. 승인되면 자동으로 연결돼요.</p>
        <p className="text-lg font-semibold tracking-wider tabular-nums" data-testid="codex-live-code">{step.userCode}</p>
        <a href={step.url} target="_blank" rel="noreferrer" className={`inline-flex ${BUTTON}`}>승인 페이지 열기<ArrowRightIcon className="h-4 w-4" /></a>
      </> : <>
        <p className="text-text-muted">{step.kind === "msg" ? step.text : "Codex 사용량을 실시간으로 보려면 상황판 전용 Codex 로그인이 한 번 필요해요."}</p>
        <button type="button" onClick={start} disabled={busy} className={BUTTON} data-testid="codex-live-start"><KeyIcon className="h-4 w-4" />{busy ? "요청 중…" : "실시간 연결"}</button>
      </>}
    </div>
  );
}

/** AI 팀 탭: 구독 사용량 (계정 전체 기준, orch:usage 스냅샷). */
export function OrchUsagePanel() {
  const { state, reload } = useOrch();
  const session = useSession();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  // The forced read from 지금 확인: kept in case the follow-up GET (another server instance) still carries older values.
  const [forced, setForced] = useState<ClaudeLiveView | null>(null);
  const [forcedCodex, setForcedCodex] = useState<CodexLiveView | null>(null);
  if (state.kind !== "ok") return <section aria-label="AI 사용량" className="space-y-2"><h2 className={SECTION_TITLE}>AI 사용량</h2><Card><StateNote kind={state.kind} /></Card></section>;
  const polled = state.data.claudeLive ?? null;
  // Only until a GET generated after the forced read arrives; from then on the poll (good or failed) wins.
  const live = forced?.ok && state.data.generatedAt < forced.checkedAt ? forced : polled;
  const { usage: withClaude, claudeLive: isLive } = withClaudeLive(expireClaude(latestUsage(state.data.repos)), live);
  const polledCodex = state.data.codexLive ?? null;
  const codexLiveView = forcedCodex?.ok && state.data.generatedAt < forcedCodex.checkedAt ? forcedCodex : polledCodex;
  const { usage: u, codexLive: isCodexLive } = withCodexLive(withClaude, codexLiveView);
  const codexNeedsLiveLogin = codexLiveView ? !codexLiveView.ok && codexLiveView.needsLogin : false;
  const canCodexLogin = session.role === "admin" && state.data.canWrite && codexLiveView !== null;
  const refreshingNote = usageRefreshingNote(state.data.repos, { claudeLive: isLive, codexLive: isCodexLive });
  const canRefresh = session.role === "admin" && (state.data.canWrite || state.data.canRefreshUsage === true);

  async function refresh() {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch("/api/orch", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", ...csrfHeaders() }, body: JSON.stringify({ action: "refresh-usage" }) });
      const j = (await r.json().catch(() => null)) as { ok?: boolean; results?: { result: string }[]; error?: string; claudeLive?: ClaudeLiveView | null; codexLive?: CodexLiveView | null } | null;
      if (j?.claudeLive?.ok) setForced(j.claudeLive);
      if (j?.codexLive?.ok) setForcedCodex(j.codexLive);
      setMsg(usageRefreshMessage(r.ok, r.status, j));
      await reload({ fresh: true });
    } catch { setMsg("요청 실패 · 네트워크 오류"); }
    finally { setBusy(false); }
  }

  return (
    <section aria-label="AI 사용량" className="space-y-2" data-testid="orch-usage">
      <div className="flex items-center justify-between gap-2">
        <h2 className={SECTION_TITLE}>AI 사용량</h2>
        {canRefresh && <button type="button" onClick={refresh} disabled={busy} data-testid="usage-refresh" className={BUTTON}>{busy ? "요청 중…" : <><RefreshIcon className="h-4 w-4" />지금 확인</>}</button>}
      </div>
      {msg && <p role="status" className={STATUS_BOX}>{msg}</p>}
      {usageReadLines(state.data.repos).map((t) => <p key={t} className="px-1 text-xs text-danger">{t}</p>)}
      {u && refreshingNote && <p className="px-1 text-[11px] text-text-muted" data-testid="usage-refreshing">{refreshingNote}</p>}
      {!u ? <Card className="space-y-3"><p className="text-sm text-text-muted">{usageEmptyText(state.data.repos)}</p>{canCodexLogin && codexNeedsLiveLogin && <CodexLiveLogin onDone={() => reload({ fresh: true })} />}</Card> : <>
        <Card className="space-y-3">
          <h3 className={CARD_TITLE}>Claude <span className="text-xs font-normal tracking-normal text-text-muted">구독 전체 · 직접 대화 포함</span></h3>
          {u.claude ? <><Bar label="5시간" w={u.claude.fiveHour} /><Bar label="7일" w={u.claude.sevenDay} /></> : <p className="text-sm text-text-muted">확인 불가{u.claudeError ? ` · ${u.claudeError}` : ""}</p>}
          <p className="border-t border-border pt-2.5 text-[11px] tabular-nums text-text-muted" data-testid="usage-claude-checked">확인 {formatKst(u.claudeCheckedAt, "없음")}{isLive ? " · 실시간" : ""}{u.claude && u.claudeError ? ` · 이번 확인: ${u.claudeError}` : ""}</p>
        </Card>
        <Card className="space-y-3">
          <TitleWithBadge title="Codex" testId="codex-title">
            {u.codex.limited && <span className="min-w-0 break-words rounded-full bg-warn/10 px-2 py-0.5 text-xs font-medium text-warn" data-testid="codex-limited-badge">{u.codex.limitWhy === "login" ? "로그인 없음" : "한도 소진"} · Opus 대체 검수{u.codex.limitedUntil ? ` · ${formatKstShort(u.codex.limitedUntil, "")} 풀림` : ""}</span>}
          </TitleWithBadge>
          {u.codex.fiveHour || u.codex.weekly ? <><Bar label="5시간" w={u.codex.fiveHour} /><Bar label="주간" w={u.codex.weekly} /></> : <p className="text-sm text-text-muted">사용률 확인 불가</p>}
          {canCodexLogin && codexNeedsLiveLogin && <CodexLiveLogin onDone={() => reload({ fresh: true })} />}
          {u.codex.needsLogin && <p className="flex items-start gap-2 rounded-xl bg-warn/10 px-3.5 py-2.5 text-[13px] text-warn"><KeyIcon className="mt-0.5 h-4 w-4" /><span className="min-w-0">폰 로그인 필요 — GitHub Actions → codex-login → Run workflow 후 표시되는 코드로 승인</span></p>}
          <p className="border-t border-border pt-2.5 text-[11px] tabular-nums text-text-muted" data-testid="usage-codex-checked">확인 {formatKst(u.codex.checkedAt, "없음")}{isCodexLive ? " · 실시간" : ""}{u.codex.error && !u.codex.needsLogin ? ` · 이번 조회: ${u.codex.error}` : ""}{codexLiveView && !codexLiveView.ok && !codexLiveView.needsLogin ? ` · 실시간: ${codexLiveView.error}` : ""}</p>
        </Card>
      </>}
    </section>
  );
}

"use client";
// '구조' 탭: 맨 위는 엔진 흐름 그림(EngineFigure, 늘 펼쳐짐), 그 아래는 /api/architecture 로 읽은
// 다른 저장소의 구조 카드: docs/figure.json이 있으면 엔진과 같은 그림(FigureView), 없으면 안내 글. 카드는 기본 접힘, 펼침 상태는 localStorage 'orch.arch.open'.
import { useEffect, useId, useState, type ReactNode } from "react";
import { Card, PageTitle } from "@/components/ui";
import { ChevronIcon } from "@/components/icons";
import { useAuthedJson } from "@/components/live/useAuthedJson";
import { EngineFigure, FigureView } from "./EngineFigure";
import { readArchOpen, toggleArchOpen, writeArchOpen } from "@/lib/orch/archOpen";
import type { Figure } from "@/lib/orch/figure";

type ArchRepo = { repo: string; figure: Figure | null; error: string | null };
const short = (repo: string) => repo.split("/")[1] ?? repo;

/** 프로젝트 카드: 머리(이름 + 목적/상태 문구)가 접기 버튼, 내용은 카드 밖 아래에 펼친다 (카드 안 카드 없음). */
function ProjectCard({ id, name, note, noteTone, open, onToggle, children, testId }: {
  id: string; name: string; note: string; noteTone: "muted" | "danger"; open: boolean; onToggle: () => void; children: ReactNode; testId: string;
}) {
  const bodyId = `${useId().replace(/[^a-zA-Z0-9]/g, "")}-arch-body`;
  return (
    <section aria-label={`${name} 구조`} data-testid={testId} data-arch-id={id}>
      <Card className="py-1.5">
        <h2>
          <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={bodyId} data-testid="arch-toggle"
            className="flex min-h-11 w-full items-center gap-1.5 rounded-lg py-1.5 text-left">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-lg font-bold tracking-[-0.02em]">{name}</span>
              <span className={`block break-words text-xs ${noteTone === "danger" ? "text-danger" : "text-text-muted"}`} data-testid="arch-note">{note}</span>
            </span>
            <ChevronIcon className={`h-4 w-4 ${open ? "rotate-90" : ""}`} />
          </button>
        </h2>
      </Card>
      <div id={bodyId} hidden={!open} data-testid="arch-body" className="mt-4">
        {open && children}
      </div>
    </section>
  );
}

export function LiveArchitectureScreen() {
  const { state } = useAuthedJson<{ repos: ArchRepo[] }>("/api/architecture", (status, body) => {
    const j = body as { repos?: unknown } | null;
    return status === 200 && j && Array.isArray(j.repos) ? (j as { repos: ArchRepo[] }) : null;
  });
  const [sheet, setSheet] = useState<{ of: string; id: string } | null>(null);   // 판은 화면에 하나: 어느 그림(of)의 어느 칸(id)
  const sheetOf = (of: string) => ({ open: sheet?.of === of ? sheet.id : null, setOpen: (id: string | null) => setSheet(id ? { of, id } : null) });
  const [open, setOpen] = useState<string[]>([]);
  useEffect(() => { setOpen(readArchOpen(() => window.localStorage)); }, []);
  function toggle(id: string) {
    if (sheet?.of === id) setSheet(null);
    setOpen((prev) => {
      const next = toggleArchOpen(prev, id);
      writeArchOpen(() => window.localStorage, next);
      return next;
    });
  }
  return (
    <div className="space-y-3">
      <PageTitle title="구조" subtitle="단계를 누르면 규칙, 변경 유형을 누르면 분류 기준 표시" />
      <EngineFigure {...sheetOf("engine")} />
      {state.kind === "ok" ? state.data.repos.map((r) => {
        const f = r.figure;
        const note = r.error ? `구조 읽기 실패 · ${r.error}` : f ? (f.hint ?? f.title) : "구조 문서 없음(docs/figure.json)";
        const name = short(r.repo);
        return (
          <ProjectCard key={r.repo} id={r.repo} name={name} note={note} noteTone={r.error ? "danger" : "muted"} open={open.includes(r.repo)} onToggle={() => toggle(r.repo)} testId={`arch-project-${name}`}>
            {f ? <FigureView f={f} {...sheetOf(r.repo)} /> : <p className="text-[13px] text-text-muted">{r.error ? "구조 문서를 읽지 못했습니다." : "이 저장소에는 docs/figure.json 이 없습니다."}</p>}
          </ProjectCard>
        );
      }) : (
        <p className="px-1 text-xs text-text-muted" data-testid="arch-ext-state">
          {state.kind === "loading" ? "다른 프로젝트 구조를 불러오는 중입니다." : state.kind === "unconfigured" ? "엔진 연결이 설정되지 않아 다른 프로젝트는 표시하지 않습니다." : "다른 프로젝트 구조를 불러오지 못했습니다."}
        </p>
      )}
      {sheet && <div aria-hidden="true" className="h-[296px]" />}{/* 판에 가린 맨 아래까지 올려 볼 수 있게 */}
    </div>
  );
}

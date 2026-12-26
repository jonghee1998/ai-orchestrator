"use client";
// '구조' 탭의 그림: 흐름과 그 아래 공통 카드, 누르면 하단 탭 위에 뜨는 판. 엔진(EngineFigure)과 프로젝트(ProjectArchitecture)가 FigureView 하나를 같이 쓴다.
// 글과 차례는 모두 자료(figure.json)에서 온다. 여기서는 그리기만 한다.
import { Fragment, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Card } from "@/components/ui";
import { useAuthedJson } from "@/components/live/useAuthedJson";
import { keepFigure, layout, pathOf, rowSteps, type Box, type Figure, type FigureAnswer, type FigureHead, type FigureSection, type FigureStep, type FigureType, type SheetRow, type Who } from "@/lib/orch/figure";

const ICONS: Record<Who | "close" | "go", ReactNode> = {
  user: <><circle cx="12" cy="8" r="3.6" /><path d="M4.5 20.5c1.2-4 4.1-5.8 7.5-5.8s6.3 1.8 7.5 5.8" /></>,
  ai: <path d="M12 3.5c.9 5 3.5 7.6 8.5 8.5-5 .9-7.6 3.5-8.5 8.5-.9-5-3.5-7.6-8.5-8.5 5-.9 7.6-3.5 8.5-8.5z" />,
  app: <path d="M8.5 7l-5 5 5 5M15.5 7l5 5-5 5" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  go: <path d="M9 5.5l6.5 6.5L9 18.5" />,
};
const BACK: Record<Who, string> = { user: "bg-warn/10", ai: "bg-accent-dim", app: "bg-bg" };
const INK: Record<Who, string> = { user: "text-warn", ai: "text-accent", app: "text-text-muted" };
const EDGE = "ring-1 ring-inset ring-border";
const OFF = "border border-dashed border-text-faint/75";
const EASE = "transition-colors duration-[180ms] ease-out motion-reduce:transition-none";
const HOVER = "[@media(hover:hover)]:hover:brightness-[.97]";
const HEAD: Record<FigureHead[2], (x: number, y: number) => string> = {
  down: (x, y) => `M${x - 3.5} ${y - 4}L${x} ${y}L${x + 3.5} ${y - 4}`,
  up: (x, y) => `M${x - 3.5} ${y + 4}L${x} ${y}L${x + 3.5} ${y + 4}`,
  right: (x, y) => `M${x - 4} ${y - 3.5}L${x} ${y}L${x - 4} ${y + 3.5}`,
  left: (x, y) => `M${x + 4} ${y - 3.5}L${x} ${y}L${x + 4} ${y + 3.5}`,
};
const at = (b: Box): CSSProperties => ({ left: b.x, top: b.y, width: b.w, height: b.h });

function Icon({ name, className = "" }: { name: keyof typeof ICONS; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"
      className={`shrink-0 ${name === "close" ? "h-[18px] w-[18px]" : "h-[15px] w-[15px]"} ${className}`}>{ICONS[name]}</svg>
  );
}

/** 흐름 그림: 칸(단계·유형)은 버튼, 선은 뒤에 깔린 SVG. 폭이 바뀌면 다시 자리를 잡는다. */
function Flow({ f, sel, open, sheetId, onStep, onType }: { f: Figure; sel: string[]; open: string | null; sheetId: string; onStep: (id: string) => void; onType: (s: FigureSection, key: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const L = width ? layout(f, width) : null;
  const summary = f.sections.map((s) => pathOf(s, sel)?.summary).find(Boolean);
  const node = (section: FigureSection, s: FigureStep, b: Box) => {
    const id = s.id, path = pathOf(section, sel), skip = path?.skip.includes(id) ?? false, num = path?.num?.[id], on = open === id, off = s.off && !skip;
    return (
      <button key={id} type="button" data-id={id} data-testid="figure-step" onClick={() => onStep(id)} aria-controls={sheetId} aria-expanded={on} style={at(b)}
        aria-label={`${s.name}, ${f.who[s.who]}${s.on?.length ? `, ${s.on.map((k) => section.types.find((t) => t.key === k)?.name).join("·")}일 때` : ""}${s.off ? `, ${f.off}` : ""}${skip ? ", 건너뜀" : ""}`}
        className={`absolute flex flex-col justify-center whitespace-nowrap rounded-xl text-left tabular-nums ${EASE} ${HOVER} ${off ? `bg-bg-card px-[9px] ${OFF}` : `px-2.5 ${skip ? "" : BACK[s.who]}`} ${on ? "ring-2 ring-accent" : !off && (skip || s.who === "app") ? EDGE : ""} ${skip && !on ? "opacity-50" : ""}`}>
        <b className={`flex items-center gap-1.5 text-[14px] leading-[18px] ${skip || off ? "font-medium text-text-muted" : "font-[650]"}`}>
          {num ? <span className="grid h-[17px] w-[17px] shrink-0 place-items-center rounded-full bg-text text-[11px] font-bold leading-none text-white">{num}</span> : null}
          <Icon name={s.who} className={skip || off ? "text-text-muted" : INK[s.who]} />{s.name}
        </b>
        <small className={`text-[12px] leading-[15px] ${skip || off ? "text-text-muted" : "text-text/[.72]"}`}>{skip ? "건너뜀" : s.sub}</small>
      </button>
    );
  };
  /** 길을 고르는 구역의 유형은 눌러 둔 채로 남고, 나머지는 판만 연다. */
  const typeButton = (section: FigureSection, t: FigureType, b: Box) => {
    const on = sel.includes(t.key), here = !section.pick && open === t.key;
    return (
      <button key={t.key} type="button" data-id={t.key} data-testid="figure-type" onClick={() => onType(section, t.key)} aria-controls={sheetId} {...(section.pick ? { "aria-pressed": on } : { "aria-expanded": here })} style={at(b)}
        className={`absolute whitespace-nowrap rounded-xl border text-center ${EASE} ${HOVER} ${on ? "border-text bg-text text-white" : `bg-bg-card ${here ? "border-accent ring-1 ring-accent" : "border-border"}`}`}>
        <b className="block text-[14px] font-bold leading-[18px]">{t.name}</b>
        <small className={`block text-[11px] leading-[14px] ${on ? "text-white/80" : "text-text-muted"}`}>{t.sub}</small>
      </button>
    );
  };
  return (
    <>
      <div className="flex gap-3.5 text-[12px] text-text-muted">
        {(Object.entries(f.who) as [Who, string][]).map(([k, name]) => (
          <span key={k} className="flex items-center gap-[5px]"><i className={`grid h-[22px] w-[22px] place-items-center rounded-[7px] ${BACK[k]} ${INK[k]} ${k === "app" ? EDGE : ""}`}><Icon name={k} /></i>{name}</span>
        ))}
        {f.off && <span className="flex items-center gap-[5px]"><i className={`h-[22px] w-[22px] rounded-[7px] ${OFF}`} />{f.off}</span>}
      </div>
      <p role="status" data-testid="figure-summary" className="mb-2.5 mt-3 min-h-[19px] text-[13px] font-semibold">{summary}</p>
      <div ref={ref} data-testid="figure-flow" className="relative" style={{ height: L?.H }}>
        {L && (
          <>
            <svg width={L.W} height={L.H} aria-hidden="true" fill="none" strokeWidth={1.5} className="pointer-events-none absolute inset-0 overflow-visible stroke-text-faint">
              {L.lines.map((l, i) => (
                <Fragment key={i}><path d={l.d} />{l.head && <path d={HEAD[l.head[2]](l.head[0], l.head[1])} strokeLinecap="round" strokeLinejoin="round" />}</Fragment>
              ))}
            </svg>
            {L.heads.map((h) => (
              <div key={h.y} style={at(h)} className="absolute flex items-center justify-between whitespace-nowrap text-[12px] text-text-muted">
                <h3 className="text-[15px] font-[750] leading-5 text-text">{h.name}</h3><span>{h.note}</span>
              </div>
            ))}
            {L.groups.map((g) => (
              <div key={g.y} style={at(g)} className="absolute flex justify-between whitespace-nowrap rounded-2xl border border-border px-2.5 pt-[5px] text-[12px] leading-4 text-text-muted">
                <b className="font-[650] text-text">{g.name}</b><span>{g.note}</span>
              </div>
            ))}
            {f.sections.map((s) => s.flow.map((row) => row === "types"
              ? s.types.map((t) => typeButton(s, t, L.types.find((b) => b.key === t.key)!))
              : rowSteps(row).map((id) => node(s, s.steps.find((x) => x.id === id)!, L.box[id]))))}
            {L.cells.map((c) => (
              <span key={`${c.step} ${c.key}`} aria-hidden="true" style={at(c)}
                className={`absolute grid place-items-center rounded-lg text-[12px] ${EASE} ${!c.on ? "" : sel.length && !sel.includes(c.key) ? `bg-bg-card font-medium text-text-muted ${EDGE}` : "bg-text font-[650] text-white"}`}>
                {c.on ? c.name : <i className="h-[5px] w-[5px] rounded-full bg-text-faint/40" />}
              </span>
            ))}
          </>
        )}
      </div>
    </>
  );
}

/** 자료의 줄바꿈(\n)은 줄을 바꾼다. */
const broken = (text: string) => text.split("\n").map((l, i) => <Fragment key={i}>{i > 0 && <br />}{l}</Fragment>);

function SheetCell({ row }: { row: SheetRow }) {
  if (row.chips) return <dd className="flex flex-wrap gap-1 leading-5">{row.chips.map((c) => <span key={c} className="rounded-lg bg-text px-1.5 text-[12px] font-[650] leading-5 text-white">{c}</span>)}</dd>;
  if (row.text) return <dd className="leading-5"><b className="font-bold">{row.text}</b></dd>;
  return (
    <dd className="leading-5">
      <ul className="space-y-[7px]">
        {(row.list ?? []).map((l, i) => <li key={i} className="relative pl-[13px] before:absolute before:left-0 before:text-text-faint before:content-['–']">{broken(l)}</li>)}
      </ul>
    </dd>
  );
}

/** 그림 하나와 그 판. open은 판이 열린 칸. */
export function FigureView({ f, open, setOpen }: { f: Figure; open: string | null; setOpen: (id: string | null) => void }) {
  const [sel, setSel] = useState<string[]>([]);
  const [navHeight, setNavHeight] = useState(0);
  const root = useRef<HTMLDivElement>(null), sheet = useRef<HTMLElement>(null), sheetId = useId();
  const s = [...f.sections.flatMap((x) => [...x.types.map((t) => ({ ...t, id: t.key })), ...x.steps]), ...f.common.flatMap((c) => c.items)].find((x) => x.id === open);
  const buttonOf = (id: string) => root.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
  const show = (id: string) => setOpen(id === open ? null : id);
  function pick(section: FigureSection, key: string) {
    if (!section.pick) return show(key);
    const on = sel.includes(key);
    setSel(on ? sel.filter((k) => k !== key) : section.pick === "one" ? [key] : [...sel, key]);
    setOpen(on ? (open === key ? null : open) : key);
  }

  // 판은 하단 탭 바로 위에 뜬다. 탭 높이는 기기(홈 표시줄)마다 달라 재서 쓴다.
  useEffect(() => {
    const nav = document.querySelector<HTMLElement>('nav[aria-label="주 메뉴"]');
    if (!nav) return;
    const ro = new ResizeObserver(() => setNavHeight(nav.getBoundingClientRect().height));
    ro.observe(nav, { box: "border-box" });
    return () => ro.disconnect();
  }, []);
  // 판을 열면 맨 위부터 보이고, 누른 칸이 판에 가리면 보이는 곳까지 올린다.
  useEffect(() => {
    if (!open || !sheet.current) return;
    sheet.current.scrollTop = 0;
    const b = buttonOf(open)?.getBoundingClientRect(), top = sheet.current.getBoundingClientRect().top;
    if (b && (b.bottom > top - 16 || b.top < 12)) window.scrollBy({ top: b.bottom - top + 48, behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth" });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(null); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [open, setOpen]);

  return (
    <div ref={root} className="space-y-3 text-[14px] leading-[1.45] tracking-[-0.01em]">
      <section aria-label={f.title}>
        <Card className="!px-3 !py-3.5"><Flow f={f} sel={sel} open={open} sheetId={sheetId} onStep={show} onType={pick} /></Card>
      </section>
      {f.common.map((group) => (
        <section key={group.name} aria-label={group.name}>
          <Card className="!px-3 !pb-1 !pt-3.5">
            <h2 className="mb-1.5 px-1 text-[16px] font-[750] tracking-[-0.02em]">{group.name}</h2>
            {group.items.map((c) => (
              <button key={c.id} type="button" data-id={c.id} data-testid="figure-common" onClick={() => show(c.id)} aria-controls={sheetId} aria-expanded={open === c.id}
                className="flex min-h-12 w-full items-center gap-2 border-t border-border px-1 text-left tabular-nums [@media(hover:hover)]:hover:bg-bg">
                <b className="font-[650]">{c.name}</b><small className="ml-auto text-[12px] text-text-muted">{c.sub}</small><Icon name="go" className="text-text-faint" />
              </button>
            ))}
          </Card>
        </section>
      ))}
      <style>{"@keyframes figure-sheet-up{from{transform:translateY(24px)}}"}</style>
      <section ref={sheet} id={sheetId} data-testid="figure-sheet" hidden={!s} aria-live="polite" style={{ bottom: navHeight }}
        className="fixed inset-x-0 z-10 mx-auto max-h-[min(330px,52vh)] max-w-app animate-[figure-sheet-up_.2s_cubic-bezier(.16,1,.3,1)] overflow-y-auto overscroll-contain rounded-t-[18px] bg-bg-card pb-4 pl-4 pr-2 pt-1.5 shadow-[0_-1px_2px_rgba(17,20,24,.05),0_-8px_28px_rgba(17,20,24,.12)] motion-reduce:animate-none">
        {s && (
          <>
            <div className="flex items-center gap-2">
              <h2 className="text-[18px] font-[750] tracking-[-0.02em]">{s.name}</h2>
              <p className="flex-1 text-[12px] text-text-muted">{s.by}</p>
              <button type="button" aria-label="닫기" onClick={() => { setOpen(null); buttonOf(s.id)?.focus({ preventScroll: true }); }} className="grid h-11 w-11 shrink-0 place-items-center text-text-muted"><Icon name="close" /></button>
            </div>
            <dl className="grid grid-cols-[64px_1fr] gap-x-2 gap-y-[9px] pr-2">
              {s.sheet.map((r, i) => <Fragment key={i}><dt className="text-[12px] leading-5 text-text-muted">{r.name}</dt><SheetCell row={r} /></Fragment>)}
            </dl>
          </>
        )}
      </section>
    </div>
  );
}

/** open(판이 열린 칸)은 화면이 들고 있다: 판이 떠 있는 동안 화면 맨 아래에 여백을 두기 위해서다. */
export function EngineFigure({ open, setOpen }: { open: string | null; setOpen: (id: string | null) => void }) {
  const { state, error } = useAuthedJson<FigureAnswer>("/api/engine-figure", (status, body) => {
    const j = body as FigureAnswer | null;
    return status === 200 && j && (j.figure || j.error) ? j : null;
  }, undefined, { merge: (prev, next) => ({ data: keepFigure(prev, next), stale: false }) });
  if (state.kind === "loading") return <Card><p className="text-[13px] text-text-muted" data-testid="figure-state">엔진 구조를 불러오는 중입니다.</p></Card>;
  const figure = state.kind === "ok" ? state.data.figure : null;
  const why = error ?? (state.kind === "ok" ? state.data.error : state.kind === "error" ? state.detail : state.kind === "unconfigured" ? "서버 설정 없음" : "로그인 필요");
  if (!figure) return <Card><p className="text-[13px] text-danger" data-testid="figure-state">엔진 구조 읽기 실패 · {why}</p></Card>;
  return (
    <>
      {why && <p role="status" className="px-1 text-xs text-danger" data-testid="figure-state">지금은 못 읽음 · 마지막으로 읽은 내용</p>}
      <FigureView f={figure} open={open} setOpen={setOpen} />
    </>
  );
}

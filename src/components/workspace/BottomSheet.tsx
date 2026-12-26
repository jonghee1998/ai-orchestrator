"use client";
// 하단 탭 바로 위에 뜨는 판의 틀. 구조 탭(FigureView)과 프로젝트 탭(ProjectCards)이 같이 쓴다. 안의 글은 부르는 쪽이 채운다.
// 탭 높이는 기기(홈 표시줄)마다 달라 재서 쓰고, 열면 맨 위부터 보이며, 누른 칸이 판에 가리면 보이는 곳까지 올린다. Esc나 닫기로 닫힌다.
import { useEffect, useRef, useState, type ReactNode } from "react";

/** 판이 열려 있는 동안 화면 맨 아래에 두는 여백(판에 가려 마지막 칸이 안 보이지 않게). tall과 같은 높이. */
export const SHEET_GAP = "h-[min(440px,62vh)]";

const CLOSE = <path d="M6 6l12 12M18 6L6 18" />;

export function BottomSheet({ id, testId, open, onClose, anchor, tall, children }: {
  id: string; testId: string; /** 열린 칸의 이름표(닫혀 있으면 null). 칸이 바뀌면 판은 맨 위부터 다시 보인다. */ open: string | null; onClose: () => void;
  /** 열린 판이 가리지 않게 올려 보일 칸. */
  anchor?: () => HTMLElement | null | undefined;
  /** 목록이 긴 판(프로젝트 탭). */
  tall?: boolean;
  children: ReactNode;
}) {
  const [navHeight, setNavHeight] = useState(0);
  const sheet = useRef<HTMLElement>(null), where = useRef(anchor);
  where.current = anchor;
  useEffect(() => {
    const nav = document.querySelector<HTMLElement>('nav[aria-label="주 메뉴"]');
    if (!nav) return;
    const ro = new ResizeObserver(() => setNavHeight(nav.getBoundingClientRect().height));
    ro.observe(nav, { box: "border-box" });
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (open === null || !sheet.current) return;
    sheet.current.scrollTop = 0;
    const b = where.current?.()?.getBoundingClientRect(), top = sheet.current.getBoundingClientRect().top;
    if (b && (b.bottom > top - 16 || b.top < 12)) window.scrollBy({ top: b.bottom - top + 48, behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth" });
  }, [open]);
  useEffect(() => {
    if (open === null) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [open, onClose]);
  return (
    <>
      <style>{"@keyframes figure-sheet-up{from{transform:translateY(24px)}}"}</style>
      <section ref={sheet} id={id} data-testid={testId} hidden={open === null} aria-live="polite" style={{ bottom: navHeight }}
        className={`fixed inset-x-0 z-10 mx-auto ${tall ? "max-h-[min(440px,62vh)]" : "max-h-[min(330px,52vh)]"} max-w-app animate-[figure-sheet-up_.2s_cubic-bezier(.16,1,.3,1)] overflow-y-auto overscroll-contain rounded-t-[18px] bg-bg-card pb-4 pl-4 pr-2 pt-1.5 shadow-[0_-1px_2px_rgba(17,20,24,.05),0_-8px_28px_rgba(17,20,24,.12)] motion-reduce:animate-none`}>
        {open !== null && children}
      </section>
    </>
  );
}

/** 판 머리: 제목(+ 작은 글)과 닫기(44px). top이면 제목이 여러 줄이어도 닫기가 맨 위에 있다. */
export function SheetHead({ title, sub, onClose, top }: { title: string; sub?: string; onClose: () => void; top?: boolean }) {
  return (
    <div className={`flex gap-2 ${top ? "items-start" : "items-center"}`}>
      <h2 className={top ? "min-w-0 flex-1 break-words pt-[11px] text-[17px] font-[750] leading-[23px] tracking-[-0.02em]" : "text-[18px] font-[750] tracking-[-0.02em]"}>{title}</h2>
      {sub !== undefined && <p className="min-w-0 flex-1 text-[12px] text-text-muted">{sub}</p>}
      <button type="button" aria-label="닫기" onClick={onClose} className="grid h-11 w-11 shrink-0 place-items-center text-text-muted">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" className="h-[18px] w-[18px] shrink-0">{CLOSE}</svg>
      </button>
    </div>
  );
}

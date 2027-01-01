"use client";
// #81 — 브라우저 싱글턴. 모든 라이브 로더가 여기에 등록되고, refreshAll() 로 일괄 재검증한다.
import { useEffect, useRef } from "react";
import { createRefreshCenter, createSharedGet, type Loader } from "@/lib/refresh/center";
import { markExpired } from "./session";

export const refreshCenter = createRefreshCenter();
export const sharedGet = createSharedGet((input, init) => fetch(input, init), markExpired);

/** 로더를 전역 새로고침에 등록한다 (항상 최신 클로저를 호출). */
export function useRegisterRefresh(id: string, loader: Loader) {
  const ref = useRef(loader); ref.current = loader;
  useEffect(() => refreshCenter.register(id, () => ref.current()), [id]);
}

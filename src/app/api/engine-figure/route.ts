// 구조 탭의 엔진 흐름 그림 자료.
//   GET (read) → { figure | null, error | null }. 허브 engine-live 갈래의 engine/figure.json을 읽어 모양을 확인한 것.
// 갈래에서 읽은 것은 자료로만 다루고 실행하지 않는다. 못 읽으면 figure null과 까닭(error).
import { NextResponse } from "next/server";
import { requireRead, NOSTORE } from "../_auth";
import { FigureFormatError, type FigureAnswer } from "@/lib/orch/figure";
import { describeGitHubError, readFigure, readToken } from "@/lib/orch/github";

export const dynamic = "force-dynamic";
export const revalidate = 0;

async function answer(): Promise<FigureAnswer> {
  if (!readToken(process.env)) return { figure: null, error: "읽기 토큰 없음" };
  try {
    return { figure: await readFigure(process.env), error: null };
  } catch (e) {
    return { figure: null, error: e instanceof FigureFormatError ? e.message : describeGitHubError(e) };
  }
}

export async function GET(req: Request): Promise<Response> {
  return requireRead(req) ?? NextResponse.json(await answer(), { headers: NOSTORE });
}

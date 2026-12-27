// Other projects' structure figures for the 구조 tab.
//   GET (read) → { repos: [{ repo, figure | null, error | null }] } for every repo in ORCH_REPOS except the
//                dashboard's own (ORCH_SELF_REPO or SELF_REPO; the tab draws it from GET /api/engine-figure instead).
// figure = docs/figure.json; null with no error = the repo has no such file. One repo failing never hides the others.
import { NextResponse } from "next/server";
import { requireRead, NOSTORE } from "../_auth";
import { isSelfRepo } from "@/lib/orch/model";
import { dashboardRepos } from "@/lib/orch/registry";
import { FigureFormatError, type Figure } from "@/lib/orch/figure";
import { describeGitHubError, readProjectFigure, readToken } from "@/lib/orch/github";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export interface ArchitectureResult { repo: string; figure: Figure | null; error: string | null }

export async function GET(req: Request): Promise<Response> {
  const denied = requireRead(req);
  if (denied) return denied;
  const repos = dashboardRepos(process.env).filter((r) => !isSelfRepo(r, process.env));
  const hasToken = Boolean(readToken(process.env));
  const results: ArchitectureResult[] = await Promise.all(repos.map(async (repo) => {
    if (!hasToken) return { repo, figure: null, error: "읽기 토큰 없음" };
    try {
      return { repo, figure: await readProjectFigure(repo, process.env), error: null };
    } catch (e) {
      return { repo, figure: null, error: e instanceof FigureFormatError ? e.message : describeGitHubError(e) };
    }
  }));
  return NextResponse.json({ repos: results }, { headers: NOSTORE });
}

// 운영 배포(deploy.yml): main에 합칠 때마다 Vercel에 배포를 부르고, 실제 주소의 빌드 커밋(<meta name="orch-build">)이 이 커밋이나 그 뒤의 것으로 바뀌었는지 본다.
// 바뀌지 않으면 실행이 실패로 끝나고 허브의 [deploy] Issue(라벨 orch:deploy) 하나에 적는다. 바뀌면 열려 있던 그 Issue를 닫는다.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { client } from "./lib/github.mjs";

export const WAIT_MIN = 12;
const POLL_MS = 20_000, REQUEST_MS = 20_000, LABEL = "orch:deploy";

/** 실제 주소 HTML에 적힌 빌드 커밋. 없으면 null. */
export const buildOf = (html) => /<meta[^>]*name="orch-build"[^>]*content="([0-9a-f]{7,40})"/i.exec(html)?.[1] ?? null;

/** seen 빌드에 expect 커밋이 들어 있나. 같은 커밋이거나 main에서 그 뒤의 커밋이면 그렇다. */
export function includes(expect, seen, cwd = process.cwd()) {
  const git = (...a) => execFileSync("git", a, { cwd, stdio: "pipe", timeout: 60_000 });
  if (expect.startsWith(seen)) return true;
  try { git("fetch", "-q", "origin", "main"); git("merge-base", "--is-ancestor", expect, seen); return true; } catch { return false; }
}

/** 주소를 부르고 글을 받는다. 실패는 정해 둔 글로만 던진다: 이 글이 공개 Issue에 적히는데, 원래 오류 글에는 비밀인 Deploy Hook 주소가 들어 있을 수 있다. */
export async function call(to, init) {
  let status;
  try {
    const r = await fetch(to, { ...init, signal: AbortSignal.timeout(REQUEST_MS) });
    if (r.ok) return await r.text();
    status = r.status;
  } catch (e) { throw new Error(e.name === "TimeoutError" ? "시간 초과" : "연결 실패"); }
  throw new Error(`응답 ${status}`);
}

/** 배포를 부르고 실제 주소가 바뀔 때까지 기다린다. ask: 배포 부르기, build: 지금 빌드 커밋 읽기(못 읽으면 던지거나 null). → { ok, line } */
export async function deploy({ url, expect, ask, build, has = includes, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const want = expect.slice(0, 7), until = now() + WAIT_MIN * 60_000;
  try { await ask(); } catch (e) { return { ok: false, line: `배포를 부르지 못함(${want}): ${e.message}` }; }
  for (let seen = null; ; await sleep(POLL_MS)) {
    seen = await build().catch(() => null);
    if (seen && has(expect, seen)) return { ok: true, line: `실제 주소 ${url} 가 ${seen.slice(0, 7)} 빌드로 바뀜 (요청 ${want})` };
    if (now() >= until) return { ok: false, line: `배포를 부르고(${want}) ${WAIT_MIN}분이 지나도 실제 주소 ${url} 빌드가 ${seen?.slice(0, 7) ?? "확인 안 됨"} — Vercel Deployments에서 빌드 실패인지 확인` };
  }
}

/** 결과를 [deploy] Issue 하나에 적는다: 실패면 새로 열거나 댓글, 성공이면 열린 것을 닫는다. */
export async function report(gh, { ok, line }) {
  const [issue] = await gh.req("GET", `/issues?labels=${encodeURIComponent(LABEL)}&state=open&per_page=1`);
  if (issue) await gh.req("POST", `/issues/${issue.number}/comments`, { body: ok ? `해결: ${line}` : line });
  else if (!ok) await gh.req("POST", "/issues", { title: "[deploy] 상황판 실제 주소가 최신 화면이 아님", body: line, labels: [LABEL] });
  if (issue && ok) await gh.req("PATCH", `/issues/${issue.number}`, { state: "closed" });
}

async function main({ VERCEL_DEPLOY_HOOK: hook, ORCH_PROD_URL: url, GITHUB_SHA: expect, GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_STEP_SUMMARY }) {
  const result = await deploy({
    url, expect,
    ask: async () => { if (!hook) throw new Error("VERCEL_DEPLOY_HOOK 시크릿이 없음 (docs/ORCH_MANUAL.md '운영 배포')"); await call(hook, { method: "POST" }); },
    build: async () => buildOf(await call(`${url.replace(/\/$/, "")}/?orch-verify=${Date.now()}`, { headers: { "cache-control": "no-cache" } })),
  });
  console.log(result.line);
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `${result.line}\n`);
  if (!result.ok) process.exitCode = 1;
  await report(client(GITHUB_TOKEN, GITHUB_REPOSITORY), result);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main(process.env);

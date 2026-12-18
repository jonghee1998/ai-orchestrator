// 운영 배포 확인 (상황판 2.104.5). 계기 12-18: 새 화면(2.104.0)을 합쳤는데 '10개마다 배포' 규칙 때문에
// 실제 주소에는 옛 화면이 남았고, 화면 테스트는 CI 안에서 새로 빌드한 화면만 봐서 아무도 몰랐다.
//   screen-changed  — 마지막 배포(태그 prod-deployed) 뒤 화면 파일이 바뀌었으면 'true' 출력 (deploy.yml이 바로 배포)
//   wait            — 배포 요청 뒤 실제 주소의 빌드 커밋(<meta name="orch-build">)이 EXPECT 이후가 될 때까지 기다림
//   drift           — 실제 주소 빌드 커밋과 main 사이에 화면 변경이 30분 넘게 남아 있으면 알림 (health.yml)
// 실패·어긋남은 허브의 [deploy] Issue(라벨 orch:deploy) 하나에 적고, 맞으면 그 Issue를 닫는다.
import { execFileSync } from "node:child_process";

/** 화면(상황판 앱) 빌드에 들어가는 파일. 엔진(scripts/·.github/)·문서만 바뀐 건 10개마다 배포 그대로. 한 곳에서만 정한다.
 *  docs/projects.json은 src/lib/orch/registry.ts가 빌드 때 묶어 상황판 프로젝트 목록을 만드므로 화면 파일이다
 *  (src/ 밖에서 빌드에 들어가는 파일이 새로 생기면 여기와 deploy-workflow.test의 '빌드 입력 전수' 검사가 같이 잡는다). */
export const SCREEN_PATH_RE = /^(src\/|public\/|docs\/projects\.json$|next\.config\.mjs$|tailwind\.config\.ts$|postcss\.config\.mjs$|package(-lock)?\.json$|tsconfig\.json$)/;
/** GitHub compare API가 돌려주는 바뀐 파일 수 상한. 이만큼 왔으면 목록이 잘렸을 수 있다. */
export const COMPARE_FILES_CAP = 300;
export const DEPLOY_LABEL = "orch:deploy";
export const DRIFT_GRACE_MIN = 30;

export const screenFiles = (files) => files.filter((f) => SCREEN_PATH_RE.test(f));

/** 실제 주소 HTML에서 빌드 커밋을 읽는다. 없으면 null (이 표시가 생기기 전 빌드). */
export function buildFromHtml(html) {
  const m = /<meta[^>]*name="orch-build"[^>]*content="([0-9a-f]{7,40})"/i.exec(html) ?? /<meta[^>]*content="([0-9a-f]{7,40})"[^>]*name="orch-build"/i.exec(html);
  return m ? m[1] : null;
}

/** 화면 파일을 바꾼 커밋만 고른다(엔진·문서만 바꾼 커밋의 오래된 시각으로 유예 30분을 재지 않게). */
export const screenCommits = (commits) => commits.filter((c) => screenFiles(c.files ?? []).length > 0);

/** 화면 변경이 남은 커밋 중 가장 오래된 것이 몇 분 지났는지. 남은 게 없으면 null. */
export function driftMinutes(commits, now = Date.now()) {
  const times = commits.map((c) => Date.parse(c.date)).filter(Number.isFinite);
  return times.length ? Math.floor((now - Math.min(...times)) / 60000) : null;
}

// 화면 변경이 얼마나 밀렸는지 판정. inspected = 파일까지 본 커밋(최근 것부터 최대 100개),
// listed = 비교 결과에 나온 커밋 전체(날짜만), total = 밀린 커밋 총수,
// filesCapped = 비교 결과의 파일 목록이 상한(300개)에 닿아 잘렸을 수 있음.
// 못 본 오래된 커밋에 화면 변경이 있을 수 있으면(잘림) 본 것 중 가장 오래된 날짜를 최소 나이로 쓰고,
// 나이를 끝내 모르면 "모름"으로 경고한다 — 절대 "다 배포됨"으로 닫지 않는다.
export function driftAge({ changedCount, inspected, listed = [], total, filesCapped = false, now = Date.now() }) {
  const truncated = (total ?? listed.length) > inspected.length;
  const fromCommits = screenCommits(inspected);
  if (!changedCount && !fromCommits.length) {
    // 파일 목록도 잘렸고 커밋도 다 못 봤으면 화면 변경이 없다고 말할 수 없다.
    if (filesCapped && truncated) return { mins: null, stale: true, unknown: true, truncated: true };
    return { mins: null, stale: false, unknown: false, truncated: false };
  }
  let mins = driftMinutes(fromCommits, now);
  if (mins === null && truncated) mins = driftMinutes(listed.length ? listed : inspected, now);
  const unknown = mins === null;
  return { mins, stale: unknown || mins > DRIFT_GRACE_MIN, unknown, truncated };
}

/** GitHub 파일 항목에서 경로를 모두 뽑는다: 새 경로(filename)와 이름 바꾼 옛 경로(previous_filename). */
export function changedPaths(files) {
  const out = [];
  for (const f of files ?? []) {
    if (f?.filename) out.push(f.filename);
    if (f?.previous_filename) out.push(f.previous_filename);
  }
  return out;
}

/** `git diff --name-only -z` 출력(NUL 구분)을 경로 배열로. */
export function parseNameOnlyZ(out) {
  return out ? out.split("\0").filter(Boolean) : [];
}

const git = (...a) => gitOpts({}, ...a);
const gitOpts = (opts, ...a) => execFileSync("git", a, { encoding: "utf8", ...opts }).trim();

async function gh(path, init = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: "application/vnd.github+json", "content-type": "application/json", ...(init.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`GitHub ${res.status} ${path}`);
  return res.status === 204 ? null : res.json();
}

async function prodUrl(repo) {
  if (process.env.ORCH_PROD_URL) return process.env.ORCH_PROD_URL;
  const r = await gh(`/repos/${repo}`);
  return r.homepage || null;
}

async function liveBuild(url) {
  try {
    const res = await fetch(`${url.replace(/\/$/, "")}/?orch-verify=${Date.now()}`, { headers: { "cache-control": "no-cache" } });
    return res.ok ? buildFromHtml(await res.text()) : null;
  } catch { return null; }
}

async function report(repo, ok, text) {
  const open = await gh(`/repos/${repo}/issues?labels=${encodeURIComponent(DEPLOY_LABEL)}&state=open&per_page=1`);
  const issue = open[0];
  if (ok) {
    if (issue) {
      await gh(`/repos/${repo}/issues/${issue.number}/comments`, { method: "POST", body: JSON.stringify({ body: `해결: ${text}` }) });
      await gh(`/repos/${repo}/issues/${issue.number}`, { method: "PATCH", body: JSON.stringify({ state: "closed" }) });
    }
    return;
  }
  if (issue) await gh(`/repos/${repo}/issues/${issue.number}/comments`, { method: "POST", body: JSON.stringify({ body: text }) });
  else await gh(`/repos/${repo}/issues`, { method: "POST", body: JSON.stringify({ title: "[deploy] 상황판 실제 주소가 최신 화면이 아님", body: text, labels: [DEPLOY_LABEL] }) });
}

async function main() {
  const mode = process.argv[2];
  const repo = process.env.GITHUB_REPOSITORY;
  if (mode === "screen-changed") {
    let files = [];
    try { files = parseNameOnlyZ(gitOpts({ maxBuffer: 256 * 1024 * 1024 }, "diff", "--name-only", "-z", "--no-renames", "prod-deployed", "HEAD")); } catch { files = []; }
    process.stdout.write(screenFiles(files).length ? "true" : "false");
    return;
  }
  const url = await prodUrl(repo);
  if (!url) { console.log("::warning::운영 주소를 모름(ORCH_PROD_URL·저장소 Website 없음) — 확인 건너뜀"); return; }
  if (mode === "wait") {
    const expect = process.env.EXPECT;
    const deadline = Date.now() + Number(process.env.WAIT_MIN ?? 12) * 60000;
    let seen = null;
    while (Date.now() < deadline) {
      seen = await liveBuild(url);
      if (seen) {
        if (expect.startsWith(seen) || seen.startsWith(expect)) break;
        try { git("fetch", "-q", "origin", seen); } catch {}
        try { git("merge-base", "--is-ancestor", expect, seen); break; } catch {}
      }
      await new Promise((r) => setTimeout(r, 20000));
    }
    const ok = Boolean(seen) && (() => { if (expect.startsWith(seen) || seen.startsWith(expect)) return true; try { git("merge-base", "--is-ancestor", expect, seen); return true; } catch { return false; } })();
    const line = ok ? `실제 주소 ${url} 가 ${seen.slice(0, 7)} 빌드로 바뀜 (요청 ${expect.slice(0, 7)})` : `배포 요청(${expect.slice(0, 7)}) 뒤 ${process.env.WAIT_MIN ?? 12}분이 지나도 실제 주소 ${url} 빌드가 ${seen ? seen.slice(0, 7) : "확인 안 됨"} — Vercel Deployments에서 빌드 실패인지 확인`;
    console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY) execFileSync("bash", ["-c", `echo "$0" >> "$GITHUB_STEP_SUMMARY"`, line]);
    await report(repo, ok, line);
    if (!ok) process.exit(1);
    return;
  }
  if (mode === "drift") {
    const seen = await liveBuild(url);
    if (!seen) { await report(repo, false, `실제 주소 ${url} 에서 빌드 표시(orch-build)를 못 읽음 — 옛 빌드이거나 사이트가 안 열림`); return; }
    const cmp = await gh(`/repos/${repo}/compare/${seen}...main`);
    const cmpFiles = cmp.files ?? [];
    const cmpPaths = changedPaths(cmpFiles);
    const filesCapped = cmpFiles.length >= COMPARE_FILES_CAP;
    let changed = screenFiles(cmpPaths);
    const listed = (cmp.commits ?? []).map((c) => ({ date: c.commit?.committer?.date }));
    const inspected = [];
    if (changed.length || filesCapped) {
      for (const c of (cmp.commits ?? []).slice(-100)) {
        const full = await gh(`/repos/${repo}/commits/${c.sha}`);
        inspected.push({ date: c.commit?.committer?.date, files: changedPaths(full.files) });
      }
    }
    if (!changed.length) changed = [...new Set(screenCommits(inspected).flatMap((c) => screenFiles(c.files)))];
    const age = driftAge({ changedCount: changed.length, inspected, listed, total: cmp.total_commits, filesCapped });
    if (age.stale) {
      const howLong = age.unknown ? "얼마나 밀렸는지 모른 채" : `${age.truncated ? "최소 " : ""}${age.mins}분째`;
      await report(repo, false, `실제 주소 ${url} 빌드 ${seen.slice(0, 7)} 뒤로 main에 ${changed.length ? `화면 변경 ${changed.length}개 파일이` : "화면 변경이 있는지(바뀐 파일이 너무 많아 목록이 잘림)"} ${howLong} 배포 안 됨${changed.length ? ` (예: ${changed.slice(0, 3).join(", ")})` : ""} — deploy 실행 기록 확인`);
      console.log(`::warning::화면 변경 ${changed.length}개가 ${howLong} 배포 안 됨`);
    } else if (changed.length) {
      console.log(`화면 변경 ${changed.length}개가 아직 ${age.mins}분 — ${DRIFT_GRACE_MIN}분 안이라 기다림`);
    } else {
      await report(repo, true, `실제 주소 빌드 ${seen.slice(0, 7)}에 화면 변경이 다 들어가 있음`);
      console.log(`실제 주소 빌드 ${seen.slice(0, 7)} — 남은 화면 변경 없음`);
    }
    return;
  }
  throw new Error(`알 수 없는 모드: ${mode}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });

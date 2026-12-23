// 토큰 점검 (엔진 2.23.2). 2026-12-11 08:49 허브 BOT_PAT이 시험장(orch-sandbox)에 Issue를 못 써 카나리가 403으로 죽었는데
// Actions 실패로만 남아 30분 동안 아무도 몰랐다. 그래서 토큰이 하는 쓰기를 부작용 없이 미리 찔러 보고, 만료가 다가오면 알린다.
//
// 쓰기 확인: 일부러 틀린 본문으로 POST 한다. GitHub은 권한을 본문 검사보다 먼저 보므로
//   422(본문 오류) = 권한 있음 · 401/403/404 = 권한 없음 · 그 밖 = 모름. 아무것도 만들어지지 않는다.
// 만료: PAT 응답 헤더 github-authentication-token-expiration (github.mjs client.expiry).

export const EXPIRY_WARN_DAYS = 14;
export const TOKEN_LABEL = "orch:token";
export const TOKEN_MARK = "<!-- orch-token-check -->";

/** 토큰이 쓰는 쓰기 세 가지와 그 확인 요청(틀린 본문). 사람에게 보일 이름은 fine-grained PAT 권한 이름. */
export const PROBES = [
  { perm: "Issues", path: "/issues", body: {} },
  { perm: "Pull requests", path: "/pulls", body: {} },
  { perm: "Contents", path: "/git/refs", body: { ref: "refs/heads/orch-token-probe", sha: "0000000000000000000000000000000000000000" } },
];

/** 한 확인 요청의 결과: "ok" | "missing" | "unknown". */
export function probeResult(status, rateLimited = false) {
  if (rateLimited) return "unknown";   // 2.100.7: GitHub 사용량 제한(403)은 권한 없음이 아니다
  if (status === 422) return "ok";
  if ([401, 403, 404].includes(status)) return "missing";
  return "unknown";
}

/** 저장소(gh가 가리키는 곳, 또는 repo를 주면 그 저장소)에 대한 쓰기 권한. 빠진 권한 이름 목록과 모르는 것. */
export async function probeWrite(gh, repo = null) {
  const missing = [], unknown = [];
  for (const p of PROBES) {
    let status, rateLimited = false;
    try {
      await gh.post(repo ? `/repos/${repo}${p.path}` : p.path, p.body);
      status = 200;   // 만들어졌다면(일어나면 안 됨) 권한은 있는 것
    } catch (e) {
      status = e.status;
      rateLimited = !!e.rateLimited;
    }
    const r = status === 200 ? "ok" : probeResult(status, rateLimited);
    if (r === "missing") missing.push(p.perm);
    else if (r === "unknown") unknown.push(`${p.perm}(${status ?? "연결 오류"})`);
  }
  return { missing, unknown };
}

/** "2027-02-22 00:00:00 UTC" 같은 헤더 값 → ms (못 읽으면 null). */
export function parseExpiry(v) {
  if (!v) return null;
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(String(v).trim());
  const ms = m ? Date.parse(`${m[1]}T${m[2]}Z`) : Date.parse(String(v));
  return Number.isFinite(ms) ? ms : null;
}

/** 알릴 문제 목록(없으면 []). */
export function tokenProblems({ repo, missing = [], unknown = [], expiry = null, nowMs = Date.now() }) {
  const out = [];
  if (missing.length) out.push(`\`BOT_PAT\`에 ${repo}의 ${missing.join("·")} 쓰기 권한이 없습니다. 토큰 설정(https://github.com/settings/personal-access-tokens)에서 이 토큰의 Repository access에 ${repo.split("/")[1]}를 넣고 Contents·Issues·Pull requests를 읽기·쓰기로 주세요.`);
  const exp = parseExpiry(expiry);
  if (exp != null) {
    const days = Math.floor((exp - nowMs) / 86_400_000);
    const day = new Date(exp).toISOString().slice(0, 10);
    if (exp <= nowMs) out.push(`\`BOT_PAT\`이 ${day}에 만료됐습니다. 새 토큰을 만들어 이 저장소의 Secret \`BOT_PAT\`에 넣어 주세요.`);
    else if (days < EXPIRY_WARN_DAYS) out.push(`\`BOT_PAT\`이 ${day}에 만료됩니다(${days}일 남음). 토큰 설정에서 Regenerate token으로 새로 만들고, 이 토큰을 쓰는 저장소마다 Secret \`BOT_PAT\`을 바꿔 주세요.`);
  }
  // 모르는 결과(5xx 등)는 알리지 않는다(일시 오류로 매번 Issue가 생기지 않게). 로그에만 남긴다.
  return out;
}

/**
 * 순찰용: 자기 저장소 토큰을 확인하고, 문제가 있으면 orch:token Issue 하나를 열거나 고치고, 없으면 닫는다.
 * Issue 쓰기 권한이 없으면 Issue를 못 여니 로그(::error::)만 남긴다 — 그때는 엔진 자체가 실패로 드러난다.
 */
export async function checkOwnToken({ gh, repo, log = console.log, nowMs = Date.now() }) {
  const { missing, unknown } = await probeWrite(gh);
  if (!gh.expiry) await gh.get("/labels?per_page=1", { own: true }).catch(() => null);   // 만료 헤더를 한 번 읽어 둔다
  const problems = tokenProblems({ repo, missing, unknown, expiry: gh.expiry, nowMs });
  if (unknown.length) log(`token check: 확인 못 함 ${unknown.join(", ")}`);
  // 기존 경고 Issue를 못 읽으면 "없음"으로 치지 않는다 — 열려 있는 것을 모른 채 하나 더 열지 않게(Codex #484).
  let open;
  try { open = (await gh.get(`/issues?labels=${encodeURIComponent(TOKEN_LABEL)}&state=open&per_page=10`)) ?? []; }
  catch (e) {
    for (const p of problems) console.log(`::error::토큰 점검: ${p}`);
    log(`token issue lookup failed, skip: ${e.message}`);
    return { problems, missing, unknown };
  }
  const mine = open.find((i) => !i.pull_request && String(i.body ?? "").includes(TOKEN_MARK));
  if (!problems.length) {
    // 확인 못 한 권한이 있으면 "고쳐짐"으로 치지 않는다 — 일시 오류로 경고를 닫았다 다시 열지 않게(Codex #484).
    if (mine && !unknown.length) await gh.patch(`/issues/${mine.number}`, { state: "closed" }).catch((e) => log(`token issue close failed: ${e.message}`));
    return { problems, missing, unknown };
  }
  for (const p of problems) console.log(`::error::토큰 점검: ${p}`);   // 줄 맨 앞이어야 Actions 주석으로 보인다(log 앞붙임 없이)
  if (missing.includes("Issues")) return { problems, missing, unknown };
  const body = `${TOKEN_MARK}\n엔진 순찰이 이 저장소의 \`BOT_PAT\`을 확인했습니다. 고치면 다음 순찰이 이 Issue를 닫습니다.\n\n${problems.map((p) => `- ${p}`).join("\n")}`;
  try {
    if (mine) { if (mine.body !== body) await gh.patch(`/issues/${mine.number}`, { body }); }
    else {
      try { await gh.post("/labels", { name: TOKEN_LABEL, color: "d93f0b", description: "엔진 토큰 점검" }); } catch (e) { if (e.status !== 422) throw e; }
      await gh.post("/issues", { title: "[토큰] BOT_PAT 점검 필요", body, labels: [TOKEN_LABEL] });
    }
  } catch (e) {
    log(`token issue failed: ${e.message}`);
  }
  return { problems, missing, unknown };
}

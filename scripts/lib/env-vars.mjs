// 설정표(docs/impact-map.json의 envDoc)와 예시 env에만 있고 어디서도 안 읽는 환경변수 이름을 찾는다. 값은 보지 않는다.
import fs from "node:fs";
import path from "node:path";

export const ENV_IGNORE = new Set(["GITHUB_TOKEN", "GITHUB_OUTPUT", "GITHUB_STEP_SUMMARY", "GITHUB_REPOSITORY", "GITHUB_ENV", "GITHUB_SHA", "GITHUB_REF", "GITHUB_BASE_REF", "GITHUB_HEAD_REF", "GITHUB_EVENT_PATH", "GITHUB_WORKSPACE", "GITHUB_RUN_ID", "GITHUB_ACTIONS", "NODE_ENV", "CI", "PATH", "HOME", "TZ", "PORT", "NEXT_RUNTIME", "VERCEL", "VERCEL_ENV", "VERCEL_URL", "PWD", "TMPDIR", "RUNNER_TEMP"]);

/**
 * 엔진 2.35.0: 허브 엔진 워크플로(engine-*.yml)가 프로젝트(호출한 저장소)의 Variables·Secrets에서 읽는 이름.
 * 프로젝트 저장소 파일에는 안 보여도 엔진이 읽으므로 '안 쓰는 이름'이 아니다.
 * 재발 방지: doc-sync.test가 허브 engine-*.yml에서 뽑은 이름과 이 목록이 같은지 확인한다(엔진이 새 이름을 읽기 시작하면 여기도 같이 늘어야 함).
 */
export const ENGINE_ENV = new Set(["BOT_PAT", "ORCH_ASK", "CLAUDE_CODE_OAUTH_TOKEN", "CODEX_AUTH_KEY", "ORCH_AUDIT_FIX", "ORCH_AUTO", "ORCH_CMD_LOCK", "ORCH_CODEX", "ORCH_CODEX_DEV", "ORCH_DAILY_PLANS", "ORCH_DRAFT", "ORCH_FABLE", "ORCH_JOIN_STEPS", "ORCH_LOW_EFFORT", "ORCH_GATHER", "ORCH_ONE_PR", "ORCH_OPUS", "ORCH_PARALLEL", "ORCH_PAUSED", "ORCH_RUN_CATCHUP", "ORCH_SHORT", "ORCH_SONNET", "ORCH_SPLIT_WRITE"]);

/** 판정하지 않는 이름(GitHub·실행기·화면 검사 기본값). 소비 쪽에서 빼므로 '안 쓰는 이름'에서도 뺀다. */
export const skippedEnv = (n) => ENV_IGNORE.has(n) || n.startsWith("GITHUB_") || n.startsWith("RUNNER_") || n.startsWith("SCREENS_") || n.startsWith("PW_APT_") || n.startsWith("NEXT_PHASE");

/** 예시 env 파일(.env.example 등)의 이름. 주석으로 꺼 둔 줄(# NAME=)도 예시로 센다. */
export function exampleEnv(text) {
  const out = new Set();
  for (const m of String(text ?? "").matchAll(/^[ \t]*#?[ \t]*(?:export[ \t]+)?([A-Z][A-Z0-9_]*)[ \t]*=/gm)) out.add(m[1]);
  return out;
}
export const EXAMPLE_ENV_RE = /(^|\/)\.env(\.[\w-]+)*\.(example|sample|template)$|(^|\/)\.dev\.vars\.example$/;

/** 텍스트에서 소비하는 환경변수 이름. kind: "workflow" | "code". */
export function envNames(text, kind) {
  const s = new Set();
  const res = kind === "workflow"
    ? [/\$\{\{\s*(?:secrets|vars)\.([A-Z][A-Z0-9_]*)\s*\}\}/g, /\b(?:secrets|vars)\.([A-Z][A-Z0-9_]*)\b/g]
    : [/process\.env\.([A-Z][A-Z0-9_]*)/g, /\benv\??\.([A-Z][A-Z0-9_]{2,})\b/g, /process\.env\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\]/g, /os\.environ(?:\.get)?[\[(]\s*["']([A-Z][A-Z0-9_]*)["']/g, /os\.getenv\(\s*["']([A-Z][A-Z0-9_]*)["']/g];
  for (const re of res) for (const m of text.matchAll(re)) s.add(m[1]);
  return [...s].filter((n) => !skippedEnv(n));
}

/** 설정표 첫 칸(`이름`으로 시작하는 칸)의 `이름` 들 — 한 칸에 `A`·`B`처럼 여럿 있어도 모두. */
export function documentedEnv(md) {
  const out = new Set();
  for (const m of md.matchAll(/^\|\s*(`[A-Z][A-Z0-9_]*`[^|]*)\|/gm)) for (const n of m[1].matchAll(/`([A-Z][A-Z0-9_]*)`/g)) out.add(n[1]);
  return out;
}

function walk(root, rel, out) {
  const d = path.join(root, rel);
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (["node_modules", ".git", ".next", ".test-build", "__pycache__", ".venv", "venv", ".wrangler", ".open-next"].includes(e.name)) continue;
    const r = path.join(rel, e.name);
    if (e.isDirectory()) walk(root, r, out);
    else out.push(r.split(path.sep).join("/"));
  }
  return out;
}

/** 저장소 전체에서 소비 이름 → 처음 본 파일. */
export function consumedEnv(root, cfg) {
  const found = new Map();
  for (const f of walk(root, ".github/workflows", [])) {
    if (!/\.ya?ml$/.test(f)) continue;
    for (const n of envNames(fs.readFileSync(path.join(root, f), "utf8"), "workflow")) if (!found.has(n)) found.set(n, f);
  }
  for (const dir of cfg.codeDirs ?? []) {
    for (const f of walk(root, dir, [])) {
      if (!/\.(m?[jt]sx?|py)$/.test(f) || /\.test\.|(^|\/)tests?\//.test(f)) continue;
      for (const n of envNames(fs.readFileSync(path.join(root, f), "utf8"), "code")) if (!found.has(n)) found.set(n, f);
    }
  }
  return found;
}

export function envViolations(root, cfg) {
  // 2.102.0: envDoc가 없는 저장소(시험장 등)에서 path.join(undefined)로 죽던 것 — 설정표가 없으면 이 확인만 건너뜀.
  if (!cfg.envDoc) return { missing: [], unused: [], skipped: true };
  const doc = path.join(root, cfg.envDoc);
  if (!fs.existsSync(doc)) return { missing: [[`(envDoc ${cfg.envDoc} 없음)`, ""]], unused: [] };
  const documented = documentedEnv(fs.readFileSync(doc, "utf8"));
  const used = consumedEnv(root, cfg);
  const allow = new Set(cfg.envIgnore ?? []);
  const missing = [...used].filter(([n]) => !documented.has(n) && !allow.has(n));
  const keep = (n) => used.has(n) || ENGINE_ENV.has(n) || skippedEnv(n) || (cfg.envExternal ?? []).includes(n);
  const unused = [...documented].filter((n) => !keep(n));
  // 엔진 2.35.0: 예시 env 파일에만 있고 어디서도 안 읽는 이름(지울 후보). 파일 위치는 저장소 어디든.
  const exampleOnly = [];
  for (const f of walk(root, ".", [])) {
    if (!EXAMPLE_ENV_RE.test(f)) continue;
    for (const n of exampleEnv(fs.readFileSync(path.join(root, f), "utf8"))) if (!keep(n) && !exampleOnly.some(([x]) => x === n)) exampleOnly.push([n, f]);
  }
  return { missing, unused, exampleOnly };
}

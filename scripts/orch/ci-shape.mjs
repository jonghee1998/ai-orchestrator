// 2.169.0 CI 모양 읽기: 저장소 CI가 전체 테스트를 여러 갈래(matrix의 shard)로 나눠 돌리는지.
// 그런 저장소는 전체 테스트가 길어서(퀀트: 한 러너에서 10분 넘음) 구현 AI가 끝내기 전에 전체를 다시 돌리면 Bash 제한(10분)에
// 걸려 끝까지 못 가고 시간만 쓴다. 엔진은 이 신호가 있을 때 구현 지시의 테스트 규칙을 'CI에 전체를 맡김'으로 바꾼다(core.testsRule).
// 2.258.1: PR마다 CI가 `npm test`를 도는 저장소도 같은 판단(fullTestsInCi). 허브는 만들 때마다 전체를 2.2번, 2분 23초 돌렸다(12-22~24 구현 24번).
// 계기: 퀀트 #658 2단계(12-22 16:10, 엔진 2.167.0 도구 시간): Claude 단계 15분 30초 중 `npm test` 한 번이 10분 00초(제한에서 끊김).
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { globRe } from "./data-files.mjs";

/** 명령 글에서 따옴표로 묶인 글자 · heredoc 본문(끝까지). 명령을 읽는 곳(ci-shape·tool-time·tools)이 함께 쓴다(2.242.0). */
export const QUOTED_RE = /'[^']*'|"(?:\\.|[^"\\])*"/g, HEREDOC_RE = /<<-?\s*['"]?\w+['"]?[\s\S]*$/;

/**
 * YAML에서 구조가 아닌 글을 지운다: 줄 전체 주석, 블록 글자(`run: |` 아래 더 들여쓴 줄), 따옴표 안 글, 줄 끝 주석.
 * 의존성 없이(엔진 스크립트는 설치 없이 돈다) shard 판단이 주석·명령 글에 속지 않게 하는 정도(2.169.0 검수 지적:
 * `# matrix: { shard: [1, 2] }`·run 명령 속 같은 글을 shard로 읽음).
 */
export function yamlStructure(text) {
  const out = [];
  let blockIndent = -1;   // 블록 글자를 연 줄의 들여쓰기(-1이면 블록 밖)
  for (const raw of String(text ?? "").split("\n")) {
    const ind = raw.length - raw.trimStart().length;
    if (blockIndent >= 0) {
      if (!raw.trim() || ind > blockIndent) continue;   // 블록 글자 안
      blockIndent = -1;
    }
    if (!raw.trim() || raw.trimStart().startsWith("#")) continue;
    const line = raw.replace(QUOTED_RE, "S").replace(/\s+#.*$/, "");
    if (/:\s*[|>][-+0-9]*\s*$/.test(line)) blockIndent = ind;
    out.push(line);
  }
  return out.join("\n");
}

/** 워크플로 글 하나에 matrix 아래 shard 키가 있는지(블록 모양·한 줄 모양 둘 다). 주석·블록 글자·따옴표 안은 보지 않는다. */
export function hasShardMatrix(text) {
  const t = yamlStructure(text);
  if (/^\s*(?:-\s+)?matrix\s*:\s*\{[^}\n]*\bshard\s*:/m.test(t)) return true;   // matrix: { shard: [1, 2, 3] }
  const lines = t.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(?:-\s+)?matrix\s*:\s*$/.exec(lines[i]);
    if (!m) continue;
    const ind = m[1].length;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      const li = l.length - l.trimStart().length;
      if (li <= ind) break;   // matrix 블록 끝
      if (/^\s*shard\s*:/.test(l)) return true;
    }
  }
  return false;
}

/** dir 저장소의 .github/workflows/*.yml|yaml 중 shard matrix가 있는 첫 파일 이름(없으면 null). 못 읽으면 null(예전 규칙). */
export function shardedFullTests(dir = ".") {
  const wf = path.join(dir, ".github", "workflows");
  let files = [];
  try { files = fs.readdirSync(wf).filter((f) => /\.ya?ml$/.test(f)).sort(); } catch { return null; }
  for (const f of files) {
    let text = "";
    try { text = fs.readFileSync(path.join(wf, f), "utf8"); } catch { continue; }
    if (hasShardMatrix(text)) return f;
  }
  return null;
}

/**
 * 워크플로 글이 PR마다 전체 테스트(`npm test`)를 조건 없이 도는가. **아는 모양일 때만 참** — 거르기·조건·다른 커밋을 받는 길을 하나씩 막는 대신, 모르는 열쇠가 하나라도 있으면
 * 아님으로 본다(그러면 예전처럼 작업 중에 전체를 돌린다). 잘못 참이라고 하면 전체 테스트가 어디에서도 안 돈다(2.258.1 올리기 전 검수 두 번).
 */
/** actions/checkout에 주어도 저장소 전체를 그대로 받는 열쇠. 나머지(sparse-checkout·filter·path 등)는 일부만 받거나 다른 곳에 둔다. */
const CHECKOUT_KEEP = /^(?:fetch-depth|fetch-tags|token|persist-credentials|submodules|lfs|clean|show-progress|set-safe-directory|ssh-key|ssh-known-hosts|ssh-strict|ssh-user)$/;
export function runsFullTestsOnPr(text) {
  const lines = yamlStructure(text).split("\n"), ind = (l) => l.length - l.trimStart().length;
  const on = lines.findIndex((l) => /^(on|S)\s*:/.test(l)), jobs = lines.findIndex((l) => /^jobs\s*:\s*$/.test(l));
  if (on < 0 || jobs < 0 || lines.some((l, i) => i !== on && ind(l) === 0 && !l.startsWith("-") && !/^(?:name|run-name|on|permissions|env|concurrency|jobs)\s*:/.test(l))) return false;   // 맨 위 열쇠도 아는 것만
  const end = lines.findIndex((l, i) => i > on && ind(l) === 0 && !l.startsWith("-")), trigger = lines.slice(on, end < 0 ? undefined : end), top = Math.min(...trigger.slice(1).map(ind));
  // `on: pull_request`, `on: [push, pull_request]`, 목록, 또는 아래에 아무것도 없는 `pull_request:`만
  const bare = /^(?:on|S)\s*:\s*(?:pull_request|\[(?:\s*\w+\s*,)*\s*pull_request\s*(?:,\s*\w+\s*)*,?\s*\])\s*$/.test(trigger[0])
    || (/:\s*$/.test(trigger[0]) && trigger.some((l, i) => i > 0 && ind(l) === top && /^\s*(?:-\s+pull_request|pull_request\s*:)\s*$/.test(l) && !(i + 1 < trigger.length && ind(trigger[i + 1]) > top)));
  if (!bare) return false;
  const key = (l) => /^\s*(?:-\s+)?([\w-]+)\s*:/.exec(l)?.[1];
  /** 잡 안의 checkout 단계들이 with로 준 열쇠. 무엇을 부르는지 못 읽는 단계(따옴표로 감싼 uses 등)의 with는 모르는 열쇠로 본다. */
  const checkouts = (job) => job.flatMap((l, i) => {
    const m = /^(\s*)-(\s+)/.exec(l); if (!m) return [];
    let b = i + 1; while (b < job.length && ind(job[b]) > m[1].length) b++;
    const step = job.slice(i, b), w = step.findIndex((x, k) => key(x) === "with" && (k === 0 || ind(x) === m[0].length));
    const uses = step.map((x) => /^\s*(?:-\s+)?uses\s*:\s*(\S*)/.exec(x)?.[1]).find((x) => x !== undefined) ?? "";
    if (w < 0 || /^(?!actions\/checkout@)[\w.-]+\/[\w./-]+@[\w./-]+$/i.test(uses)) return [];   // 이름을 읽은 다른 액션
    if (!/^actions\/checkout@/i.test(uses)) return [""];
    let e = w + 1; while (e < step.length && ind(step[e]) > m[0].length) e++;
    const inside = step.slice(w + 1, e), top = Math.min(...inside.map(ind));
    return inside.filter((x) => ind(x) === top).map((x) => key(x) ?? "");
  });
  return lines.some((l, i) => {
    if (i < jobs || !/^\s*(?:-\s+)?run\s*:\s*npm (?:run )?(?:test|t)\s*$/.test(l)) return false;
    if (i + 1 < lines.length && ind(lines[i + 1]) > /^\s*(?:-\s+)?/.exec(l)[0].length) return false;   // 명령이 다음 줄로 이어짐(`-- 이름`·`|| true`)
    let a = i; while (a > jobs && !(/^\s*-\s/.test(lines[a]) && (a === i || ind(lines[a]) < ind(l)))) a--;   // 이 단계의 시작(run보다 덜 들여쓴 '-')
    let b = i + 1; while (b < lines.length && ind(lines[b]) > ind(lines[a])) b++;
    let j = a; while (j > jobs && ind(lines[j]) > ind(lines[jobs + 1])) j--;
    let e = j + 1; while (e < lines.length && ind(lines[e]) > ind(lines[j])) e++;
    const at = ind(lines[j + 1]), inStep = ind(lines[a]) + /^\s*-\s+/.exec(lines[a])[0].length - ind(lines[a]);
    const job = lines.slice(j + 1, e), step = lines.slice(a, b);
    return !job.some((x) => /<<\s*:|(?:[:\-,[]\s*)[*&]\w/.test(x))   // 별칭(*이름·<<)이 가리키는 곳은 안 읽는다
      && !job.some((x) => /[:\-,[]\s*\{(?!\{)/.test(x.replace(/\$\{\{.*?\}\}/g, "")) || /^(?:ref|repository|S)$/.test(key(x) ?? ""))   // 한 줄 묶음·따옴표 열쇠는 속을 모름, ref·repository는 다른 커밋을 받음(다른 액션도)
      && !job.some((x) => /^\s*-\s*$/.test(x))   // '-'만 있는 줄로 시작하는 단계는 안 읽는다
      && checkouts(job).every((k) => CHECKOUT_KEEP.test(k))
      && job.filter((x) => ind(x) === at && !/^\s*-/.test(x)).every((x) => /^(?:name|runs-on|timeout-minutes|permissions|env|outputs|services|concurrency|steps)$/.test(key(x) ?? ""))
      && step.filter((x, k) => k === 0 || ind(x) === inStep).every((x) => /^(?:name|id|run|env|timeout-minutes)$/.test(key(x) ?? ""));
  });
}

const clean = (p) => path.posix.normalize(p).replace(/\/$/, "");
const under = (f, dir) => clean(dir) === "." || f === clean(dir) || f.startsWith(`${clean(dir)}/`);

/**
 * 관련 테스트 도구가 따라 하는 `npm test` 모양 — **통째로 이 글자 모양일 때만**. 셸 명령을 읽어 흉내 내던 것을 버렸다: 여섯 번의 검수에서 읽을 수 있다고 본 명령마다(동시 개수, 이름 없는 실행,
 * `;`, 앞에 붙은 echo·rm, 증분 빌드, 두 번 나눠 돌리기…) `npm test`와 다른 답이 나왔고, 틀리면 전체 테스트가 막힌 채 실패를 지나친다. 여기 없는 모양은 예전처럼 작업 중에 전체를 돌린다.
 *   node: `node [--experimental-strip-types] --test [--test-timeout=수] [--import ./파일.mjs] 이름…` 뒤에 저장소 스크립트(`&& node 파일.mjs 값…`)는 있어도 됨(관련 테스트와 상관없음)
 *         이름은 `*.test.mjs`·`*.test.js`로 끝나는 무늬(`**`는 따옴표 안에서만 — 따옴표가 없으면 셸이 `*`로 읽음)나 `$(find 폴더 -name "*.test.mjs" [! -name 이름] [| sort])`
 *   pytest: `python3 -m pytest -q [-n auto] 폴더`, 앞에 node 하나(`npm run 이름 &&`로 불러도 됨)
 *   빌드: `rm -rf D && tsc -p tsconfig.test.json && node … $(find D -name "*.test.js") …; result=$?; rm -rf D; exit $result`
 */
const DIR = String.raw`[\w.-]+(?:\/[\w.-]+)*`, TEST_NAME = String.raw`\*\.test\.m?js`;
const FIND = String.raw`\$\(find ${DIR} -name "${TEST_NAME}"(?: ! -name "?[\w.*-]+"?)*(?: \| sort)?\)`, GLOB = String.raw`(?:\.\/)?(?:[\w.-]+\/)*${TEST_NAME}`, QGLOB = String.raw`"(?:\.\/)?(?:(?:[\w.-]+|\*\*)\/)*${TEST_NAME}"|'(?:\.\/)?(?:(?:[\w.-]+|\*\*)\/)*${TEST_NAME}'`;
const NODE_CMD = String.raw`node((?: --experimental-strip-types)?) --test((?: --test-timeout=\d+)?(?: --import \.\/${DIR}\.mjs)?)((?: (?:${FIND}|${QGLOB}|${GLOB}))+)`;
const PY_CMD = String.raw`python3 -m pytest -q(?: -n auto)? (${DIR})`;
const NODE_ONLY = new RegExp(`^${NODE_CMD}(?: && node ${DIR}\\.mjs(?: [\\w.-]+)*)?$`), NODE_RUN = new RegExp(`^${NODE_CMD}$`), PY_ONLY = new RegExp(`^${PY_CMD}$`), NODE_PY = new RegExp(`^(?:npm run ([\\w:-]+)|(node .+)) && (${PY_CMD})$`);
const BUILT = new RegExp(`^rm -rf (${DIR}) && tsc -p tsconfig\\.test\\.json && (node .+); result=\\$\\?; rm -rf \\1; exit \\$result$`);

const words = (s) => s.trim().split(/\s+/).filter(Boolean);
/** NODE_CMD의 이름들 → 그 이름이 고르는 파일인지 보는 함수. */
function nodeNames(text) {
  const has = [...text.matchAll(new RegExp(`${FIND}|${QGLOB}|${GLOB}`, "g"))].map(([x]) => {
    if (!x.startsWith("$(")) { const re = globRe(clean(x.replace(/["']/g, ""))); return (f) => re.test(f); }
    const [, dir, yes, no] = /^\$\(find (\S+) -name (\S+?)((?: ! -name \S+?)*)(?: \| sort)?\)$/.exec(x), re = (g) => globRe(g.replace(/"/g, "")), not = [...no.matchAll(/! -name (\S+)/g)].map((m) => re(m[1])), name = (f) => f.split("/").at(-1);
    return (f) => under(f, dir) && re(yes).test(name(f)) && !not.some((r) => r.test(name(f)));
  });
  return (f) => has.some((h) => h(f));
}
const nodeCmd = (m) => ({ kind: "node", flags: [...words(m[1]), ...words(m[2])], has: nodeNames(m[3]) });

/**
 * 저장소의 `npm test`가 위의 아는 모양이면 무엇을 돌리는지, 아니면 null.
 * @returns {{kind: "node"|"pytest"|"build", flags?: string[], has?: (f: string) => boolean, out?: string}[]|null} 차례대로 하나씩 돈다
 */
export function testCommands(scripts) {
  const of = (name) => (typeof scripts?.[name] === "string" && scripts[`pre${name}`] === undefined ? scripts[name].trim() : null);   // npm은 `pre이름`을 먼저 돌린다
  const text = of("test"); if (text === null) return null;
  const pytest = (dir) => ({ kind: "pytest", has: (f) => under(f, dir) });
  let m = NODE_ONLY.exec(text); if (m) return [nodeCmd(m)];
  m = PY_ONLY.exec(text); if (m) return [pytest(m[1])];
  m = NODE_PY.exec(text); if (m) { const n = NODE_RUN.exec(m[1] ? of(m[1]) ?? "" : m[2]); return n && [nodeCmd(n), pytest(m[4])]; }
  m = BUILT.exec(text); if (!m || /^(?:node_modules|\.git|\.orch|\.\.?)(?:\/|$)|(?:^|\/)\.\.?(?:\/|$)/.test(m[1])) return null;
  const n = NODE_RUN.exec(m[2]);
  return n && !n[1] && n[3].trim().startsWith(`$(find ${m[1]} -name "*.test.js"`) ? [{ kind: "build", out: m[1] }, nodeCmd(n)] : null;
}

/**
 * 저장소가 pytest 설정을 따로 두었는가. 설정은 테스트 파일 이름·고르기(`-m 'not slow'`)·기준 폴더를 바꾸는데, 그것을 하나씩 읽어 흉내 내지 않고 있으면 도구를 쓰지 않는다.
 * 의존성 목록의 pytest는 괜찮다. 못 읽으면 있는 것으로 본다.
 */
const PY_CONFIG = /(?:^|\/)(?:\.?pytest\.(?:ini|toml)|pyproject\.toml|tox\.ini|setup\.cfg)$/;
export const setsPytest = (files, read) => files.filter((f) => PY_CONFIG.test(f)).some((f) => /pytest\.(?:ini|toml)$/.test(f) || /ini_options|pytest\s*["']?\s*[\].:=]/.test(read(f) ?? "ini_options"));

/** 빌드 설정(tsconfig.test.json)도 아는 모양인가: 명령이 지우는 폴더에 내놓고, 증분 빌드를 끄고(켜져 있으면 바뀐 것만 내놓는다), .ts·.tsx만 읽는다. 그 폴더에 커밋한 파일이 없어야 한다. */
function knownBuild(text, out, files) {
  let c; try { c = JSON.parse(text); } catch { return false; }
  const o = c?.compilerOptions ?? {};
  return clean(String(o.outDir ?? "")) === clean(out) && o.incremental === false && o.noEmit === false && !["composite", "tsBuildInfoFile", "emitDeclarationOnly", "outFile", "declarationDir"].some((k) => k in o) && !("files" in c) && !("references" in c)
    && Array.isArray(c.include) && c.include.length > 0 && c.include.every((x) => /\.tsx?$/.test(String(x))) && !files.some((f) => under(f, out));
}

/** 준비 단계가 적어 둔 이번 작업의 시작 커밋. 엔진 작업이 아니면 빈 글. */
export const startSha = () => { try { return fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", START_FILE), "utf8").trim(); } catch { return ""; } };

/**
 * dir 저장소의 `npm test`를 관련 테스트 도구가 그대로 흉내 낼 수 있는가. 도구도 이것을 보고, 아니면 돌리지 않는다.
 * 작업 중에는 시작 커밋의 저장소로 정한다(start) — 구현이 파일을 더해도 구현 전에 만든 훅과 뒤에 만드는 지시가 같은 답을 쓰게. 작업 중에 생긴 이름은 도구가 스스로 찾아 돌린다.
 */
export function canFollow(dir = ".", start = startSha()) {
  const git = (...a) => execFileSync("git", ["-c", "core.quotePath=false", ...a], { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
  let at = null; if (start) try { git("cat-file", "-e", `${start}^{tree}`); at = start; } catch { /* 이 저장소의 커밋이 아님 → 지금 파일로 */ }
  const read = (f) => { try { return at ? git("show", `${at}:./${f}`) : fs.readFileSync(path.join(dir, f), "utf8"); } catch { return null; } };
  try {
    const cmds = testCommands(JSON.parse(read("package.json"))?.scripts);
    if (!cmds) return false;
    const files = (at ? git("ls-tree", "-r", "--name-only", at) : git("ls-files", "--cached", "--others", "--exclude-standard")).split("\n"), config = read("tsconfig.test.json"), build = cmds.find((c) => c.kind === "build");
    return (build ? knownBuild(config, build.out, files) : true) && !(cmds.some((c) => c.kind === "pytest") && setsPytest(files, read));
  } catch { return false; }
}
/** 이 저장소에서 관련 테스트 도구를 쓰는가: 스위치가 켜져 있고 흉내 낼 수 있을 때. 지시·막는 글이 새 도구를 말하는 것도 이때만. */
export const usesRelated = (dir = ".", e = process.env, start = startSha()) => relatedOn(e) && canFollow(dir, start);

/** 2.258.1: 작업 중에는 관련 테스트만(ORCH_RELATED_TESTS, 기본 켬). off면 CI가 전체를 나눠 도는 저장소만 예전처럼. */
export const relatedOn = (e = {}) => { const v = String(e.ORCH_RELATED_TESTS ?? "").trim().toLowerCase(); return v === "" || v === "on" || v === "true" || v === "1"; };
/**
 * 전체 테스트를 CI에 맡겨도 되는 저장소면 그 워크플로 파일 이름, 아니면 null. 나눠 도는 저장소(shard)이거나, 2.258.1부터는 PR마다 `npm test`를 도는 저장소도.
 * 구현·고치기·미리 검수의 지시와 막기 훅이 모두 이것 하나로 정한다.
 */
export function fullTestsInCi(dir = ".", e = process.env, start = startSha()) {
  const shard = shardedFullTests(dir);
  if (shard || !usesRelated(dir, e, start)) return shard;
  const wf = path.join(dir, ".github", "workflows");
  let files = [];
  try { files = fs.readdirSync(wf).filter((f) => /\.ya?ml$/.test(f)).sort(); } catch { return null; }
  return files.find((f) => { try { return runsFullTestsOnPr(fs.readFileSync(path.join(wf, f), "utf8")); } catch { return false; } }) ?? null;
}

/** 준비 단계가 이번 작업의 시작 커밋을 적어 두는 파일 이름(RUNNER_TEMP 안, 엔진 폴더 옆). 관련 테스트 도구가 읽는다. */
export const START_FILE = "orch-start-sha";
/** 관련 테스트 도구 명령. 이 파일과 같은 엔진 폴더의 실제 경로라 지시·막는 글을 읽은 AI가 그대로 돌릴 수 있다. */
export const RELATED_CMD = `node "${fileURLToPath(new URL("./related-tests.mjs", import.meta.url))}"`;

const ROOT_DIRS = new Set(["tests", "test", ".", "./", "tests/", "test/", "./tests", "./tests/", "./test", "./test/"]);
/**
 * 파일·테스트를 지정한 인자인가. `파일::테스트[매개변수]`는 `::` 앞 경로만 본다(2.192.0 검수: `[`를 glob으로 봐 막았음).
 * glob(`tests/test_*.py`·`tests/*`)은 사실상 전체일 수 있어 파일로 치지 않는다(퀀트 테스트 파일은 모두 test_*.py).
 * 명령 치환(`$(git diff …)`)으로 만든 인자는 무엇인지 모르니 고른 것으로 본다(막지 않음 — 훅은 확실한 전체만 막는다).
 */
const fileArg = (w) => {
  if (w.dyn) return true;
  const t = w.text;
  if (!t || t.startsWith("-")) return false;
  const pathPart = t.split("::")[0];
  if (/[*?[]/.test(pathPart)) return false;
  return t.includes("::") || /\.(py|[cm]?[jt]sx?)$/.test(pathPart) || (pathPart.includes("/") && !ROOT_DIRS.has(pathPart));
};

/**
 * 2.192.0(검수 반영): 셸 명령을 조각(&&·||·;·&·줄바꿈·괄호로 나뉜 단순 명령)마다 낱말 목록으로 읽는다. 의존성 없이 딱 필요한 만큼:
 * 따옴표 안 글은 나누지 않고(따옴표는 벗김), `\` 줄 이음은 공백, heredoc 본문은 뺌, 내보내기(`> 파일`·`2>&1`)는 대상까지 뺌,
 * 파이프(`|`) 뒤는 그 조각에서 안 봄(tail 등 출력 다듬기), 명령 치환 `$(…)`·백틱은 안을 읽지 않고 그 낱말을 '모름(dyn)'으로 표시.
 * @returns {{words:{text:string,dyn:boolean}[]}[]}
 */
export function shellSegments(cmd) {
  // heredoc 본문 빼기: `<<EOF`·`<<-'EOF'`·`<<"EOF"`가 있는 줄 다음부터 구분자 줄까지
  const lines = String(cmd ?? "").split("\n");
  const kept = [];
  let delims = [];
  for (const line of lines) {
    if (delims.length) { if (line.replace(/^\t+/, "").trim() === delims[0]) delims.shift(); continue; }
    kept.push(line);
    for (const m of line.matchAll(/<<-?\s*(['"]?)([A-Za-z_][\w]*)\1/g)) delims.push(m[2]);
  }
  const src = kept.join("\n");
  const segs = [];
  let words = [], cur = null, piped = false, skipNext = false;
  const endWord = () => {
    if (cur && (cur.text !== "" || cur.quoted || cur.dyn)) {
      if (skipNext) skipNext = false;
      else if (!piped) words.push({ text: cur.text, dyn: cur.dyn });
    }
    cur = null;
  };
  const endSeg = () => { endWord(); if (words.length) segs.push({ words }); words = []; piped = false; skipNext = false; };
  const w = () => (cur ??= { text: "", dyn: false, quoted: false });
  for (let i = 0; i < src.length; i++) {
    const ch = src[i], nx = src[i + 1];
    if (ch === "\\") { if (nx === "\n") { endWord(); i++; continue; } w().text += nx ?? ""; i++; continue; }
    if (ch === "'") { const j = src.indexOf("'", i + 1); const k = j < 0 ? src.length : j; w().text += src.slice(i + 1, k); cur.quoted = true; i = k; continue; }
    if (ch === '"') {
      let k = i + 1;
      for (; k < src.length && src[k] !== '"'; k++) {
        if (src[k] === "\\" && k + 1 < src.length) { w().text += src[k + 1]; k++; continue; }
        if (src[k] === "$" && src[k + 1] === "(") { w().dyn = true; let d = 0; for (; k < src.length; k++) { if (src[k] === "(") d++; else if (src[k] === ")" && --d === 0) break; } continue; }
        w().text += src[k];
      }
      w().quoted = true; i = k; continue;
    }
    if (ch === "$" && nx === "(") { w().dyn = true; let d = 0, k = i + 1; for (; k < src.length; k++) { if (src[k] === "(") d++; else if (src[k] === ")" && --d === 0) break; } i = k; continue; }
    if (ch === "`") { const j = src.indexOf("`", i + 1); w().dyn = true; i = j < 0 ? src.length : j; continue; }
    if (ch === "#" && !cur) { const j = src.indexOf("\n", i); i = (j < 0 ? src.length : j) - 1; continue; }   // 주석
    if (ch === "\n" || ch === ";" || ch === "(" || ch === ")") { endSeg(); continue; }
    if (ch === "&") { if (nx === "&") i++; else if (src[i - 1] === ">" || nx === ">") { continue; } endSeg(); continue; }
    if (ch === "|") { if (nx === "|") { i++; endSeg(); continue; } endWord(); piped = true; continue; }
    if (ch === ">" || ch === "<") {
      // 앞에 붙은 숫자(2>)는 내보내기의 일부
      if (cur && /^\d+$/.test(cur.text) && !cur.quoted) cur = null; else endWord();
      while (src[i + 1] === ">" || src[i + 1] === "<") i++;
      if (src[i + 1] === "&") { i++; while (/[\d-]/.test(src[i + 1] ?? "")) i++; continue; }   // 2>&1
      skipNext = true; continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") { endWord(); continue; }
    w().text += ch;
  }
  endSeg();
  return segs;
}

const WRAPPERS = new Set(["timeout", "env", "nice", "time", "command", "exec", "nohup"]);
/** 조각 앞의 환경 변수 붙임(`X=1`)과 감싸기(`timeout 600`·`env`·`time` 등)를 건너뛴 자리. */
function cmdStart(ws) {
  let i = 0;
  for (;;) {
    while (i < ws.length && /^[A-Za-z_]\w*=/.test(ws[i].text)) i++;
    if (i < ws.length && WRAPPERS.has(ws[i].text)) {
      i++;
      while (i < ws.length && (ws[i].text.startsWith("-") || /^\d+[smhd]?$/.test(ws[i].text))) i++;   // timeout 600 · nice -n 5
      continue;
    }
    return i;
  }
}

/**
 * 2.227.0 [시간]: 저장소의 `npm test`가 pytest를 CPU 수만큼 나눠 돌리는가(`pytest … -n auto`·`-n 4`). 그러면 나눠 도는 도구(pytest-xdist)가 설치돼 있고
 * 테스트가 함께 돌아도 되는 것이 이미 확인된 저장소다. 못 읽거나 하나씩 돌리면 false.
 */
export function splitsPytest(dir = ".") {
  try {
    return shellSegments(String(JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"))?.scripts?.test ?? "")).some((seg) => {
      const a = seg.words.slice(cmdStart(seg.words)).map((x) => x.text), at = a.indexOf("pytest");
      if (at !== 0 && !(at === 2 && a[1] === "-m")) return false;
      return a.some((x, i) => i > at && (/^(?:-n|--numprocesses)=?(?:auto|logical|[2-9]|\d{2,})$/.test(x) || (/^(?:-n|--numprocesses)$/.test(x) && /^(?:auto|logical|[2-9]|\d{2,})$/.test(a[i + 1] ?? ""))));
    });
  } catch { return false; }
}

/** 엔진이 AI에게 보이는 파이썬 테스트 예(관련 파일·전체). 지시와 막는 글이 모두 이것을 쓴다. */
const pytestEx = (split, files = " tests/test_x.py") => `\`python3 -m pytest -q${split ? " -n auto" : ""}${files}\``;
const PYTEST_EXAMPLES = [" tests/test_x.py", ""];
export const PYTEST_SPLIT_RULE = "- 파이썬 테스트 나눠 돌리기(엔진 2.227.0): 이 저장소는 `npm test`가 pytest를 CPU 수만큼 나눠 돌린다. 관련 테스트 파일도 `-n auto`를 붙여 돌린다(예: `python3 -m pytest -q -n auto tests/test_x.py`). 출력(`-s`)이나 멈춰 보기(`--pdb`)가 필요할 때만 뺀다.";
/**
 * 2.227.0 [시간]: 구현·고치기·검수 지시의 파이썬 테스트 예를 나눠 돌리는 모양으로 바꾼다(저장소가 이미 그렇게 돌릴 때만, splitsPytest).
 * texts: 테스트를 돌리라고 시키는 엔진 문장들(core·case-check의 PYTEST_TEXTS). 하나라도 있으면 규칙을 한 번 붙이고, 그 문장 안의 예만 바꾼다 — 계획의 맥락·지시·완료 기준과 검수 지적에 같은 명령이 있어도 글자 그대로 둔다(#953 검수).
 * 계기: 12-23 퀀트에서 8분 넘은 구현 6번은 도구 시간이 3.8~9.2분이었고 거의 파이썬이었다(#738 2단계는 pytest 9번에 8분 57초). 지시의 예가 CPU 하나로 돌리는 모양이었다.
 * 잰 값(CPU 4개): tests/test_kr_ledger.py 57초 → 22초, 가벼운 파일은 0.5초쯤 늘어남.
 */
export function pytestRule(prompt, split, texts) {
  const p = String(prompt ?? "");
  if (!split) return p;
  const many = (t) => PYTEST_EXAMPLES.reduce((s, f) => s.split(pytestEx(false, f)).join(pytestEx(true, f)), t);
  const out = texts.reduce((s, t) => s.split(t).join(many(t)), p);
  return p.includes(PYTEST_SPLIT_RULE) || !texts.some((t) => p.includes(t)) ? p : `${out}\n\n${PYTEST_SPLIT_RULE}`;
}

/** 그 조각이 전체 테스트 명령인가. */
function fullSegment(ws) {
  const a = ws.map((x) => x.text);
  if (a[0] === "npm") {
    // npm은 `--` 뒤 인자를 test 스크립트의 마지막 명령 끝에만 붙인다 — 퀀트 `npm run test:node && python3 -m pytest … tests`에
    // `npm test -- tests/x.test.mjs`를 주면 앞 node 전체 + 파이썬 전체가 그대로 돈다. 그래서 인자와 상관없이 전체로 본다.
    // `--prefix 폴더`·`-C 폴더`(다른 패키지의 test)는 이 저장소 전체가 아니라 막지 않는다.
    let i = 1;
    while (i < a.length && a[i].startsWith("-")) { if (/^(--prefix|-C|--workspace|-w)$/.test(a[i])) return false; i++; }
    if (["test", "t", "tst"].includes(a[i])) return true;
    if (a[i] === "run" || a[i] === "run-script") { i++; while (i < a.length && a[i].startsWith("-")) i++; return a[i] === "test"; }
    return false;
  }
  const py = a[0] === "pytest" ? 1 : /^python(3(\.\d+)?)?$/.test(a[0]) && a[1] === "-m" && a[2] === "pytest" ? 3 : 0;
  if (py) {
    const args = ws.slice(py);
    // 테스트를 돌리지 않는 깃발(판 보기·도움말·모으기만)은 전체가 아니다
    if (args.some((x) => /^(--version|-V|--help|-h|--co|--collect-only|--fixtures|--markers)$/.test(x.text))) return false;
    // -k(이름으로 고르기)는 고른 테스트만 돈다 — `-k 이름`·`-k=이름`·`-k이름` 모두
    if (args.some((x) => /^-k/.test(x.text))) return false;
    // 값을 받는 깃발의 값은 파일로 치지 않는다(`-n 4`·`-m 표시`·`--junitxml 파일` 등)
    const vals = new Set(); args.forEach((x, i) => { if (/^-(m|n|p|c|o)$|^--(durations|maxfail|rootdir|deselect|ignore|tb|log-level|junitxml|junit-xml|basetemp|cov-report|confcutdir|cov)$/.test(x.text)) vals.add(i + 1); });
    return !args.some((x, i) => !vals.has(i) && fileArg(x));
  }
  if (a[0] === "node") {
    // `--test`는 스크립트 이름 앞(node 자신의 깃발)일 때만 — `node scripts/x.mjs --test`의 --test는 스크립트 인자
    let i = 1, test = -1;
    for (; i < a.length && a[i].startsWith("-"); i++) {
      if (a[i] === "--test") test = i;
      else if (/^(--import|--require|-r|--loader|--experimental-loader|--env-file|--test-reporter|--test-reporter-destination|--test-concurrency)$/.test(a[i])) i++;
    }
    if (test < 0) return false;
    const rest = ws.slice(test + 1);
    if (rest.some((x) => /^--test-name-pattern/.test(x.text))) return false;
    return !rest.some((x) => fileArg(x));
  }
  return false;
}

/**
 * 2.192.0 [시간]: 셸 명령이 저장소 전체 테스트를 돌리는지(돌리면 그 조각 글, 아니면 null).
 * 계기: 2.169.0으로 지시를 'CI에 전체를 맡김'으로 바꿨지만, 계획 맥락·완료 기준의 'npm test 통과'와 도구 규칙 줄 때문에 구현 AI가 계속 전체를 돌렸다
 * (12-21~23 claude-work 38개 중 전체 테스트 45분 — #679 Step 3 `node --test && python3 -m pytest` 9분 07초, #658 세 번 10분 제한에서 끊김;
 * CI는 같은 갈래 전체를 나눠 1.8~2.1분). 엔진 훅(tool-time.mjs guard)이 이런 명령을 막고 관련 테스트 파일만 돌리게 한다.
 * 전체로 보는 것: `npm test`·`npm run test`·`npm t`(인자와 상관없이), `pytest`·`python(3) -m pytest`(파일·`::` 인자가 없거나 뿌리 폴더·glob뿐일 때,
 * `-k`·판 보기·모으기만이면 아님), 스크립트 앞 `--test`인 `node --test`(파일 인자 없음, `--test-name-pattern`이면 아님).
 * 따옴표 안 글·heredoc 본문(커밋 메시지·SUMMARY 쓰기)은 명령으로 읽지 않는다(shellSegments).
 */
export function fullSuiteCommand(cmd) {
  if (typeof cmd !== "string" || !cmd.trim()) return null;
  for (const seg of shellSegments(cmd)) {
    const ws = seg.words.slice(cmdStart(seg.words));
    if (ws.length && fullSegment(ws)) return seg.words.map((x) => x.text).join(" ");
  }
  return null;
}

/** 2.192.0: 막을 때 구현 AI에게 보이는 글(훅 stderr). split(2.227.0): 저장소가 pytest를 나눠 돌리면 예도 그 모양. */
export const FULL_SUITE_BLOCK = (shardFile, split = false, related = relatedOn(process.env)) => related
  ? `엔진 2.192.0: 이 저장소는 CI(${shardFile || "워크플로"})가 전체 테스트를 같은 커밋에서 돌리므로, 이 작업(구현·고치기·검수)에서는 전체 테스트를 돌리지 않습니다(저장소 안내·계획이 npm test로 확인하라고 해도 이 규칙이 우선, 전체 확인은 CI가 함). \`${RELATED_CMD}\`이 이번에 바꾼 파일의 관련 테스트와 타입 검사를 골라 돌리고 실패만 보여 줍니다(기본). 하나만 볼 때는 파일 이름으로 — 예: ${pytestEx(split)}, \`node --test tests/x.test.mjs\`(\`npm test -- 파일\`은 저장소 test 스크립트 전체를 돌리므로 막힘). 타입 검사(\`npm run typecheck\`)는 그대로 돌려도 됩니다.`
  : `엔진 2.192.0: 이 저장소는 CI(${shardFile || "워크플로"})가 전체 테스트를 여러 갈래로 나눠 같은 커밋에서 돌리므로, 이 작업(구현·고치기·검수)에서는 전체 테스트를 돌리지 않습니다(저장소 안내·계획이 npm test로 확인하라고 해도 이 규칙이 우선, 전체 확인은 CI가 함). 바꾼 코드와 관련된 테스트 파일을 이름으로 돌리세요 — 예: ${pytestEx(split)}, \`node --test tests/x.test.mjs\`(\`npm test -- 파일\`은 저장소 test 스크립트 전체를 돌리므로 막힘). 타입 검사(\`npm run typecheck\`)는 그대로 돌려도 됩니다.`;

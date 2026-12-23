// 2.169.0 CI 모양 읽기: 저장소 CI가 전체 테스트를 여러 갈래(matrix의 shard)로 나눠 돌리는지.
// 그런 저장소는 전체 테스트가 길어서(퀀트: 한 러너에서 10분 넘음) 구현 AI가 끝내기 전에 전체를 다시 돌리면 Bash 제한(10분)에
// 걸려 끝까지 못 가고 시간만 쓴다. 엔진은 이 신호가 있을 때 구현 지시의 테스트 규칙을 'CI에 전체를 맡김'으로 바꾼다(core.testsRule).
// 계기: 퀀트 #658 2단계(12-22 16:10, 엔진 2.167.0 도구 시간): Claude 단계 15분 30초 중 `npm test` 한 번이 10분 00초(제한에서 끊김).
import fs from "node:fs";
import path from "node:path";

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
    const line = raw.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "S").replace(/\s+#.*$/, "");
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
 * 2.192.0 [시간]: 셸 명령이 저장소 전체 테스트를 돌리는지(돌리면 그 조각 글, 아니면 null).
 * 계기: 2.169.0으로 지시를 'CI에 전체를 맡김'으로 바꿨지만, 퀀트 CLAUDE.md가 'npm test로 확인'이라고 해서 구현 AI가 계속 전체를 돌렸다
 * (12-21~23 claude-work 38개 중 전체 테스트 45분 — #679 Step 3 `node --test && python3 -m pytest` 9분 07초, #658 세 번 10분 제한에서 끊김;
 * CI는 같은 갈래 전체를 나눠 1.8~2.1분). 엔진 훅(tool-time.mjs guard)이 이런 명령을 막고 관련 테스트 파일만 돌리게 한다.
 * 전체로 보는 것: `npm test`·`npm run test`·`npm t`(인자와 상관없이 — npm은 `--` 뒤 인자를 스크립트 마지막 명령에만 붙임), `pytest`·`python(3) -m pytest`(파일·경로·`::` 인자(glob 아님)가 없거나
 * 테스트 뿌리 폴더(tests·test·.)뿐일 때, `-k`로 고르면 아님), `node --test`(파일 인자가 없거나 폴더뿐일 때, `--test-name-pattern`이면 아님). `&&`·`||`·`;`·줄바꿈으로 이은 조각마다, 파이프 뒤는 안 봄.
 */
const ROOT_DIRS = new Set(["tests", "test", ".", "./", "tests/", "test/", "./tests", "./tests/", "./test", "./test/"]);
// glob(`tests/test_*.py`·`tests/*`)은 사실상 전체일 수 있어 파일로 치지 않는다(퀀트 테스트 파일은 모두 test_*.py, 2.192.0 스스로 검수).
const fileArg = (t) => !t.startsWith("-") && !/[*?[]/.test(t) && (/\.(py|[cm]?[jt]sx?)$/.test(t) || t.includes("::") || (t.includes("/") && !ROOT_DIRS.has(t)));
export function fullSuiteCommand(cmd) {
  if (typeof cmd !== "string" || !cmd.trim()) return null;
  for (const seg0 of cmd.split(/\s*(?:&&|\|\||;|\n)\s*/)) {
    // 파이프 뒤(tail 등)와 내보내기(`> 파일`·`2>&1`·`--junitxml 파일`의 값 아님)는 테스트 인자가 아니다 — `pytest -q > out.txt`의 out.txt를 파일 인자로 읽지 않게
    const seg = seg0.split(/\s*\|\s*/)[0].replace(/\s+\d*>>?\s*(&\d+|\S+)/g, "").trim();
    const toks = seg.split(/\s+/).filter(Boolean).filter((t, i, a) => !(i < a.findIndex((x) => !/^\w+=/.test(x)) && /^\w+=/.test(t)));   // 앞 환경 변수 붙임은 뺌
    const w = toks.map((t) => t.replace(/^['"]|['"]$/g, ""));
    if (!w.length) continue;
    // npm은 `--` 뒤 인자를 test 스크립트의 마지막 명령 끝에만 붙인다 — 퀀트 `npm run test:node && python3 -m pytest … tests`에
    // `npm test -- tests/x.test.mjs`를 주면 앞 node 전체 + 파이썬 전체가 그대로 돈다(2.192.0 스스로 검수). 그래서 인자와 상관없이 전체로 본다.
    if (w[0] === "npm" && (w[1] === "test" || w[1] === "t" || (w[1] === "run" && w[2] === "test"))) return seg;
    const py = w[0] === "pytest" ? 1 : /^python(3(\.\d+)?)?$/.test(w[0]) && w[1] === "-m" && w[2] === "pytest" ? 3 : 0;
    if (py) {
      const args = w.slice(py);
      // 값을 받는 깃발(-k 식, -n 4, -m 표시 등)의 값은 파일로 치지 않는다
      const vals = new Set(); args.forEach((t, i) => { if (/^-(k|m|n|p|c|o)$|^--(durations|maxfail|rootdir|deselect|ignore|tb|log-level|junitxml|junit-xml|basetemp|cov-report|confcutdir)$/.test(t)) vals.add(i + 1); });
      // -k(이름으로 고르기)를 주면 고른 테스트만 돈다 — 전체로 보지 않는다
      if (!args.includes("-k") && !args.some((t) => t.startsWith("-k=")) && !args.some((t, i) => !vals.has(i) && fileArg(t))) return seg;
      continue;
    }
    if (w[0] === "node" && w.includes("--test")) {
      const rest = w.slice(w.indexOf("--test") + 1);
      if (!rest.some((t) => t.startsWith("--test-name-pattern")) && !rest.some(fileArg)) return seg;
    }
  }
  return null;
}

/** 2.192.0: 막을 때 구현 AI에게 보이는 글(훅 stderr). */
export const FULL_SUITE_BLOCK = (shardFile) => `엔진 2.192.0: 이 저장소는 CI(${shardFile || "워크플로"})가 전체 테스트를 여러 갈래로 나눠 같은 커밋에서 돌리므로, 이 작업(구현·고치기·검수)에서는 전체 테스트를 돌리지 않습니다(저장소 안내·계획이 npm test로 확인하라고 해도 이 규칙이 우선, 전체 확인은 CI가 함). 바꾼 코드와 관련된 테스트 파일을 이름으로 돌리세요 — 예: \`python3 -m pytest -q tests/test_x.py\`, \`node --test tests/x.test.mjs\`(\`npm test -- 파일\`은 저장소 test 스크립트 전체를 돌리므로 막힘). 타입 검사(\`npm run typecheck\`)는 그대로 돌려도 됩니다.`;

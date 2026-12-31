// 워크플로 글자를 읽는 두 가지. yaml 라이브러리 없이 줄 단위로 읽는다.

// `run:` 셸 안에 `${{ ... }}`를 바로 쓰면 그 값(브랜치 이름, Issue 제목, 입력값, 앞 단계 출력)이 셸 코드로 해석된다.
// 값은 `env:`로 넘기고 셸에서는 "$NAME"으로 읽는다. 아래 SAFE는 사람이 바꿀 수 없는 실행 정보라 허용한다.
export const SAFE_EXPR = /^(runner\.[a-z_]+|matrix\.[\w.-]+|secrets\.[A-Z0-9_]+|vars\.[A-Z0-9_]+|github\.(token|run_id|run_number|run_attempt|repository|repository_owner|repository_id|sha|workspace|server_url|api_url|job|workflow|action_path))$/;

/** 워크플로 글자 → [{line, expr}] (허용되지 않는 run: 안의 ${{ }}). line은 1부터. steps 아래의 run만 셸로 본다. */
export function runInterpolations(text) {
  const out = [];
  const lines = String(text ?? "").split("\n");
  const scan = (s, i) => {
    for (const m of s.matchAll(/\$\{\{\s*([\s\S]*?)\s*\}\}/g)) if (!SAFE_EXPR.test(m[1])) out.push({ line: i + 1, expr: m[1] });
  };
  let blockIndent = -1;   // run: | 블록의 키 들여쓰기(-1이면 블록 밖)
  const stack = [];       // 부모 키 [{indent, key}] — 'outputs:' 아래 run 같은 다른 키를 셸로 보지 않으려고
  lines.forEach((raw, i) => {
    const indent = raw.match(/^ */)[0].length;
    if (blockIndent >= 0) {
      if (!raw.trim() || indent > blockIndent) { scan(raw, i); return; }
      blockIndent = -1;
    }
    if (!raw.trim() || /^\s*#/.test(raw)) return;
    const k = /^(\s*)(-\s+)?([\w.-]+):(?:\s|$)(.*)$/.exec(raw);
    if (!k) return;
    const keyAt = k[1].length + (k[2]?.length ?? 0);
    while (stack.length && stack.at(-1).indent >= keyAt) stack.pop();
    const parent = stack.at(-1)?.key;
    stack.push({ indent: keyAt, key: k[3] });
    if (k[3] !== "run" || parent !== "steps") return;
    const v = k[4].replace(/\s+#.*$/, "").trim();
    if (/^[|>][-+]?\d*$/.test(v)) blockIndent = keyAt;
    else scan(k[4], i);
  });
  return out;
}

/** ci.yml 글자 → 작업 이름들. */
export function jobsOf(text) {
  const s = String(text ?? "");
  const at = s.search(/^jobs:/m);
  return at < 0 ? [] : [...s.slice(at).matchAll(/^  ([A-Za-z0-9_-]+):\s*$/gm)].map((m) => m[1]);
}

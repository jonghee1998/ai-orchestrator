// 워크플로 셸 삽입 점검(엔진 2.30.0).
// `run:` 셸 안에 `${{ ... }}`를 바로 쓰면 그 값(브랜치 이름, Issue 제목, 입력값, 앞 단계 출력)이 셸 코드로 해석된다.
// 값은 `env:`로 넘기고 셸에서는 "$NAME"으로 읽는다. 아래 SAFE는 사람이 바꿀 수 없는 실행 정보라 허용한다.
// yaml 라이브러리 없이 줄 단위로 읽는다: `run:` 한 줄 값, 또는 `run: |`/`>` 뒤 더 깊게 들여 쓴 줄.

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

// 숨김 폴더 아티팩트 점검(엔진 2.104.1).
// actions/upload-artifact@v4는 4.4.0부터 이름이 '.'으로 시작하는 파일·폴더를 기본으로 빼고 올린다.
// 계기: CI 화면 테스트가 스크린샷 26장을 .screens/에 찍고도 "No files were found"로 하나도 안 남겼다.
// 올리는 경로에 '.'으로 시작하는 칸이 있으면 같은 with: 안에 include-hidden-files: true가 있어야 한다.
/** 워크플로 글자 → [{line, path}] (숨김 경로를 올리는데 include-hidden-files: true가 없는 업로드). line은 업로드 줄(1부터). */
export function hiddenArtifactUploads(text) {
  const lines = String(text ?? "").split("\n");
  const out = [];
  const hidden = (p) => p.replace(/\$\{\{[\s\S]*?\}\}/g, "x").split("/").some((seg) => /^\.[^./]/.test(seg.trim()));
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(-\s+)?uses:\s*actions\/upload-artifact@/.exec(lines[i]);
    if (!m) continue;
    const keyIndent = m[1].length + (m[2]?.length ?? 0);   // 이 스텝의 키(uses·with·if) 들여쓰기
    const paths = [];
    let includeHidden = false;
    let inPathBlock = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const raw = lines[j];
      if (!raw.trim()) continue;
      const ind = raw.match(/^ */)[0].length;
      if (ind < keyIndent || (ind === keyIndent && raw.trim().startsWith("-"))) break;   // 다음 스텝·잡
      if (inPathBlock >= 0) {
        if (ind > inPathBlock) { paths.push(raw.trim()); continue; }
        inPathBlock = -1;
      }
      const k = /^\s*([\w-]+):\s*(.*)$/.exec(raw);
      if (!k) continue;
      const v = k[2].replace(/\s+#.*$/, "").trim();
      if (k[1] === "path") { if (/^[|>][-+]?$/.test(v)) inPathBlock = ind; else paths.push(v); }
      if (k[1] === "include-hidden-files" && /^['"]?true['"]?$/.test(v)) includeHidden = true;
    }
    const bad = paths.filter(hidden);
    if (bad.length && !includeHidden) out.push({ line: i + 1, path: bad[0] });
  }
  return out;
}

/**
 * 2.141.0: `if: >-` / `if: |` 블록 문자열 안의 `#` 줄. YAML 블록 안의 #는 주석이 아니라 글자로 남고, GitHub 식 문법에는 # 주석이 없어
 * 워크플로 파일 전체가 무효가 된다(모든 이벤트에서 안 돎). 블록은 `if:` 줄보다 더 들여 쓴 다음 줄들. → [{ line, text }]
 */
export function blockIfHashes(text) {
  const lines = String(text ?? "").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(-\s+)?if:\s*[>|][-+]?\s*$/.exec(lines[i]);
    if (!m) continue;
    const base = m[1].length + (m[2] ? m[2].length : 0);
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (l.trim() === "") continue;
      if (l.length - l.trimStart().length <= base) break;
      if (l.includes("#")) out.push({ line: j + 1, text: l.trim() });
    }
  }
  return out;
}

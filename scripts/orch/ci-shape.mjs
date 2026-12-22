// 2.169.0 CI 모양 읽기: 저장소 CI가 전체 테스트를 여러 갈래(matrix의 shard)로 나눠 돌리는지.
// 그런 저장소는 전체 테스트가 길어서(퀀트: 한 러너에서 10분 넘음) 구현 AI가 끝내기 전에 전체를 다시 돌리면 Bash 제한(10분)에
// 걸려 끝까지 못 가고 시간만 쓴다. 엔진은 이 신호가 있을 때 구현 지시의 테스트 규칙을 'CI에 전체를 맡김'으로 바꾼다(core.testsRule).
// 계기: 퀀트 #658 2단계(12-22 16:10, 엔진 2.167.0 도구 시간): Claude 단계 15분 30초 중 `npm test` 한 번이 10분 00초(제한에서 끊김).
import fs from "node:fs";
import path from "node:path";

/** 워크플로 글 하나에 matrix 아래 shard 키가 있는지(블록 모양·한 줄 모양 둘 다). */
export function hasShardMatrix(text) {
  const t = String(text ?? "");
  if (/matrix\s*:\s*\{[^}\n]*\bshard\s*:/.test(t)) return true;   // matrix: { shard: [1, 2, 3] }
  const lines = t.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)matrix\s*:\s*(#.*)?$/.exec(lines[i]);
    if (!m) continue;
    const ind = m[1].length;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (!l.trim() || /^\s*#/.test(l)) continue;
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

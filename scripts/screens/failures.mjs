// 화면 테스트 실패를 failures.json 으로 남긴다 (CI 'screens' 아티팩트에 함께 올라감).
// 형식: { scenario: "tabs"|"ok"|"partial", widths, count, failures: [{ tag, message }] }. 통과하면 파일을 지운다.
import fs from "node:fs";
import path from "node:path";

/** 문자열 맨 앞 '[...]' 안의 값, 없으면 null. */
export function tagOf(str) {
  const m = /^\[([^\]]*)\]/.exec(String(str ?? ""));
  return m ? m[1] : null;
}

/** problems 가 비면 null, 아니면 failures.json 내용. */
export function buildFailures(problems, { scenario, widths }) {
  if (!problems.length) return null;
  return { scenario, widths, count: problems.length, failures: problems.map((m) => ({ tag: tagOf(m), message: m })) };
}

/** doc 이 있으면 dir/failures.json 에 쓰고, null 이면 이전 실행이 남긴 파일을 지운다. */
export function writeFailures(dir, doc) {
  const file = path.join(dir, "failures.json");
  if (doc === null) { fs.rmSync(file, { force: true }); return; }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc, null, 2));
}

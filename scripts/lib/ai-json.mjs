/** AI가 결과 파일에 쓴 JSON을 읽는 단 한 곳. 통째로 감싼 코드 블록 하나만 벗기고, 그 밖에 깨진 답은 null이다(통과로 치지 않는다). */
export function parseAiJson(t) {
  try { return JSON.parse(String(t ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "")); } catch { return null; }
}

// 2.258.1: 관련 테스트 도구(related-tests.mjs)가 node --test에 주는 보고 모양. 테스트 하나에 한 줄(JSON) — 파일마다 무엇이 돌았는지 도구가 읽는다.
/** node가 부르는 보고 함수: 통과·실패한 테스트마다 {file, name, skip}. describe 묶음은 suite: true. test()가 없는 파일에 node가 파일 이름으로 보내는 줄(첫 줄 첫 칸)은 whole: true. */
export default async function* report(source) {
  for await (const { type, data } of source) {
    if (type === "test:pass" || type === "test:fail") yield `${JSON.stringify({ file: data.file ?? "", name: data.name, skip: !!data.skip || !!data.todo, ...(data.details?.type === "suite" ? { suite: true } : {}), ...(data.nesting === 0 && data.line === 1 && data.column === 1 && String(data.file ?? "").endsWith(String(data.name).replace(/^\.?\//, "")) ? { whole: true } : {}) })}\n`;
  }
}

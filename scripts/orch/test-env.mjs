// 테스트 환경 격리 (엔진 2.18.0). npm test 가 `node --test --import ./scripts/orch/test-env.mjs` 로 모든 테스트 앞에 불러온다.
// 엔진 러너(검수·구현 잡)는 ORCH_ENGINE_SHA 같은 엔진 변수를 GITHUB_ENV 에 넣은 채 npm test 를 돌린다.
// 테스트는 바깥 값에 기대지 않고 필요한 값을 스스로 넣어야 하므로, 시작 전에 ORCH_* 를 모두 지운다.
// (2.17.0 검수에서 ORCH_ENGINE_SHA 가 남아 디스패치 입력에 engine 이 붙어 13건이 실패한 일의 재발 방지)
for (const k of Object.keys(process.env)) if (k.startsWith("ORCH_")) delete process.env[k];

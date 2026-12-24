import "./test-env.mjs";   // ORCH_* 바깥 값을 지우고 시작
// 2.260.0: 판단하는 실행을 GitHub를 부르는 자리마다 끊어 보는 긴 시험만(flow.test의 killTest). 파일 하나의 시간 상한 때문에 셋으로 나눠 함께 돌린다(2/3).
Object.assign(process.env, { FLOW_KILL: "on", FLOW_PART: "1/3" });
await import("./flow.test.mjs");

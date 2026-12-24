import "./test-env.mjs";   // ORCH_* 바깥 값을 지우고 시작
// 2.260.0: 흐름 시험(flow.test) 전체를 한 줄(ORCH_ONE_QUEUE=on)로 한 번 더 — 켜도 끈 것과 같은 일을 하는지. 두 파일로 나눠 함께 돌린다(2/2).
Object.assign(process.env, { FLOW_ONE_QUEUE: "on", FLOW_PART: "1/2" });
await import("./flow.test.mjs");

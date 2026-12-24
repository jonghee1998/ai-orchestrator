import "./test-env.mjs";   // ORCH_* 바깥 값을 지우고 시작
// 2.258.0: 판단하는 실행을 GitHub를 부르는 자리마다 죽여 보는 시험만(flow.test의 killTest). 오래 걸려 flow.test와 다른 파일로 함께 돌린다.
process.env.FLOW_KILL = "on";
await import("./flow.test.mjs");

#!/usr/bin/env node
// 카드 한 장이 지나는 길. 워크플로(next.yml)의 잡마다 하나씩 부른다.
//   desk → (prep → make) → publish → review → settle
import fs from "node:fs";
import path from "node:path";
import { github } from "./gh.mjs";
import { PYTHON_FILE, isFolder, needsNpm } from "./scope.mjs";
import { startClock } from "./claude.mjs";
import { spentOf } from "./meter.mjs";
import { linked } from "./tests.mjs";
import { allow, remember } from "./switches.mjs";
import { desk } from "./desk.mjs";
import { owner, out, load, answersOf, checksCard } from "./seat.mjs";
import { make } from "./make.mjs";
import { publish } from "./publish.mjs";
import { review } from "./review.mjs";
import { settle } from "./settle.mjs";

const env = process.env;

const steps = {
  desk: () => desk(github(), { owner }),

  /** 카드 밖에서 AI를 부르는 워크플로가 부르기 전에 묻고(MODEL), 부른 뒤에 적는다(ROLE, FILE). 주간 메모는 쓰기 토큰을 준 곳만 적는다. */
  allow: async () => out(await allow(github(), env.MODEL)),
  async spent() {
    const { text, artifact, week } = spentOf(env.ROLE, fs.existsSync(env.FILE) ? fs.readFileSync(env.FILE, "utf8") : "");
    console.log(text || "실행 기록 없음");
    if (text && env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
    if (env.BOT_PAT) await remember(github(), week);
    if (artifact) fs.writeFileSync(path.join(env.RUNNER_TEMP, "spent.txt"), text);
    out({ artifact });
  },

  /** 만들 자리를 준비할지, 무엇을 깔지. */
  async prep() {
    const { card, state, stopped } = await load(github(), env.GITHUB_JOB === "review" ? "review" : "make");
    const a = answersOf(card, state), python = (p) => isFolder(p) || PYTHON_FILE.test(p);
    startClock();
    out({ go: !stopped && !!state, browser: !!a.see, python: [...card.paths, ...linked(card.paths, ".")].some(python) });   // 바꿀 곳이나 거기 이어진 시험에 파이썬이 있나
    // 안 쓸 것은 준비하지 않는다. npm 부품: 파이썬과 글만 바꾸는 일(그래도 돌릴 시험이 있으면 tests.mjs가 그때 깐다). Codex 로그인: 만들기 전 점검이 없는 만드는 자리.
    out({ ORCH_NPM: a.see || card.paths.some(needsNpm), ORCH_LOGIN: env.GITHUB_JOB !== "make" || checksCard(a, state) }, env.GITHUB_ENV);
  },

  make, publish, review, settle,
};

const step = steps[process.argv[2]];
if (!step) { console.error(`모르는 단계: ${process.argv[2]}`); process.exit(2); }
await step();

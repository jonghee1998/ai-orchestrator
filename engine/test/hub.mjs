// 엔진 단계를 실제 모습 그대로 돌려 보는 자리: 진짜 git 저장소와 진짜 main.mjs, 흉내 낸 GitHub API와 claude 명령.
// 이 파일은 두 번 쓰인다: 시험이 부르고(world), 엔진 단계가 --import로 읽어 fetch를 바꾼다.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { render, readState } from "../state.mjs";

const FILE = process.env.FAKE_HUB, me = { login: "me" };
const tip = () => { try { return execFileSync("git", ["rev-parse", "-q", "--verify", "orch/card-1"], { cwd: path.join(path.dirname(FILE), "origin"), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } };   // PR의 끝은 갈래의 끝이다
if (FILE) {
  const w = JSON.parse(fs.readFileSync(FILE, "utf8"));
  const answer = (method, p, b) => {
    const is = (re) => re.exec(p);
    let m;
    if (/^http/.test(p)) return new Response("{}", { status: 404 });   // 다른 저장소
    if (w.late && new RegExp(w.late.on).test(`${method} ${p}`) && !w.late.skip--) { const { say = [], ...set } = w.late.set; delete w.late; Object.assign(w, set); w.comments.push(...say); }   // 자리가 도는 도중에 끼어든 것: on에 맞는 주소를 (skip번 지나) 읽는 순간
    const state = readState(w.comments, "me"), pull = { state: "open", merged: false, mergeable: true, head: { sha: tip() ?? state?.sha }, ...w.pull };   // w.pull: 사람이 PR을 손댄 것
    if (method === "GET") {
      if ((m = is(/^\/issues\?state=(\w+)&labels=([^&]+)/))) return w.issue.state === m[1] && w.labels.includes(decodeURIComponent(m[2])) ? [{ ...w.issue, labels: w.labels.map((name) => ({ name })) }] : [];
      if (is(/^\/actions\/workflows\/orch\.yml\/runs/)) return { workflow_runs: [] };
      if (is(/^\/issues\/1$/)) return { ...w.issue, labels: w.labels.map((name) => ({ name })) };
      if (is(/^\/issues\/1\/comments/)) return w.comments;
      if (is(/^\/pulls\?/)) return w.pr && pull.state === "open" ? [{ number: 5 }] : [];
      if (is(/^\/pulls\/5/)) return { ...pull, ...w.pulls?.shift() };
      if (is(/^\/contents\/vercel\.json/)) return { content: Buffer.from(w.vercel ?? '{"git":{"deploymentEnabled":false}}').toString("base64") };
      if (is(/^\/commits\/\w+\/status/)) return { statuses: w.statuses ?? [] };
      if (is(/^\/actions\/runs\?head_sha=/)) return { workflow_runs: [{ id: 1, name: "ci", path: ".github/workflows/ci.yml", status: "queued" }, ...w.deploys ?? []] };
      if (is(/^\/actions\/workflows\/3\/runs/)) return { workflow_runs: w.newer ?? [] };
      if (is(/^\/actions\/workflows\/ci\.yml\/runs\?branch=main/)) return { workflow_runs: [] };
      if (is(/^\/actions\/workflows\/ci\.yml\/runs/)) return { workflow_runs: w.norun ? [] : [{ id: 9, status: "completed", ...(w.slow && { status: "in_progress" }), conclusion: w.cut ? "cancelled" : w.ci ? "failure" : "success" }] };
      if (is(/^\/actions\/runs\/9\/jobs/)) return { jobs: w.cut ? [{ id: 0, name: "test", conclusion: "cancelled", completed_at: "2026-01-01T00:00:00Z" }] : Object.keys(w.ci ?? {}).map((name, id) => ({ id, name, conclusion: "failure", completed_at: "2026-01-01T00:00:00Z" })) };
      if ((m = is(/^\/actions\/jobs\/(\d+)\/logs/))) return Object.values(w.ci)[m[1]];
      if (is(/^\/git\/ref\/heads\/main/)) return { object: { sha: w.main } };
      if (is(/artifacts/)) return { artifacts: [] };
    }
    w.log.push(`${method} ${p}${b?.inputs ? ` ${b.inputs.phase}` : ""}`);
    if ((m = is(/^\/issues\/comments\/(\d+)/))) w.comments.find((c) => c.id === Number(m[1])).body = b.body;
    if (is(/^\/issues\/1\/comments/)) { w.comments.push({ id: w.comments.length + 1, user: me, body: b.body, created_at: new Date().toISOString() }); return w.comments.at(-1); }
    if (is(/^\/issues\/1\/labels$/)) w.labels = [...new Set([...w.labels, ...b.labels])];
    if ((m = is(/^\/issues\/1\/labels\/(.+)/))) w.labels = w.labels.filter((l) => l !== decodeURIComponent(m[1]));
    if (is(/^\/issues\/1$/)) w.issue = { ...w.issue, ...b };
    if (is(/^\/pulls\/5$/) && b.state) w.pull = { ...w.pull, state: b.state };
    if (is(/\/merge$/) && pull.state === "closed") return new Response('{"message":"Pull Request is not mergeable"}', { status: 405 });
    if (is(/\/merge$/) && pull.head.sha !== b.sha) return new Response('{"message":"Head branch was modified. Review and try the merge again."}', { status: 409 });
    if (is(/\/merge$/)) return w.refuse && (w.times = (w.times ?? Infinity) - 1) >= 0 ? new Response(JSON.stringify({ message: w.refuse }), { status: 405 }) : { sha: "abc" };
    if (is(/^\/pulls$/)) { w.pr = true; delete w.pull; return { number: 5 }; }
    return {};
  };
  globalThis.fetch = async (url, { method, body }) => {
    const x = answer(method, url.replace("https://api.github.com/repos/me/r", ""), body && JSON.parse(body));
    fs.writeFileSync(FILE, JSON.stringify(w));
    return x instanceof Response ? x : new Response(typeof x === "string" ? x : JSON.stringify(x), { status: 200 });
  };
}

/** files: main의 파일. state: 카드의 상태. */
export function world({ body, files, state }) {
  let jobs = 0; const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flow-")), at = (...p) => path.join(dir, ...p), hub = at("hub.json");
  const git = (cwd, ...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: at(cwd), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  for (const d of ["origin", "seed", "tmp", "bin"]) fs.mkdirSync(at(d));
  git("origin", "init", "-q", "--bare", "-b", "main"); git("seed", "init", "-q", "-b", "main");
  fs.writeFileSync(at("gitconfig"), `[url "${at("origin")}"]\n  insteadOf = https://github.com/me/r.git\n`);
  const w = {
    dir, git,
    /** 다른 일이 main에 들어온 것처럼. 이름만 준 갈래에도 쓸 수 있다. */
    commit(more, branch = "main") {
      for (const [f, t] of Object.entries(more)) { fs.mkdirSync(path.dirname(at("seed", f)), { recursive: true }); fs.writeFileSync(at("seed", f), t); }
      git("seed", "add", "-A"); git("seed", "commit", "-qm", "x"); git("seed", "push", "-q", "-f", at("origin"), `HEAD:${branch}`);
      return git("seed", "rev-parse", "HEAD");
    },
    get hub() { return JSON.parse(fs.readFileSync(hub, "utf8")); },
    set(x) { fs.writeFileSync(hub, JSON.stringify({ ...w.hub, ...x })); },
    /** 상태의 몇 칸만 바꿔 다음 차례로 넘긴 것처럼. */
    turn(x) { w.set({ comments: w.hub.comments.map((c) => (c.id === 1 ? { ...c, body: render({ ...w.state, ...x }) } : c)) }); },
    get state() { return readState(w.hub.comments, "me"); },
    /** 새 컴퓨터에서 단계 하나를 돌린다. 앞 자리가 남긴 것(tmp/out)은 이어진다. ai: 부를 때마다 차례로 하는 일(자바스크립트). */
    step(name, { env = {}, ai = [], ref = "main" } = {}) {
      const cwd = at(`job${++jobs}`), out = `${cwd}.out`;
      execFileSync("git", ["clone", "-q", at("origin"), cwd]); execFileSync("git", ["checkout", "-q", "--detach", `origin/${ref}`], { cwd });
      fs.writeFileSync(at("ai.json"), JSON.stringify(ai)); fs.rmSync(at("ai.n"), { force: true });
      fs.writeFileSync(at("bin", "claude"), `#!${process.execPath}\nconst fs = require("fs"), n = fs.existsSync("${at("ai.n")}") ? +fs.readFileSync("${at("ai.n")}", "utf8") : 0;\nfs.writeFileSync("${at("ai.n")}", String(n + 1));\neval(JSON.parse(fs.readFileSync("${at("ai.json")}", "utf8"))[n] ?? "");\nconsole.log(JSON.stringify({ type: "result", is_error: false, session_id: "s" }));\n`, { mode: 0o755 });
      const r = spawnSync(process.execPath, ["--import", fileURLToPath(import.meta.url), fileURLToPath(new URL("../main.mjs", import.meta.url)), name], {
        cwd, encoding: "utf8", timeout: 60_000,
        env: { PATH: `${at("bin")}:${process.env.PATH}`, HOME: dir, GIT_CONFIG_GLOBAL: at("gitconfig"), RUNNER_TEMP: at("tmp"), GITHUB_OUTPUT: out, GITHUB_REPOSITORY: "me/r", GITHUB_REPOSITORY_OWNER: "me", ISSUE: "1", BOT_PAT: "x", READ_TOKEN: "x", FAKE_HUB: hub, GITHUB_RUN_ID: String(jobs), GITHUB_RUN_ATTEMPT: "1", GITHUB_JOB: name, ...env },
      });
      const outputs = Object.fromEntries((fs.existsSync(out) ? fs.readFileSync(out, "utf8") : "").split("\n").filter(Boolean).map((l) => l.split(/=(.*)/s)));
      return { ok: r.status === 0, text: `${r.stdout}\n${r.stderr}`, out: outputs, calls: fs.existsSync(at("ai.n")) ? Number(fs.readFileSync(at("ai.n"), "utf8")) : 0 };
    },
    out: (name) => JSON.parse(fs.readFileSync(at("tmp", "out", name), "utf8")),
    leave(name, v) { fs.mkdirSync(at("tmp", "out"), { recursive: true }); fs.writeFileSync(at("tmp", "out", name), JSON.stringify(v)); },
    clear: () => fs.rmSync(at("tmp"), { recursive: true, force: true }) ?? fs.mkdirSync(at("tmp")),
    file: (branch, f) => git("origin", "show", `${branch}:${f}`),
    /** GitHub처럼: main에 없는 워크플로 파일이 든 갈래는 받지 않는다. */
    strict: () => fs.writeFileSync(at("origin", "hooks", "pre-receive"), '#!/bin/sh\nwhile read old new ref; do [ "$ref" = refs/heads/main ] || [ "$(git rev-parse $new:.github/workflows)" = "$(git rev-parse main:.github/workflows)" ] || { echo "refusing to allow a Personal Access Token to create or update workflow"; exit 1; }; done\n', { mode: 0o755 }),
  };
  fs.writeFileSync(hub, JSON.stringify({ issue: { number: 1, title: "카드", body, state: "open", user: me }, labels: ["orch:run"], comments: [{ id: 1, user: me, body: render(state) }], log: [] }));
  w.commit(files);
  return w;
}

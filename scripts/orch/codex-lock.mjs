// Codex 로그인 잠금 (2.17.0, 개선 7번).
// 저장소마다 암호화한 Codex 로그인 하나를 Actions 캐시에 두고 쓰는데, 두 작업이 동시에 쓰면 갱신된 토큰이 서로를 무효로
// 만든다. 전에는 워크플로를 공유 동시 실행 그룹(orch-usage)으로 묶었는데, 그 그룹은 대기 자리가 하나뿐이라 세 번째 작업이
// 오면 기다리던 작업이 취소됐다. 이제 Codex를 쓰는 스텝 앞뒤에서만 git ref 잠금(refs/orch-lock/codex)을 잡고 푼다.
//
//   node codex-lock.mjs acquire   → outputs: held=true|false. 잡으면 잠금 커밋 SHA를 $RUNNER_TEMP/codex-lock.sha에 남긴다.
//                                    WAIT_MIN(기본 20)분 안에 못 잡으면 held=false, $GITHUB_ENV에 CODEX_LOCK=busy.
//   node codex-lock.mjs release   → 남긴 SHA가 아직 잠금이면 푼다(그사이 회수됐으면 아무것도 안 함).
//
// 소유자는 Actions run id. 다른 작업은 잠금이 STALE_MIN분보다 오래됐고 그 run이 끝났다고 확인될 때만 회수한다
// (살아 있는 run의 잠금은 시간만으로 회수하지 않는다 — Codex 구현은 한 시간까지 걸린다). 그래서 따로 임대 갱신이 없다.
// 토큰: BOT_PAT(잠금 ref를 만들려면 contents 쓰기 권한이 필요한데, Codex·Claude가 도는 잡의 GITHUB_TOKEN은 읽기 전용으로 둔다).
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { client } from "./github.mjs";
import { createLock } from "./lock.mjs";

export const STALE_MIN = 2;
export const POLL_MS = 30_000;

/** Is the Actions run that owns the lock finished? Unknown (API error) counts as not finished. */
export function makeOwnerDone(gh) {
  return async (owner) => {
    if (!/^\d+$/.test(String(owner ?? ""))) return true; // not a run id: nobody to wait for
    try {
      const r = await gh.get(`/actions/runs/${owner}`, { allow404: true });
      return !r || r.status === "completed";
    } catch {
      return false;
    }
  };
}

function setOutput(k, v) {
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`);
  else console.log(`${k}=${v}`);
}

function shaFile() {
  return path.join(process.env.RUNNER_TEMP ?? ".", "codex-lock.sha");
}

export async function acquire({ gh, owner, waitMin, pollMs = POLL_MS, now }) {
  const lock = createLock(gh, "codex", { owner, staleMin: STALE_MIN, ownerDone: makeOwnerDone(gh), now });
  const ok = await lock.acquire({ waitMs: waitMin * 60_000, pollMs });
  return ok ? lock.sha : null;
}

export async function release({ gh, owner, sha }) {
  if (!sha) return false;
  const lock = createLock(gh, "codex", { owner, held: sha });
  return lock.release();
}

async function main(cmd) {
  const token = process.env.BOT_PAT;
  const repo = process.env.GITHUB_REPOSITORY;
  const owner = process.env.GITHUB_RUN_ID ?? "local";
  if (cmd === "acquire") {
    const waitMin = Number(process.env.WAIT_MIN ?? 20);
    let sha = null;
    if (!token) console.log("BOT_PAT 없음: Codex 잠금을 잡을 수 없어 이번에는 Codex를 쓰지 않습니다.");
    else {
      try {
        sha = await acquire({ gh: client(token, repo), owner, waitMin, pollMs: Number(process.env.ORCH_LOCK_POLL_MS ?? POLL_MS) });
      } catch (e) {
        console.log(`Codex 잠금 실패: ${e.message}`);
      }
    }
    if (sha) {
      fs.writeFileSync(shaFile(), sha);
      if (process.env.GITHUB_ENV) fs.appendFileSync(process.env.GITHUB_ENV, "CODEX_LOCK=held\n");
      console.log(`Codex 잠금을 잡았습니다 (${sha.slice(0, 7)}).`);
      setOutput("held", "true");
    } else {
      if (token) console.log(`${waitMin}분 동안 Codex 잠금을 잡지 못했습니다. 이번에는 Codex를 쓰지 않습니다.`);
      if (process.env.GITHUB_ENV) fs.appendFileSync(process.env.GITHUB_ENV, "CODEX_LOCK=busy\n");
      setOutput("held", "false");
    }
    return;
  }
  if (cmd === "release") {
    let sha = null;
    try { sha = fs.readFileSync(shaFile(), "utf8").trim(); } catch { sha = null; }
    if (!sha || !token) return console.log("풀 Codex 잠금이 없습니다.");
    const ok = await release({ gh: client(token, repo), owner, sha }).catch((e) => (console.log(`Codex 잠금 풀기 실패: ${e.message}`), false));
    fs.rmSync(shaFile(), { force: true });
    console.log(ok ? "Codex 잠금을 풀었습니다." : "Codex 잠금이 이미 다른 작업으로 넘어갔습니다.");
    return;
  }
  console.error("usage: codex-lock.mjs acquire|release");
  process.exit(2);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv[2]).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

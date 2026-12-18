#!/usr/bin/env node
// 가벼운 검사의 파이썬 테스트를 빠르게 (엔진 2.102.0).
// 화면·문서만 바꾼 스텝은 tests-needed.mjs가 '그 파일을 읽는 파이썬 테스트'만 골라 준다(outputs.tests).
// 그런데 CI는 그 몇 초짜리 테스트를 돌리려고 requirements.txt 전체(torch·pandas 등)를 설치해 매번 45~50초를 썼다(퀀트 #542~#544).
// 이제 pytest만 설치해 먼저 돌려 보고, 패키지가 없어서 못 돈 흔적이 있으면 그때 전체를 설치해 다시 돌린다.
// 그래서 결과는 전체 설치 때와 같다: 진짜 실패는 그대로 실패, 패키지 때문에 건너뛴 테스트(importorskip)도 전체 설치로 다시 돈다.
// 데이터를 건드린 스텝(full=true)은 이 도구를 쓰지 않고 지금처럼 전체 설치 + 전체 테스트다.
//
// 쓰임(ci.yml): TESTS="tests/a.py tests/b.py" node "$RUNNER_TEMP/orch/light-pytest.mjs"   (REQS=requirements.txt, PYTHON=python)
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/** requirements.txt에서 pytest 줄(버전 조건 포함)을 고른다. 없으면 "pytest". pytest-xdist 같은 다른 패키지는 고르지 않는다. */
export function pytestSpec(reqText = "") {
  for (const raw of reqText.split("\n")) {
    const line = raw.replace(/#.*/, "").replace(/;.*/, "").trim();
    const m = line.match(/^pytest(?![\w.-])(.*)$/i);
    if (!m) continue;
    const ver = m[1].replace(/\s+/g, "");
    return /^(?:(?:[<>=!~]=?=?)[\w.*+!-]+,?)*$/.test(ver) ? `pytest${ver.replace(/,$/, "")}` : "pytest";
  }
  return "pytest";
}

/**
 * pytest만 깐 채 돌린 결과를 보고, 패키지가 없어서 생긴 결과인지 판단한다(그러면 전체 설치 뒤 다시 돌림).
 * - 수집 실패(종료 2)·conftest 읽기 실패(종료 4)·테스트 안 실패(종료 1)에 ModuleNotFoundError/ImportError가 보이면
 * - 통과(종료 0)라도 importorskip 때문에 건너뛴 테스트가 있으면('could not import') — 가벼운 설치에서는 안 돌고 넘어간 것
 * 그 밖의 실패(진짜 실패)는 다시 돌리지 않고 그대로 실패로 둔다.
 */
export function needsFullInstall(code, output = "") {
  // importorskip으로 건너뛴 흔적은 종료 코드보다 먼저 본다: 모듈 전체가 건너뛰어지면 모은 테스트 0개(종료 5)로 끝나기도 한다(검수 지적).
  if (/SKIPPED \[\d+\][^\n]*could not import/.test(output)) return true;
  if (code === 5) return false;   // 고른 테스트가 하나도 없음 — 패키지와 무관
  const missing = /ModuleNotFoundError: No module named|ImportError while (?:loading conftest|importing test module)|cannot import name .* \(unknown location\)/.test(output);
  return code !== 0 && missing;
}

function run(cmd, args) {
  const t = Date.now();
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  process.stdout.write(out);
  return { code: r.status ?? 1, out, secs: Math.round((Date.now() - t) / 100) / 10 };
}

export function main(env = process.env) {
  const tests = (env.TESTS ?? "").split(/\s+/).filter(Boolean);
  if (!tests.length) { console.log("고른 파이썬 테스트 없음 — 건너뜀"); return 0; }
  const py = env.PYTHON || "python";
  const reqs = env.REQS || "requirements.txt";
  const reqText = fs.existsSync(reqs) ? fs.readFileSync(reqs, "utf8") : "";
  const spec = pytestSpec(reqText);
  const pip = run(py, ["-m", "pip", "install", "-q", spec]);
  if (pip.code !== 0) console.log(`::warning::pytest만 설치 실패 — 전체 설치로 넘어감`);
  console.log(`[light-pytest] pytest만 설치 ${pip.secs}초 (${spec})`);
  const pytestArgs = ["-m", "pytest", "-q", "-rs", ...tests];
  if (pip.code === 0) {
    const first = run(py, pytestArgs);
    if (!needsFullInstall(first.code, first.out)) {
      console.log(`[light-pytest] 가벼운 설치로 끝: 종료 ${first.code}, ${first.secs}초`);
      return first.code;
    }
    console.log("[light-pytest] 패키지가 없어 못 돈 테스트가 있음 — 전체 설치 뒤 다시 돌림");
  }
  if (fs.existsSync(reqs)) {
    const full = run(py, ["-m", "pip", "install", "-r", reqs]);
    console.log(`[light-pytest] 전체 설치 ${full.secs}초`);
    if (full.code !== 0) return full.code;
  }
  const second = run(py, pytestArgs);
  console.log(`[light-pytest] 전체 설치로 다시 돌림: 종료 ${second.code}, ${second.secs}초`);
  return second.code;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exit(main());

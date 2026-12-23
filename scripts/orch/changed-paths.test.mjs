// 2.223.0: '바뀐 파일' 판단이 이름 바꾼 파일의 옛 경로도 보나, 못 읽은 것을 '없음'으로 넘기지 않나.
import "./test-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { changedPaths } from "./changed-paths.mjs";
import { classifyRisk } from "./core.mjs";
import { mockupOutside } from "./mockup.mjs";
import { screenFingerprint } from "./screen-gate.mjs";
import { screenFilesOf } from "./pm-merge.mjs";

const moved = { filename: "lib/old.tsx", previous_filename: "app/old/page.tsx", status: "renamed", sha: "a" };

test("[경로][빈 값] changedPaths: 새 경로와 옛 경로, 빈 값·겹친 이름은 한 번", () => {
  assert.deepEqual(changedPaths([moved, { filename: "a.md" }, { filename: "a.md" }]), ["lib/old.tsx", "app/old/page.tsx", "a.md"]);
  for (const none of [undefined, null, [], [null], [{}]]) assert.deepEqual(changedPaths(none), []);
});

test("[경로] 옮긴 파일의 옛 자리도 위험도·시안 범위·화면 지문이 본다", () => {
  assert.equal(classifyRisk([{ filename: "docs/x.md", previous_filename: "middleware.ts" }]).level, "high");
  assert.equal(classifyRisk([{ filename: "docs/x.md", previous_filename: "docs/y.md" }]).level, "low");
  assert.deepEqual(mockupOutside([{ filename: "app/a.tsx", previous_filename: "lib/a.tsx", status: "renamed" }], { uiPaths: ["app/**"] }), ["lib/a.tsx"]);
  assert.deepEqual(mockupOutside([{ filename: "app/a.tsx", previous_filename: "app/b.tsx", status: "renamed" }], { uiPaths: ["app/**"] }), []);
  assert.ok(screenFingerprint([moved], ["app/old/page.tsx"]), "화면 밖으로 옮긴 파일도 지문에");
});

test("[실패][없음] pm-merge 화면 파일: 화면 검사 없는 저장소는 [], 못 읽으면 null(합치지 않음)", async () => {
  const enc = (o) => ({ sha: "s", content: Buffer.from(JSON.stringify(o)).toString("base64") });
  const ro = (run, map) => ({ get: async (p) => { const v = p.includes("run.mjs") ? run : map; if (v instanceof Error) throw v; return v; } });
  const quiet = () => {}, down = new Error("HTTP 503"), files = changedPaths([moved]);
  assert.deepEqual(await screenFilesOf(ro(enc({}), enc({ uiPaths: ["app/**"] })), files, quiet), ["app/old/page.tsx"]);
  assert.deepEqual(await screenFilesOf(ro(null, down), files, quiet), [], "화면 검사가 없는 저장소는 화면 설정을 읽지 않음");
  assert.deepEqual(await screenFilesOf(ro(enc({}), null), files, quiet), [], "impact-map 없음(404)");
  assert.equal(await screenFilesOf(ro(down, enc({})), files, quiet), null);
  assert.equal(await screenFilesOf(ro(enc({}), down), files, quiet), null);
  assert.equal(await screenFilesOf(ro(enc({}), { content: Buffer.from("{깨진").toString("base64") }), files, quiet), null, "[잘림] 깨진 JSON");
});

test("[겹침] 엔진에서 filename만 뽑는 곳이 새로 생기지 않는다(새로 만든 파일만 보는 곳은 예외)", () => {
  const bad = [];
  for (const dir of ["./", "../"]) for (const f of fs.readdirSync(new URL(dir, import.meta.url)).filter((x) => x.endsWith(".mjs") && !x.endsWith(".test.mjs"))) {
    fs.readFileSync(new URL(dir + f, import.meta.url), "utf8").split("\n").forEach((l, i) => {
      if (/\.map\(\(?(\w+)\)? => \1\??\.filename\)/.test(l) && !/status === "added"/.test(l) && f !== "mockup.mjs") bad.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, [], "changedPaths()로 읽으세요 — 옛 경로가 빠집니다");
});

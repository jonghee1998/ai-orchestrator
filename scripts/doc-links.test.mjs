// 문서 안 상대 링크가 실제 파일을 가리키는지. 재발 방지: 엔진 2.196.0에서 PM_HANDOFF 줄을 docs/pm/ 아래로 옮기며 링크 하나가 끊긴 것을 검수에서야 찾음(#914).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 문서 글 → 저장소 안을 가리켜야 하는 상대 링크들(코드 안 글자·주소·같은 문서 안 자리 제외). */
export function relativeLinks(text) {
  const plain = String(text ?? "").replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  return [...plain.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((m) => m[1].split("#")[0]).filter((h) => h && !/^[a-z][a-z0-9+.-]*:|^\//i.test(h));
}

test("문서 링크 뽑기: 주소·같은 문서 자리·코드 안 글자는 빼고, 자리(#)는 떼고 봄", () => {
  assert.deepEqual(relativeLinks("[a](b.md#x) [c](https://x.y) [d](#z) `[e](f.md)` [g](../h.md \"t\") [i](/j)\n```\n[k](l.md)\n```"), ["b.md", "../h.md"]);
  for (const v of [null, undefined, ""]) assert.deepEqual(relativeLinks(v), []);
});

test("docs의 상대 링크는 모두 있는 파일을 가리킴 — 문서를 옮기면 링크도 같이", () => {
  const files = execFileSync("git", ["ls-files", "*.md"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter((f) => f && !/^(\.claude|\.agents)\//.test(f));
  assert.ok(files.length > 10);
  const broken = files.flatMap((f) => (fs.existsSync(path.join(ROOT, f)) ? relativeLinks(fs.readFileSync(path.join(ROOT, f), "utf8")) : [])
    .filter((h) => !fs.existsSync(path.resolve(ROOT, path.dirname(f), decodeURIComponent(h)))).map((h) => `${f} → ${h}`));
  assert.deepEqual(broken, []);
});

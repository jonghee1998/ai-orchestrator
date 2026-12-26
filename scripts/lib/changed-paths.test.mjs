// 2.223.0: '바뀐 파일' 판단이 이름 바꾼 파일의 옛 경로도 보나, 못 읽은 것을 '없음'으로 넘기지 않나.
import { test } from "node:test";
import assert from "node:assert/strict";
import { changedPaths } from "./changed-paths.mjs";

const moved = { filename: "lib/old.tsx", previous_filename: "app/old/page.tsx", status: "renamed", sha: "a" };

test("[경로][빈 값] changedPaths: 새 경로와 옛 경로, 빈 값·겹친 이름은 한 번", () => {
  assert.deepEqual(changedPaths([moved, { filename: "a.md" }, { filename: "a.md" }]), ["lib/old.tsx", "app/old/page.tsx", "a.md"]);
  for (const none of [undefined, null, [], [null], [{}]]) assert.deepEqual(changedPaths(none), []);
});

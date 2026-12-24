// 2.217.0: 사진에 실제로 나오는 파일 목록(screen-covers) — '사진이 같으면 넘어감'이 사진에 없는 화면 변경을 놓치지 않게.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { photoPages, importsOf, reachable } from "./screen-covers.mjs";
import { coversAt } from "./screens-publish.mjs";

test("2.217.0 photoPages: 사진 이름과 딱 맞는 화면만 — admin-users 사진은 /admin이 아님, 고정 화면의 상태 사진은 동적 화면으로 세지 않음", () => {
  const files = ["app/page.tsx", "app/admin/page.tsx", "app/(g)/start/page.tsx", "app/stock/[code]/page.tsx", "app/learn/[lesson]/page.tsx", "app/me/page.tsx", "app/me/[tab]/page.tsx", "scripts/screens/app/boom/page.tsx", "app/start/Survey.tsx"];
  const p = (...r) => photoPages(r, files);
  assert.deepEqual(p("home"), ["app/page.tsx"]);
  assert.deepEqual(p("admin-users"), [], "옛 코드는 /admin으로 봄");
  assert.deepEqual(p("start"), ["app/(g)/start/page.tsx"]);
  assert.deepEqual(p("stock-005930"), ["app/stock/[code]/page.tsx"]);
  assert.deepEqual(p("me-open"), [], "me의 상태 사진인지 /me/[tab]인지 모름");
  assert.deepEqual(p("me"), ["app/me/page.tsx"]);
  assert.deepEqual(p("stocks", "stock", "boom", "lesson-1-3"), []);
  assert.deepEqual(photoPages(["lesson-1-3"], files, { "lesson-1-3": "app/learn/[lesson]/page.tsx" }), ["app/learn/[lesson]/page.tsx"], "이름이 다르면 impact-map으로 이음");
  assert.deepEqual(photoPages(["x"], files, { x: "app/start/Survey.tsx" }), [], "page가 아닌 파일로는 못 이음");
  assert.deepEqual(photoPages([null, "", 3, "constructor"], files, {}), []);
  assert.deepEqual(photoPages(null, null), []);
});

test("2.217.0 importsOf·reachable: 실제로 가져다 쓰는 것만(import type·모아 내보내기·주석 제외)", () => {
  assert.deepEqual(importsOf(`import type { A } from './A';\nimport { B, type T } from "@/components/B";\nimport './s.css';\n// import { X } from './X';\n/* import Y from './Y' */\nexport { Z } from './Z';\nimport {\n  C,\n  D,\n} from '../C';\nconst L = dynamic(() => import('./L'));`), ["@/components/B", "./s.css", "../C", "./L"]);
  assert.deepEqual(importsOf("import { type A, type B } from './M';\nimport { type C, D } from './N';\nimport E, { type F } from './O';"), ["./N", "./O"], "모두 타입이면 뺌");
  const src = {
    "app/page.tsx": "import { Card } from '@/components/Card';\nimport { All } from '@/components';",
    "components/Card.tsx": "import { Icon } from './Icon';\nimport './Card.css';\nimport React from 'react';",
    "components/Icon.tsx": "import { Card } from './Card';", "components/Card.css": "",
    "components/index.ts": "export { Card } from './Card';\nexport * from './OnlyProgress';", "components/OnlyProgress.tsx": "",
  };
  assert.deepEqual(reachable(["app/page.tsx"], Object.keys(src), (f) => src[f]), ["app/page.tsx", "components/Card.css", "components/Card.tsx", "components/Icon.tsx", "components/index.ts"], "서로 부르는 파일도 끝남, 안 쓰는 OnlyProgress는 뺌");
  assert.deepEqual(reachable(["none.tsx"], Object.keys(src), () => null), []);
});

test("2.217.0 coversAt: 커밋을 얕게 받아 목록을 만들고, 못 받으면 빈 목록(= 확인을 부탁)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cov-"));
  const g = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" }).trim();
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); };
  g("init", "-q"); g("config", "uploadpack.allowAnySHA1InWant", "true");
  put("app/page.tsx", "import { A } from '../components/A';"); put("components/A.tsx", ""); put("components/B.tsx", ""); put("app/learn/[id]/page.tsx", "import '../../../components/B';");
  put("docs/impact-map.json", JSON.stringify({ screensPhotoPages: { lesson: "app/learn/[id]/page.tsx" } }));
  g("add", "-A"); g("commit", "-qm", "x");
  const sha = g("rev-parse", "HEAD"), opt = { remote: `file://${dir}`, extraConfig: [["protocol.file.allow", "always"]] };
  assert.deepEqual(coversAt({ ...opt, sha, routes: ["home", "home"] }), ["app/page.tsx", "components/A.tsx"]);
  assert.deepEqual(coversAt({ ...opt, sha, routes: ["lesson"] }), ["app/learn/[id]/page.tsx", "components/B.tsx"]);
  assert.deepEqual(coversAt({ ...opt, sha: "0".repeat(40), routes: ["home"] }), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

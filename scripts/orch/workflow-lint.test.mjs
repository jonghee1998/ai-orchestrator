import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInterpolations } from "./workflow-lint.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("workflow-lint: run 셸 안의 입력·출력·이벤트 값은 잡고, env·outputs·안전한 실행 정보는 넘김", () => {
  const wf = [
    "jobs:",
    "  a:",
    "    outputs:",
    "      run: ${{ steps.x.outputs.y }}",
    "    steps:",
    "      - name: n",
    "        run: echo ${{ github.event.issue.title }}",
    "      - run: |",
    "          echo ok",
    "          git push origin HEAD:${{ steps.pr.outputs.ref }}",
    "        env:",
    "          A: ${{ inputs.a }}",
    "      - run: echo ${{ github.run_id }} ${{ runner.temp }} ${{ github.token }}",
    "      - run: >-",
    "          echo ${{ github.head_ref }}",
    "      - uses: x/y@v1",
    "        with:",
    "          run: ${{ inputs.b }}",
  ].join("\n");
  assert.deepEqual(runInterpolations(wf), [
    { line: 7, expr: "github.event.issue.title" },
    { line: 10, expr: "steps.pr.outputs.ref" },
    { line: 15, expr: "github.head_ref" },
  ]);
});

test("workflow-lint: 허브 워크플로에는 run 셸 안에 바로 쓴 값이 없다(엔진 2.30.0 재발 방지)", () => {
  const dir = path.join(ROOT, ".github/workflows");
  const bad = [];
  for (const f of fs.readdirSync(dir).filter((x) => /\.ya?ml$/.test(x))) {
    for (const h of runInterpolations(fs.readFileSync(path.join(dir, f), "utf8"))) bad.push(`${f}:${h.line} ${h.expr}`);
  }
  assert.deepEqual(bad, [], "값은 env:로 넘기고 셸에서 \"$이름\"으로 읽기");
});

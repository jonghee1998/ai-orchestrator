// 검수가 처음 읽을 글을 모은다: 바뀐 함수 통째와, 거기 나온 이름을 쓰는 다른 곳. 검수들이 똑같은 글을 한 번만 읽고, 모자라면 저마다 더 찾아 읽는다.
import { git } from "./gate.mjs";
import { MEMO_FILE, TEST_FILE } from "./scope.mjs";

/** 글자 수 상한. 넘는 것은 이름만 적어 주고 검수가 필요하면 읽는다. */
const DIFF_CHARS = 120_000, USES_CHARS = 20_000;
/** 맨 앞 칸에서 짓는 이름: 함수, 값, 클래스. */
const NAME = /^[ +-](?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|class|def)\s+([A-Za-z_$][\w$]{2,})/gm;

/** 앞에서부터, 상한 안에 들어가는 것만. */
const upTo = (max, parts) => { let n = 0; return parts.filter((p) => n + p.length <= max && ((n += p.length), true)); };
/** 코드, 시험, 메모 차례. */
const rank = (f) => (MEMO_FILE.test(f) ? 2 : TEST_FILE.test(f) ? 1 : 0);

export function reading(base, cwd) {
  const range = `${base}...HEAD`, files = git(["diff", "--name-only", "--no-renames", "-z", range], { cwd }).split("\0").filter(Boolean).sort((a, b) => rank(a) - rank(b));
  const diffOf = (f) => git(["diff", "--no-renames", "-W", range, "--", `:(literal)${f}`], { cwd });
  const diff = upTo(DIFF_CHARS, files.map(diffOf)).join(""), code = files.filter((f) => rank(f) === 0).map(diffOf).join("");
  const uses = [...new Set([...code.matchAll(NAME)].map((m) => m[1]))].flatMap((name) => {
    const at = (git(["grep", "-InwF", "-e", name, "HEAD", "--", ".", ":(exclude)*.md", ...files.map((f) => `:(exclude,literal)${f}`)], { cwd, ok: true }) ?? "").split("\n").filter(Boolean);
    return at.length ? [`${name} (${at.length}곳)\n${at.slice(0, 8).map((l) => `  ${l.slice(5, 205)}`).join("\n")}\n`] : [];
  });
  return { diff, more: files.filter((f) => !diff.includes(`diff --git a/${f} b/${f}\n`)), uses: upTo(USES_CHARS, uses).join("") };
}

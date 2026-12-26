// 테스트용 가짜 GitHub git API (lock.test·codex-lock.test가 같이 쓴다). 엔진 실행에는 쓰이지 않는다.

/**
 * In-memory git refs/commits with GitHub's atomic "create ref or 422" behaviour.
 * racy: 실제 GitHub처럼 fast-forward 확인과 ref 쓰기 사이에 다른 요청이 끼어들 수 있게 한다(같은 커밋에서 갈라진 두 갱신이
 * 둘 다 성공으로 답하고 나중 쓰기가 남는다 — sandbox #52, 엔진 2.23.6).
 */
export function fakeGh({ racy = false } = {}) {
  const refs = { "heads/main": "m0" };
  const commits = { m0: { sha: "m0", message: "main", tree: { sha: "t0" } } };
  let seq = 0;
  const err = (status) => Object.assign(new Error(String(status)), { status });
  const tick = () => new Promise((r) => setImmediate(r)); // every call is a network round trip: let callers interleave
  return {
    refs, commits,
    async get(p, { allow404 } = {}) {
      await tick();
      let m;
      if ((m = /^\/git\/ref\/(.+)$/.exec(p))) { if (refs[m[1]]) return { object: { sha: refs[m[1]] } }; if (allow404) return null; throw err(404); }
      if ((m = /^\/git\/commits\/(.+)$/.exec(p))) { if (commits[m[1]]) return commits[m[1]]; if (allow404) return null; throw err(404); }
      throw err(500);
    },
    async post(p, body) {
      await tick();
      if (p === "/git/commits") { const sha = `c${++seq}`; commits[sha] = { sha, message: body.message, tree: { sha: body.tree }, parents: (body.parents ?? []).map((x) => ({ sha: x })) }; return { sha }; }
      if (p === "/git/refs") { const name = body.ref.replace(/^refs\//, ""); if (refs[name]) throw err(422); refs[name] = body.sha; return {}; }
      throw err(500);
    },
    // GitHub: without force, the update must be a fast-forward (the current commit is an ancestor of the new one).
    async patch(p, body) {
      await tick();
      const name = p.replace(/^\/git\/refs\//, "");
      if (!refs[name]) throw err(422);
      if (!body.force) {
        const seen = new Set(); const stack = [body.sha]; let ok = false;
        while (stack.length) { const x = stack.pop(); if (x === refs[name]) { ok = true; break; } if (seen.has(x)) continue; seen.add(x); for (const q of commits[x]?.parents ?? []) stack.push(q.sha); }
        if (!ok) throw err(422);
        if (racy) await tick();   // checked, not yet written: a racing update can pass the same check meanwhile
      }
      refs[name] = body.sha; return {};
    },
    async del(p) { await tick(); const name = p.replace(/^\/git\/refs\//, ""); if (!refs[name]) throw err(422); delete refs[name]; return null; },
  };
}

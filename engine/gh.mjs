// GitHub REST. 읽기는 저장소 토큰, 쓰기는 사용자 토큰(BOT_PAT)으로 한다. 토큰은 로그에 남기지 않는다.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const API = "https://api.github.com";

export function github({ repo = process.env.GITHUB_REPOSITORY, read = process.env.READ_TOKEN, write = process.env.BOT_PAT, fetchFn = fetch, waits = [2000, 8000, 30000] } = {}) {
  async function call(method, path, body, { raw = false, token, missing = false } = {}) {
    const auth = token ?? (method === "GET" ? read ?? write : write);
    if (!auth) throw new Error("GitHub 토큰이 없음");
    const url = path.startsWith("http") ? path : `${API}${path.startsWith("/repos/") ? "" : `/repos/${repo}`}${path}`;
    for (let i = 0; ; i++) {
      let res = null, err = null;
      try {
        res = await fetchFn(url, { method, headers: { authorization: `Bearer ${auth}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
      } catch (e) { err = e; }
      if (res?.ok) return res.status === 204 ? null : raw ? Buffer.from(await res.arrayBuffer()) : res.json();
      const text = res ? (await res.text()).slice(0, 300) : String(err?.message);
      if (missing && (res?.status === 404 || /Reference does not exist/.test(text))) return null;
      const limited = res && [403, 429].includes(res.status) && /rate limit/i.test(text);
      // POST는 한도로 거절된 때만 다시 한다(이미 됐을 수 있는 요청을 두 번 하지 않게).
      if (i < waits.length && (limited || (method !== "POST" && (!res || res.status >= 500)))) { await sleep(limited ? Math.max(waits[i], 60_000) : waits[i]); continue; }
      throw Object.assign(new Error(`${method} ${path.replace(/\?.*/, "")} → ${res?.status ?? "연결 실패"} ${text}`), { status: res?.status });
    }
  }
  const gh = {
    repo, call,
    get: (p, o) => call("GET", p, null, o),
    post: (p, b, o) => call("POST", p, b ?? {}, o),
    patch: (p, b) => call("PATCH", p, b),
    put: (p, b) => call("PUT", p, b),
    del: (p) => call("DELETE", p, null, { missing: true }),
    async all(path, key) {
      const out = [];
      for (let page = 1; page <= 10; page++) {
        const r = await gh.get(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
        const list = key ? r[key] : r;
        out.push(...list);
        if (list.length < 100) break;
      }
      return out;
    },
    label: (n, add = [], drop = []) => Promise.all([
      add.length ? gh.post(`/issues/${n}/labels`, { labels: add }) : null,
      ...drop.map((l) => gh.del(`/issues/${n}/labels/${encodeURIComponent(l)}`)),
    ]),
    // 앞에 🤖를 붙여 사용자의 답과 가른다(엔진도 사용자 토큰으로 쓴다).
    say: (n, body) => gh.post(`/issues/${n}/comments`, { body: `🤖 ${body}` }),
    // 실행을 깨우고, 끊긴 자리만 다시 돌리고, 멈추는 것은 저장소 토큰으로(워크플로 권한 actions: write).
    rerun: (id) => gh.post(`/actions/runs/${id}/rerun-failed-jobs`, {}, { token: read }),
    stop: (id) => gh.post(`/actions/runs/${id}/cancel`, {}, { token: read }),
    dispatch: (workflow, inputs) => gh.post(`/actions/workflows/${workflow}/dispatches`, { ref: "main", inputs }, { token: read }),
  };
  return gh;
}

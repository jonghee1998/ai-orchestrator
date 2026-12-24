// 저장소 단위 잠금 (2.15.0). git ref 생성은 원자적이라(이미 있으면 422) 두 작업이 동시에 잡을 수 없다.
// 잠금 ref(refs/orch-lock/<name>)는 소유자(owner)와 시각(at)을 메시지에 담은 고유 커밋을 가리킨다.
//  - 회수: 시각이 staleMin보다 오래됐고, ownerDone이 주어지면 그 소유자가 끝났다고 확인될 때만.
//  - 회수·갱신은 지금 커밋을 부모로 둔 새 커밋으로 fast-forward(force 없음) 갱신: ref가 그사이 바뀌었으면 GitHub가
//    422로 거절하므로, 둘이 같은 낡은 잠금을 동시에 회수해도 한 쪽만 성공한다(비교 후 교체가 원자적).
//  - 해제도 같은 fast-forward로 '빈 잠금(orch-lock-free)' 커밋으로 옮긴다(조건 없는 DELETE 대신). 그사이 다른 쪽이
//    회수했으면 422로 거절되어 새 소유자의 잠금을 지우지 않는다. 빈 잠금을 가리키는 ref는 누구나 바로 잡을 수 있다.
// 2.23.6: 실제 GitHub은 같은 ref에 대한 fast-forward 갱신 두 개가 거의 동시에 오면 둘 다 성공으로 답할 수 있다(sandbox #52:
//    빈 잠금을 두 레인이 같이 넘겨받아 둘 다 저장 → 한 레인 기록이 사라짐). 그래서 넘겨받은 뒤 잠시 기다려 ref가 정말 우리
//    커밋인지 다시 읽어 확인하고(confirm), 다른 커밋이 이겼으면 잡지 못한 것으로 본다.
// 2.15.0은 자동 시작 직렬화(name "start")에 쓰고, 2.17.0부터 Codex 로그인 잠금(name "codex", codex-lock.mjs)도 같은 모듈을 쓴다.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MSG = "orch-lock ";
const FREE = "orch-lock-free ";

export function lockMessage(owner, at) {
  return `${MSG}${JSON.stringify({ owner: String(owner), at })}`;
}

/** {owner, at} from a lock commit message, or null. */
export function parseLockMessage(msg) {
  const s = String(msg ?? "");
  if (!s.startsWith(MSG)) return null;
  try {
    const j = JSON.parse(s.slice(MSG.length).split("\n")[0]);
    return typeof j?.owner === "string" && typeof j?.at === "string" ? { owner: j.owner, at: j.at } : null;
  } catch { return null; }
}

/** The note a releaser left in a free-lock commit message, or null. */
export function parseFreeNote(msg) {
  const s = String(msg ?? "");
  if (!s.startsWith(FREE)) return null;
  try { return JSON.parse(s.slice(FREE.length).split("\n")[0])?.note ?? null; } catch { return null; }
}
/** Is a holder stale (older than staleMin)? A holder without a readable time counts as stale. */
export function isStale(holder, staleMin, nowMs) {
  const at = Date.parse(holder?.at ?? "");
  return !Number.isFinite(at) || nowMs - at >= staleMin * 60_000;
}

export function createLock(gh, name, { owner, staleMin = 5, ownerDone = null, now = () => Date.now(), held = null,
  settleMs = Number(process.env.ORCH_LOCK_SETTLE_MS ?? 1000) } = {}) {
  const ref = `orch-lock/${name}`;
  // held: 앞 스텝에서 잡은 잠금 커밋 SHA(2.17.0 codex-lock.mjs가 잡기·풀기를 다른 스텝에서 한다).
  let mine = held;

  // 2.233.0: 잠금 커밋의 파일 묶음(tree)은 아무 뜻이 없고 있기만 하면 된다 → 한 번 알아낸 것(main 또는 앞 잠금 커밋의 것)을 계속 쓴다.
  // 전에는 잠금 커밋을 만들 때마다 main을 두 번 읽었다.
  let tree = null;

  // 2.23.1: 해제 때 남긴 메모(note)를 다음에 잡는 쪽이 읽는다(run 잠금: 마지막으로 쓴 상태 번호 rev).
  let prevNote = null;
  async function newCommit(parents = [], { free = false, note = null } = {}) {
    if (!tree) {
      const main = await gh.get("/git/ref/heads/main");
      tree = (await gh.get(`/git/commits/${main.object.sha}`)).tree.sha;
    }
    const at = new Date(now()).toISOString();
    const message = free ? `${FREE}${JSON.stringify({ by: String(owner), at, ...(note != null ? { note } : {}) })}` : lockMessage(owner, at);
    const made = await gh.post("/git/commits", { message, tree, parents });
    return made.sha;
  }
  /** Move the ref from `from` to a new commit on top of it. Fails (422) if the ref no longer points at `from`. */
  async function swap(from, opts) {
    const sha = await newCommit([from], opts);
    try {
      await gh.patch(`/git/refs/${ref}`, { sha, force: false });
    } catch (e) {
      if (e.status === 422 || e.status === 404) return null;
      throw e;
    }
    return sha;
  }
  async function current() {
    const r = await gh.get(`/git/ref/${ref}`, { allow404: true });
    return r?.object?.sha ?? null;
  }
  async function holder() {
    const sha = await current();
    if (!sha) return null;
    const c = await gh.get(`/git/commits/${sha}`, { allow404: true });
    if (typeof c?.tree?.sha === "string" && c.tree.sha) tree ??= c.tree.sha;
    if (String(c?.message ?? "").startsWith(FREE)) return { sha, free: true, note: parseFreeNote(c.message) };
    return { sha, ...(parseLockMessage(c?.message) ?? {}) };
  }
  async function create(sha) {
    try {
      await gh.post("/git/refs", { ref: `refs/${ref}`, sha });
      mine = sha;
      return true;
    } catch (e) {
      if (e.status !== 422) throw e;
      return false;
    }
  }

  /**
   * 넘겨받기(swap)가 정말 이겼는지 확인한다. 기다렸다 다시 읽어 ref가 우리 커밋이면 잡은 것, 다른 커밋이면 진 것.
   * 끝내 예전 커밋만 보이면(읽기 지연) 잡았는지 알 수 없으니, 우리 것이었을 경우를 위해 받은 메모 그대로 비워 두고 진 것으로 본다
   * (다음 시도에서 다시 잡는다 — 남이 못 쓰게 잡아 두거나, 남과 같이 잡는 일 둘 다 없게).
   */
  async function confirm(took, from, note) {
    for (let i = 0; i < 3; i++) {
      await sleep(settleMs);
      const cur = await current();
      if (cur === took) return true;
      if (cur !== from) return false;
    }
    await swap(took, { free: true, note }).catch(() => null);
    return false;
  }

  /** One attempt. Reclaims a stale lock whose owner is known to be finished. */
  async function tryAcquire() {
    prevNote = null;
    // 2.233.0: 먼저 읽는다. 잠금 ref는 처음 한 번 만든 뒤 지우지 않으므로 거의 언제나 있다 — 전에는 매번 새 커밋과 ref를 만들어 보고
    // 거절(422)된 다음에야 읽어, 잡고 푸는 데 GitHub를 15번 불렀다(지금 7번). ref 만들기는 여전히 원자적이라 없을 때 동시에 만들어도 하나만 잡는다.
    let h = await holder();
    if (!h) {
      const sha = await newCommit();
      if (await create(sha)) return true;
      h = await holder();   // 읽은 뒤에 남이 만듦
      if (!h) return create(sha); // deleted in between
    }
    if (h.free) { // released: take it over atomically
      const took = await swap(h.sha);
      if (!took || !(await confirm(took, h.sha, h.note ?? null))) return false;
      mine = took; prevNote = h.note ?? null;
      return true;
    }
    if (!isStale(h, staleMin, now())) return false;
    if (ownerDone && h.owner && !(await ownerDone(h.owner))) return false;
    const took = await swap(h.sha); // fast-forward only; confirm() catches GitHub answering two racing swaps both with success
    if (!took || !(await confirm(took, h.sha, null))) return false;
    mine = took;
    return true;
  }

  async function acquire({ waitMs = 60_000, pollMs = Number(process.env.ORCH_LOCK_POLL_MS ?? 3000) } = {}) {
    const end = now() + waitMs;
    for (;;) {
      if (await tryAcquire()) return true;
      if (now() >= end) return false;
      await sleep(pollMs);
    }
  }

  /** Heartbeat: move the ref to a fresh commit, only while it is still ours. */
  async function renew() {
    if (!mine) return false;
    const sha = await swap(mine);
    if (!sha) { mine = null; return false; }
    mine = sha;
    return true;
  }

  /** Mark the lock free, only while it is still ours (fast-forward from our commit; 422 if someone reclaimed it). */
  async function release({ note = null } = {}) {
    if (!mine) return false;
    const from = mine;
    mine = null;
    return Boolean(await swap(from, { free: true, note }).catch(() => null));
  }

  return { acquire, tryAcquire, renew, release, holder, get held() { return Boolean(mine); }, get sha() { return mine; }, get prevNote() { return prevNote; } };
}

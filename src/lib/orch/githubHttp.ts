// GitHub 한 시간 몫(rate limit)을 아끼는 도구 둘. Server-only, module memory(서버 인스턴스마다 따로).
//   - etag 보관: 앞서 받은 GET 본문을 etag와 함께 두었다가, 다음에 if-none-match로 물어 304가 오면 그대로 쓴다(304는 몫을 쓰지 않음).
//   - 몫이 찼는지 판정: 403·429 응답에서 풀리는 시각을 읽는다.
import { createHash } from "node:crypto";

type Saved = { etag: string; text: string };

/** 보관하는 본문 글자 수 상한. 넘으면 오래 안 쓴 것부터 버린다(버린 주소는 다음에 새로 받을 뿐). */
const MAX_CHARS = 40_000_000;
const saved = new Map<string, Saved>();
let chars = 0;

/** 토큰마다 볼 수 있는 내용이 달라 따로 둔다. 토큰은 그대로 두지 않고 해시로만 쓴다. */
export const etagKey = (token: string, url: string) => `${createHash("sha256").update(token).digest("hex")} ${url}`;

function drop(key: string): void {
  const s = saved.get(key);
  if (!s) return;
  chars -= s.text.length;
  saved.delete(key);
}

function keep(key: string, s: Saved): void {
  drop(key);
  saved.set(key, s); // 다시 넣으면 맨 뒤(가장 최근)로 간다
  chars += s.text.length;
  for (const k of saved.keys()) {
    if (chars <= MAX_CHARS) break;
    drop(k);
  }
}

export const savedAnswer = (key: string): Saved | undefined => saved.get(key);

/** GET 응답(200, 또는 `had`를 보내고 받은 304)의 JSON. 매번 새로 풀어, 받은 쪽이 고쳐도 보관한 내용은 그대로다. */
export async function readJsonKeeping(key: string, r: Response, had: Saved | undefined): Promise<unknown> {
  if (r.status === 304 && had) {
    keep(key, had);
    return JSON.parse(had.text);
  }
  const etag = r.headers?.get("etag");
  if (!etag) {
    drop(key);
    return r.json();
  }
  const text = await r.text();
  const value: unknown = JSON.parse(text);
  keep(key, { etag, text });
  return value;
}

/** 풀리는 시각을 안 알려 준 제한은 1분 뒤 풀리는 것으로 본다. */
const DEFAULT_WAIT_MS = 60_000;

const headerNumber = (r: Response, name: string): number | null => {
  const v = r.headers?.get(name)?.trim();
  return v && /^\d+$/.test(v) ? Number(v) : null;
};

/**
 * 몫이 차서 온 403·429면 풀리는 시각(ms), 아니면 null. 본문은 복사본으로 읽어 응답은 그대로 남는다.
 * x-ratelimit-reset은 한 시간 몫의 시각이라, 몫이 남아 있는데 온 제한(짧은 시간에 너무 많이 물음)에는 쓰지 않는다.
 */
export async function limitedUntil(r: Response, nowMs = Date.now()): Promise<number | null> {
  if (r.status !== 403 && r.status !== 429) return null;
  const left = headerNumber(r, "x-ratelimit-remaining");
  if (r.status === 403 && left !== 0) {
    const text = await r.clone().text().catch(() => "");
    if (!/rate limit/i.test(text)) return null;
  }
  const after = headerNumber(r, "retry-after");
  const reset = left ? null : headerNumber(r, "x-ratelimit-reset");
  if (after === null && reset === null) return nowMs + DEFAULT_WAIT_MS;
  return Math.max(after === null ? 0 : nowMs + after * 1000, reset === null ? 0 : reset * 1000);
}

// Issue·댓글에 숨겨 두는 기계용 기록 <!-- orch-<이름>:v1 {JSON} -->을 쓰고 읽는 단 한 곳. JSON 안의 < > -- 를 바꿔 써서 주석이 일찍 끝나지 않는다.

/** "state" → "orch-state:v1". 이미 "orch-"로 시작하면 그대로(예: "orch-repeat-alert-data"처럼 :v1 없는 옛 이름). */
export const markerTag = (kind) => {
  const k = String(kind ?? "");
  return k.startsWith("orch-") ? k : `orch-${k}:v1`;
};

const ESC = { "<": "\\u003c", ">": "\\u003e", "\u2028": "\\u2028", "\u2029": "\\u2029" };

/**
 * 표식 안에 넣을 JSON 한 줄. `<` `>`(→ `-->`·`<!--`·`--!>` 불가), 줄 나눔 문자 U+2028·U+2029, `--`를 \u 꼴로 바꾼다.
 * JSON.parse는 그대로 원래 값으로 읽는다. 옛 기록(< >만 막음·-->만 막음·안 막음)도 readMarkers가 그대로 읽는다.
 * 상황판(src/lib/orch)의 `(\{[^<>\n]*\})` 읽기와도 맞다(< > \n이 JSON 안에 안 남음).
 */
export function markerJson(obj) {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) throw new TypeError("표식 값은 객체여야 함");
  return JSON.stringify(obj).replace(/[<>\u2028\u2029]/g, (c) => ESC[c]).replace(/--/g, "-\\u002d");
}

/** `<!-- orch-<kind>:v1 {json} -->` */
export const writeMarker = (kind, obj) => `<!-- ${markerTag(kind)} ${markerJson(obj)} -->`;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const asText = (t) => (typeof t === "string" ? t : t == null ? "" : String(t));
// 한 표식에서 시도하는 끝(` -->`) 후보 수. 옛 '안 막은' 기록의 글 속 `-->` 몇 개를 넘기려는 것이고, 꾸민 글로 오래 돌지 않게 상한.
const MAX_ENDS = 20;

/**
 * 글 속 kind 표식의 위치와 값(앞에서부터). 한 줄 안에서 `{`로 시작해 ` -->` 앞이 `}`이고 JSON 객체로 읽히는 것만.
 * 끝 후보를 앞에서부터 시도하므로 옛 '안 막은' 기록에 `-->`가 들어 있어도 읽힌다(가장 짧게 읽히는 것 = 원래 JSON).
 * "<!-- orch-state:v1 --> 마커"처럼 표식을 말로만 쓴 글은 `{`가 없어 안 걸린다.
 * @returns {{start:number, end:number, data:object}[]}
 */
export function markerSpans(text, kind) {
  const s = asText(text);
  const head = `<!-- ${markerTag(kind)} `;
  const out = [];
  let i = s.indexOf(head);
  while (i >= 0) {
    const from = i + head.length;
    let next = from;
    if (s[from] === "{") {
      const nl = s.indexOf("\n", from);
      const lineEnd = nl < 0 ? s.length : nl;
      let j = s.indexOf(" -->", from);
      for (let tries = 0; j >= 0 && j + 4 <= lineEnd && tries < MAX_ENDS; tries++) {
        if (s[j - 1] === "}") {
          let v;
          try { v = JSON.parse(s.slice(from, j)); } catch { v = undefined; }
          if (isObj(v)) { out.push({ start: i, end: j + 4, data: v }); next = j + 4; break; }
        }
        j = s.indexOf(" -->", j + 1);
      }
    }
    i = s.indexOf(head, next);
  }
  return out;
}

/** 글 속 유효한 kind 표식 값들(앞에서부터). 없으면 []. */
export const readMarkers = (text, kind) => markerSpans(text, kind).map((m) => m.data);

/** 유효한 kind 표식 하나 — 기본 첫 번째, last면 마지막. 깨진 표식은 건너뛰고 그 앞·뒤의 정상값을 쓴다. 없으면 null. */
export function readMarker(text, kind, { last = false } = {}) {
  const all = readMarkers(text, kind);
  return (last ? all[all.length - 1] : all[0]) ?? null;
}

/**
 * 댓글들에서 kind 표식(댓글마다 첫 유효값)을 시간순으로. trust(user)가 있으면 그 작성자 댓글만(공개 저장소: 남이 표식을 흉내 냄),
 * accept(data)가 있으면 그것을 통과한 값만.
 * @returns {{data:object, comment:object}[]}
 */
export function commentMarkers(comments, kind, { trust = null, accept = null } = {}) {
  const out = [];
  for (const c of comments ?? []) {
    if (!c || (trust && !trust(c.user))) continue;
    const data = readMarkers(c.body, kind).find((d) => !accept || accept(d));
    if (data) out.push({ data, comment: c });
  }
  return out;
}

/** commentMarkers의 마지막(가장 최근 유효값). 없으면 null. */
export function lastMarker(comments, kind, opts = {}) {
  const all = commentMarkers(comments, kind, opts);
  return all[all.length - 1] ?? null;
}

/** 첫 유효 kind 표식을 새 값으로 바꾼 글. 표식이 없으면 그대로(String.replace와 같음). */
export function replaceMarker(text, kind, obj) {
  const s = asText(text);
  const m = markerSpans(s, kind)[0];
  return m ? s.slice(0, m.start) + writeMarker(kind, obj) + s.slice(m.end) : s;
}

/** Actions 봇이 쓴 글인가. 공개 저장소라 누구나 같은 모양의 글을 달 수 있어, 이 봇의 글만 믿는다. */
export const isActionsBot = (user) => !!user && Number(user.id) === 41898282 && user.type === "Bot";

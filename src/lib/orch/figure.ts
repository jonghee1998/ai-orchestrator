// 구조 탭의 그림(엔진과 프로젝트): figure.json의 타입, 모양 확인, 자리 잡기. 엔진은 허브 engine-live 갈래의 engine/figure.json, 프로젝트는 각 저장소의 docs/figure.json.
// 글·차례·건너뛰는 단계는 모두 자료에 있고, 여기서는 확인하고 자리만 잡는다. 순수 함수.
import type { OrchRun } from "./model";

export const WHO = ["user", "ai", "app"] as const;
export type Who = (typeof WHO)[number];
/** 판의 한 줄. text·list·chips 가운데 하나만 있다. */
export type SheetRow = { name: string; text?: string; list?: string[]; chips?: string[] };
type Item = { name: string; sub: string; by: string; sheet: SheetRow[] };
/** short: 단계 오른쪽 작은 칩에 쓸 짧은 이름. */
export type FigureType = Item & { key: string; short?: string };
/** on: 이 유형일 때만 거치는 단계. 없으면 늘 거친다. off: 아직 돌지 않는 단계(점선). */
export type FigureStep = Item & { id: string; who: Who; on?: string[]; off?: true };
export type FigureCommon = Item & { id: string };
/** group = 테두리로 묶음. side가 없으면 위아래로 쌓고, both는 나란히, arrow는 나란히 놓고 화살표로 잇는다. two = 좌우 두 갈래. one = from 아래로만 이어지는 칸. */
export type FigureRow = "types" | string[] | { group: string[]; name: string; note: string; side?: "both" | "arrow" } | { two: [string, string] } | { one: [string]; from: string };
export type FigurePath = { skip: string[]; num?: Record<string, number>; summary: string };
export type FigureSection = {
  /** 빈 글이면 제목 줄이 없다. */
  name: string;
  note: string;
  types: FigureType[];
  steps: FigureStep[];
  flow: FigureRow[];
  back?: { to: string; from: string[]; near?: string };
  /** 유형을 눌러 길을 고르는 구역(그림에 하나). one = 하나만, many = 여럿. */
  pick?: "one" | "many";
  /** 고른 유형(types 차례, 쉼표로 이음. 고르지 않았으면 "") → 거치는 길. pick이 있는 구역에만. */
  paths?: Record<string, FigurePath>;
};
export type Figure = {
  v: 2;
  title: string;
  hint?: string;
  who: Record<Who, string>;
  /** off 단계를 부르는 이름. */
  off?: string;
  sections: FigureSection[];
  /** 구역 사이를 잇는 오른쪽 세로줄. */
  feed?: { from: string; to: string };
  common: { name: string; items: FigureCommon[] }[];
};
/** GET /api/engine-figure 의 응답. */
export type FigureAnswer = { figure: Figure | null; error: string | null };

export class FigureFormatError extends Error {}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
/** 한 줄의 단계 id. '변경 유형' 줄에는 없다. */
export const rowSteps = (row: FigureRow): string[] => (row === "types" ? [] : Array.isArray(row) ? row : "group" in row ? row.group : "two" in row ? row.two : row.one);

function must(ok: boolean, why: string): asserts ok {
  if (!ok) throw new FigureFormatError(`figure.json 형식 오류: ${why}`);
}

/** 엔진이 v2로 내보내기 전의 자료(구역 하나, 유형 여럿 고르기)를 v2로 옮긴다. */
const fromV1 = (f: Obj): Obj => ({
  v: 2, title: "엔진 흐름", who: f.who,
  sections: [{ name: "", note: "", pick: "many", types: f.types, steps: f.steps, flow: f.flow, back: f.back, paths: isObj(f.paths) ? { "": { skip: [], summary: "변경 유형을 누르면 분류 기준과 해당 경로 표시" }, ...f.paths } : f.paths }],
  common: [{ name: "모든 단계 공통", items: f.common }],
});

/** 자료를 확인해 돌려준다. 그릴 수 없는 모양이면 까닭을 적은 FigureFormatError. */
export function parseFigure(text: string): Figure {
  let f: unknown = null;
  try { f = JSON.parse(text); } catch { must(false, "JSON이 아님"); }
  must(isObj(f), "객체가 아님");
  if (f.v === 1) f = fromV1(f);
  must(isObj(f) && f.v === 2, "v가 1이나 2가 아님");
  const who = f.who, off = f.off;
  must(isObj(who) && Object.keys(who).length === WHO.length && WHO.every((k) => typeof who[k] === "string"), "who");
  must(typeof f.title === "string" && [f.hint, off].every((v) => v === undefined || typeof v === "string"), "title·hint·off");
  must(Array.isArray(f.sections) && f.sections.length > 0 && f.sections.every(isObj), "sections");
  must(Array.isArray(f.common) && f.common.every((c) => isObj(c) && typeof c.name === "string"), "common");

  const known = new Set<string>();   // 유형·단계·공통은 판 하나를 같이 쓰니 이름표가 겹치면 안 된다
  const items = (list: unknown, name: string, idKey: "key" | "id"): Obj[] => {
    must(Array.isArray(list) && list.every(isObj), name);
    for (const x of list as Obj[]) {
      const id = x[idKey];
      must(typeof id === "string" && id !== "" && !known.has(id), `${name}의 ${idKey}가 없거나 겹침 (${String(id)})`);
      known.add(id);
      must([x.name, x.sub, x.by].every((v) => typeof v === "string"), `${name}의 '${id}' 글`);
      must(Array.isArray(x.sheet) && x.sheet.every((r) => isObj(r) && typeof r.name === "string"
        && (typeof r.text === "string" || isTexts(r.list) || isTexts(r.chips))), `${name}의 '${id}' 판`);
    }
    return list as Obj[];
  };
  const ids = new Set<unknown>(), drawn = new Set<unknown>();   // 모든 구역의 단계, 그림에 놓인 단계
  const placed = (id: unknown, where: string) => {
    must(ids.has(id), `${where}의 단계 '${String(id)}'가 steps에 없음`);
    must(drawn.has(id), `${where}의 단계 '${String(id)}'가 flow에 없음`);
  };
  for (const s of f.sections as Obj[]) {
    must(typeof s.name === "string" && typeof s.note === "string", "sections의 이름");
    const keys = items(s.types, "types", "key").map((t) => String(t.key)), steps = items(s.steps, "steps", "id"), mine = new Set<unknown>(steps.map((x) => x.id));
    for (const x of steps) {
      ids.add(x.id);
      must(WHO.some((k) => k === x.who), `steps의 '${String(x.id)}' who`);
      must(x.on === undefined || (isTexts(x.on) && x.on.every((k) => keys.includes(k))), `steps의 '${String(x.id)}' on`);
      must(x.off === undefined || (x.off === true && off !== undefined), `steps의 '${String(x.id)}' off`);
    }

    const flow: unknown = s.flow;
    must(Array.isArray(flow) && flow.length > 0 && flow.filter((row) => row === "types").length === (keys.length ? 1 : 0), "flow의 types 자리");
    flow.forEach((row: unknown, i) => {
      if (row === "types") return;
      const g = isObj(row) ? row : {}, list = isObj(row) ? row.group ?? row.two ?? row.one : row;
      must(isTexts(list) && list.length > 0 && (!g.two || list.length === 2) && (!g.one || list.length === 1), `flow의 ${i + 1}번째 줄`);
      must(!g.group || (typeof g.name === "string" && typeof g.note === "string" && (g.side === undefined || ((g.side === "both" || g.side === "arrow") && list.length === 2))), "flow의 묶음");
      if (g.one) placed(g.from, "flow의 from");
      for (const id of list) {
        must(mine.has(id), `flow의 단계 '${id}'가 steps에 없음`);
        must(!drawn.has(id), `flow에 단계 '${id}'가 두 번 있음`);
        drawn.add(id);
      }
    });
    const back = s.back;
    if (back !== undefined) {
      must(isObj(back) && isTexts(back.from) && back.from.length > 0, "back");
      for (const id of [back.to, ...back.from, ...(back.near === undefined ? [] : [back.near])]) placed(id, "back");
    }

    const paths = s.paths, pick = s.pick;
    must((pick === undefined && paths === undefined) || ((pick === "one" || pick === "many") && isObj(paths)), "pick과 paths");
    if (!isObj(paths)) continue;
    const combos = pick === "one" ? ["", ...keys] : Array.from({ length: 2 ** keys.length }, (_, n) => keys.filter((_, i) => Math.floor(n / 2 ** i) % 2 === 1).join(","));
    for (const combo of combos) {
      const p = paths[combo];
      must(isObj(p), `paths에 '${combo}'가 없음`);
      must(isTexts(p.skip) && p.skip.every((id) => mine.has(id)) && typeof p.summary === "string"
        && (p.num === undefined || (isObj(p.num) && Object.entries(p.num).every(([id, v]) => mine.has(id) && typeof v === "number"))), `paths의 '${combo}'`);
    }
  }
  must((f.sections as Obj[]).filter((s) => s.pick).length === 1, "pick이 있는 구역은 하나여야 함");
  for (const c of f.common as Obj[]) items(c.items, "common", "id");
  if (f.feed !== undefined) { must(isObj(f.feed), "feed"); placed(f.feed.from, "feed"); placed(f.feed.to, "feed"); }
  return f as unknown as Figure;
}

/** 다시 읽기에 실패하면 마지막으로 읽은 그림을 남기고 까닭만 새로 적는다. */
export const keepFigure = (prev: FigureAnswer, next: FigureAnswer): FigureAnswer => ({ figure: next.figure ?? prev.figure, error: next.error });

/** 고른 유형의 길. 길을 고르는 구역이 아니면 undefined. */
export const pathOf = (s: FigureSection, sel: readonly string[]): FigurePath | undefined => s.paths?.[s.types.map((t) => t.key).filter((k) => sel.includes(k)).join(",")];

/** 작업 칸의 막대 한 칸: 같은 번호의 단계는 한 칸(이름은 ' · '로 이음). ids는 그 칸에 든 단계. */
export type BarCell = { ids: string[]; name: string };

/**
 * 그 유형(see·do·store·risk 가운데 '예'인 것)의 일이 거치는 길을 막대 칸으로: 길을 고르는 구역(pick)의 pathOf(...).num 차례대로.
 * 길에 num이 없거나 자료에 그 유형의 길이 없으면 null(막대와 단계 목록 없이 지금 상태 글만).
 */
export function barOf(f: Figure, kinds: readonly string[]): BarCell[] | null {
  const section = f.sections.find((s) => s.pick), num = section && pathOf(section, kinds)?.num;
  if (!section || !num) return null;
  const name = (id: string) => section.steps.find((x) => x.id === id)?.name ?? id;
  const cells = new Map<number, string[]>();
  for (const [id, n] of Object.entries(num)) cells.set(n, [...(cells.get(n) ?? []), id]);
  return [...cells].sort((a, b) => a[0] - b[0]).map(([, ids]) => ({ ids, name: ids.map(name).join(" · ") }));
}

/** 지금 단계 at가 든 막대 칸의 차례(0부터). 검수(review)가 길에 없으면 자동 검사(ci)로 본다. 어디에도 없으면 -1. */
export function cellOf(bar: readonly BarCell[], at: string | null): number {
  const find = (id: string) => bar.findIndex((c) => c.ids.includes(id));
  const i = at === null ? -1 : find(at);
  return i >= 0 || at !== "review" ? i : find("ci");
}

/** 단계 id의 이름(그림의 어느 구역이든). */
export const stepName = (f: Figure, id: string | null): string | null => f.sections.flatMap((s) => s.steps).find((x) => x.id === id)?.name ?? null;
/** 유형 key의 이름(화면·동작 …). */
export const typeName = (f: Figure, key: string): string => f.sections.flatMap((s) => s.types).find((t) => t.key === key)?.name ?? key;

/** 막대에 지금 칸을 칠하는 작업인가(시작 전이거나 모르는 상태면 모두 빈 칸). */
export const lit = (r: Pick<OrchRun, "show">): boolean => !["approve", "queue", "unknown"].includes(r.show);

/** 작업 칸의 '지금' 글. step은 그림에서 읽은 지금 단계의 이름(그림을 못 읽었으면 null: 상태 글만). */
export function nowText(r: Pick<OrchRun, "show" | "statusLabel">, step: string | null): string {
  switch (r.show) {
    case "ask": return `답 필요 · ${step ?? r.statusLabel}`;
    case "got": return step ? `답 받음 · ${step}` : r.statusLabel;
    case "limit": return step ? `한도 기다림 · ${step}` : "한도 기다림";
    case "stop": return step ? `멈춤 · ${step}` : "멈춤";
    case "approve": return "승인 대기";
    case "queue": return "차례 기다림";
    case "unknown": return r.statusLabel;
    default: return step ?? r.statusLabel;
  }
}

/** '8분 · $1.10', 비용이 아직 0이면 '8분'. 시작 전이면 없다. 시간을 모르면 '확인하지 못했어요'. */
export function usageText(r: Pick<OrchRun, "show" | "minutes" | "cost">): string | null {
  if (!lit(r)) return null;
  const time = r.minutes === null ? "확인하지 못했어요" : `${Math.round(r.minutes)}분`;
  return r.cost ? `${time} · $${r.cost.toFixed(2)}` : time;
}

export type Box = { x: number; y: number; w: number; h: number };
export type FigureHead = [x: number, y: number, way: "down" | "up" | "right" | "left"];
export type FigureLayout = {
  W: number;
  H: number;
  box: Record<string, Box>;
  types: (Box & { key: string })[];
  heads: (Box & { name: string; note: string })[];
  groups: (Box & { name: string; note: string })[];
  lines: { d: string; head?: FigureHead }[];
  /** 조건이 있는 단계 오른쪽의 유형 칩. */
  cells: (Box & { step: string; key: string; name: string; on: boolean })[];
};

/** 폭 W(px)에서 칸·선·글의 자리. 단계의 차례와 묶음, 잇는 줄은 자료(flow, back, feed)를 따른다. */
export function layout(f: Figure, W: number): FigureLayout {
  // 왼쪽 여백에는 되돌아가는 줄, 오른쪽 여백에는 구역을 잇는 줄(feed)이 지난다. feed가 없으면 오른쪽 여백도 없다.
  const RH = 44, GAP = 14, LEFT = 16, CW = 30, CG = 3, HEAD = 26, r = 6, MID = f.feed ? 14 : 18, X1 = W - (f.feed ? LEFT : 0), full = X1 - LEFT, half = (full - MID) / 2;
  const box: FigureLayout["box"] = {}, cells: FigureLayout["cells"] = [], lines: FigureLayout["lines"] = [], groups: FigureLayout["groups"] = [], heads: FigureLayout["heads"] = [], types: FigureLayout["types"] = [];
  const groupOf: Record<string, Box> = {};
  const line = (d: string, head?: FigureHead) => { lines.push({ d, head }); };
  const down = (x: number, a: number, b: number) => line(`M${x} ${a}V${b - 1.5}`, [x, b - 1, "down"]);
  const across = (a: number, b: number, at: number) => line(`M${a} ${at}H${b - 1.5}`, [b - 1, at, "right"]);
  const mid = (id: string) => box[id].x + box[id].w / 2;
  /** 고르게 나눈 j번째 칸. */
  const pair = (id: string, j: number, y: number) => { box[id] = { x: LEFT + j * (half + MID), y, w: half, h: RH }; };
  let y = 0;
  f.sections.forEach((s, si) => {
    if (si) y += 30;
    if (s.name) { heads.push({ x: LEFT, y, w: full, h: 20, name: s.name, note: s.note }); y += 30; }
    const step = Object.fromEntries(s.steps.map((x) => [x.id, x])), n = s.types.length;
    const chips = CW * n + CG * (n - 1), narrow = full - chips - 8, cx = LEFT + narrow / 2;
    /** 조건이 있는 단계는 좁게 두고 오른쪽에 유형 칩, 늘 거치는 단계는 전체 폭. */
    const place = (id: string, at: number, inset = 0) => {
      const on = step[id].on;
      box[id] = { x: LEFT + inset, y: at, w: on ? narrow - inset * 2 - (inset ? 6 - inset : 0) : full - inset * 2, h: RH };
      if (on) s.types.forEach((t, i) => cells.push({ step: id, key: t.key, name: t.short ?? t.name, on: on.includes(t.key), x: X1 - chips + i * (CW + CG) - inset, y: at + 9, w: CW, h: 26 }));
    };
    let edge = f.feed ? LEFT : 0, forked = false;   // edge: 유형 줄까지는 되돌아가는 줄이 없으니 왼쪽 끝부터 쓴다. forked: 바로 앞줄이 두 갈래
    s.flow.forEach((row, i) => {
      if (row === "types") {   // 유형: 모두에 이어지는 가로줄이 위아래로
        const w = (X1 - edge - 6 * (n - 1)) / n, end = y;
        if (i) y += 16;
        const at = s.types.map((t, j) => ({ key: t.key, x: edge + j * (w + 6), y, w, h: 48 })), xs = at.map((b) => b.x + b.w / 2);
        const bus = (by: number, a: number, b: number) => { line(`M${xs[0]} ${by}H${xs[n - 1]}`); for (const x of xs) line(`M${x} ${a}V${b}`); };
        if (i) { line(`M${mid(rowSteps(s.flow[i - 1]).slice(-1)[0])} ${end}V${end + 8}`); bus(end + 8, end + 8, y); }
        bus(y + 56, y + 48, y + 56);
        types.push(...at); y += 56; edge = LEFT;
        return;
      }
      const top = y, g = Array.isArray(row) ? null : row;
      if (i) y += GAP;
      if (g && "two" in g) {
        g.two.forEach((id, j) => { pair(id, j, y); if (i) down(mid(id), top, y); });
        y += RH; forked = true;
        return;
      }
      if (g && "one" in g) {
        place(g.one[0], y); down(mid(g.from), top, y);
        y += RH; forked = false;
        return;
      }
      if (i && g && g.side && (forked || g.side === "both")) for (const j of [0, 1]) down(LEFT + half / 2 + j * (half + MID), top, y);
      else if (i && s.back?.near && rowSteps(row).includes(s.back.near) && rowSteps(s.flow[i - 1]).includes(s.back.to)) {   // 구현과 사전 검사는 서로 오간다
        down(cx - 7, top, y);
        line(`M${cx + 7} ${y}V${top + 1.5}`, [cx + 7, top + 1, "up"]);
      } else if (i) down(cx, top, y);
      forked = false;
      if (g) {
        const b = { x: LEFT, y, w: full, h: HEAD + (g.side ? 1 : g.group.length) * (RH + 8) }, w = (full - 16 - MID) / 2;
        groups.push({ ...b, name: g.name, note: g.note });
        g.group.forEach((id, j) => {
          if (g.side) box[id] = { x: LEFT + 8 + j * (w + MID), y: y + HEAD, w, h: RH }; else place(id, y + HEAD + j * (RH + 8), 8);
          groupOf[id] = b;
        });
        if (g.side === "arrow") across(LEFT + 8 + w, LEFT + 8 + w + MID, y + HEAD + RH / 2);
        y += b.h;
        return;
      }
      const list = row as string[];
      if (list.length === 1) place(list[0], y);
      else {   // 한 줄에 여럿이면 고르게 나눈다. 왼쪽 끝부터 쓰는 맨 위의 둘(요청 → 명세)만 앞 칸이 좁다
        const w = edge === 0 && !i && list.length === 2 ? 76 : (X1 - edge - MID * (list.length - 1)) / list.length;
        list.forEach((id, j) => {
          const x = edge + j * (w + MID);
          box[id] = { x, y, w: j === list.length - 1 ? X1 - x : w, h: RH };
          if (j) across(x - MID, x, y + RH / 2);
        });
      }
      y += RH;
    });
    if (s.back) {   // 되돌아가는 길: 왼쪽 세로줄 하나에 모여 to로. 묶음 안의 단계는 묶음 머리에서 나온다
      const X = 6, my = box[s.back.to].y + 22, from = s.back.from.map((id) => (groupOf[id] ? groupOf[id].y + 13 : box[id].y + 22)).sort((a, b) => b - a), ey = from[0];
      line(`M${LEFT} ${ey}H${X + r}Q${X} ${ey} ${X} ${ey - r}V${my + r}Q${X} ${my} ${X + r} ${my}H${LEFT - 1.5}${from.slice(1).map((at) => `M${LEFT} ${at}H${X}`).join("")}`, [LEFT - 1, my, "right"]);
    }
  });
  if (f.feed) {   // 오른쪽 세로줄. 묶음 안의 단계는 묶음끼리 잇는다
    const [a, b] = [f.feed.from, f.feed.to].map((id) => groupOf[id] ?? box[id]), X = W - 6, ay = a.y + a.h / 2, by = b.y + b.h / 2;
    line(`M${X1} ${ay}H${X - r}Q${X} ${ay} ${X} ${ay + r}V${by - r}Q${X} ${by} ${X - r} ${by}H${X1 + 1.5}`, [X1 + 1, by, "left"]);
  }
  return { W, H: y, box, types, heads, groups, lines, cells };
}

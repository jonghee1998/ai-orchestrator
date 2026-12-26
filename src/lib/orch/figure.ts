// 구조 탭의 엔진 흐름 그림: 엔진이 내보낸 engine/figure.json(engine-live 갈래)의 타입, 모양 확인, 자리 잡기.
// 글·차례·건너뛰는 단계는 모두 자료에 있고, 여기서는 확인하고 자리만 잡는다. 순수 함수.

export const WHO = ["user", "ai", "app"] as const;
export type Who = (typeof WHO)[number];
/** 판의 한 줄. text·list·chips 가운데 하나만 있다. */
export type SheetRow = { name: string; text?: string; list?: string[]; chips?: string[] };
type Item = { name: string; sub: string; by: string; sheet: SheetRow[] };
export type FigureType = Item & { key: string };
/** on: 이 유형일 때만 거치는 단계. 없으면 늘 거친다. */
export type FigureStep = Item & { id: string; who: Who; on?: string[] };
export type FigureCommon = Item & { id: string };
export type FigureRow = "types" | string[] | { group: string[]; name: string; note: string };
export type FigurePath = { skip: string[]; num: Record<string, number>; summary: string };
export type Figure = {
  v: 1;
  who: Record<Who, string>;
  types: FigureType[];
  steps: FigureStep[];
  flow: FigureRow[];
  back: { to: string; from: string[]; near: string };
  /** 유형 조합(자료의 types 차례, 쉼표로 이음) → 거치는 길. */
  paths: Record<string, FigurePath>;
  common: FigureCommon[];
};
/** GET /api/engine-figure 의 응답. */
export type FigureAnswer = { figure: Figure | null; error: string | null };

export class FigureFormatError extends Error {}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
/** 한 줄의 단계 id. '변경 유형' 줄에는 없다. */
export const rowSteps = (row: FigureRow): string[] => (row === "types" ? [] : Array.isArray(row) ? row : row.group);

function must(ok: boolean, why: string): asserts ok {
  if (!ok) throw new FigureFormatError(`figure.json 형식 오류: ${why}`);
}

/** 자료를 확인해 돌려준다. 그릴 수 없는 모양이면 까닭을 적은 FigureFormatError. */
export function parseFigure(text: string): Figure {
  let f: unknown = null;
  try { f = JSON.parse(text); } catch { must(false, "JSON이 아님"); }
  must(isObj(f), "객체가 아님");
  must(f.v === 1, "v가 1이 아님");
  const who = f.who;
  must(isObj(who) && Object.keys(who).length === WHO.length && WHO.every((k) => typeof who[k] === "string"), "who");

  const known = new Set<string>();   // 유형·단계·공통은 판 하나를 같이 쓰니 이름표가 겹치면 안 된다
  const items = (list: unknown, name: string, idKey: "key" | "id"): Obj[] => {
    must(Array.isArray(list) && list.length > 0 && list.every(isObj), name);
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
  const keys = items(f.types, "types", "key").map((t) => String(t.key));
  const steps = items(f.steps, "steps", "id"), ids = new Set<unknown>(steps.map((s) => s.id));
  items(f.common, "common", "id");
  for (const s of steps) {
    must(WHO.some((k) => k === s.who), `steps의 '${String(s.id)}' who`);
    must(s.on === undefined || (isTexts(s.on) && s.on.every((k) => keys.includes(k))), `steps의 '${String(s.id)}' on`);
  }

  const flow: unknown = f.flow, drawn = new Set<unknown>();
  must(Array.isArray(flow) && flow.includes("types"), "flow에 types가 없음");
  flow.forEach((row: unknown, i) => {
    if (row === "types") { must(i > 0 && flow.indexOf("types") === i, "flow의 types 자리"); return; }
    must(!isObj(row) || (typeof row.name === "string" && typeof row.note === "string"), "flow의 묶음 이름");
    const list = isObj(row) ? row.group : row;
    must(isTexts(list) && list.length > 0, `flow의 ${i + 1}번째 줄`);
    for (const id of list) {
      must(ids.has(id), `flow의 단계 '${id}'가 steps에 없음`);
      must(!drawn.has(id), `flow에 단계 '${id}'가 두 번 있음`);
      drawn.add(id);
    }
  });
  const back = f.back;
  must(isObj(back) && isTexts(back.from) && back.from.length > 0, "back");
  for (const id of [back.to, back.near, ...back.from]) {
    must(ids.has(id), `back의 단계 '${String(id)}'가 steps에 없음`);
    must(drawn.has(id), `back의 단계 '${String(id)}'가 flow에 없음`);
  }

  const paths = f.paths;
  must(isObj(paths), "paths");
  for (let n = 1; n < 2 ** keys.length; n++) {
    const combo = keys.filter((_, i) => Math.floor(n / 2 ** i) % 2 === 1).join(","), p = paths[combo];
    must(isObj(p), `paths에 '${combo}'가 없음`);
    must(isTexts(p.skip) && p.skip.every((id) => ids.has(id)) && typeof p.summary === "string"
      && isObj(p.num) && Object.entries(p.num).every(([id, v]) => ids.has(id) && typeof v === "number"), `paths의 '${combo}'`);
  }
  return f as unknown as Figure;
}

/** 다시 읽기에 실패하면 마지막으로 읽은 그림을 남기고 까닭만 새로 적는다. */
export const keepFigure = (prev: FigureAnswer, next: FigureAnswer): FigureAnswer => ({ figure: next.figure ?? prev.figure, error: next.error });

/** 고른 유형의 길. 고른 것이 없으면 null. */
export function pathOf(f: Figure, sel: readonly string[]): FigurePath | null {
  const on = f.types.map((t) => t.key).filter((k) => sel.includes(k));
  return on.length ? f.paths[on.join(",")] : null;
}

export type Box = { x: number; y: number; w: number; h: number };
export type FigureHead = [x: number, y: number, way: "down" | "up" | "right"];
export type FigureLayout = {
  W: number;
  H: number;
  box: Record<string, Box>;
  types: (Box & { key: string })[];
  groups: (Box & { name: string; note: string })[];
  lines: { d: string; head?: FigureHead }[];
  /** 조건이 있는 단계 오른쪽의 유형 칩. */
  cells: (Box & { step: string; key: string; name: string; on: boolean })[];
};

/** 폭 W(px)에서 칸·선·글의 자리. 단계의 차례와 묶음, 되돌아가는 길은 자료(f.flow, f.back)를 따른다. */
export function layout(f: Figure, W: number): FigureLayout {
  const RH = 44, GAP = 14, LEFT = 16, CW = 30, CG = 3, n = f.types.length;
  const step = Object.fromEntries(f.steps.map((s) => [s.id, s]));
  const chips = CW * n + CG * (n - 1), narrow = W - LEFT - chips - 8, cx = LEFT + narrow / 2;
  const box: FigureLayout["box"] = {}, cells: FigureLayout["cells"] = [], lines: FigureLayout["lines"] = [], groups: FigureLayout["groups"] = [];
  const headOf: Record<string, number> = {};   // 묶음 안 단계 → 되돌아가는 선이 나오는 높이(묶음 머리)
  let types: FigureLayout["types"] = [], y = 0, top = true;
  const line = (d: string, head?: FigureHead) => { lines.push({ d, head }); };
  const down = (x: number, a: number, b: number) => line(`M${x} ${a}V${b - 1.5}`, [x, b - 1, "down"]);
  const across = (a: number, b: number, at: number) => line(`M${a} ${at}H${b - 1.5}`, [b - 1, at, "right"]);
  /** 조건이 있는 단계는 좁게 두고 오른쪽에 유형 칩, 늘 거치는 단계는 전체 폭. */
  const place = (id: string, at: number, inset = 0) => {
    const on = step[id].on;
    box[id] = { x: LEFT + inset, y: at, w: on ? narrow - inset * 2 - (inset ? 6 - inset : 0) : W - LEFT - inset * 2, h: RH };
    if (on) f.types.forEach((t, i) => cells.push({ step: id, key: t.key, name: t.name, on: on.includes(t.key), x: W - chips + i * (CW + CG) - inset, y: at + 9, w: CW, h: 26 }));
  };
  f.flow.forEach((row, i) => {
    if (row === "types") {   // 변경 유형: 모두에 이어지는 가로줄이 위아래로
      const w = (W - 6 * (n - 1)) / n, end = y, last = box[rowSteps(f.flow[i - 1]).slice(-1)[0]], cc = last.x + last.w / 2;
      y += 16;
      types = f.types.map((t, j) => ({ key: t.key, x: j * (w + 6), y, w, h: 48 }));
      const mid = types.map((b) => b.x + b.w / 2);
      const bus = (at: number, a: number, b: number) => { line(`M${mid[0]} ${at}H${mid[n - 1]}`); for (const x of mid) line(`M${x} ${a}V${b}`); };
      line(`M${cc} ${end}V${end + 8}`); bus(end + 8, end + 8, y); bus(y + 56, y + 48, y + 56);
      y += 56; top = false;
      return;
    }
    if (i) {
      if (Array.isArray(row) && row.includes(f.back.near) && rowSteps(f.flow[i - 1]).includes(f.back.to)) {   // 구현과 사전 검사는 서로 오간다
        down(cx - 7, y, y + GAP);
        line(`M${cx + 7} ${y + GAP}V${y + 1.5}`, [cx + 7, y + 1, "up"]);
      } else down(cx, y, y + GAP);
      y += GAP;
    }
    if (!Array.isArray(row)) {
      const g = { x: LEFT, y, w: W - LEFT, h: 26 + row.group.length * (RH + 8), name: row.name, note: row.note };
      groups.push(g);
      row.group.forEach((id, j) => { place(id, g.y + 26 + j * (RH + 8), 8); headOf[id] = g.y + 13; });
      y += g.h;
      return;
    }
    if (row.length === 1) place(row[0], y);
    else {   // 한 줄에 여럿이면 고르게 나눈다. 맨 위의 둘(요청 → 명세)만 앞 칸이 좁다
      const x0 = top ? 0 : LEFT, w = (W - x0 - 18 * (row.length - 1)) / row.length;
      row.forEach((id, j) => {
        box[id] = top && row.length === 2 ? { x: j * 94, y, w: j ? W - 94 : 76, h: RH } : { x: x0 + j * (w + 18), y, w, h: RH };
        if (j) across(box[id].x - 18, box[id].x, y + 22);
      });
    }
    y += RH;
  });
  // 되돌아가는 길: 왼쪽 세로줄 하나에 모여 구현으로
  const X = 6, r = 6, my = box[f.back.to].y + 22, from = f.back.from.map((id) => headOf[id] ?? box[id].y + 22).sort((a, b) => b - a), ey = from[0];
  line(`M${LEFT} ${ey}H${X + r}Q${X} ${ey} ${X} ${ey - r}V${my + r}Q${X} ${my} ${X + r} ${my}H${LEFT - 1.5}${from.slice(1).map((at) => `M${LEFT} ${at}H${X}`).join("")}`, [LEFT - 1, my, "right"]);
  return { W, H: y, box, types, groups, lines, cells };
}

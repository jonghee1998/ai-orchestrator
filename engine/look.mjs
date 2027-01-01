// 겉만 바뀌었나: 글·모양을 지우고 남는 뼈대(계산·조건·부르는 함수·손잡이)가 전과 같은지 견준다. 헷갈리면 검수로 간다.
import { createRequire } from "node:module";
import path from "node:path";
import { LOOK_FILE, MEMO_FILE, SCREEN_FILE } from "./scope.mjs";

const LOOK = new Set(["className", "style", "alt", "title", "placeholder", "aria-label", "width", "height", "size", "color", "weight"]);

function bones(ts, src) {
  const file = ts.createSourceFile("a.tsx", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX), units = [];
  const plain = (n) => ts.isStringLiteralLike(n) || ts.isNumericLiteral(n) || (ts.isObjectLiteralExpression(n) && n.properties.every((p) => ts.isPropertyAssignment(p) && plain(p.initializer)));
  // 계산·조건은 적힌 차례까지 한 덩이로 본다. 그 안에 든 화면 조각은 이름만 남기고 따로 본다.
  const words = (n) => {
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) { screen(n); return [`<${(n.openingElement ?? n).tagName?.getText() ?? ""}>`]; }
    const kids = n.getChildren(file).filter((k) => !ts.isJSDoc(k));
    return kids.length ? kids.flatMap(words) : [n.getText(file)];
  };
  const unit = (n, head = "") => units.push([head, ...words(n)].join(" "));
  function screen(n) {
    const open = n.openingElement ?? n;
    if (open.tagName) units.push(`<${open.tagName.getText()}>`);
    for (const a of open.attributes?.properties ?? []) {
      const v = a.initializer;
      if (!(ts.isJsxAttribute(a) && LOOK.has(a.name.getText()) && (!v || ts.isStringLiteral(v) || (ts.isJsxExpression(v) && v.expression && plain(v.expression))))) unit(a);
    }
    for (const k of n.children ?? []) {
      if (ts.isJsxText(k)) continue;
      if (!ts.isJsxExpression(k)) screen(k); else if (k.expression && !plain(k.expression)) unit(k.expression);
    }
    units.push("</>");   // 무엇의 안에 들었나: 단추를 폼 밖으로 옮기면 하는 일이 달라진다
  }
  unit(file);
  return JSON.stringify(units);
}

/** changes: [{ file, before, after }] → 겉만 바뀌었으면 null, 아니면 까닭. */
export function notOnlyLook(changes, cwd = process.cwd()) {
  let ts = null;
  try { ts = createRequire(path.join(cwd, "package.json"))("typescript"); } catch { /* 이 저장소에는 없음 */ }
  for (const { file, before, after } of changes) {
    if (LOOK_FILE.test(file) || MEMO_FILE.test(file)) continue;
    if (!SCREEN_FILE.test(file) || !ts) return `${file}은 겉만 바뀌었는지 가릴 수 없음`;
    if (before == null || after == null) return `${file}이 새로 생기거나 지워짐`;
    if (bones(ts, before) !== bones(ts, after)) return `${file}에서 글·모양 말고 다른 것도 바뀜`;
  }
  return null;
}

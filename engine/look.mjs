// 겉만 바뀌었나: 글·모양을 지우고 남는 뼈대(계산·조건·부르는 함수·손잡이)가 전과 같은지 견준다. 헷갈리면 '아니오'라서 검수로 간다.
import { createRequire } from "node:module";
import path from "node:path";

const LOOK = new Set(["className", "style", "alt", "title", "placeholder", "aria-label", "width", "height", "size", "color", "weight"]);

function bones(ts, src) {
  const file = ts.createSourceFile("a.tsx", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX), count = {};
  const plain = (n) => ts.isStringLiteralLike(n) || ts.isNumericLiteral(n) || ts.isJsxText(n)
    || (ts.isObjectLiteralExpression(n) && n.properties.every((p) => ts.isPropertyAssignment(p) && plain(p.initializer)));
  const add = (t) => { const k = t.replace(/\s+/g, " "); count[k] = (count[k] ?? 0) + 1; };
  const jsx = (n) => ts.isJsxElement(n) || ts.isJsxOpeningElement(n) || ts.isJsxClosingElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxAttributes(n) || ts.isJsxFragment(n);
  (function visit(n) {
    if (ts.isImportDeclaration(n) || ts.isJsxText(n)) return;
    if (ts.isJsxAttribute(n)) {
      const v = n.initializer;
      if (LOOK.has(n.name.getText()) && (!v || ts.isStringLiteral(v) || (ts.isJsxExpression(v) && v.expression && plain(v.expression)))) return;
      add(n.getText());
    } else if (ts.isJsxExpression(n)) { if (!n.expression || plain(n.expression)) return; }
    else if (!jsx(n) && n.getChildCount() === 0) add(n.getText());
    ts.forEachChild(n, visit);
  })(file);
  return JSON.stringify(Object.entries(count).sort());
}

/** changes: [{ file, before, after }] → 겉만 바뀌었으면 null, 아니면 까닭. */
export function notOnlyLook(changes, cwd = process.cwd()) {
  let ts = null;
  try { ts = createRequire(path.join(cwd, "package.json"))("typescript"); } catch { /* 이 저장소에는 없음 */ }
  for (const { file, before, after } of changes) {
    if (/\.(css|svg|png|webp|ico)$/.test(file)) continue;
    if (!/\.[jt]sx$/.test(file) || !ts) return `${file}은 겉만 바뀌었는지 가릴 수 없음`;
    if (before == null || after == null) return `${file}이 새로 생기거나 지워짐`;
    if (bones(ts, before) !== bones(ts, after)) return `${file}에서 글·모양 말고 다른 것도 바뀜`;
  }
  return null;
}

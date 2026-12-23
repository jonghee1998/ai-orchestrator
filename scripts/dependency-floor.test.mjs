// 보안 구멍이 알려진 라이브러리가 옛 버전으로 돌아가지 않게 막는 회귀 테스트 (2026-12-12).
// GitHub 보안 알림(Dependabot alerts)을 켜자 postcss 4건(높음 2)이 떴다 — Next가 자체로 묶어 쓰는 postcss 8.4.31.
// package.json overrides($postcss = 허브가 직접 쓰는 버전)로 맞췄고, 잠금 파일을 다시 만들다 overrides가 빠지거나 옛 버전이 돌아오면 이 테스트가 실패한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const FLOOR = { postcss: '8.5.23' };
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const cmp = (a, b) => { const x = a.split(/[.-]/).map(Number), y = b.split(/[.-]/).map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };

test('잠금 파일의 모든 postcss가 보안 수정 버전 이상', () => {
  for (const [name, floor] of Object.entries(FLOOR)) {
    const found = Object.entries(lock.packages).filter(([p]) => p === `node_modules/${name}` || p.endsWith(`/node_modules/${name}`));
    assert.ok(found.length, `${name}이 잠금 파일에 없음`);
    for (const [p, v] of found) assert.ok(cmp(v.version, floor) >= 0, `${p} ${v.version} < ${floor}`);
  }
});

test('package.json overrides가 postcss를 올려 둠(Next가 묶은 옛 postcss 대신)', () => {
  assert.ok(pkg.overrides?.postcss, 'overrides.postcss 없음');
});

test('버전 비교 함수', () => {
  assert.ok(cmp('8.4.31', '8.5.23') < 0);
  assert.ok(cmp('8.5.35', '8.5.23') > 0);
  assert.equal(cmp('8.5.23', '8.5.23'), 0);
});

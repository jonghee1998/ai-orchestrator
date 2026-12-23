/**
 * GitHub 파일 목록(compare·pulls/{n}/files)에서 경로를 모두: 새 경로(filename)와 이름 바꾼 옛 경로(previous_filename).
 * 옛 경로를 빼면 화면·데이터 파일을 다른 폴더로 옮긴 PR이 그 규칙(사진 확인·전체 검사·위험도)을 지나친다(2.223.0).
 * 엔진의 '바뀐 파일' 판단은 모두 이 함수로 읽는다 — changed-paths.test가 filename만 뽑는 곳을 막는다.
 */
export function changedPaths(files) {
  const out = new Set();
  for (const f of files ?? []) for (const p of [f?.filename, f?.previous_filename]) if (p) out.add(p);
  return [...out];
}

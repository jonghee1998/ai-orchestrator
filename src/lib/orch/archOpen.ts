// 구조 탭 카드 펼침 상태. localStorage 키 하나에 펼친 카드 id(자기 카드 "self", 나머지는 저장소 이름) 배열을 JSON 으로 저장한다.
// 저장소 접근이 막히거나 값이 깨져 있으면 모두 접힘.

export const ARCH_OPEN_KEY = "orch.arch.open";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

export function readArchOpen(storage: () => StorageLike | null | undefined): string[] {
  try {
    const raw = storage()?.getItem(ARCH_OPEN_KEY);
    if (!raw) return [];
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && x !== ""))] : [];
  } catch {
    return [];
  }
}

export function writeArchOpen(storage: () => StorageLike | null | undefined, ids: string[]): boolean {
  try {
    const s = storage();
    if (!s) return false;
    s.setItem(ARCH_OPEN_KEY, JSON.stringify([...new Set(ids)]));
    return true;
  } catch {
    return false;
  }
}

export function toggleArchOpen(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((r) => r !== id) : [...list, id];
}

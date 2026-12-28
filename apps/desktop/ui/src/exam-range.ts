import type { Week } from '@learningxxx/contracts';

/** "3주차", "1주차~8주차", or "1주차~8주차 중 6개" when weeks are skipped. Unknown weeks are left out. */
export function examRangeLabel(weeks: readonly Pick<Week, 'id' | 'label' | 'order'>[], ids: readonly string[]): string {
  const ordered = weeks.toSorted((a, b) => a.order - b.order);
  const idx = ordered.flatMap((w, i) => (ids.includes(w.id) ? [i] : []));
  if (!idx.length) return '주차 정보 없음';
  const first = ordered[idx[0]!]!.label, last = ordered[idx.at(-1)!]!.label;
  if (idx.length === 1) return first;
  const contiguous = idx.at(-1)! - idx[0]! + 1 === idx.length;
  return contiguous ? `${first}~${last}` : `${first}~${last} 중 ${idx.length}개`;
}

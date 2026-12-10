export const semesterPages = [
  { id: 'home', title: '오늘', icon: 'home' },
  { id: 'schedule', title: '일정', icon: 'calendar' },
  { id: 'courses', title: '내 과목', icon: 'book' },
  { id: 'grades', title: '학기 현황', icon: 'chart' },
  { id: 'batch', title: '일괄 작업', icon: 'tasks' },
] as const;

export type SemesterPage = typeof semesterPages[number]['id'];

export function isSemesterPage(id: string): id is SemesterPage {
  return semesterPages.some(page => page.id === id);
}

import { isSemesterPage, type SemesterPage } from './semester.ts';
/** UI-only screen identity. This is not an instruction to attach content or switch conversations. */
export interface ScreenContext {
  section: SemesterPage | 'review' | 'book' | 'info' | 'tasks' | 'notice' | 'media';
  courseId?: string | undefined;
  courseTitle?: string | undefined;
  week?: string | undefined;
  resource?: { title: string; page?: number | undefined } | undefined;
}
const LABELS = { review: '복습·시험', home: '오늘', schedule: '일정', courses: '내 과목', grades: '학기 현황', batch: '일괄 작업', book: '강의 자료', info: '강의 정보', tasks: '과제', notice: '공지', media: '녹음·전사' };
export function screenContextLabel(context: ScreenContext): string {
  if (isSemesterPage(context.section)) return LABELS[context.section];
  const resource = ['book', 'tasks', 'notice'].includes(context.section) ? context.resource : undefined;
  return [LABELS[context.section], context.courseTitle, ['book', 'tasks', 'notice'].includes(context.section) ? context.week : undefined, resource?.title,
    resource?.page ? `${resource.page}쪽` : undefined].filter(Boolean).join(' · ');
}

/** Preserve the existing transport contract; never send stale PDF data for another screen. */
export function screenViewing(context: ScreenContext): { week?: string; title?: string; page?: number } | undefined {
  if (isSemesterPage(context.section) || !context.courseId) return undefined;
  const resourceScreen = ['book', 'tasks', 'notice'].includes(context.section);
  return { ...(resourceScreen && context.week ? { week: context.week } : {}), title: resourceScreen ? context.resource?.title ?? LABELS[context.section] : LABELS[context.section],
    ...(resourceScreen && context.resource?.page ? { page: context.resource.page } : {}) };
}

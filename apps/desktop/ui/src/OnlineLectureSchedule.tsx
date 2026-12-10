import { courseLabel, duplicateCourseNames, notOpenYet, type Course, type CourseLearningStatus, type LearningItem } from '@learningxxx/contracts';
import { Badges } from './LearningBadges.tsx';
import { formatSeoul } from './library.ts';

type Lecture = { course: Course; item: LearningItem; upcoming: boolean; closed: boolean };
const PREVIEW_COUNT = 5;

export function OnlineLectureSchedule({ courses, statuses, now, loading, error, onRefresh, onOpen }: {
  courses: readonly Course[];
  statuses: readonly CourseLearningStatus[];
  now: Date;
  loading: boolean;
  error: string;
  onRefresh: () => void;
  onOpen: (courseId: string, weekLabel: string | undefined) => void;
}) {
  const byId = new Map(courses.map(course => [course.id, course]));
  const duplicates = duplicateCourseNames(courses);
  const lectures = statuses.flatMap(status => {
    const course = byId.get(status.courseId);
    if (!course) return [];
    return status.items.filter(item => item.kind === 'video').map((item): Lecture => ({
      course, item, upcoming: notOpenYet(item, now), closed: !!item.lockAt && Date.parse(item.lockAt) <= now.getTime(),
    }));
  }).sort((a, b) => Number(a.upcoming) - Number(b.upcoming) ||
    (a.item.dueAt ?? a.item.unlockAt ?? a.item.lockAt ?? '9999').localeCompare(b.item.dueAt ?? b.item.unlockAt ?? b.item.lockAt ?? '9999'));
  const done = ({ item, closed }: Lecture) => closed || (item.usesAttendance ? item.attendance === 'attendance' : item.completed === true);
  const active = lectures.filter(lecture => !done(lecture));
  const past = lectures.filter(done);

  const rows = (items: Lecture[]) => <ul className="schedule-lectures">{items.map(({ course, item, upcoming, closed }, i) => {
    const title = courseLabel(course.title, duplicates);
    const deadline = item.dueAt ?? item.lockAt;
    const time = upcoming && item.unlockAt ? `${formatSeoul(item.unlockAt)} 공개` :
      closed ? '시청 기간 종료' : deadline ? `${item.usesAttendance ? '출석 마감' : '마감'} ${formatSeoul(deadline)}` : '마감 정보 없음';
    return <li key={`${course.id}/${item.moduleItemId ?? item.sourceRef ?? i}`}>
      <button className="schedule-lecture" type="button" onClick={() => onOpen(course.id, item.weekLabel)}>
        <span className="schedule-lecture-main">
          <strong>{item.title}</strong>
          <small>{title}{item.weekLabel ? ` · ${item.weekLabel}` : ''}</small>
        </span>
        <span className="schedule-lecture-meta">
          <span>{time}</span>
          <span className="schedule-lecture-badges">{upcoming && item.period !== 'not_open' && <span className="badge lms muted">공개 전</span>}<Badges item={item}/></span>
        </span>
      </button>
    </li>;
  })}</ul>;

  return <section className="schedule-online" aria-label="온라인 강의">
    <header><h3>온라인 강의</h3>
      {courses.length > 0 && <button type="button" className="link-button" disabled={loading} onClick={onRefresh}>온라인 강의 새로 고침</button>}
    </header>
    {error && <p className="subtle" role="status">{error}</p>}
    {lectures.length ? <>
      {active.length > 0 && rows(active.slice(0, PREVIEW_COUNT))}
      {active.length > PREVIEW_COUNT && <details><summary>온라인 강의 {active.length - PREVIEW_COUNT}개 더 보기</summary>{rows(active.slice(PREVIEW_COUNT))}</details>}
      {past.length > 0 && <details><summary>완료·기간 종료 {past.length}개</summary>{rows(past)}</details>}
    </> : <p className="subtle" role="status">{loading ? '온라인 강의를 확인하는 중…' :
      error ? '강의 목록을 다시 읽어 주세요.' : courses.length ? '표시할 온라인 강의가 없습니다.' : '과목을 가져오면 온라인 강의가 여기에 표시됩니다.'}</p>}
  </section>;
}

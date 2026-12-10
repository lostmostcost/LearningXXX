import { courseLabel, duplicateCourseNames, courseOverview, type Course, type CourseLearningStatus } from '@learningxxx/contracts';

const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** All courses' attendance and grades at a glance, as the LMS reports them. */
export function CourseOverviewTable({ courses, statuses, loading, onOpen }: { courses: Course[]; statuses: CourseLearningStatus[]; loading: boolean; onOpen: (courseId: string) => void }) {
  if (!courses.length) return null;
  const duplicates = duplicateCourseNames(courses);
  const now = new Date();
  return <section id="today-grades" tabIndex={-1} className="dashboard-secondary course-overview" aria-label="출결·성적">
    <h2>출결·성적</h2>
    <p className="subtle">LMS가 보여 주는 숫자만 모았습니다. 교수님이 공개하지 않은 점수는 비어 있습니다.</p>
    {!statuses.length ? <p className="subtle">{loading ? 'LMS 상태를 확인하는 중…' : 'LMS 상태를 읽으면 과목별 출결·성적이 보입니다.'}</p> : <div className="overview-table">
      <div className="overview-row overview-head" aria-hidden="true"><span>과목</span><span>온라인 출석</span><span>과제·퀴즈 제출</span><span>받은 점수</span><span>LMS 현재 점수</span></div>
      {courses.map((c) => {
        const status = statuses.find((s) => s.courseId === c.id);
        if (!status) return <div className="overview-row" key={c.id}><span>{courseLabel(c.title, duplicates)}</span><span className="subtle">읽지 못함</span><span /><span /><span /></div>;
        const o = courseOverview(status, now);
        const a = o.attendance, w = o.work, p = o.points;
        return <button className="overview-row" key={c.id} onClick={() => onOpen(c.id)}>
          <span><strong>{courseLabel(c.title, duplicates)}</strong><span className="screen-reader-only"> 과목 열기</span></span>
          <span><span className="screen-reader-only">온라인 출석 </span>{a.total ? <>{`${a.attended}/${a.total}`}{a.absent ? <em className="warn">{` · 결석 ${a.absent}`}</em> : null}{a.remaining ? <small>{` · 남음 ${a.remaining}`}</small> : null}</> : <small>해당 없음</small>}</span>
          <span><span className="screen-reader-only">과제·퀴즈 제출 </span>{w.total ? <>{`${w.submitted}/${w.total}`}{w.missed ? <em className="warn">{` · 놓침 ${w.missed}`}</em> : null}{w.late ? <small>{` · 지각 ${w.late}`}</small> : null}</> : <small>해당 없음</small>}</span>
          <span><span className="screen-reader-only">받은 점수 </span>{p.graded ? <>{`${num(p.earned)}/${num(p.possible)}`}<small>{` · ${p.graded}개 채점`}</small></> : <small>아직 없음</small>}</span>
          <span><span className="screen-reader-only">LMS 현재 점수 </span>{o.current ? `${o.current.score !== null ? `${num(o.current.score)}점` : ''}${o.current.grade ? ` (${o.current.grade})` : ''}`.trim() : <small>{o.current === null ? '비공개' : '—'}</small>}</span>
        </button>;
      })}
    </div>}
  </section>;
}

import { courseTitleParts } from '@learningxxx/contracts';

/** A prominent course label, with its LMS section on a second line. */
export function CourseName({ title, prefix, suffix }: { title: string; prefix?: string; suffix?: string }) {
  const { name, section } = courseTitleParts(title);
  return <span className="course-name-lines">
    <span className="course-name-main">{prefix}{name}{suffix}</span>
    {section && <small className="course-section">{section}</small>}
  </span>;
}

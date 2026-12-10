import { courseLabel, duplicateCourseNames } from '@learningxxx/contracts';
import type { CSSProperties } from 'react';
import { timetableDays } from './schedule.ts';
import type { Times } from './TimetablePanel.tsx';

const ACCENTS = ['#4c91e8', '#25a886', '#e1a637', '#a878dc', '#e27e9e', '#5a9da7', '#e58551', '#91a54e'];
const HOUR_HEIGHT = 44;
const hourLabel = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

export function TimetableGrid({ times, now, onOpen }: { times: Times; now: Date; onOpen: (id: string) => void }) {
  const days = timetableDays(times);
  const blocks = days.flatMap(day => day.blocks);
  if (!blocks.length) return <p className="subtle timetable-empty">등록된 수업 시간이 없습니다. 수업 시간 편집에서 추가할 수 있습니다.</p>;

  const firstHour = Math.min(9, ...blocks.map(b => Math.floor(b.start / 60)));
  const lastHour = Math.max(17, ...blocks.map(b => Math.ceil(b.end / 60)));
  const hours = Array.from({ length: lastHour - firstHour }, (_, i) => firstHour + i);
  const duplicates = duplicateCourseNames(times);
  const accents = new Map(times.map(c => c.courseId).toSorted().map((id, i) => [id, ACCENTS[i % ACCENTS.length]!]));
  const today = now.toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', weekday: 'short' });
  const style = { '--timetable-hour': `${HOUR_HEIGHT}px`, '--timetable-height': `${hours.length * HOUR_HEIGHT}px`,
    minWidth: `${54 + days.length * 90}px` } as CSSProperties;

  return <div className="timetable-scroll" role="region" aria-label="요일별 수업 시간표" tabIndex={0}>
    <table className="timetable-grid" aria-label="주간 수업 시간표" style={style}>
      <thead><tr>
        <th scope="col" className="timetable-axis">시간</th>
        {days.map(({ day }) => <th scope="col" key={day} className={day === today ? 'timetable-today' : undefined}>{day}요일</th>)}
      </tr></thead>
      <tbody><tr>
        <td className="timetable-axis">
          {hours.map(hour => <div className="timetable-hour" key={hour}>{hourLabel(hour)}</div>)}
          <span className="timetable-end">{hourLabel(lastHour)}</span>
        </td>
        {days.map(({ day, blocks: meetings }) => <td key={day}>
          <div className="timetable-day">
            {meetings.map(({ courseId, title, meeting, start, end, lane, lanes }, index) => {
              const label = courseLabel(title, duplicates);
              const time = `${meeting.start}–${meeting.end}`;
              const detail = `${label}, ${day}요일 ${time}${meeting.place ? `, ${meeting.place}` : ''}`;
              const height = (end - start) * HOUR_HEIGHT / 60;
              const blockStyle = {
                '--timetable-accent': accents.get(courseId), top: `${(start - firstHour * 60) * HOUR_HEIGHT / 60}px`,
                height: `${Math.max(2, height - 2)}px`,
                left: `calc(${lane * 100 / lanes}% + 2px)`, width: `calc(${100 / lanes}% - 4px)`,
              } as CSSProperties;
              return <button type="button" key={`${courseId}-${index}`} style={blockStyle} className="timetable-block"
                data-compact={height < 46 || undefined} aria-label={detail} title={detail} onClick={() => onOpen(courseId)}>
                <strong>{label}</strong>
                <span>{time}</span>
                {meeting.place && <small>{meeting.place}</small>}
              </button>;
            })}
          </div>
        </td>)}
      </tr></tbody>
    </table>
  </div>;
}

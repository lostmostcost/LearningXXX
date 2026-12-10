import { OnlineLectureSchedule } from './OnlineLectureSchedule.tsx';
import { courseLabel, duplicateCourseNames } from "@learningxxx/contracts";
import { CourseName } from "./CourseName.tsx";
import { GettingStarted } from "./GettingStarted.tsx";
import { OPEN_TIMETABLE_EVENT, TIMETABLE_CONFIRMED_EVENT, confirmTimetable, readTimetableConfirmed } from './getting-started.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Course, CourseLearningStatus } from '@learningxxx/contracts';
import { Badges } from './LearningBadges.tsx';
import { itemForResource, kindLabel, todos, upcoming } from './learning.ts';
import { CourseOverviewTable } from './CourseOverview.tsx';
import { itemKey, readHidden, resourceKey, useHiddenTodos } from './hidden-todos.ts';
import { invoke } from './host-api.ts';
import { buildLibrary, deadline, formatSeoul, type Library, type Entry } from './library.ts';
import { FIXTURE_MANIFEST } from './fixtures.ts';
import { semesterPages, type SemesterPage } from './semester.ts';
import { TimetablePanel, type Times } from './TimetablePanel.tsx';
import { inText, nowAndNext, orderByClass } from './schedule.ts';
import { CatchUpCard } from './CatchUpCard.tsx';
export function Icon({name}:{name:string}) {
 const paths:Record<string,string>={calendar:'M3 5h18v16H3ZM3 10h18M7 3v4M17 3v4',chart:'M3 3v18h18M7 16v-5M12 16V6M17 16V9',sun:'M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',moon:'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z',pause:'M7 5h3v14H7ZM14 5h3v14h-3Z',play:'M7 4v16l13-8Z',external:'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',video:'M3 6h13v12H3ZM16 10l5-3v10l-5-3',download:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',copy:'M9 9h12v12H9ZM4 15H3V3h12v1',file:'M5 3h9l5 5v13H5ZM14 3v6h5M8 13h8M8 17h6',stop:'M6 6h12v12H6Z',folder:'M3 6h7l2 2h9v12H3Z',chat:'M4 4h16v12H9l-5 4Z',account:'M8 7a4 4 0 1 0 8 0 4 4 0 1 0-8 0M4 21v-3a8 8 0 0 1 16 0v3',code:'m8 7-5 5 5 5M16 7l5 5-5 5M14 3l-4 18',chevron:'m7 10 5 5 5-5',edit:'m4 16 12-12 4 4L8 20H4Z M13 7l4 4',archive:'M3 4h18v4H3ZM5 8v12h14V8M9 12h6',independent:'M4 4h12v10H9l-5 4Z M20 12v8M16 16h8',home:'m3 10 9-7 9 7v10H3Z M9 20v-7h6v7',book:'M4 4h6l2 2 2-2h6v16h-6l-2 1-2-1H4Z M12 6v15',tasks:'M9 6h11M9 12h11M9 18h11M3 5l1 1 2-2M3 11l1 1 2-2M3 17l1 1 2-2',notice:'m4 10 14-6v16L4 15Z M6 16v4h4',info:'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18ZM12 11v6M12 7.5v.5',mic:'M9 4a3 3 0 0 1 6 0v8a3 3 0 0 1-6 0Z M5 10v2a7 7 0 0 0 14 0v-2M12 19v3',pin:'m9 3 6 0-1 6 4 4H6l4-4Z M12 13v8',menu:'M4 6h16M4 12h16M4 18h16',refresh:'M20 8a8 8 0 1 0 0 8M20 3v6h-6',plus:'M12 4v16M4 12h16',send:'m5 12 7-7 7 7M12 5v15',capture:'M8 4H4v4M16 4h4v4M4 16v4h4M20 16v4h-4',fit:'M4 9V4h5M15 4h5v5M4 15v5h5M20 15v5h-5'};
 return <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]??paths.book}/></svg>;
}
export const entriesOf=(l:Library)=>[...l.notices,...l.weeks.flatMap(w=>w.entries),...l.other];
export function Dashboard({page, onPage, courses, onOpen, fixture, start}: {
 page: SemesterPage; onPage: (next: SemesterPage) => void;
 courses: Course[]; onOpen: (id: string, entry?: Entry, weekLabel?: string | null) => void; fixture: boolean;
 start?: { collecting: boolean; syncText: string; onCollect: () => void };
}) {
 // WBS-085: class times, for "지금 수업" and the order of the course cards.
 const [times,setTimes]=useState<Times>([]);
 const [showAllTasks,setShowAllTasks]=useState(false),[showAllAssignments,setShowAllAssignments]=useState(false);
 const [timesLoaded,setTimesLoaded]=useState(false); const timetableAccount=courses[0]?.accountKey; const [timetableConfirmed,setTimetableConfirmed]=useState(false);
 useEffect(()=>{const read=()=>setTimetableConfirmed(readTimetableConfirmed(window.localStorage,timetableAccount));read();window.addEventListener(TIMETABLE_CONFIRMED_EVENT,read);return()=>window.removeEventListener(TIMETABLE_CONFIRMED_EVENT,read);},[timetableAccount]);
 useEffect(()=>{if(!window.host)return;void invoke('timetable.get',{}).then(r=>{if(r.ok){setTimes(r.data.courses);setTimesLoaded(true);}});},[courses]);
 useEffect(() => {
   const open = () => onPage('schedule');
   window.addEventListener(OPEN_TIMETABLE_EVENT, open);
   return () => window.removeEventListener(OPEN_TIMETABLE_EVENT, open);
 }, [onPage]);
 const [libraries,setLibraries]=useState<Library[]>([]); const [error,setError]=useState(''); const [loading,setLoading]=useState(true); const [loadError,setLoadError]=useState('');
 const scope=[...new Set(courses.map(c=>c.accountKey))].sort().join('|');
 const [saved,setSaved]=useState<{scope:string;items:{id:string;text:string;done:boolean}[]}>({scope:'',items:[]});
 const [text,setText]=useState(''); const items=saved.scope===scope?saved.items:[];
 // LMS to-do across courses (WBS-055): unsubmitted work, lectures not attended, materials not completed.
 const [statuses,setStatuses]=useState<CourseLearningStatus[]>([]); const [lmsLoading,setLmsLoading]=useState(false); const [lmsError,setLmsError]=useState('');
 const lmsRequest = useRef(0);
 const loadLms = useCallback(async (refresh: boolean) => {
   const request = ++lmsRequest.current;
   setLmsError('');
   if (!courses.length || !window.host) {
     setStatuses([]);
     setLmsLoading(false);
     return;
   }
   setLmsLoading(true);
   const results = await Promise.allSettled(courses.map(course => invoke('learning.status', { courseId: course.id, refresh })));
   if (lmsRequest.current !== request) return;
   const replies = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
   setStatuses(replies.flatMap(reply => reply.ok && reply.data.status ? [reply.data.status] : []));
   setLmsLoading(false);
   const failure = replies.find(reply => !reply.ok);
   if (failure && !failure.ok) setLmsError(failure.error.message);
   else if (replies.length < results.length || replies.some(reply => reply.ok && reply.data.status?.errors.length)) {
     setLmsError('일부 과목의 LMS 상태를 읽지 못했습니다.');
   }
 }, [courses]);
 useEffect(() => {
   void loadLms(false);
   return () => { lmsRequest.current++; };
 }, [loadLms]);
 const now=new Date(); const ownStatuses=statuses.filter(s=>courses.some(c=>c.id===s.courseId));
 // WBS-084: items taken off the list stay on this Mac only; work not open yet is listed apart.
 const hidden=useHiddenTodos(courses.map(c=>c.accountKey)); const [showHidden,setShowHidden]=useState(false);
 const [calendar,setCalendar]=useState<{busy:boolean;text:string}>({busy:false,text:''});
 const exportCalendar=async()=>{setCalendar({busy:true,text:''});try{const skip=[...new Set(courses.map(c=>c.accountKey))].flatMap(a=>[...readHidden(window.localStorage,a)]).slice(-2000);const res=await invoke('calendar.export',{skip});if(!res.ok){setCalendar({busy:false,text:res.error.message});return;}const r=res.data;setCalendar({busy:false,text:r.saved?`마감 ${r.deadlines}개·수업 ${r.classes}개를 ${r.fileName??'파일'}로 저장했습니다. 캘린더 앱에서 넣을 캘린더를 고르세요.`:'저장을 취소했습니다.'});}catch{setCalendar({busy:false,text:'캘린더 파일을 만들지 못했습니다.'});}};
 const duplicateNames = duplicateCourseNames(courses);
 const displayName = (title: string) => courseLabel(title, duplicateNames);
 const acct=(courseId:string)=>courses.find(c=>c.id===courseId)?.accountKey??'';
 const allTodos=todos(ownStatuses,now); const lmsTodos=allTodos.filter(t=>!hidden.isHidden(acct(t.courseId),itemKey(t.courseId,t.item))); const hiddenTodos=allTodos.filter(t=>hidden.isHidden(acct(t.courseId),itemKey(t.courseId,t.item)));
 const later=upcoming(ownStatuses,now).filter(t=>!hidden.isHidden(acct(t.courseId),itemKey(t.courseId,t.item)));
 const entryFor=(courseId:string,item:(typeof lmsTodos)[number]['item'])=>{const l=libraries.find(x=>x.course.id===courseId);return l?entriesOf(l).find(e=>itemForResource({...statuses.find(s=>s.courseId===courseId)!,items:[item]},e.resource)):undefined;};
 useEffect(()=>{let alive=true; setLibraries([]);setLoading(true);setLoadError(''); void Promise.all(courses.map(async c=>{if(fixture)return buildLibrary(FIXTURE_MANIFEST); const r=await invoke('library.manifest',{courseId:c.id});return r.ok&&r.data.manifest?buildLibrary(r.data.manifest):undefined;})).then(ls=>{if(alive){setLibraries(ls.filter((x):x is Library=>!!x));setLoading(false);if(ls.some(x=>!x))setLoadError('일부 과제 정보를 불러오지 못했습니다.');}});return()=>{alive=false;};},[courses,fixture]);
 useEffect(()=>{setText('');setError('');try{const value:unknown=JSON.parse(localStorage.getItem('learningxxx.tasks:'+scope)??'[]');const rows=Array.isArray(value)?value.filter(x=>x&&typeof x.id==='string'&&typeof x.text==='string'&&typeof x.done==='boolean'):[];setSaved({scope,items:rows});}catch{setSaved({scope,items:[]});setError('할 일을 불러오지 못했습니다.');}},[scope]);
 const save=(next:typeof items)=>{setSaved({scope,items:next});try{localStorage.setItem('learningxxx.tasks:'+scope,JSON.stringify(next));setError('');}catch{setError('이 기기에 저장하지 못했습니다.');}};
 const assignmentKey=(courseId:string,e:Entry)=>{const item=itemForResource(statuses.find(s=>s.courseId===courseId),e.resource);return item?itemKey(courseId,item):resourceKey(courseId,e.resource.id);};
 const allAssignments=libraries.filter(l=>courses.some(c=>c.id===l.course.id&&c.accountKey===l.course.accountKey)).flatMap(l=>entriesOf(l).filter(e=>e.assignment).map(e=>({course:l.course,e}))).sort((a,b)=>(a.e.assignment?.dueAt??'9999').localeCompare(b.e.assignment?.dueAt??'9999'));
 const isHiddenAssignment = ({course,e}: (typeof allAssignments)[number]) => hidden.isHidden(course.accountKey,assignmentKey(course.id,e));
 const assignments = allAssignments.filter(row => !isHiddenAssignment(row));
 const hiddenAssignments = allAssignments.filter(isHiddenAssignment);
 // WBS-084: assignments past their deadline wait in a closed group below.
 const pastDue=(e:Entry)=>!!e.assignment?.dueAt&&Date.parse(e.assignment.dueAt)<=now.getTime();
 const assignmentRow=({course,e}:(typeof assignments)[number])=><div className="agenda-row" key={e.resource.id}><button className="agenda" onClick={()=>onOpen(course.id,e)}><span><strong>{e.resource.title}</strong><small>{displayName(course.title)}</small></span><span>{deadline(e.assignment!,new Date()).text}</span></button><button className="agenda-hide" title="목록에서 빼기 · LMS에는 영향 없음" aria-label={`${e.resource.title} 목록에서 빼기`} onClick={()=>hidden.toggle(course.accountKey,assignmentKey(course.id,e))}>×</button></div>;
 const ownTimes = times.filter(t => courses.some(course => course.id === t.courseId));
 const title = semesterPages.find(item => item.id === page)!.title;
 return <section key={page} className={`dashboard semester-page page-${page}`} aria-label={`${title} 화면`} tabIndex={-1}>
   <header className="semester-heading"><h1>{title}</h1>{page === 'home' && <time>{now.toLocaleDateString('ko-KR', {timeZone:'Asia/Seoul', month:'long', day:'numeric', weekday:'long'})}</time>}</header>
   {page === 'home' && <>
{window.host&&start?<GettingStarted courses={courses.length} collecting={start.collecting} syncText={start.syncText} onCollect={start.onCollect} timetable={timesLoaded?{total:times.length,withTimes:times.filter(t=>t.meetings.length).length}:undefined} accountKey={courses[0]?.accountKey}/>:null}
{(()=>{const {current,next}=nowAndNext(times,now);const title=(id:string)=>courses.find(c=>c.id===id)?.title??'';const slot=current??next;if(!slot)return null;return <button className={'class-now'+(current?' is-now':'')} onClick={()=>onOpen(slot.courseId)}><span>{current?'지금 수업':'다음 수업'}</span><strong><CourseName title={title(slot.courseId)}/></strong><small>{slot.meeting.day} {slot.meeting.start}–{slot.meeting.end}{slot.meeting.place?` · ${slot.meeting.place}`:''}{!current&&next?` · ${inText(next.inMinutes)}`:''}</small></button>;})()}
<div className="today-columns"><section id="today-tasks" tabIndex={-1}><h2>해야 할 일 <button className="icon-button" title="LMS에서 다시 읽기" aria-label="LMS 상태 새로 고침" disabled={lmsLoading} onClick={()=>void loadLms(true)}><Icon name="refresh"/></button></h2><p className="subtle">{statuses.length?`LMS 기준 · ${formatSeoul(statuses.map(s=>s.fetchedAt).sort()[0]!)} 확인`:lmsLoading?'LMS 상태를 확인하는 중…':'LMS 상태를 아직 읽지 않았습니다.'}</p>{lmsError?<p role="status" className="subtle">{lmsError}</p>:null}{statuses.length?(lmsTodos.length?lmsTodos.slice(0,showAllTasks?undefined:5).map(t=>{const course=courses.find(c=>c.id===t.courseId);return <div className="agenda-row" key={t.courseId+(t.item.moduleItemId??t.item.sourceRef??t.item.title)}><button className={'agenda'+(t.overdue?' overdue':'')} onClick={()=>onOpen(t.courseId,entryFor(t.courseId,t.item))}><span><strong>{t.item.title}</strong><small>{course && displayName(course.title)} · {kindLabel(t.item)} <Badges item={t.item}/></small></span><span>{t.until?(t.overdue?'기한 지남 · ':'~')+formatSeoul(t.until):'기한 없음'}</span></button><button className="agenda-hide" title="목록에서 빼기(해당 없음·지난 일) · LMS에는 영향 없음" aria-label={`${t.item.title} 목록에서 빼기`} onClick={()=>hidden.toggle(acct(t.courseId),itemKey(t.courseId,t.item))}>×</button></div>;}):<p className="subtle">LMS에 남은 할 일이 없습니다.</p>):null}{lmsTodos.length>5?<button className="list-more" onClick={()=>setShowAllTasks(v=>!v)}>{showAllTasks?"간단히 보기":`할 일 ${lmsTodos.length-5}개 더 보기`}</button>:null}{later.length?<details className="agenda-more"><summary>열리기 전 {later.length}개</summary>{later.slice(0,20).map(t=><p className="subtle" key={'later'+t.courseId+(t.item.moduleItemId??t.item.sourceRef??t.item.title)}>{t.item.title} · {displayName(courses.find(c=>c.id===t.courseId)?.title ?? '')}{t.item.unlockAt?` · ${formatSeoul(t.item.unlockAt)}부터`:''}</p>)}</details>:null}{hiddenTodos.length?<details className="agenda-more" open={showHidden} onToggle={e=>setShowHidden((e.target as HTMLDetailsElement).open)}><summary>목록에서 뺀 항목 {hiddenTodos.length}개</summary>{hiddenTodos.map(t=><div className="agenda-hidden" key={'hidden'+t.courseId+(t.item.moduleItemId??t.item.sourceRef??t.item.title)}><span>{t.item.title}</span><button onClick={()=>hidden.toggle(acct(t.courseId),itemKey(t.courseId,t.item))}>되돌리기</button></div>)}</details>:null}{hidden.error?<p role="alert" className="subtle">{hidden.error}</p>:null}</section>
<section><h2>나의 할 일</h2><form onSubmit={e=>{e.preventDefault();if(text.trim()&&scope){save([...items,{id:crypto.randomUUID(),text:text.trim(),done:false}]);setText('');}}}><input aria-label="새 할 일" value={text} maxLength={300} onChange={e=>setText(e.target.value)} placeholder="할 일을 적어보세요" disabled={!scope}/><button title="할 일 추가" aria-label="할 일 추가" disabled={!scope||!text.trim()}><Icon name="plus"/></button></form>{items.map(item=><div className="todo" key={item.id}><label><input type="checkbox" checked={item.done} onChange={()=>save(items.map(x=>x.id===item.id?{...x,done:!x.done}:x))}/><span className={item.done?'done':''}>{item.text}</span></label><button title="할 일 삭제" aria-label="할 일 삭제" onClick={()=>save(items.filter(x=>x.id!==item.id))}>×</button></div>)}{error?<p role="alert">{error}</p>:null}</section></div>
</>}

   {page === 'courses' && <div className="course-cards">{orderByClass(courses,times,now).map((c,i)=><button key={c.id} onClick={()=>onOpen(c.id)}><span className={'course-mark color-'+i%4}><Icon name="book"/></span><strong><CourseName title={c.title}/></strong><Icon name="chevron"/></button>)}{!courses.length?<p>자료 수집 후 과목이 여기에 나타납니다.</p>:null}</div>}
   {page === 'schedule' && <div className="schedule-columns"><section><h2>주간 시간표</h2><TimetablePanel times={ownTimes} now={now} onChange={setTimes} onOpen={onOpen}/>
     <OnlineLectureSchedule courses={courses} statuses={ownStatuses} now={now} loading={lmsLoading} error={lmsError}
       onRefresh={()=>void loadLms(true)} onOpen={(id, weekLabel)=>onOpen(id, undefined, weekLabel ?? null)}/>
     {timetableAccount&&!timetableConfirmed&&timesLoaded?<div className="timetable-confirm"><span className="subtle">시간이 맞으면 확인을 눌러 주세요. 나중에 언제든 고칠 수 있습니다.</span><button className="primary-action" onClick={()=>confirmTimetable(timetableAccount)}>시간표 확인 완료</button></div>:null}</section><section><h2>과제 일정 {window.host?<button className="calendar-export" aria-label="캘린더 일정 파일 저장" title="마감과 수업 시간을 .ics 파일로 저장해 캘린더 앱에 넣습니다" disabled={calendar.busy} onClick={()=>void exportCalendar()}>{calendar.busy?'만드는 중…':'일정 파일 저장 (.ics)'}</button>:null}</h2>{calendar.text?<p role="status" className="subtle">{calendar.text}</p>:null}{assignments.length?<>{assignments.filter(a=>!pastDue(a.e)).slice(0,showAllAssignments?undefined:5).map(assignmentRow)}{assignments.filter(a=>!pastDue(a.e)).length>5?<button className="list-more" onClick={()=>setShowAllAssignments(v=>!v)}>{showAllAssignments?"간단히 보기":"과제 일정 더 보기"}</button>:null}{assignments.some(a=>pastDue(a.e))?<details className="agenda-more"><summary>마감 지난 과제 {assignments.filter(a=>pastDue(a.e)).length}개</summary>{assignments.filter(a=>pastDue(a.e)).map(assignmentRow)}</details>:null}</>:<p className="subtle">{loading?'과제 정보를 불러오는 중…':loadError|| '등록된 과제 일정이 없습니다.'}</p>}{hiddenAssignments.length > 0 && <details><summary>숨긴 과제 일정 {hiddenAssignments.length}개</summary>{hiddenAssignments.map(({course,e}) => <div className="agenda-hidden" key={e.resource.id}><span>{displayName(course.title)} · {e.resource.title}</span><button onClick={() => hidden.toggle(course.accountKey,assignmentKey(course.id,e))}>되돌리기</button></div>)}</details>}</section></div>}

   {page === 'grades' && <>{courses.length > 0 && <button disabled={lmsLoading} onClick={() => void loadLms(true)}>출결·성적 다시 읽기</button>}{lmsError && <p role="status">{lmsError}</p>}<CourseOverviewTable courses={courses} statuses={ownStatuses} loading={lmsLoading} onOpen={id=>onOpen(id)}/>{!courses.length && <p>과목을 가져오면 학교의 출결·성적을 확인할 수 있습니다.</p>}</>}
   {page === 'batch' && <>{window.host&&courses.length?<CatchUpCard accountKeys={courses.map(c=>c.accountKey)} onFinished={()=>void loadLms(true)}/>:null}{!courses.length && <p>과목을 가져오면 열람할 자료와 시청할 강의를 확인할 수 있습니다.</p>}</>}
 </section>;
}

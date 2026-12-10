import { test } from 'node:test';
import assert from 'node:assert/strict';
import { courseLabel, courseTitleParts, duplicateCourseNames, qualifiedCourseTitle } from '../src/course-title.ts';

test('course names split only a numbered section suffix and retain its leading zeros', () => {
  for (const title of ['논리회로 02분반', '논리회로 (02분반)', '논리회로 [ 02 분반 ]', '논리회로, 02분반', '논리회로02분반']) {
    assert.deepEqual(courseTitleParts(title), { name: '논리회로', section: '02분반' });
  }
  for (const title of ['물리학 2', '01분반 연합 강의', '02분반', '인공지능(심화)']) {
    assert.deepEqual(courseTitleParts(title), { name: title });
  }
  assert.deepEqual(courseTitleParts('C- (01분반)'), { name: 'C-', section: '01분반' });
  assert.equal(qualifiedCourseTitle('데이터베이스 00분반'), '데이터베이스 (00분반)');
});

test('compact labels show sections only where the course names collide', () => {
  const courses = ['논리회로 02분반', '논리회로 (03분반)', '물리학 00분반'].map(title => ({ title }));
  const duplicates = duplicateCourseNames(courses);
  assert.deepEqual(courses.map(c => courseLabel(c.title, duplicates)), ['논리회로 (02분반)', '논리회로 (03분반)', '물리학']);
});

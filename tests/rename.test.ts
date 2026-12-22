import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plan, sorted, split, startOptions, type Item } from '../src/rename/plan.ts';

const file = (name: string, more: Partial<Item> = {}): Item => ({ name, folder: 'C:\\사진', modified: new Date(2026, 11, 3, 9).getTime(), taken: null, ...more });
const names = (items: Item[], options: Partial<ReturnType<typeof startOptions>>) => plan(items, { ...startOptions(), ...options }).map(({ name }) => name);

test('이름과 확장자를 가른다', () => {
  assert.deepEqual(split('a.b.jpg'), ['a.b', '.jpg']);
  assert.deepEqual(split('.gitignore'), ['.gitignore', '']);
  assert.deepEqual(split('README'), ['README', '']);
});

test('찾아 바꾸고, 앞말과 날짜와 번호를 붙인다', () => {
  const items = [file('IMG_1.JPG', { taken: '2026-05-06 10:00:00' }), file('IMG_2.JPG')];
  assert.deepEqual(names(items, {}), ['IMG_1.JPG', 'IMG_2.JPG']);
  assert.deepEqual(names(items, { find: 'IMG_', replace: '$&현장' }), ['$&현장1.JPG', '$&현장2.JPG']);
  assert.deepEqual(names(items, { prefix: '현장 ', date: 'taken', number: true, start: 9, digits: 2 }), ['현장 2026-05-06_IMG_1_09.JPG', '현장 2026-12-03_IMG_2_10.JPG']);
  const mac = file('회의 사진.jpg'.normalize('NFD'));
  assert.deepEqual(names([mac], { find: '사진', replace: '기록' }), ['회의 기록.jpg']);
  assert.deepEqual(names([mac], { find: '없음' }), [mac.name]);
  assert.deepEqual(names(items, { prefix: '사진', keep: false, number: true, digits: 3 }), ['사진001.JPG', '사진002.JPG']);
  assert.match(plan(items, { ...startOptions(), date: 'taken' })[1].note, /수정한 날/);
});

test('쓸 수 없는 이름을 알린다', () => {
  const problems = (items: Item[], options: Partial<ReturnType<typeof startOptions>>) => plan(items, { ...startOptions(), ...options }).map(({ problem }) => problem);
  assert.deepEqual(problems([file('a.jpg'), file('b.jpg')], { keep: false, prefix: 'x' }), ['같은 이름이 둘 이상 생김', '같은 이름이 둘 이상 생김']);
  assert.deepEqual(problems([file('A.jpg'), file('b.jpg', { folder: 'D:\\' })], { keep: false, prefix: 'x' }), ['', '']);
  assert.deepEqual(problems([file('a.jpg')], { keep: false }), ['이름이 비어 있음']);
  assert.match(problems([file('a.jpg')], { prefix: '1/2' })[0], /\//);
  assert.match(problems([file('메모')], { replace: '끝.', find: '모' })[0], /마침표/);
  // 이름을 서로 넘겨받는 것은 괜찮다.
  assert.deepEqual(problems([file('1.jpg'), file('2.jpg')], { keep: false, number: true, start: 2, digits: 1 }), ['', '']);
});

test('번호 차례는 숫자를 크기로 견준다', () => {
  const items = [file('10.jpg', { taken: '2026-01-01 00:00:00' }), file('2.jpg', { taken: '2026-01-02 00:00:00' })];
  assert.deepEqual(sorted(items, 'name').map(({ name }) => name), ['2.jpg', '10.jpg']);
  assert.deepEqual(sorted(items, 'time').map(({ name }) => name), ['10.jpg', '2.jpg']);
});

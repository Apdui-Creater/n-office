import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromFile, markOf, merge, relink, toFile, toText, type Note } from '../src/note-links.ts';

const PAGES = [
  '표지 2026년 투자 제안',
  '시장 현황과 성장 전망을 설명합니다. 국내 시장은 해마다 커지고 있습니다.',
  '재무 구조 인수금융 조건과 상환 일정을 정리했습니다.',
  '질의응답',
];
const note = (page: number, text = `${page}번 노트`): Note => ({ text, page, ...markOf(PAGES[page]) });
const marks = (pages: string[]) => pages.map(markOf);

test('앞에 페이지를 끼워 넣으면 글이 같은 페이지를 따라간다', () => {
  const [moved] = relink([note(1)], marks([PAGES[0], '새로 넣은 페이지', ...PAGES.slice(1)]));
  assert.deepEqual([moved.page, moved.from], [2, 1]);
});

test('자리가 그대로인 페이지는 확인할 것이 없다', () => {
  const [kept] = relink([note(1)], marks([...PAGES, '새로 붙인 페이지']));
  assert.deepEqual([kept.page, kept.from], [1, undefined]);
});

test('글이 같은 페이지가 둘이면 연결하지 않고 고르게 한다', () => {
  const [unsure] = relink([note(3)], marks([...PAGES, PAGES[3]]));
  assert.deepEqual([unsure.page, unsure.from, unsure.candidates], [null, 3, [3, 4]]);
});

test('조금 고친 페이지는 후보로만 알리고, 지운 페이지의 노트는 남겨 둔다', () => {
  const edited = PAGES[1].replace('해마다', '빠르게');
  const [similar, gone] = relink([note(1), note(2)], marks([PAGES[0], edited, PAGES[3]]));
  assert.deepEqual([similar.page, similar.candidates], [null, [1]]);
  assert.deepEqual([gone.page, gone.from, gone.candidates, gone.text], [null, 2, [], '2번 노트']);
});

test('글이 없는 페이지는 스스로 연결하지 않는다', () => {
  const picture: Note = { text: '그림 설명', page: 0, ...markOf('') };
  assert.equal(relink([picture], marks(['', '글'])) [0].page, null);
});

test('같던 두 페이지가 하나로 줄면 두 노트 모두 고르게 한다', () => {
  const same = (page: number): Note => ({ text: `${page}`, page, ...markOf('같은 글') });
  const linked = relink([same(0), same(1)], marks(['같은 글', '다른 글']));
  assert.deepEqual(
    linked.map(({ page, candidates }) => [page, candidates]),
    [
      [null, [0]],
      [null, [0]],
    ],
  );
});

test('합칠 때 같은 페이지의 노트를 덮어쓰지 않는다', () => {
  const merged = merge([note(0, '내 노트')], [note(0, '받은 노트'), note(1, '새 노트')]);
  assert.deepEqual(
    merged.map(({ text }) => text),
    ['내 노트\n\n받은 노트', '새 노트'],
  );
  assert.equal(merge(merged, [note(0, '받은 노트')]).length, 2);
});

test('내보낸 노트를 그대로 읽고, 다른 파일은 받지 않는다', () => {
  const file = { document: { name: 'a.hwp', hash: '1' }, notes: [note(2)] };
  const read = fromFile(toFile(file))!;
  assert.deepEqual([read.document, read.notes[0].text, read.notes[0].page, read.notes[0].key], [file.document, '2번 노트', 2, note(2).key]);
  assert.equal(fromFile('{"notes":[]}'), undefined);
  assert.equal(fromFile('글'), undefined);
  assert.equal(toText([note(2), note(0)]), '[1페이지]\r\n0번 노트\r\n\r\n[3페이지]\r\n2번 노트');
});

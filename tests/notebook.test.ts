import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answer, drafts, fakeEngine, later, settle } from './tauri.ts';
import { Content } from '../src/content.ts';
import { markOf } from '../src/note-links.ts';
import { Notebook } from '../src/notebook.ts';

/** Rust 쪽 노트 저장소와 같은 약속으로 움직인다. */
function store() {
  const state = { cleared: 0, saved: undefined as any, before: async () => {} };
  answer({
    load_notes: () => ({ notes: state.saved ?? null, cleared: state.cleared }),
    save_notes: async ({ notes, cleared }) => {
      await state.before();
      if (cleared !== state.cleared) return false;
      state.saved = notes;
      return true;
    },
  });
  return state;
}

async function open(): Promise<Notebook> {
  const engine = fakeEngine(['첫째 페이지', '둘째 페이지']);
  const notebook = new Notebook(engine, new Content(engine), 'a.hwp', 'hash', false);
  await notebook.open();
  return notebook;
}

test('저장하는 도중에 모든 기록을 지우면 노트가 되살아나지 않는다', async () => {
  const disk = store();
  const notebook = await open();
  const writing = later();
  disk.before = () => writing.promise;
  notebook.write(0, '지울 노트');
  const saving = notebook.flush();
  await settle();
  // 저장이 Rust 로 떠난 뒤에 지운다.
  disk.cleared++;
  await notebook.reset();
  writing.done();
  await saving;
  await settle(700);
  assert.equal(disk.saved, undefined);
  assert.equal(notebook.textAt(0), '');
  assert.deepEqual(drafts(), []);
});

test('지웠다는 알림보다 저장이 먼저 거절돼도 화면을 비운다', async () => {
  const disk = store();
  const notebook = await open();
  notebook.write(0, '지울 노트');
  disk.cleared++;
  await notebook.flush();
  assert.equal(notebook.textAt(0), '');
  assert.deepEqual([disk.saved, drafts()], [undefined, []]);
});

test('지운 뒤에 새로 쓴 노트는 저장한다', async () => {
  const disk = store();
  const notebook = await open();
  notebook.write(0, '지울 노트');
  disk.cleared++;
  await notebook.reset();
  notebook.write(1, '새 노트');
  await notebook.flush();
  assert.deepEqual(disk.saved.notes.map((note: { text: string }) => note.text), ['새 노트']);
  assert.equal(notebook.state, 'saved');
});

test('노트를 불러오는 도중에 지우면 앞서 읽은 노트를 버린다', async () => {
  const disk = store();
  disk.saved = { hash: 'hash', notes: [{ text: '지울 노트', page: 0, key: '', excerpt: '' }], reviewed: true };
  const engine = fakeEngine(['첫째 페이지']);
  const notebook = new Notebook(engine, new Content(engine), 'a.hwp', 'hash', false);
  const opening = notebook.open();
  disk.saved = undefined;
  disk.cleared++;
  await Promise.all([opening, notebook.reset()]);
  assert.equal(notebook.textAt(0), '');
  assert.ok(notebook.ready);
});

test('지우지 못하고 남은 노트는 화면에도 남는다', async () => {
  const disk = store();
  const notebook = await open();
  notebook.write(0, '남은 노트');
  await notebook.flush();
  disk.cleared++;
  await notebook.reset();
  assert.equal(notebook.textAt(0), '남은 노트');
});

test('암호 문서의 글은 노트에도 초안에도 남기지 않고, 전에 남긴 것도 지운다', async () => {
  const disk = store();
  disk.saved = { hash: 'hash', notes: [{ text: '노트', page: 1, key: '', excerpt: '둘째 페이지' }], reviewed: true };
  const engine = fakeEngine(['첫째 페이지', '둘째 페이지']);
  const notebook = new Notebook(engine, new Content(engine), 'a.pdf', 'hash', true);
  await notebook.open();
  notebook.write(0, '새 노트');
  assert.doesNotMatch(JSON.stringify(Object.values(localStorage)), /페이지/);
  await notebook.flush();
  assert.equal(disk.saved.notes.length, 2);
  assert.doesNotMatch(JSON.stringify(disk.saved), /페이지/);
});

test('파일이 같아도 페이지 나눔이 달라지면 표시를 옮긴다', async () => {
  const disk = store();
  const light = { id: 1, page: 0, from: 0, to: 2, quote: '둘째', before: '', after: ' 페이지', key: markOf('둘째 페이지').key, color: '#ffe14d', memo: '' };
  disk.saved = { hash: 'hash', notes: [], lights: [light], reviewed: true };
  const notebook = await open();
  assert.deepEqual(notebook.lights.map(({ page, from }) => [page, from]), [[1, 0]]);
});

test('권한만 막아 암호 없이 열리는 PDF 의 글도 남기지 않는다', async () => {
  const disk = store();
  const light = { id: 1, page: 1, from: 0, to: 2, quote: '둘째', before: '', after: ' 페이지', key: markOf('둘째 페이지').key, color: '#ffe14d', memo: '메모' };
  disk.saved = { hash: 'hash', notes: [{ text: '노트', page: 0, key: '', excerpt: '첫째 페이지' }], lights: [light], reviewed: true };
  const engine = Object.assign(fakeEngine(['첫째 페이지', '둘째 페이지']), { encrypted: true });
  const notebook = new Notebook(engine, new Content(engine), 'a.pdf', 'hash', false);
  await notebook.open();
  await notebook.flush();
  assert.doesNotMatch(JSON.stringify(disk.saved), /째/);
  assert.deepEqual(disk.saved.lights.map(({ page, from, to, memo }: typeof light) => [page, from, to, memo]), [[1, 0, 2, '메모']]);
});

test('반쪽 글자가 든 문서의 글도 저장할 수 있게 고쳐 읽는다', async () => {
  const content = new Content(fakeEngine(['가\ud83d나다', '가😀나']));
  await content.read();
  assert.deepEqual(content.pages.map(({ source }) => source), ['가\ufffd나다', '가😀나']);
  assert.equal((await content.textOf(0)).text, '가\ufffd나다');
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answer, drafts, fakeEngine, later, settle } from './tauri.ts';
import { Content } from '../src/content.ts';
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
  const notebook = new Notebook(engine, new Content(engine), 'a.hwp', 'hash');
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
  const notebook = new Notebook(engine, new Content(engine), 'a.hwp', 'hash');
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

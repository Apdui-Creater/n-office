import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answer } from './tauri.ts';
import { Original } from '../src/pdf/original.ts';

const file = { id: 1, name: '문서.pdf', folder: '', size: 2 };
const bytesOf = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
const text = async (data: Promise<ArrayBuffer>) => new TextDecoder().decode(await data);

/** images.rs 의 read_image 와 같은 규칙. disk 가 글이면 그 내용이고, 오류면 읽지 못한다. */
function disk(first: string | { why: string }) {
  let now = first;
  let seen: string | undefined;
  answer({
    read_image: ({ same }: { same: boolean }) => {
      if (typeof now !== 'string') throw now.why;
      if (same && seen !== undefined && seen !== now) throw 'changed';
      if (!same || seen === undefined) seen = now;
      return bytesOf(now);
    },
  });
  return (next: typeof first) => (now = next);
}

test('열어 둔 내용으로 담았으면 원본이 되살아나도 그 내용으로 저장한다', async () => {
  const set = disk({ why: 'busy' });
  const original = new Original(file, new Blob(['v1']));
  assert.equal(await text(original.read()), 'v1');
  assert.ok(original.held);
  set('v2');
  assert.equal(await text(original.again()), 'v1');
});

test('문서를 연 뒤 바뀐 원본을 담았으면 열어 두었던 옛 내용으로 저장하지 않는다', async () => {
  const set = disk('v2');
  const original = new Original(file, new Blob(['v1']));
  assert.equal(await text(original.read()), 'v2');
  set({ why: 'busy' });
  await assert.rejects(original.again(), /다른 프로그램이/);
});

test('담은 뒤 원본이 없어지면 같은 내용으로 저장하고, 바뀌면 막는다', async () => {
  const set = disk('v1');
  const original = new Original(file, new Blob(['v1']));
  await original.read();
  set({ why: 'missing' });
  assert.equal(await text(original.again()), 'v1');
  set('v2');
  await assert.rejects(original.again(), /내용이 바뀌었습니다/);
});

test('열어 둔 내용이 없으면 읽지 못한 까닭을 알린다', async () => {
  disk({ why: 'missing' });
  await assert.rejects(new Original(file).read(), ({ title }: { title: string }) => /옮겨졌거나/.test(title));
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answer, emit, fakeEngine, later, settle } from './tauri.ts';
import { Content } from '../src/content.ts';
import { Indexer } from '../src/indexer.ts';

/** 부른 명령을 차례로 적는다. */
function record(handlers: Record<string, (args: any) => unknown>) {
  const calls: [string, any][] = [];
  const all: Record<string, (args: any) => unknown> = {
    begin_index: () => ({ job: 1 }),
    next_index_job: () => null,
    save_index: () => null,
    fail_index: () => null,
    ...handlers,
  };
  answer(Object.fromEntries(Object.entries(all).map(([name, handler]) => [name, (args) => (calls.push([name, args]), handler(args))])));
  return { calls, of: (name: string) => calls.filter(([called]) => called === name).map(([, args]) => args) };
}

const content = (texts: (string | Error)[]) => new Content(fakeEngine(texts));

test('색인을 끄면 읽던 문서를 저장하지 않고, 다시 켜면 처음부터 한다', async () => {
  const { of } = record({});
  const reading = later();
  const words = content(['글']);
  const read = words.read.bind(words);
  words.read = async () => (await reading.promise, read());
  new Indexer().opened(words, 'hash', false);
  await settle();
  emit('index', false);
  reading.done();
  await settle();
  assert.equal(of('save_index').length, 0);
  assert.equal(of('fail_index').length, 0);
  emit('index', true);
  await settle();
  assert.equal(of('save_index').length, 1);
});

test('끄자마자 다시 켜도 멈춘 채로 남지 않는다', async () => {
  const { of } = record({});
  const reading = later();
  const words = content(['글']);
  const read = words.read.bind(words);
  words.read = async () => (await reading.promise, read());
  new Indexer().opened(words, 'hash', false);
  await settle();
  emit('index', false);
  emit('index', true);
  reading.done();
  await settle();
  assert.equal(of('save_index').length, 1);
});

test('저장하지 못하면 실패로 남기고 다음 문서로 넘어간다', async () => {
  const { of } = record({
    save_index: () => {
      throw new Error('디스크가 가득 참');
    },
  });
  new Indexer().opened(content(['글']), 'hash', false);
  await settle();
  assert.deepEqual(of('fail_index').map(({ id }) => id), [1]);
  assert.equal(of('next_index_job').length, 1);
});

test('실패조차 남기지 못하면 되풀이하지 않고 멈춘다', async () => {
  const broken = () => {
    throw new Error('색인 파일을 쓸 수 없음');
  };
  const { of } = record({ save_index: broken, fail_index: broken });
  new Indexer().opened(content(['글']), 'hash', false);
  await settle(50);
  assert.equal(of('save_index').length, 1);
});

test('읽지 못한 페이지는 번호를 남기고, 한 페이지도 못 읽으면 실패로 남긴다', async () => {
  const { of } = record({});
  new Indexer().opened(content(['글', new Error('x'), '']), 'hash', false);
  await settle();
  assert.deepEqual(of('save_index')[0].unread, [1]);
  new Indexer().opened(content([new Error('x'), new Error('x')]), 'hash', false);
  await settle();
  assert.equal(of('save_index').length, 1);
  assert.equal(of('fail_index').length, 1);
});

test('모아 둔 글을 지운 뒤에는 열려 있는 문서를 다시 색인하지 않는다', async () => {
  const { of } = record({ begin_index: () => 'later' });
  new Indexer().opened(content(['글']), 'hash', false);
  await settle();
  const before = of('begin_index').length;
  emit('index-cleared');
  emit('index', true);
  await settle();
  assert.equal(of('begin_index').length, before);
});

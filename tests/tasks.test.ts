import assert from 'node:assert/strict';
import { test } from 'node:test';
import { removeTask, restore, saveTask, tasksOf } from '../src/tasks.ts';

const kept = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value) } });

const start = () => ({ size: 1, image: undefined as Blob | undefined, more: { on: false, added: '새 값' } });

test('저장한 작업은 그림까지 그대로 돌아오고, 새로 생긴 값은 처음 값이 된다', async () => {
  const image = new Blob([Uint8Array.of(1, 2, 255)], { type: 'image/png' });
  await saveTask('pdf', '메일용', ['mark'], { size: 5, image, more: { on: true }, gone: 1 });
  await saveTask('photo', '메일용', ['turn'], {});
  const [task] = tasksOf('pdf');
  assert.deepEqual(task.steps, ['mark']);
  const { image: back, ...rest } = restore(start(), task.options);
  assert.deepEqual(rest, { size: 5, more: { on: true, added: '새 값' } });
  assert.equal(back?.type, 'image/png');
  assert.deepEqual([...new Uint8Array(await back!.arrayBuffer())], [1, 2, 255]);
});

test('같은 이름은 바꿔 넣고, 지우면 사라진다. 깨진 기록은 빈 목록이다', async () => {
  await saveTask('pdf', '메일용', ['trim'], {});
  assert.deepEqual(tasksOf('pdf').map(({ steps }) => steps), [['trim']]);
  assert.equal(tasksOf('photo').length, 1);
  removeTask(tasksOf('pdf')[0].id);
  assert.equal(tasksOf('pdf').length, 0);
  kept.set('tasks', '{');
  assert.deepEqual(tasksOf('photo'), []);
  await assert.rejects(saveTask('pdf', '큰 그림', [], { image: new Blob([new Uint8Array(2 ** 20 + 1)]) }));
});

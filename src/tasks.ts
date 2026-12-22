import { button, element } from './dom.ts';
import { heading, note } from './fields.ts';

/** 이름을 붙여 저장한 여러 단계. 사진과 PDF 에 하는 일이 달라 따로 둔다. */
export interface Task {
  id: number;
  name: string;
  kind: 'photo' | 'pdf';
  steps: string[];
  options: Record<string, unknown>;
}

const KEY = 'tasks';
/** 그림 워터마크는 함께 저장한다. 이보다 크면 저장 공간이 모자랄 수 있다. */
const MAX_IMAGE = 1024 * 1024;

function read(): Task[] {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

export const tasksOf = (kind: Task['kind']): Task[] => read().filter((task) => task.kind === kind);

export const removeTask = (id: number): void => localStorage.setItem(KEY, JSON.stringify(read().filter((task) => task.id !== id)));

/** 같은 이름이 있으면 바꿔 넣는다. */
export async function saveTask(kind: Task['kind'], name: string, steps: string[], options: object): Promise<void> {
  const packed = (await pack(options)) as Record<string, unknown>;
  const others = read().filter((task) => task.kind !== kind || task.name !== name);
  const id = Math.max(0, ...others.map((task) => task.id)) + 1;
  localStorage.setItem(KEY, JSON.stringify([...others, { id, name, kind, steps, options: packed }]));
}

/** 저장해 둔 값을 지금 쓰는 값 위에 덮는다. 새 판에서 늘어난 값은 처음 값이 된다. */
export function restore<T extends object>(start: T, saved: Record<string, unknown>): T {
  const made = { ...start } as Record<string, unknown>;
  for (const [key, value] of Object.entries(saved)) {
    if (!(key in made)) continue;
    const now = made[key];
    made[key] = isImage(value) ? toBlob(value.image) : isPlain(now) && isPlain(value) ? restore(now, value) : value;
  }
  return made as T;
}

const isPlain = (value: unknown): value is Record<string, unknown> => Object.prototype.toString.call(value) === '[object Object]';
const isImage = (value: unknown): value is { image: string } => isPlain(value) && typeof value.image === 'string' && value.image.startsWith('data:');

async function pack(value: unknown): Promise<unknown> {
  if (value instanceof Blob) {
    if (value.size > MAX_IMAGE) throw new Error('워터마크 그림이 1MB를 넘어 저장할 수 없습니다. 더 작은 그림을 골라 주세요');
    const bytes = new Uint8Array(await value.arrayBuffer());
    let text = '';
    for (const byte of bytes) text += String.fromCharCode(byte);
    return { image: `data:${value.type};base64,${btoa(text)}` };
  }
  if (!isPlain(value)) return value;
  return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, inside]) => [key, await pack(inside)])));
}

function toBlob(url: string): Blob {
  const [head, data] = url.split(',');
  return new Blob([Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0))], { type: head.slice(5).split(';')[0] });
}

export interface Step {
  key: string;
  name: string;
  /** 지금 고른 값 */
  what: string;
  /** 아직 할 수 없는 까닭. 없으면 빈 글 */
  problem: string;
}

interface Hooks {
  kind: Task['kind'];
  steps: Step[];
  chosen: Set<string>;
  options: object;
  /** 고른 것이 바뀌었다. */
  changed: () => void;
  /** 그 단계의 값을 고치러 간다. */
  edit: (key: string) => void;
  use: (task: Task) => void;
}

/** '여러 단계' 칸. 다른 도구에서 고른 값을 모아 한 번에 한다. */
export function stepsPanel({ kind, steps, chosen, options, changed, edit, use }: Hooks): Node[] {
  const rows = steps.map(({ key, name, what, problem }) => {
    const box = element('input', { type: 'checkbox', checked: chosen.has(key) });
    const small = element('small', {}, problem || what);
    const warn = () => small.classList.toggle('failed', box.checked && !!problem);
    warn();
    box.onchange = () => {
      if (box.checked) chosen.add(key);
      else chosen.delete(key);
      warn();
      changed();
    };
    const label = element('label', {}, box, element('span', {}, element('b', {}, name), small));
    return element('li', {}, label, button('고치기', () => edit(key), { ariaLabel: `${name} 고치기` }));
  });
  const saved = tasksOf(kind).map((task) =>
    element(
      'li',
      {},
      button(task.name, () => use(task), { className: 'task-use', title: '이 작업의 단계와 값을 불러옵니다' }),
      button('×', () => (removeTask(task.id), changed()), { ariaLabel: `${task.name} 지우기`, title: '이 작업 지우기' }),
    ),
  );
  const name = element('input', { type: 'text', placeholder: '예: 메일 첨부용', maxLength: 30, ariaLabel: '작업 이름' });
  const said = element('p', { className: 'side-note', role: 'status' });
  const form = element('form', { className: 'task-save' }, name, element('button', { type: 'submit' }, '저장'));
  const ready = () => chosen.size > 0 && steps.every(({ key, problem }) => !chosen.has(key) || !problem);
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!name.value.trim()) return name.focus();
    if (!ready()) return void (said.textContent = '할 단계를 먼저 고르고 값을 정해 주세요.');
    const order = steps.map(({ key }) => key).filter((key) => chosen.has(key));
    saveTask(kind, name.value.trim(), order, options).then(() => (name.blur(), changed()), (error) => {
      console.error(error);
      said.textContent = error instanceof DOMException ? '저장할 공간이 모자랍니다.' : `${(error as Error).message}.`;
    });
  };
  return [
    note('할 단계를 고르세요. 위에서 아래 차례로 한 번에 합니다.'),
    element('ul', { className: 'steps' }, ...rows),
    heading('자주 쓰는 작업'),
    ...(saved.length ? [element('ul', { className: 'tasks' }, ...saved)] : [note('고른 단계에 이름을 붙여 저장하면 다음부터 시작 화면에서 바로 쓸 수 있습니다.')]),
    form,
    said,
  ];
}

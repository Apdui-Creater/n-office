export interface Options {
  find: string;
  replace: string;
  prefix: string;
  date: 'none' | 'taken' | 'modified';
  /** 원래 이름을 남긴다. */
  keep: boolean;
  number: boolean;
  start: number;
  digits: number;
}

export interface Item {
  name: string;
  folder: string;
  modified: number | null;
  taken: string | null;
}

export interface Plan {
  /** 확장자를 뺀 새 이름 */
  stem: string;
  name: string;
  changed: boolean;
  /** 이 이름으로 바꿀 수 없는 까닭. 없으면 빈 글 */
  problem: string;
  /** 알고 있으면 좋은 것 */
  note: string;
}

export const startOptions = (): Options => ({ find: '', replace: '', prefix: '', date: 'none', keep: true, number: false, start: 1, digits: 3 });

/** 마침표로 시작하는 이름은 전체가 이름이다. Rust 쪽과 같은 규칙이다. */
export function split(name: string): [stem: string, extension: string] {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
}

/** 새 이름은 "앞말 + 날짜_원래 이름_번호" 차례다. */
export function plan(items: Item[], options: Options): Plan[] {
  const plans = items.map((item, i): Plan => {
    const [old, extension] = split(item.name);
    const day = options.date === 'none' ? '' : dayOf(item, options.date);
    const name = options.keep ? replaced(old, options) : '';
    const number = options.number ? String(options.start + i).padStart(options.digits, '0') : '';
    const stem = options.prefix + [day, name, number].filter(Boolean).join('_');
    const note = options.date === 'taken' && !item.taken && day ? '찍은 날이 적혀 있지 않아 수정한 날을 씀' : '';
    return { stem, name: stem + extension, changed: stem !== old, problem: problemOf(stem, stem + extension), note };
  });
  const seen = new Map<string, Plan>();
  for (const [i, made] of plans.entries()) {
    const key = `${items[i].folder}\\${made.name}`.toLowerCase();
    const other = seen.get(key);
    if (!other) seen.set(key, made);
    else for (const each of [other, made]) each.problem ||= '같은 이름이 둘 이상 생김';
  }
  return plans;
}

/** 맥에서 온 이름은 한글의 자음과 모음이 풀려 있어, 모아 쓴 글로 맞춘 뒤 찾는다. 바꿀 것이 없으면 건드리지 않는다. */
function replaced(old: string, { find, replace }: Options): string {
  const [name, wanted] = [old.normalize('NFC'), find.normalize('NFC')];
  return wanted && name.includes(wanted) ? name.replaceAll(wanted, () => replace) : old;
}

function dayOf({ modified, taken }: Item, date: 'taken' | 'modified'): string {
  if (date === 'taken' && taken) return taken.slice(0, 10);
  if (modified === null) return '';
  const day = new Date(modified);
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
}

function problemOf(stem: string, name: string): string {
  if (!stem.trim()) return '이름이 비어 있음';
  const wrong = stem.match(/[<>:"/\\|?*]/);
  if (wrong) return `이름에 ${wrong[0]} 를 쓸 수 없음`;
  if (stem.startsWith(' ')) return '이름을 빈칸으로 시작할 수 없음';
  if (/[. ]$/.test(name)) return '이름을 마침표나 빈칸으로 끝낼 수 없음';
  return name.length > 255 ? '이름이 너무 김' : '';
}

const byName = new Intl.Collator('ko', { numeric: true });

/** 번호를 매길 차례. 찍은 때를 모르면 수정한 때로 친다. */
export function sorted<T extends Item>(items: T[], by: 'name' | 'time'): T[] {
  const time = ({ taken, modified }: Item) => (taken ? new Date(taken.replace(' ', 'T')).getTime() : (modified ?? 0));
  const names = (a: Item, b: Item) => byName.compare(a.name, b.name) || byName.compare(a.folder, b.folder);
  return [...items].sort((a, b) => (by === 'time' ? time(a) - time(b) || names(a, b) : names(a, b)));
}

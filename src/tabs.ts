import { button, element } from './dom.ts';
import { drawIcons, fileIcon } from './icons.ts';
import { pickFiles, tabs, useTabKeys, type Tab } from './platform.ts';

// 창 맨 위의 탭 줄. 탭을 누르면 그 문서를 보여 주고, 끌면 자리를 옮기거나 별도 창으로 빼낸다.

/** 이만큼 끌어야 누른 것이 아니라 옮기는 것으로 본다. */
const DRAG = 6;
/** 탭 줄에서 위아래로 이만큼 벗어나면 빼내는 것으로 본다. */
const AWAY = 24;

const list = document.getElementById('tab-list')!;
const hint = document.getElementById('tab-hint')!;
let shown: Tab[] = [];
let dragging = false;

const run = (work: Promise<void>) => void work.catch(console.error);

function draw(now: Tab[]): void {
  shown = now;
  if (dragging) return; // 끌고 있는 탭을 다시 그리면 끌던 것이 끊긴다. 놓은 뒤에 그린다.
  list.replaceChildren(...now.map(drawTab));
  drawIcons(list);
  list.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function drawTab({ id, name, home, active }: Tab): HTMLElement {
  const label = home ? name || '홈' : name || '여는 중…';
  const face = element('button', { type: 'button', className: 'tab-face', title: home ? '홈' : label });
  face.setAttribute('role', 'tab');
  face.setAttribute('aria-selected', String(active));
  if (home) face.dataset.icon = 'home';
  else if (/\.\w+$/.test(name)) face.append(fileIcon(name));
  else if (name) face.dataset.icon = 'bundle';
  face.append(element('span', {}, label));
  face.onclick = () => run(tabs.select(id));
  const tab = element('div', { className: 'tab' }, face);
  tab.classList.toggle('active', active);
  if (home) return tab;
  const close = button('', () => run(tabs.close(id)), { className: 'tab-close', title: '탭 닫기 (Ctrl+W)', ariaLabel: `${label} 닫기` });
  close.dataset.icon = 'drop';
  tab.append(close);
  tab.onauxclick = (event) => {
    if (event.button === 1) run(tabs.close(id));
  };
  tab.oncontextmenu = (event) => {
    event.preventDefault();
    run(tabs.menu(id));
  };
  face.onpointerdown = (event) => {
    if (event.button === 0) follow(tab, face, id, event);
  };
  return tab;
}

/** 누른 탭을 따라 움직인다. 줄 안에서는 자리를 바꾸고, 벗어난 채 놓으면 빼낸다. */
function follow(tab: HTMLElement, face: HTMLElement, id: string, down: PointerEvent): void {
  const others = [...list.children].filter((each) => each !== tab && each.querySelector('.tab-close')) as HTMLElement[];
  const homes = list.children.length - others.length - 1;
  /** 끌기 전의 가운데 자리. 끄는 동안 다른 탭이 비켜나도 기준은 그대로이다. */
  const middles = others.map((each) => each.offsetLeft + each.offsetWidth / 2);
  const from = [...list.children].indexOf(tab) - homes;
  const width = tab.offsetWidth;
  let to = from;
  let out = false;

  const move = (event: PointerEvent) => {
    if (!face.isConnected) return end(); // 누른 사이 탭 줄을 다시 그렸다.
    const by = event.clientX - down.clientX;
    if (!dragging) {
      if (Math.hypot(by, event.clientY - down.clientY) < DRAG) return;
      dragging = true;
      face.setPointerCapture(down.pointerId);
      tab.classList.add('dragged');
    }
    out = event.clientY < -AWAY || event.clientY > innerHeight + AWAY || event.clientX < -AWAY || event.clientX > innerWidth + AWAY;
    const middle = tab.offsetLeft + width / 2 + by;
    to = out ? from : middles.filter((each) => each < middle).length;
    tab.style.transform = `translateX(${by}px)`;
    others.forEach((each, i) => {
      const shift = i >= from && i < to ? -width : i < from && i >= to ? width : 0;
      each.style.transform = shift ? `translateX(${shift}px)` : '';
    });
    tab.classList.toggle('out', out);
    hint.hidden = !out;
  };
  const end = (event?: PointerEvent) => {
    for (const [name, listener] of Object.entries(listeners)) removeEventListener(name, listener as EventListener);
    removeEventListener('keydown', escape, true);
    if (!dragging) return;
    // 끌고 나서 놓을 때의 누름은 탭을 고르는 것이 아니다.
    const swallow = (click: Event) => click.stopPropagation();
    addEventListener('click', swallow, true);
    setTimeout(() => {
      removeEventListener('click', swallow, true);
      dragging = false;
      hint.hidden = true;
      draw(shown);
    });
    if (!event) return;
    if (out) run(tabs.drop(id));
    else if (to !== from) run(tabs.move(id, to + homes));
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    end();
  };
  const listeners = { pointermove: move, pointerup: end, pointercancel: () => end() };
  // 빠르게 끌면 첫 움직임부터 탭 밖이라, 탭이 아니라 화면 전체에서 듣는다.
  for (const [name, listener] of Object.entries(listeners)) addEventListener(name, listener as EventListener);
  addEventListener('keydown', escape, true);
}

document.getElementById('tab-open')!.onclick = () => run(pickFiles());
list.addEventListener('wheel', (event) => (list.scrollLeft += event.deltaY || event.deltaX), { passive: true });
window.addEventListener('keydown', (event) => {
  if (event.key === 'F5' || (event.ctrlKey && event.code === 'KeyR')) event.preventDefault();
  if (event.ctrlKey && event.code === 'KeyO') {
    event.preventDefault();
    run(pickFiles());
  }
});
useTabKeys();
drawIcons(document);
void tabs.onChange(draw).then(async () => draw(await tabs.now())).catch(console.error);

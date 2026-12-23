import { drawAbout } from './about.ts';
import { dialogOpen } from './dialog.ts';
import { drawHelp } from './help.ts';
import { closeWindow, windowLabel } from './platform.ts';
import { drawSettings } from './settings.ts';

// 도움말, 설정, 정보 창. 무엇을 그릴지는 창 이름이 정한다.
const PANELS: Record<string, [title: string, draw: (host: HTMLElement) => Promise<void> | void]> = {
  help: ['도움말', drawHelp],
  settings: ['설정', drawSettings],
  about: ['정보', drawAbout],
};

const kind = import.meta.env.DEV && location.search ? location.search.slice(1) : windowLabel().replace('panel-', '');
const host = document.getElementById('panel')!;
host.className = kind;
const [title, draw] = PANELS[kind];
document.title = `N-Vkit ${title}`;
void Promise.resolve(draw(host)).catch(console.error);
host.focus();

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !dialogOpen()) void closeWindow();
  if (event.key === 'F5' || (event.ctrlKey && event.code === 'KeyR')) event.preventDefault();
});

import {
  ArrowLeftRight, BookOpen, ChevronLeft, ChevronRight, CircleQuestionMark, Copy, FolderOpen, Library, Maximize, Minus,
  NotebookPen, PanelLeft, Plus, Presentation, Search, Settings, createElement, type IconNode,
} from 'lucide';
import { element } from './dom.ts';

const ICONS: Record<string, IconNode> = {
  open: FolderOpen,
  side: PanelLeft,
  previous: ChevronLeft,
  next: ChevronRight,
  out: Minus,
  in: Plus,
  width: ArrowLeftRight,
  page: Maximize,
  search: Search,
  library: Library,
  notes: NotebookPen,
  copy: Copy,
  settings: Settings,
  help: CircleQuestionMark,
  show: Presentation,
  read: BookOpen,
};

/** HTML 에 data-icon 으로 적어 둔 자리에 그림을 넣는다. */
export function drawIcons(root: ParentNode): void {
  for (const host of root.querySelectorAll<HTMLElement>('[data-icon]')) {
    host.prepend(createElement(ICONS[host.dataset.icon!], { 'aria-hidden': 'true', class: 'icon' }));
  }
}

const KINDS: Record<string, string> = { hwp: 'hwp', hwpx: 'hwp', show: 'show', pptx: 'pptx', pdf: 'pdf', docx: 'docx' };

/** 형식을 색으로 알아보게 하는 문서 그림 */
export function fileIcon(name: string): HTMLElement {
  const extension = name.split('.').pop()!.toLowerCase();
  return element('span', { className: `file-icon ${KINDS[extension] ?? ''}`, ariaHidden: 'true' }, extension.slice(0, 4).toUpperCase());
}

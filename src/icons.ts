import {
  ArrowLeftRight, BookOpen, ChevronLeft, ChevronRight, CircleQuestionMark, Copy, FolderOpen, Library, Maximize, Minus,
  FileImage, FileOutput, ScanText, FileType, Files, Images, LayoutGrid, TextCursorInput, NotebookPen, Split, Trash2, PanelLeft, Plus, Presentation, Search, Settings, createElement,
  Crop, Expand, EyeOff, Minimize2, Pencil, RefreshCcw, RotateCcw,
  RotateCw, Scaling, Stamp, SunMedium, FileDigit, FoldVertical, Frame, GalleryVertical, ListChecks, Layers, Columns2, LockKeyhole, Highlighter, FormInput, Eraser, ImageUpscale, Info, House, X, Wrench, type IconNode,
  AlignCenter, AlignJustify, AlignLeft, AlignRight, Baseline, Bold, FilePlus2, History, IndentDecrease, IndentIncrease, Italic, List, ListOrdered, Pilcrow, Redo2, RemoveFormatting, Replace, Save, SaveAll, Strikethrough, Type, Underline, Undo2, CircleCheck,
  ArrowDownAZ, DecimalsArrowLeft, DecimalsArrowRight, Grid2x2, Image, Shapes, SquarePlus, PaintBucket, SquareDashed, PanelRight, Printer, Sigma, Table, TableCellsMerge, WrapText,
} from 'lucide';
import { element } from './dom.ts';

const ICONS: Record<string, IconNode> = {
  open: FolderOpen,
  side: PanelLeft,
  home: House,
  drop: X,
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
  about: Info,
  show: Presentation,
  read: BookOpen,
  tools: Wrench,
  edit: Pencil,
  full: Expand,
  resize: Scaling,
  compress: Minimize2,
  convert: RefreshCcw,
  crop: Crop,
  turn: RotateCw,
  'turn-left': RotateCcw,
  mark: Stamp,
  tone: SunMedium,
  hide: EyeOff,
  merge: Files,
  arrange: LayoutGrid,
  split: Split,
  erase: Trash2,
  album: FileImage,
  document: FileOutput,
  word: FileType,
  scan: ScanText,
  image: Images,
  rename: TextCursorInput,
  number: FileDigit,
  trim: FoldVertical,
  pad: Frame,
  join: GalleryVertical,
  cut: Eraser,
  grow: ImageUpscale,
  steps: ListChecks,
  bundle: Layers,
  secret: LockKeyhole,
  write: Highlighter,
  form: FormInput,
  versus: Columns2,
  swap: ArrowLeftRight,
  fresh: FilePlus2,
  save: Save,
  'save-as': SaveAll,
  undo: Undo2,
  redo: Redo2,
  history: History,
  done: CircleCheck,
  bold: Bold,
  italic: Italic,
  underline: Underline,
  strike: Strikethrough,
  ink: Baseline,
  'erase-format': RemoveFormatting,
  left: AlignLeft,
  center: AlignCenter,
  right: AlignRight,
  justify: AlignJustify,
  bullets: List,
  numbers: ListOrdered,
  outdent: IndentDecrease,
  indent: IndentIncrease,
  letters: Type,
  paragraph: Pilcrow,
  replace: Replace,
  fill: PaintBucket,
  border: Grid2x2,
  outline: SquareDashed,
  wrap: WrapText,
  'merge-cells': TableCellsMerge,
  'more-digits': DecimalsArrowRight,
  'fewer-digits': DecimalsArrowLeft,
  sum: Sigma,
  grid: Table,
  sort: ArrowDownAZ,
  'new-slide': SquarePlus,
  slides: GalleryVertical,
  text: Type,
  shape: Shapes,
  picture: Image,
  trash: Trash2,
  panel: PanelRight,
  view: Printer,
};

/** HTML 에 data-icon 으로 적어 둔 자리에 그림을 넣는다. */
export function drawIcons(root: ParentNode): void {
  for (const host of root.querySelectorAll<HTMLElement>('[data-icon]')) {
    host.prepend(createElement(ICONS[host.dataset.icon!], { 'aria-hidden': 'true', class: 'icon' }));
    delete host.dataset.icon; // 다시 불러도 두 번 그리지 않는다
  }
}

const KINDS: Record<string, string> = { hwp: 'hwp', hwpx: 'hwp', show: 'show', pptx: 'pptx', pdf: 'pdf', docx: 'docx', xlsx: 'xlsx', xlsm: 'xlsx' };
const PHOTOS = ['jpg', 'jpeg', 'jfif', 'png', 'gif', 'webp', 'bmp', 'svg', 'avif', 'tif', 'tiff'];

export const isPhoto = (name: string): boolean => PHOTOS.includes(name.split('.').pop()!.toLowerCase());

/** 형식을 색으로 알아보게 하는 문서 그림. Word 엔진이 쓰는 `docx` 와 겹치지 않게 이름 뒤에 -kind 를 붙인다. */
export function fileIcon(name: string): HTMLElement {
  const extension = name.split('.').pop()!.toLowerCase();
  return element('span', { className: `file-icon ${KINDS[extension] ?? (isPhoto(name) ? 'photo' : 'other')}-kind`, ariaHidden: 'true' }, extension.slice(0, 4).toUpperCase());
}

import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import type { Fit } from './viewer.ts';

/** 왼쪽 칸에서 고를 수 있는 것 */
export type Pane = 'outline' | 'pages' | 'search' | 'summary' | 'lights';

/** 문서마다 되살릴 보기 상태 */
export interface ViewState {
  /** 0부터 */
  page: number;
  scale: number;
  fit?: Fit | null;
  pane?: Pane | null;
}

export interface RecentDocument {
  path: string;
  name: string;
  folder: string;
  page: number;
  /** 마지막으로 연 때. 옛 기록에는 없다. */
  opened: number | null;
}

/**
 * 파일 경로는 Rust 쪽이 창마다 기억하고, 화면 쪽은 '이 창의 문서'만 읽는다.
 * 문서 내용이 화면을 속이더라도 다른 파일을 읽을 수 없게 하려는 것이다.
 */
export const documentName = (): Promise<string | null> =>
  isTauri() ? invoke('document_name') : Promise.resolve(devFile()?.split('/').pop() ?? null);

export const readDocument = async (): Promise<ArrayBuffer> =>
  isTauri() ? invoke('read_document') : (await fetch(encodeURI(devFile()!))).arrayBuffer();

/** 홈 탭인가. 문서와 묶음은 언제나 다른 탭에 열린다. 탭 이름은 windows.rs 와 같아야 한다. */
export const isHome = (): boolean => (isTauri() ? getCurrentWebview().label === 'doc-home' : !devFile());

/** 홈 탭을 보여 준다. 닫았으면 이 창의 첫 탭으로 다시 연다. */
export const showHome = async (): Promise<void> => (isTauri() ? invoke('show_home') : undefined);

/** 새로 뜬 창이 할 일 */
export interface WindowTask {
  /** 이어서 볼 묶음 */
  bundle: number | null;
  /** 열고 나서 발표를 시작한다. */
  present: boolean;
}
export const takeTask = async (): Promise<WindowTask | null> => (isTauri() ? invoke('take_task') : null);

/** 이미 뜬 창에 할 일이 생기면 알려 준다. */
export function onTask(callback: () => void): void {
  if (isTauri()) void getCurrentWebview().listen('task', callback);
}

/** 고른 파일을 새 탭에 연다. present 이면 열고 나서 발표를 시작한다. */
export const pickFiles = async (present = false): Promise<void> => (isTauri() ? invoke('pick_files', { present }) : undefined);

/** 열지 못한 문서를 창에서 떼어 낸다. 그 뒤에 여는 문서는 이 창에 열린다. */
export const releaseDocument = async (): Promise<void> => (isTauri() ? invoke('release_document') : undefined);

/** 이 창의 문서를 최근 문서 맨 위에 올리고, 지난번에 보던 상태를 돌려준다. 기록을 껐으면 올리지 않는다. */
export const rememberDocument = async (keep: boolean): Promise<ViewState | null> =>
  isTauri() ? invoke('remember_document', { keep }) : null;

export const saveView = async (view: ViewState): Promise<void> =>
  isTauri() ? invoke('save_view', { view }) : undefined;

export const recentDocuments = async (): Promise<RecentDocument[]> => (isTauri() ? invoke('recent_documents') : []);

/** 파일이 없으면 false */
export const openRecent = (path: string): Promise<boolean> => invoke('open_recent', { path });

/** 파일이 있는 폴더를 탐색기로 연다. 파일이 없으면 false */
export const revealRecent = (path: string): Promise<boolean> => invoke('reveal_recent', { path });

/** 옮겨진 파일을 다시 골라 연다. 보던 페이지는 그대로 이어진다. */
export const relocateRecent = (path: string): Promise<void> => invoke('relocate_recent', { path });

export const removeRecent = (path: string): Promise<void> => invoke('remove_recent', { path });

export const clearRecent = (): Promise<void> => invoke('clear_recent');

/**
 * 화면이 읽은 내용의 고유값으로 이 문서의 노트를 찾는다. 저장한 모양은 notebook.ts 가 정한다.
 * `file` 은 묶음에 담은 파일의 번호이다. locked 면 다른 창에서 고치고 있어 저장할 수 없다.
 */
export const loadNotes = async (hash: string, file?: number): Promise<{ notes: unknown; cleared: number; locked: boolean }> =>
  isTauri() ? invoke('load_notes', { hash, file }) : { notes: null, cleared: 0, locked: false };

/** cleared 는 불러올 때 받은 값. 그 뒤에 모든 기록을 지웠으면 저장하지 않고 false 를 준다. */
export const saveNotes = async (hash: string, notes: unknown, cleared: number, file?: number): Promise<boolean> =>
  isTauri() ? invoke('save_notes', { hash, notes, cleared, file }) : true;

export const removeNotes = async (file?: number): Promise<void> => (isTauri() ? invoke('remove_notes', { file }) : undefined);

/** 저장할 곳을 묻는다. 취소하면 false */
export const exportNotes = (name: string, text: string): Promise<boolean> => invoke('export_notes', { name, text });

/** 노트 파일을 고르게 하고 내용을 돌려준다. 취소하면 null */
export const importNotes = (): Promise<string | null> => invoke('import_notes');

export interface Screen {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  primary: boolean;
  /** 이 창이 있는 모니터 */
  current: boolean;
}

export const screens = async (): Promise<Screen[]> =>
  isTauri()
    ? invoke('screens')
    : [{ name: '', x: 0, y: 0, width: innerWidth, height: innerHeight, scale: 1, primary: true, current: true }];

/** 이 창과 청중 화면을 고른 모니터에 전체 화면으로 띄운다. audience 가 null 이면 청중 화면을 감춘다. */
export const placeShow = async (main: string, audience: string | null): Promise<void> =>
  isTauri() ? invoke('place_show', { main, audience }) : undefined;

export const endShow = async (): Promise<void> => (isTauri() ? invoke('end_show') : undefined);

/** 이 탭을 묻지 않고 닫는다. 탭이 아닌 창에서는 창을 닫는다. */
export const closeWindow = (): Promise<void> => invoke('close_window');

export interface Tab {
  id: string;
  /** 문서나 묶음의 이름. 홈이거나 아직 여는 중이면 비어 있다. */
  name: string;
  home: boolean;
  active: boolean;
}

/** 탭 줄이 쓰는 것. 자기 창의 탭만 다룰 수 있다. */
export const tabs = {
  now: (): Promise<Tab[]> => invoke('tabs_now'),
  onChange: (callback: (tabs: Tab[]) => void) => getCurrentWebview().listen<Tab[]>('tabs', ({ payload }) => callback(payload)),
  select: (id: string): Promise<void> => invoke('select_tab', { id }),
  close: (id: string): Promise<void> => invoke('close_tab', { id }),
  move: (id: string, to: number): Promise<void> => invoke('move_tab', { id, to }),
  /** 탭 줄 밖에 놓았다. 다른 창의 탭 줄 위면 그 창에 붙고, 아니면 별도 창이 된다. */
  drop: (id: string): Promise<void> => invoke('drop_tab', { id }),
  menu: (id: string): Promise<void> => invoke('tab_menu', { id }),
};

const TAB_KEYS: Record<string, () => Promise<void>> = {
  Tab: () => invoke('step_tab', { by: 1 }),
  'Shift+Tab': () => invoke('step_tab', { by: -1 }),
  w: () => invoke('close_this'),
  F4: () => invoke('close_this'),
};

/** Ctrl+Tab 은 다음 탭, Ctrl+W 는 탭 닫기. 문서와 탭 줄 어디에 있어도 된다. */
export function useTabKeys(busy: () => boolean = () => false): void {
  if (!isTauri()) return;
  window.addEventListener(
    'keydown',
    (event) => {
      if (!event.ctrlKey || event.altKey) return;
      const act = TAB_KEYS[`${event.shiftKey ? 'Shift+' : ''}${event.code === 'KeyW' ? 'w' : event.key}`];
      if (!act) return;
      event.preventDefault();
      event.stopPropagation();
      if (!busy()) void act().catch(console.error);
    },
    { capture: true },
  );
}

/** 발표 중이거나 저장하지 않은 묶음이 있을 때 창을 닫으려 하면 알려 준다. */
export function onCloseAsked(callback: () => void): void {
  if (isTauri()) void getCurrentWebview().listen('close-asked', callback);
}

/** 다른 탭을 보여 주느라 전체 화면이 끝나면 알려 준다. */
export function onFullEnded(callback: () => void): void {
  if (isTauri()) void getCurrentWebview().listen('full-ended', callback);
}

/** 문서와 따로 뜨는 창을 연다. 이미 떠 있으면 앞으로 가져온다. */
export const openPanel = async (kind: 'help' | 'settings' | 'about'): Promise<void> => {
  if (isTauri()) await invoke('open_panel', { kind });
  else window.open(`/panel.html?${kind}`);
};

/** 나와 있는 정식판. 없으면 version 이 null 이다. now 가 아니면 여섯 시간에 한 번만 묻는다. */
export const latestVersion = async (now: boolean): Promise<{ version: string | null; newer: boolean }> =>
  isTauri() ? invoke('latest_version', { now }) : { version: null, newer: false };

/** 이 프로그램이 기본 앱인 확장자. plain 은 예전에 골라 아이콘이 모두 같게 보이는 것, waiting 은 설치할 때 골랐지만 Windows 설정에서 한 번 골라야 하는 것이다. */
export const defaultTypes = async (): Promise<{ own: string[]; plain: string[]; waiting: string[] }> => (isTauri() ? invoke('default_types') : { own: [], plain: [], waiting: [] });

/** 내려받는 곳, 메일 쓰는 창, Windows 의 기본 앱 설정을 연다. */
export const openOutside = (what: 'download' | 'report' | 'suggest' | 'defaults'): Promise<void> => invoke('open_outside', { what });

export const windowLabel = (): string => (isTauri() ? getCurrentWebview().label : 'dev');

export type IndexState = 'waiting' | 'running' | 'done' | 'failed';
/** 색인할 때와 견준 지금 파일. 그대로, 내용이 바뀜, 없어짐, 읽지 못해 모름 */
export type IndexSource = 'same' | 'changed' | 'missing' | 'unsure';

export interface IndexedDocument {
  id: number;
  name: string;
  folder: string;
  state: IndexState;
  error: string | null;
  source: IndexSource;
  /** 글자가 없는 문서 */
  empty: boolean;
  /** 글을 읽지 못해 빠진 페이지(0부터) */
  unread: number[];
}

export interface IndexStatus {
  /** 아직 고르지 않았으면 null */
  enabled: boolean | null;
  /** 회사 설정으로 꺼 두어 바꿀 수 없다. */
  managed: boolean;
  paused: boolean;
  file: string;
  size: number;
  excluded: string[];
  documents: IndexedDocument[];
}

export interface FoundDocument {
  id: number;
  name: string;
  folder: string;
  source: IndexSource;
  /** 찾은 페이지의 전체 수. pages 에는 앞의 일부만 있다. */
  total: number;
  pages: { page: number; source: string }[];
}

export interface Jump {
  page: number;
  query: string;
}

export const indexStatus = async (): Promise<IndexStatus | null> => (isTauri() ? invoke('index_status') : null);
export const enableIndex = (on: boolean): Promise<void> => invoke('enable_index', { on });
export const pauseIndex = (on: boolean): Promise<void> => invoke('pause_index', { on });
export const excludeFolder = (): Promise<void> => invoke('exclude_folder');
export const includeFolder = (folder: string): Promise<void> => invoke('include_folder', { folder });
export const removeIndexed = (id: number): Promise<void> => invoke('remove_indexed', { id });
export const retryIndexed = (id: number): Promise<void> => invoke('retry_indexed', { id });
export const clearIndex = (): Promise<void> => invoke('clear_index');

/** 이 창의 문서를 색인해야 하면 번호를 준다. later 는 꺼 두었거나 멈췄거나 다른 창이 하고 있는 때다. */
export const beginIndex = async (hash: string): Promise<{ job: number } | 'done' | 'later'> =>
  isTauri() ? invoke('begin_index', { hash }) : 'later';

/** 창 없이 색인할 다음 문서. 다른 창이 하고 있으면 없다. */
export const nextIndexJob = async (): Promise<{ id: number; name: string } | null> =>
  isTauri() ? invoke('next_index_job') : null;

/** 색인하는 화면이 멈추지 않았음을 알린다. */
export const beatIndex = (): Promise<void> => invoke('beat_index');

export const readIndexJob = (id: number): Promise<ArrayBuffer> => invoke('read_index_job', { id });

export const saveIndex = (
  id: number,
  hash: string,
  pages: { source: string; folded: string }[],
  unread: number[],
): Promise<void> => invoke('save_index', { id, hash, pages, unread });

export const failIndex = (id: number, reason: string): Promise<void> => invoke('fail_index', { id, reason });

/** 띄어쓰기를 없앤 글로 찾는다. first 가 든 페이지가 앞에 온다. */
export const searchIndex = (wanted: string, first: string): Promise<FoundDocument[]> =>
  invoke('search_index', { wanted, first });

/** 파일이 없으면 false */
export const openIndexed = (id: number, jump: Jump): Promise<boolean> => invoke('open_indexed', { id, jump });

/** 검색 결과에서 열었으면 갈 자리. 한 번만 준다. */
export const takeJump = async (): Promise<Jump | null> => (isTauri() ? invoke('take_jump') : null);

/** 색인이 바뀌거나, 켜고 끄거나, 멈추고 다시 시작할 때마다 알려 준다. active 는 지금 색인을 해도 되는가다. */
export function onIndex(callback: (active: boolean) => void): void {
  if (isTauri()) void getCurrentWebview().listen<boolean>('index', ({ payload }) => callback(payload));
}

/** 모아 둔 글을 모두 지웠을 때 알려 준다. */
export function onIndexCleared(callback: () => void): void {
  if (isTauri()) void getCurrentWebview().listen('index-cleared', callback);
}

/** 이미 열려 있는 문서를 검색 결과에서 눌렀다. */
export function onJump(callback: () => void): void {
  if (isTauri()) void getCurrentWebview().listen('jump', callback);
}

export type RecordKind = 'recent' | 'notes' | 'bundles' | 'index' | 'backups';

/** 최근 문서, 노트, 묶음, 색인을 모두 지우고, 지우지 못한 것을 돌려준다. */
export const clearRecords = async (): Promise<RecordKind[]> => (isTauri() ? invoke('clear_records') : []);

export const dataFolder = async (): Promise<string> => (isTauri() ? invoke('data_folder') : '');

/** 다른 창에서 기록을 모두 지웠을 때도 알려 준다. */
export function onCleared(callback: () => void): void {
  if (isTauri()) void getCurrentWebview().listen('cleared', callback);
}

/** 이 창에 새 문서가 배정되면 알려 준다. */
export function onDocument(callback: () => void): void {
  if (isTauri()) void getCurrentWebview().listen('document', callback);
}

/** 폴더 안에서 지금 사진의 자리. index 는 0부터 */
export const imagePlace = async (): Promise<{ index: number; total: number } | null> =>
  isTauri() ? invoke('image_place') : { index: 0, total: 1 };

/** 같은 폴더의 그 사진을 이 창의 문서로 삼고 자리를 돌려준다. 옮기지 않았으면 null */
export const goToImage = async (index: number): Promise<{ index: number; total: number } | null> =>
  isTauri() ? invoke('go_to_image', { index }) : null;

export const fillScreen = async (on: boolean): Promise<void> => (isTauri() ? invoke('fill_screen', { on }) : undefined);

/** 도구에 담은 사진이나 PDF. 경로 대신 번호로 읽고 쓴다. */
export interface ImageFile {
  id: number;
  name: string;
  folder: string;
  size: number;
}

/** 도구를 연다. `own` 이면 이 창에 떠 있는 파일을 담아 준다. */
type BenchKind = 'photo' | 'pdf' | 'hwp' | 'deck' | 'any';
export const openBench = async (kind: BenchKind, own: boolean): Promise<ImageFile[]> => (isTauri() ? invoke('open_bench', { kind, own }) : []);
/** 담아 둔 파일을 다른 도구에 빌려주거나 돌려받을 때, 더할 수 있는 파일의 형식을 바꾼다. */
export const setBenchKind = async (kind: BenchKind): Promise<void> => (isTauri() ? invoke('set_bench_kind', { kind }) : undefined);
export const closeBench = async (): Promise<void> => (isTauri() ? invoke('close_bench') : undefined);
export const pickImages = (folder: boolean): Promise<void> => invoke('pick_images', { folder });
export const removeImage = (id: number): Promise<void> => invoke('remove_image', { id });
/** `same` 이면 마지막으로 읽어 간 뒤에 내용이 바뀐 파일은 CHANGED 를 던진다. 미리 본 것과 다른 것을 저장하지 않게 한다. */
export const readImage = (id: number, same = false): Promise<ArrayBuffer> => invoke('read_image', { id, same });
/** 이 창에 인쇄용으로 늘어놓은 페이지를 PDF 로 만든다. */
export const printPage = (): Promise<ArrayBuffer> => invoke('print_page');
export const CHANGED = 'changed';
/** 고른 폴더. 고른 적이 없으면 null 이고 원본과 같은 폴더에 저장한다. */
export const chooseOutput = (): Promise<string | null> => invoke('choose_output');
/** 원본은 그대로 두고 새 파일로 저장한 뒤 그 이름을 돌려준다. */
export const saveImage = (id: number, tool: string, kind: string, data: ArrayBuffer, pages: SavedPages = {}): Promise<string> =>
  invoke('save_image', data, { headers: { id: String(id), tool, kind, ...pages } });
/** 이름 뒤에 붙일 것. from 과 to 는 도구 이름 대신, page 는 도구 이름 뒤에 페이지로, count 는 번호로 붙는다. label 은 도구 이름 대신 붙일 글이고 encodeURIComponent 로 싸서 보낸다. */
export type SavedPages = { from: string; to: string } | { page: string } | { count: string } | { label: string } | {};
/** 파일이 이보다 많이 생기면 새 폴더에 담는다. */
export const MANY = 5;
/** 새 폴더를 만들어, 끝낼 때까지 저장하는 것을 모두 거기에 담는다. 폴더 이름을 돌려준다. */
export const startBatch = (id: number, tool: string): Promise<string> => invoke('start_batch', { id, tool });
export const endBatch = (): Promise<void> => invoke('end_batch');

/** 저장해 둔 문서 묶음 */
export interface Bundle {
  id: number;
  name: string;
  /** 담은 파일의 이름 */
  files: string[];
  /** 마지막으로 저장한 때. 옛 기록에는 없다. */
  saved: number | null;
}
export interface BundleFile {
  file: ImageFile;
  /** 발표를 시작할 페이지. 0부터 */
  start: number;
  /** 파일을 옮겼거나 지웠다. */
  missing: boolean;
}
export const bundles = async (): Promise<Bundle[]> => (isTauri() ? invoke('bundles') : []);
/** 묶음의 파일을 이 창에 담는다. id 가 null 이면 빈 묶음으로 시작한다. */
export const openBundle = async (id: number | null): Promise<{ name: string; files: BundleFile[] }> =>
  isTauri() ? invoke('open_bundle', { id }) : { name: '', files: [] };
/** 저장한 묶음의 번호를 돌려준다. */
export const saveBundle = (id: number | null, name: string, files: [id: number, start: number][]): Promise<number> =>
  invoke('save_bundle', { id, name, files });
const unsavedIn = new Set<string>();

/** 저장하지 않은 것이 있는 화면이 하나라도 있으면 창을 닫기 전에 onCloseAsked 로 알린다. */
export async function markUnsaved(screen: 'bundle' | 'pdf', unsaved: boolean): Promise<void> {
  if (unsaved) unsavedIn.add(screen);
  else unsavedIn.delete(screen);
  if (isTauri()) await invoke('mark_unsaved', { unsaved: unsavedIn.size > 0 });
}
export const titleBundle = async (name: string | null): Promise<void> => (isTauri() ? invoke('title_bundle', { name }) : undefined);
/** 저장한 묶음을 새 창에서 이어서 본다. 저장한 그대로 보고 있는 창이 있으면 그 창을 앞으로 가져온다. */
export const viewBundle = (id: number, present: boolean): Promise<void> => invoke('view_bundle', { id, present });
export const removeBundle = (id: number): Promise<void> => invoke('remove_bundle', { id });

export interface FileDates {
  id: number;
  /** 고친 때. 1970년부터의 밀리초 */
  modified: number | null;
  /** 찍은 때. "2026-12-22 13:40:51" */
  taken: string | null;
  /** 이 드라이브에서 바꾼 이름을 되돌릴 수 있는가 */
  can_undo: boolean;
}
export const fileDates = (ids: number[]): Promise<FileDates[]> => invoke('file_dates', { ids });
/** 확장자는 두고 이름만 바꾼다. 하나라도 안 되면 모두 그대로 두고 까닭을 던진다. */
export const renameFiles = (changes: [id: number, stem: string][]): Promise<Renamed> => invoke('rename_files', { changes });
export const undoRename = (): Promise<Renamed> => invoke('undo_rename');
/** 새 이름을 따라가지 못한 기록을 다시 옮기고, 아직 남은 것을 돌려준다. */
export const retryFollow = (): Promise<string[]> => invoke('retry_follow');
export interface Renamed {
  names: [id: number, name: string][];
  /** 바꾼 파일 수. 목록에서 뺀 파일도 센다. */
  count: number;
  /** 그 드라이브에서 같은 파일인지 가릴 수 없어, 나중에 되돌릴 수 없는 수 */
  stuck: number;
  /** 새 이름을 따라가지 못한 기록의 이름 */
  behind: string[];
}
export const showSaved = (): Promise<void> => invoke('show_saved');

/** 고르거나 끌어다 놓아 도구에 더해진 사진 */
export function onImagesAdded(callback: (files: ImageFile[]) => void): void {
  if (isTauri()) void getCurrentWebview().listen<ImageFile[]>('images-added', ({ payload }) => callback(payload));
}

/** 이 창의 문서를 고치기 시작한다. draft 는 저장하지 못한 채 꺼진 내용을 적어 둔 때이다. */
export const beginEdit = async (): Promise<{ draft: { at: number; changed: boolean } | null; read_only: boolean }> => (isTauri() ? invoke('begin_edit') : { draft: null, read_only: false });
/** 저장하지 않은 것이 있으면 탭을 닫기 전에 onCloseAsked 로 알린다. */
export const markEdited = async (unsaved: boolean): Promise<void> => (isTauri() ? invoke('mark_edited', { unsaved }) : undefined);
/** 원본에 저장한다. 연 뒤에 다른 프로그램이 파일을 바꿨으면 `force` 일 때만 덮고, 아니면 'changed' 를 던진다. */
export const saveDocument = (data: Uint8Array, force = false): Promise<void> => invoke('save_document', data, { headers: force ? { force: '1' } : {} });
/** 저장할 곳을 물어 그 파일에 저장하고 이 창의 문서로 삼는다. 취소하면 null */
export const saveDocumentAs = (data: Uint8Array): Promise<string | null> => invoke('save_document_as', data);
/** 갑자기 꺼졌을 때 되살릴 내용을 이 PC 에 적어 둔다. */
export const keepDraft = async (data: Uint8Array): Promise<void> => (isTauri() ? invoke('keep_draft', data) : undefined);
export const readDraft = (): Promise<ArrayBuffer> => invoke('read_draft');
export const dropDraft = async (): Promise<void> => (isTauri() ? invoke('drop_draft') : undefined);
/** 고치기 전에 남긴 백업의 때. 새것이 앞에 온다. */
export const backups = async (): Promise<number[]> => (isTauri() ? invoke('backups') : []);
export const restoreBackup = (at: number): Promise<void> => invoke('restore_backup', { at });
/** 저장할 곳을 물어 빈 Word 문서나 엑셀 문서를 만들고 새 탭에서 고치기 시작한다. */
export const newDocument = (kind: 'docx' | 'xlsx' | 'pptx'): Promise<boolean> => invoke('new_document', { kind });
/** 방금 새로 만든 문서인가. 한 번만 true 이다. */
export const takeFresh = async (): Promise<boolean> => (isTauri() ? invoke('take_fresh') : false);

/** 자동 시험에서만 쓴다: 개발 서버 주소 뒤에 ?file= 로 문서를 준다. */
const devFile = () => (import.meta.env.DEV ? new URLSearchParams(location.search).get('file') : null);

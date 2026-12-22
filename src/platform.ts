import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { Fit } from './viewer.ts';

/** 왼쪽 칸에서 고를 수 있는 것 */
export type Pane = 'outline' | 'pages' | 'search' | 'summary';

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
}

/**
 * 파일 경로는 Rust 쪽이 창마다 기억하고, 화면 쪽은 '이 창의 문서'만 읽는다.
 * 문서 내용이 화면을 속이더라도 다른 파일을 읽을 수 없게 하려는 것이다.
 */
export const documentName = (): Promise<string | null> =>
  isTauri() ? invoke('document_name') : Promise.resolve(devFile()?.split('/').pop() ?? null);

export const readDocument = async (): Promise<ArrayBuffer> =>
  isTauri() ? invoke('read_document') : (await fetch(encodeURI(devFile()!))).arrayBuffer();

export const pickFiles = async (): Promise<void> => (isTauri() ? invoke('pick_files') : undefined);

/** 창에서 문서를 떼어 낸다. 그 뒤에 여는 문서는 이 창에 열린다. */
export const releaseDocument = async (): Promise<void> => (isTauri() ? invoke('release_document') : undefined);

/** 이 창의 문서를 최근 문서 맨 위에 올리고, 지난번에 보던 상태를 돌려준다. */
export const rememberDocument = async (): Promise<ViewState | null> =>
  isTauri() ? invoke('remember_document') : null;

export const saveView = async (view: ViewState): Promise<void> =>
  isTauri() ? invoke('save_view', { view }) : undefined;

export const recentDocuments = async (): Promise<RecentDocument[]> => (isTauri() ? invoke('recent_documents') : []);

/** 파일이 없으면 false */
export const openRecent = (path: string): Promise<boolean> => invoke('open_recent', { path });

/** 옮겨진 파일을 다시 골라 연다. 보던 쪽은 그대로 이어진다. */
export const relocateRecent = (path: string): Promise<void> => invoke('relocate_recent', { path });

export const removeRecent = (path: string): Promise<void> => invoke('remove_recent', { path });

export const clearRecent = (): Promise<void> => invoke('clear_recent');

/** 화면이 읽은 내용의 고유값으로 이 문서의 노트를 찾는다. 저장한 모양은 notebook.ts 가 정한다. */
export const loadNotes = async (hash: string): Promise<unknown> => (isTauri() ? invoke('load_notes', { hash }) : null);

export const saveNotes = async (hash: string, notes: unknown): Promise<void> =>
  isTauri() ? invoke('save_notes', { hash, notes }) : undefined;

export const removeNotes = async (): Promise<void> => (isTauri() ? invoke('remove_notes') : undefined);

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

export const closeWindow = (): Promise<void> => invoke('close_window');

/** 발표 중에 이 창이나 청중 화면을 닫으려 하면 알려 준다. */
export function onCloseAsked(callback: () => void): void {
  if (isTauri()) void getCurrentWindow().listen('close-asked', callback);
}

export const windowLabel = (): string => (isTauri() ? getCurrentWindow().label : 'dev');

/** 이 창에 새 문서가 배정되면 알려 준다. */
export function onDocument(callback: () => void): void {
  if (isTauri()) void getCurrentWindow().listen('document', callback);
}

/** 자동 시험에서만 쓴다: 개발 서버 주소 뒤에 ?file= 로 문서를 준다. */
const devFile = () => (import.meta.env.DEV ? new URLSearchParams(location.search).get('file') : null);

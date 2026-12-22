import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

/**
 * 파일 경로는 Rust 쪽이 창마다 기억하고, 화면 쪽은 '이 창의 문서'만 읽는다.
 * 문서 내용이 화면을 속이더라도 다른 파일을 읽을 수 없게 하려는 것이다.
 */
export const documentName = (): Promise<string | null> =>
  isTauri() ? invoke('document_name') : Promise.resolve(devFile()?.split('/').pop() ?? null);

export const readDocument = async (): Promise<ArrayBuffer> =>
  isTauri() ? invoke('read_document') : (await fetch(encodeURI(devFile()!))).arrayBuffer();

export const pickFiles = (): Promise<void> => (isTauri() ? invoke('pick_files') : Promise.resolve());

/** 이 창에 새 문서가 배정되면 알려 준다. */
export function onDocument(callback: () => void): void {
  if (isTauri()) void getCurrentWindow().listen('document', callback);
}

/** 자동 시험에서만 쓴다: 개발 서버 주소 뒤에 ?file= 로 문서를 준다. */
const devFile = () => (import.meta.env.DEV ? new URLSearchParams(location.search).get('file') : null);

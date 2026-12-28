import { DocumentError } from '../errors.ts';
import { CHANGED, readImage, type ImageFile } from '../platform.ts';

/** 까닭의 이름은 images.rs 의 unread 와 같아야 한다. */
const UNREAD: Record<string, string> = {
  missing: '파일이 옮겨졌거나 이름이 바뀌었거나 지워졌습니다. 지금 있는 곳에서 다시 추가해 주세요',
  busy: '다른 프로그램이 이 파일을 쓰고 있습니다. 그 프로그램을 닫고 다시 추가해 주세요',
  denied: '이 파일을 읽을 권한이 없습니다',
};
const whyUnread = (error: unknown): string => UNREAD[String(error)] ?? '파일을 읽을 수 없습니다. 파일이 있는 드라이브가 연결되어 있는지 확인해 주세요';

/**
 * 목록에 담은 파일의 원본. 저장할 때는 언제나 화면에 보여 준 것과 같은 내용만 돌려준다.
 * 다른 내용이 섞이면 가린 자리가 어긋나 가릴 글이 드러날 수 있다.
 */
export class Original {
  /** 원본을 읽지 못해 보기 화면이 열어 둔 내용으로 작업하는가. 그 뒤로 원본은 읽지 않는다. */
  held = false;
  private file: ImageFile;
  /** 보기 화면이 열어 둔 내용 */
  private spare: Blob | undefined;

  constructor(file: ImageFile, spare?: Blob) {
    this.file = file;
    this.spare = spare;
  }

  /** 목록에 담을 때 읽는다. */
  async read(): Promise<ArrayBuffer> {
    try {
      const data = await readImage(this.file.id);
      // 문서를 연 뒤에 바뀐 파일이면 열어 둔 내용은 화면에 보일 것과 다르다.
      if (this.spare && !(await same(this.spare, data))) this.spare = undefined;
      return data;
    } catch (error) {
      console.error(error);
      if (!this.spare) throw new DocumentError(whyUnread(error), '');
      this.held = true;
      return this.spare.arrayBuffer();
    }
  }

  /** 저장할 때 다시 읽는다. 목록에 담은 뒤 바뀌었으면 다루지 않는다. */
  async again(): Promise<ArrayBuffer> {
    if (this.held) return this.spare!.arrayBuffer();
    try {
      return await readImage(this.file.id, true);
    } catch (error) {
      if (error === CHANGED) throw new Error(`${this.file.name}: 목록에 담은 뒤 내용이 바뀌었습니다. 파일을 빼고 다시 추가해 확인해 주세요`);
      if (this.spare) return this.spare.arrayBuffer();
      throw new Error(`${this.file.name}: ${whyUnread(error)}`);
    }
  }
}

async function same(blob: Blob, data: ArrayBuffer): Promise<boolean> {
  if (blob.size !== data.byteLength) return false;
  // 큰 파일도 금방 견주도록 네 바이트씩 본다.
  const [held, words] = [await blob.arrayBuffer(), data.byteLength >> 2];
  const [a, b] = [new Uint32Array(held, 0, words), new Uint32Array(data, 0, words)];
  for (let i = 0; i < words; i++) if (a[i] !== b[i]) return false;
  const [x, y] = [new Uint8Array(held, words * 4), new Uint8Array(data, words * 4)];
  return x.every((byte, i) => byte === y[i]);
}

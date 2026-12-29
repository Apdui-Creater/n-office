import { Content } from './content.ts';
import { openDocument } from './engines/index.ts';
import type { Engine } from './engines/types.ts';
import { DocumentError } from './errors.ts';
import { fingerprint } from './fingerprint.ts';
import { beatIndex, beginIndex, failIndex, nextIndexJob, onIndex, onIndexCleared, readIndexJob, saveIndex } from './platform.ts';

/** src-tauri/src/index.rs 의 ALIVE 보다 짧아야 한다. */
const BEAT = 1000;

const UNREADABLE = '글을 읽지 못했습니다';
const UNSAVED = '모아 둔 글을 저장하지 못했습니다';
const LOCKED = '암호가 걸린 문서라 색인하지 않습니다';

/** 이 창의 문서를 색인하고, 다 하면 색인을 기다리는 다른 문서도 뒤에서 맡는다. */
export class Indexer {
  /** 이 창의 문서. 색인을 마쳤거나 실패로 남겼으면 비운다. */
  private own: { content: Content; hash: string; locked: boolean } | undefined;
  private busy = false;
  /** 하는 동안 새로 할 일이 생겼을 수 있다. */
  private again = false;
  private stop = new AbortController();

  constructor() {
    onIndex((active) => {
      if (active) void this.work();
      else this.stop.abort();
    });
    // 지운 문서를 열려 있다는 이유로 다시 색인하지 않는다.
    onIndexCleared(() => (this.own = undefined));
  }

  /** 이 창에 연 문서. 페이지가 모두 정해진 뒤에 부른다. */
  opened(content: Content, hash: string, locked: boolean): void {
    this.own = { content, hash, locked };
    void this.work();
  }

  async work(): Promise<void> {
    this.again = true;
    if (this.busy) return;
    this.busy = true;
    while (this.again) {
      this.again = false;
      this.stop = new AbortController();
      try {
        if (this.own) await this.indexOwn(this.own);
        while (!this.stop.signal.aborted && (await this.indexNext()));
      } catch (error) {
        // 까닭조차 남기지 못하면 같은 문서를 되풀이하지 않도록 다음 기회로 미룬다.
        console.error(error);
        this.again = false;
      }
    }
    this.busy = false;
  }

  private async indexOwn(own: NonNullable<Indexer['own']>): Promise<void> {
    const { content, hash, locked } = own;
    const { signal } = this.stop;
    const begun = await beginIndex(hash);
    if (begun === 'later') return;
    if (begun !== 'done') {
      const { job } = begun;
      try {
        // 암호로 지킨 글을 암호 없이 저장하지 않는다.
        if (locked) await failIndex(job, LOCKED);
        else {
          await content.read();
          if (signal.aborted) return;
          await store(job, hash, content);
        }
      } catch (error) {
        if (signal.aborted) return;
        console.error(error);
        await failIndex(job, UNSAVED);
      }
    }
    if (this.own === own) this.own = undefined;
  }

  /** 맡을 문서가 없으면 false */
  private async indexNext(): Promise<boolean> {
    const job = await nextIndexJob();
    if (!job) return false;
    const { signal } = this.stop;
    let engine: Engine | undefined;
    let locked = false;
    const beat = setInterval(() => void beatIndex().catch(console.error), BEAT);
    try {
      const data = await readIndexJob(job.id);
      const hash = await fingerprint(data);
      const opened = await openDocument(data, {
        signal,
        askPassword: async () => {
          locked = true;
          throw new Error(LOCKED);
        },
      });
      engine = opened;
      const content = new Content(opened);
      await new Promise<void>((resolve, reject) => {
        const check = (error?: unknown) => (error ? reject(error) : opened.complete && resolve());
        opened.onProgress = check;
        check();
      });
      await content.read();
      if (signal.aborted) return false;
      await store(job.id, hash, content).catch((error) => {
        console.error(error);
        return failIndex(job.id, UNSAVED);
      });
    } catch (error) {
      if (signal.aborted) return false;
      console.error(error);
      await failIndex(job.id, locked ? LOCKED : error instanceof DocumentError ? error.title : '문서를 읽지 못했습니다');
    } finally {
      clearInterval(beat);
      engine?.close();
    }
    return true;
  }
}

/** 일부 페이지를 읽지 못했으면 그 페이지를 함께 남기고, 한 페이지도 읽지 못했으면 실패로 남긴다. */
function store(id: number, hash: string, content: Content): Promise<void> {
  if (content.unread.length && content.unread.length === content.pages.length) return failIndex(id, UNREADABLE);
  return saveIndex(
    id,
    hash,
    content.pages.map(({ source, text }) => ({ source, folded: text })),
    content.unread,
  );
}

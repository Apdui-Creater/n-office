import { Content } from './content.ts';
import { openDocument } from './engines/index.ts';
import type { Engine } from './engines/types.ts';
import { DocumentError } from './errors.ts';
import { fingerprint } from './fingerprint.ts';
import { beginIndex, failIndex, nextIndexJob, onIndex, readIndexJob, saveIndex } from './platform.ts';

const LOCKED = '암호가 걸린 문서라 색인하지 않습니다';

/** 이 창의 문서를 색인하고, 다 하면 색인을 기다리는 다른 문서도 뒤에서 맡는다. */
export class Indexer {
  private own: { content: Content; hash: string; locked: boolean } | undefined;
  private busy = false;
  private stop = new AbortController();

  constructor() {
    onIndex((paused) => {
      if (paused) this.stop.abort();
      else void this.work();
    });
  }

  /** 이 창에 연 문서. 쪽이 모두 정해진 뒤에 부른다. */
  opened(content: Content, hash: string, locked: boolean): void {
    this.own = { content, hash, locked };
    void this.work();
  }

  async work(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.stop = new AbortController();
    try {
      if (this.own) await this.indexOwn(this.own);
      while (!this.stop.signal.aborted && (await this.indexNext()));
    } catch (error) {
      console.error(error);
    }
    this.busy = false;
  }

  private async indexOwn({ content, hash, locked }: NonNullable<Indexer['own']>): Promise<void> {
    const id = await beginIndex(hash);
    if (id === null) return;
    // 암호로 지킨 글을 암호 없이 저장하지 않는다.
    if (locked) return failIndex(id, LOCKED);
    await content.read();
    await store(id, hash, content);
  }

  /** 맡을 문서가 없으면 false */
  private async indexNext(): Promise<boolean> {
    const job = await nextIndexJob();
    if (!job) return false;
    const { signal } = this.stop;
    let engine: Engine | undefined;
    let locked = false;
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
      if (!signal.aborted) await store(job.id, hash, content);
    } catch (error) {
      if (signal.aborted) return false;
      await failIndex(job.id, locked ? LOCKED : error instanceof DocumentError ? error.title : '문서를 읽지 못했습니다');
    } finally {
      engine?.close();
    }
    return true;
  }
}

function store(id: number, hash: string, content: Content): Promise<void> {
  return saveIndex(
    id,
    hash,
    content.pages.map(({ source, text }) => ({ source, folded: text })),
  );
}

import type { PageRef } from './assemble.ts';
import type { Finish } from './finish.ts';
import type { Answer, Job, SourceFile } from './assemble.worker.ts';

/** 새 PDF 를 만드는 일꾼. 저장할 때마다 새로 두고, 끝나면 버려 기억 공간을 돌려준다. */
export class Builder {
  private worker = new Worker(new URL('./assemble.worker.ts', import.meta.url), { type: 'module' });
  private signal: AbortSignal;

  constructor(signal: AbortSignal) {
    this.signal = signal;
    signal.addEventListener('abort', () => this.close(), { once: true });
  }

  async open(file: SourceFile): Promise<void> {
    const answer = await this.ask({ open: file }, Array.isArray(file.data) ? file.data.map(({ data }) => data) : [file.data]);
    if ('problem' in answer) throw new Error(answer.problem);
  }

  async make(pages: PageRef[], finish?: Finish): Promise<Extract<Answer, { data: ArrayBuffer }>> {
    const answer = await this.ask({ make: pages, finish });
    if ('data' in answer) return answer;
    throw new Error('problem' in answer ? answer.problem : '');
  }

  close(): void {
    this.worker.terminate();
  }

  private ask(job: Job, transfer: Transferable[] = []): Promise<Answer> {
    return new Promise((resolve, reject) => {
      this.signal.throwIfAborted();
      this.signal.addEventListener('abort', () => reject(this.signal.reason), { once: true });
      this.worker.onmessage = ({ data }: MessageEvent<Answer>) => resolve(data);
      this.worker.onerror = (event) => (console.error(event.message), reject(new Error('PDF가 너무 커서 처리하지 못했습니다')));
      this.worker.postMessage(job, transfer);
    });
  }
}

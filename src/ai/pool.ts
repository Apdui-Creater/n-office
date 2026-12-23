/** 같은 일을 나눠 하는 일꾼들. 모델을 읽는 데 시간이 걸리므로 다 쓸 때까지 둔다. 끊으면 하던 일도 바로 멈춘다. */
export class Pool<Job, Reply> {
  private idle: Worker[] = [];
  private busy = new Set<Worker>();
  private waiting: { take(worker: Worker): void; drop(reason: unknown): void }[] = [];
  private readonly make: () => Worker;
  private readonly signal: AbortSignal;
  readonly most: number;

  constructor(make: () => Worker, signal: AbortSignal, most = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1))) {
    this.make = make;
    this.signal = signal;
    this.most = most;
    signal.addEventListener('abort', () => this.close(), { once: true });
  }

  /** 차례가 왔을 때 wanted 가 아니라고 하면 하지 않고 AbortError 로 끝낸다. */
  async ask(job: Job, transfer: Transferable[], wanted = () => true): Promise<Reply> {
    const worker = await this.take();
    let dead = false;
    let stop: (() => void) | undefined;
    try {
      return await new Promise<Reply>((resolve, reject) => {
        this.signal.throwIfAborted();
        if (!wanted()) throw new DOMException('', 'AbortError');
        stop = () => reject(this.signal.reason);
        this.signal.addEventListener('abort', stop, { once: true });
        worker.onmessage = ({ data }: MessageEvent<Reply>) => resolve(data);
        worker.onerror = (event) => {
          console.error(event.message);
          dead = true;
          reject(new Error('일꾼이 멈췄습니다'));
        };
        worker.postMessage(job, transfer);
      });
    } finally {
      // 긴 문서에서는 일이 수천 번이라, 끝난 일이 신호에 매달려 있으면 안 된다.
      if (stop) this.signal.removeEventListener('abort', stop);
      this.busy.delete(worker);
      if (this.signal.aborted || dead) worker.terminate();
      const next = this.waiting.shift();
      if (!this.signal.aborted && next) {
        const free = dead ? this.make() : worker;
        this.busy.add(free);
        next.take(free);
      } else if (!this.signal.aborted && !dead) this.idle.push(worker);
    }
  }

  close(): void {
    for (const worker of [...this.idle, ...this.busy]) worker.terminate();
    this.idle = [];
    this.busy.clear();
    for (const { drop } of this.waiting.splice(0)) drop(this.signal.reason ?? new DOMException('', 'AbortError'));
  }

  private async take(): Promise<Worker> {
    this.signal.throwIfAborted();
    const worker = this.idle.pop() ?? (this.busy.size < this.most ? this.make() : undefined);
    if (!worker) return new Promise((take, drop) => this.waiting.push({ take, drop }));
    this.busy.add(worker);
    return worker;
  }
}

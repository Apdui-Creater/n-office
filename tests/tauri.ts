// 화면 쪽 코드를 Rust 없이 시험할 때 쓰는 흉내. 명령마다 답할 함수를 주고, 알림은 emit 으로 보낸다.
type Handler = (args: any) => unknown;

const listeners = new Map<string, ((event: { payload: unknown }) => void)[]>();
const callbacks: ((event: { payload: unknown }) => void)[] = [];
let commands: Record<string, Handler> = {};
const stored = new Map<string, string>();

/** 우리 코드는 창을 열고 닫는 화면이 없어도 저장과 알림만으로 돈다. */
Object.assign(globalThis, {
  isTauri: true,
  window: Object.assign(globalThis, {
    __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: 'doc-0' }, currentWebview: { label: 'doc-0', windowLabel: 'doc-0' } },
      transformCallback: (callback: (event: { payload: unknown }) => void) => callbacks.push(callback) - 1,
      invoke: async (command: string, args: any) => {
        if (command === 'plugin:event|listen') {
          listeners.set(args.event, [...(listeners.get(args.event) ?? []), callbacks[args.handler]]);
          return 0;
        }
        // 실제로도 값은 복사되어 건너간다.
        return commands[command](args && !(args instanceof ArrayBuffer) ? structuredClone(args) : args);
      },
    },
  }),
});
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  },
});

export function answer(handlers: Record<string, Handler>): void {
  commands = handlers;
  stored.clear();
}

export const drafts = (): string[] => [...stored.keys()];

export const emit = (event: string, payload?: unknown): void =>
  listeners.get(event)?.forEach((listener) => listener({ payload }));

/** 밖에서 끝낼 수 있는 약속 */
export function later<T = void>(): { promise: Promise<T>; done: (value: T) => void; fail: (error: Error) => void } {
  let done!: (value: T) => void;
  let fail!: (error: Error) => void;
  const promise = new Promise<T>((resolve, reject) => ((done = resolve), (fail = reject)));
  return { promise, done, fail };
}

/** 기다리던 일이 모두 돌 만큼 쉰다. */
export const settle = (ms = 20): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** 페이지마다 글을 주는 문서. Error 를 넣은 페이지는 읽지 못한다. */
export function fakeEngine(texts: (string | Error)[]): any {
  return {
    pages: texts.map(() => ({ width: 100, height: 100 })),
    complete: true,
    limits: [],
    text: async (page: number) => {
      const text = texts[page];
      if (text instanceof Error) throw text;
      return { text, boxes: () => [] };
    },
    outline: async () => [],
    close() {},
  };
}

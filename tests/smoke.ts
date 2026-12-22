// 설치된 N-office 로 시험 문서를 열어 보고, 창마다 끝까지 열렸는지 확인한다. Windows 에서만 돈다.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const PORT = 9222;
const EXPECTED: Record<string, number> = {
  'elements.hwp': 5,
  'elements.hwpx': 5,
  'elements.pptx': 2,
  'elements.docx': 6,
  'elements.pdf': 6,
};

const exe = join(process.env.LOCALAPPDATA!, 'N-office', 'n-office.exe');
const files = Object.keys(EXPECTED).map((name) => resolve('tests/fixtures', name));
const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` };
const run = (args: string[]) => spawn(exe, args, { env, stdio: 'inherit' });

type Target = { title: string; type: string; webSocketDebuggerUrl: string };
const targets = async (): Promise<Target[]> => {
  try {
    const list: Target[] = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
    return list.filter((t) => t.type === 'page');
  } catch {
    return []; // 아직 켜지는 중
  }
};

async function command<T>(target: Target, method: string, params: object): Promise<T> {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, fail) => ((socket.onopen = done), (socket.onerror = fail)));
  const reply = new Promise<T>((done) => (socket.onmessage = (e) => done(JSON.parse(e.data).result)));
  socket.send(JSON.stringify({ id: 1, method, params }));
  const result = await reply;
  socket.close();
  return result;
}

const evaluate = async <T>(target: Target, expression: string): Promise<T> =>
  (await command<{ result: { value: T } }>(target, 'Runtime.evaluate', { expression, returnByValue: true })).result.value;

async function until<T>(what: string, check: () => Promise<T | undefined>): Promise<T> {
  for (const end = Date.now() + 60_000; Date.now() < end; await sleep(500)) {
    const value = await check();
    if (value !== undefined) return value;
  }
  throw new Error(`시간 초과: ${what}`);
}

const windowOf = (name: string) =>
  until(`${name} 창`, async () => {
    for (const target of await targets()) {
      if ((await evaluate<string>(target, 'document.title')).startsWith(name)) return target;
    }
    return undefined;
  });

mkdirSync('smoke-out', { recursive: true });
const app = run(files.slice(0, 1));
app.on('exit', (code) => console.log('프로그램 종료', code));
let failed = false;
try {
  await windowOf('elements.hwp ');
  run(files.slice(1)); // 두 번째 실행은 파일을 먼저 켜진 프로그램에 넘겨야 한다

  for (const [name, pages] of Object.entries(EXPECTED)) {
    const target = await windowOf(`${name} `);
    const state = await until(`${name} 열기`, () =>
      evaluate<{ state: string; pages: string; status: string } | undefined>(
        target,
        `['complete', 'failed', 'partial'].includes(document.body.dataset.state) && document.querySelector('.page canvas, .page svg, .page section')
          ? { state: document.body.dataset.state, pages: document.getElementById('page-count').textContent, status: document.getElementById('status').textContent }
          : undefined`,
      ),
    );
    await sleep(1000);
    const { data } = await command<{ data: string }>(target, 'Page.captureScreenshot', { format: 'png' });
    writeFileSync(join('smoke-out', `${name}.png`), Buffer.from(data, 'base64'));
    const ok = state.state === 'complete' && state.pages === String(pages);
    console.log(ok ? '통과' : '실패', name, state);
    failed ||= !ok;
  }

  run(files.slice(0, 1));
  await sleep(3000);
  const count = (await targets()).length;
  console.log(count === files.length ? '통과' : '실패', `이미 열린 문서를 다시 열어도 창은 ${count}개`);
  failed ||= count !== files.length;
} catch (error) {
  for (const target of await targets()) console.log(target.title, target.type, target.webSocketDebuggerUrl);
  throw error; // 화면을 남길 수 있게 프로그램은 켜 둔다
}
app.kill();
process.exit(failed ? 1 : 0);

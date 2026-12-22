// 설치된 N-office 로 시험 문서를 열어 보고, 창마다 끝까지 열렸는지 확인한다. Windows 에서만 돈다.
// 화면을 들여다보는 포트는 windows.yml 이 WebView2 정책으로 열어 둔다.
import { execFileSync, spawn } from 'node:child_process';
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
const run = (args: string[]) => spawn(exe, args, { stdio: 'inherit' });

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
  (await command<{ result: { value: T } }>(target, 'Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true, // 복사처럼 사용자가 눌러야 되는 기능도 시험한다
  })).result.value;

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

/** 프로그램이 떠 있는 동안의 프로세스와 화면(base64 JPEG)을 로그에 남긴다. */
function describeFailure(): void {
  const script = `
    Get-CimInstance Win32_Process | Where-Object Name -match 'n-office|msedgewebview2' | ForEach-Object { $_.Name + ' ' + $_.CommandLine }
    Get-Process | Where-Object MainWindowTitle | ForEach-Object { 'window: ' + $_.ProcessName + ' / ' + $_.MainWindowTitle }
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $area = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $image = New-Object System.Drawing.Bitmap $area.Width, $area.Height
    [System.Drawing.Graphics]::FromImage($image).CopyFromScreen(0, 0, 0, 0, $image.Size)
    $small = New-Object System.Drawing.Bitmap $image, 800, 600
    $stream = New-Object System.IO.MemoryStream
    $small.Save($stream, [System.Drawing.Imaging.ImageFormat]::Jpeg)
    'screen: ' + [Convert]::ToBase64String($stream.ToArray())`;
  console.log(execFileSync('pwsh', ['-NoProfile', '-Command', script]).toString());
}

mkdirSync('smoke-out', { recursive: true });
let app = run(files.slice(0, 1));
app.on('exit', (code) => console.log('프로그램 종료', code));
let failed = false;
const check = (ok: boolean, ...what: unknown[]) => {
  console.log(ok ? '통과' : '실패', ...what);
  failed ||= !ok;
};
try {
  await windowOf('elements.hwp ');
  run(files.slice(1)); // 두 번째 실행은 파일을 먼저 켜진 프로그램에 넘겨야 한다

  let copies = 0;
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
    await evaluate(
      target,
      `document.getElementById('search-open').click();
       const input = document.querySelector('#side input');
       input.value = '시 험';
       input.dispatchEvent(new Event('input'))`,
    );
    const search = await until(`${name} 검색`, () =>
      evaluate<{ count: string; marks: number } | undefined>(
        target,
        `document.querySelector('.mark.strong')
          ? { count: document.querySelector('.search-count').textContent, marks: document.querySelectorAll('.mark').length }
          : undefined`,
      ),
    );
    check(search.marks > 0, name, '검색', search);
    // 클립보드는 앞에 있는 창에서만 쓸 수 있다.
    if (await evaluate<boolean>(target, 'document.hasFocus()')) {
      const copied = await evaluate<string>(
        target,
        `document.getElementById('copy').click();
         new Promise((done) => setTimeout(() => done(document.getElementById('copy').textContent), 700))`,
      );
      check(copied === '복사함', name, copied);
      copies++;
    }
    const { data } = await command<{ data: string }>(target, 'Page.captureScreenshot', { format: 'png' });
    writeFileSync(join('smoke-out', `${name}.png`), Buffer.from(data, 'base64'));
    check(state.state === 'complete' && state.pages === String(pages), name, state);
  }

  check(copies > 0, `글 복사를 창 ${copies}개에서 확인`);

  run(files.slice(0, 1));
  await sleep(3000);
  const count = (await targets()).length;
  check(count === files.length, `이미 열린 문서를 다시 열어도 창은 ${count}개`);

  // 보던 쪽은 프로그램을 껐다 켠 뒤에도 남아 있어야 한다.
  await evaluate(
    await windowOf('elements.pdf '),
    `document.getElementById('page').value = '4'; document.getElementById('page').dispatchEvent(new Event('change'))`,
  );
  await sleep(2000);
  app.kill();
  await until('프로그램 종료', async () => ((await targets()).length ? undefined : true));
  await sleep(2000);
  app = run([]);
  const start = await windowOf('N-office');
  const recent = await until('최근 문서', async () => (await evaluate<number>(start, `document.querySelectorAll('#recent li').length`)) || undefined);
  check(recent === files.length, `껐다 켠 뒤 최근 문서 ${recent}개`);
  const { data } = await command<{ data: string }>(start, 'Page.captureScreenshot', { format: 'png' });
  writeFileSync(join('smoke-out', 'start.png'), Buffer.from(data, 'base64'));
  await evaluate(start, `[...document.querySelectorAll('.recent-open')].find((b) => b.title.endsWith('elements.pdf')).click()`);
  const page = await until('보던 쪽', async () => {
    const at = await evaluate<string>(await windowOf('elements.pdf '), `document.getElementById('page').value`);
    return at === '4' ? at : undefined;
  });
  check(true, `최근 문서에서 열면 보던 ${page}쪽부터 보임`);
} catch (error) {
  describeFailure();
  throw error;
}
app.kill();
process.exit(failed ? 1 : 0);

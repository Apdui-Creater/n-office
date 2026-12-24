import { JoinedEngine, openMember } from './bundle/joined.ts';
import type { Position } from './deck.ts';
import { openDocument } from './engines/index.ts';
import { openLink, type FromAudience, type Shown, type ToAudience } from './link.ts';
import { windowLabel } from './platform.ts';
import { AudienceStage } from './slide.ts';
import { TurnedEngine } from './turned.ts';

const host = document.body;
const link = openLink(windowLabel());
const send = (message: FromAudience) => link.postMessage(message);

let stage: AudienceStage | undefined;
let position: Position | undefined;

const options = (password: string) => ({ signal: new AbortController().signal, askPassword: async () => password });

async function engineOf(content: Shown) {
  if ('file' in content) {
    const engine = await openDocument(await content.file.arrayBuffer(), { ...options(content.password), changes: true });
    return content.turns ? new TurnedEngine(engine, content.turns) : engine;
  }
  const opened = [];
  for (const { name, file, password, start } of content.members) opened.push({ name, start, engine: await openMember(file, options(password)) });
  return new JoinedEngine(opened);
}

async function open(content: Shown): Promise<void> {
  const engine = await engineOf(content);
  stage = new AudienceStage(host, engine, (move) => send({ kind: 'move', move }));
  stage.slide.onShown = (page) => send({ kind: 'shown', page });
  engine.onProgress = () => stage!.slide.pagesAdded();
  if (position) stage.show(position);
}

link.onmessage = ({ data }: MessageEvent<ToAudience>) => {
  if (data.kind === 'position') {
    position = data.position;
    stage?.show(position);
  } else {
    void open(data.content).catch((error) => {
      console.error(error);
      send({ kind: 'failed' });
    });
  }
};

window.addEventListener('keydown', (event) => {
  event.preventDefault();
  if (!event.repeat) send({ kind: 'press', key: event.key, code: event.code });
});

new ResizeObserver(() => {
  if (host.clientWidth && host.clientHeight) {
    send({ kind: 'size', size: { width: host.clientWidth, height: host.clientHeight } });
  }
}).observe(host);

send({ kind: 'hello' });

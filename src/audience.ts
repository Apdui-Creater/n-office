import type { Position } from './deck.ts';
import { openDocument } from './engines/index.ts';
import { openLink, type FromAudience, type ToAudience } from './link.ts';
import { windowLabel } from './platform.ts';
import { AudienceStage } from './slide.ts';

const host = document.body;
const link = openLink(windowLabel());
const send = (message: FromAudience) => link.postMessage(message);

let stage: AudienceStage | undefined;
let position: Position | undefined;

async function open(file: Blob, password: string): Promise<void> {
  const engine = await openDocument(await file.arrayBuffer(), {
    signal: new AbortController().signal,
    askPassword: async () => password,
  });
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
    void open(data.file, data.password).catch((error) => {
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

import { DocumentError } from '../errors.ts';
import { buildDeck, Deck } from './build.ts';
import type { DeckAnswer, DeckJob } from './work.ts';

declare const self: Worker;

let decks: Deck[] = [];

self.onmessage = async ({ data: job }: MessageEvent<DeckJob>) => {
  const post = (answer: DeckAnswer, transfer: Transferable[] = []) => self.postMessage(answer, transfer);
  try {
    if (job.op === 'open') {
      decks = [];
      for (const data of job.sources) decks.push(await Deck.open(data));
      post({ counts: decks.map(({ slides }) => slides.length) });
    } else {
      const made = await buildDeck(decks, job.picks);
      post(made, [made.data.buffer]);
    }
  } catch (error) {
    if (!(error instanceof DocumentError)) console.error(error);
    post({ problem: error instanceof DocumentError ? error.title : '읽거나 만들지 못함' });
  }
};

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Deck, Keys, move, stopsOf } from '../src/deck.ts';

const A4 = { width: 794, height: 1123 };
const SLIDE = { width: 1280, height: 720 };
const SCREEN = { width: 1920, height: 1080 };
const deckOf = (pages = [A4, A4, A4], more = {}) => new Deck({ pages, complete: true, ...more }, 0, 'page', SCREEN);

test('폭 맞춤은 페이지 끝까지 빠짐없이 화면 단위로 내려간다', () => {
  const stops = stopsOf(A4, SCREEN, 'width');
  const visible = ((1080 / 1920) * 794) / 1123;
  assert.equal(stops[0], 0);
  assert.ok(Math.abs(stops.at(-1)! + visible - 1) < 1e-9);
  for (let i = 1; i < stops.length; i++) assert.ok(stops[i] - stops[i - 1] < visible);
  assert.deepEqual(stopsOf(A4, SCREEN, 'page'), [0]);
  assert.deepEqual(stopsOf(SLIDE, SCREEN, 'width'), [0]);
});

test('마지막 페이지를 넘기면 끝 화면이 나오고, 더 넘겨도 그대로다', () => {
  const deck = deckOf();
  for (let i = 0; i < 5; i++) deck.next();
  assert.equal(deck.position.page, 2);
  assert.equal(deck.position.ended, true);
  deck.previous();
  assert.deepEqual([deck.position.page, deck.position.ended], [2, false]);
});

test('뒤쪽을 불러오는 중이면 끝으로 보지 않는다', () => {
  const engine = { pages: [A4], complete: false };
  const deck = new Deck(engine, 0, 'page', SCREEN);
  deck.next();
  assert.deepEqual([deck.position.page, deck.position.ended], [0, false]);
  engine.pages.push(A4);
  deck.next();
  assert.equal(deck.position.page, 1);
});

test('폭 맞춤에서 뒤로 가면 앞 페이지의 맨 아래부터 보인다', () => {
  const deck = deckOf();
  deck.setFit('width');
  const { stops } = deck;
  assert.ok(stops > 1);
  for (let i = 0; i < stops; i++) deck.next();
  assert.deepEqual([deck.position.page, deck.position.stop], [1, 0]);
  deck.previous();
  assert.deepEqual([deck.position.page, deck.position.stop], [0, stops - 1]);
});

test('숨긴 페이지는 건너뛰되 번호로는 갈 수 있다', () => {
  const deck = deckOf([SLIDE, SLIDE, SLIDE], { hidden: new Set([1]) });
  assert.equal(deck.nextPage, 2);
  deck.next();
  assert.equal(deck.position.page, 2);
  deck.previous();
  assert.equal(deck.position.page, 0);
  deck.goTo(1);
  assert.equal(deck.position.page, 1);
});

test('화면을 가린 채 크기가 바뀌어도 가린 상태가 풀리지 않고, 넘기면 풀린다', () => {
  const deck = deckOf();
  move(deck, 'black');
  deck.setScreen({ width: 1280, height: 1024 });
  assert.equal(deck.position.cover, 'black');
  deck.next();
  assert.equal(deck.position.cover, null);
  move(deck, 'white');
  move(deck, 'white');
  assert.equal(deck.position.cover, null);
});

test('번호와 Enter, 한글 입력 상태의 B, 리모컨 키', () => {
  const keys = new Keys();
  assert.equal(keys.press({ key: '1', code: 'Digit1' }), undefined);
  assert.equal(keys.press({ key: '2', code: 'Numpad2' }), undefined);
  assert.deepEqual(keys.press({ key: 'Enter', code: 'Enter' }), { page: 11 });
  assert.equal(keys.press({ key: 'Enter', code: 'Enter' }), 'next');
  assert.equal(keys.press({ key: 'ㅠ', code: 'KeyB' }), 'black');
  assert.equal(keys.press({ key: 'PageDown', code: '' }), 'next');
  keys.press({ key: '3', code: 'Digit3' });
  keys.press({ key: 'ArrowLeft', code: 'ArrowLeft' });
  assert.equal(keys.press({ key: 'Enter', code: 'Enter' }), 'next');
});

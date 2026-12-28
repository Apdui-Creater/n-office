import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findPrivate, inLine, type PrivateKind, type Row } from '../src/pdf/private.ts';

/** 여기 적은 번호와 이름은 모두 지어낸 것이다. */
const found = (text: string) => inLine(text).map(({ kind, from, to }): [PrivateKind, string] => [kind, text.slice(from, to)]);
const row = (...cells: [text: string, x: number][]): Row => {
  let text = '';
  const made = cells.map(([each, x]) => {
    if (text) text += '\t';
    const from = text.length;
    text += each;
    return { from, text: each, x, w: each.length * 10 };
  });
  return { page: '1', text, cells: made };
};

test('번호와 연락처를 종류대로 찾는다', () => {
  const cases: [string, [PrivateKind, string][]][] = [
    ['주민등록번호: 900101-1234567', [['resident', '900101-1234567']]],
    ['주민번호 9 0 0 1 0 1 - 1 2 3 4 5 6 7', [['resident', '9 0 0 1 0 1 - 1 2 3 4 5 6 7']]],
    ['(9001011234567)', [['resident', '9001011234567']]],
    ['외국인등록번호 900101–5234567', [['resident', '900101–5234567']]],
    ['900101-1******', [['resident', '900101-1******']]],
    ['여권번호 M12345678', [['passport', 'M12345678']]],
    ['면허 11-05-123456-78', [['license', '11-05-123456-78']]],
    ['카드 4111-1111-1111-1111', [['card', '4111-1111-1111-1111']]],
    ['하나은행 123-456789-01234', [['account', '123-456789-01234']]],
    ['110-234-567890', [['account', '110-234-567890']]],
    ['입금계좌 12345678901234', [['account', '12345678901234']]],
    ['휴대폰 010-1234-5678, 회사 02) 123-4567', [['phone', '010-1234-5678'], ['phone', '02) 123-4567']]],
    ['T. +82-10-1234-5678', [['phone', '+82-10-1234-5678']]],
    ['01012345678', [['phone', '01012345678']]],
    ['문의: hong.gd@example.co.kr 로', [['email', 'hong.gd@example.co.kr']]],
    ['생년월일 1990년 1월 1일', [['birth', '1990년 1월 1일']]],
    ['1990.01.01.생', [['birth', '1990.01.01']]],
    ['사업자등록번호 123-45-67890', [['company', '123-45-67890']]],
    ['법인등록번호 110111-1234567', [['company', '110111-1234567']]],
  ];
  for (const [text, want] of cases) assert.deepEqual(found(text), want, text);
});

test('글자 인식이 헷갈린 숫자도 찾는다', () => {
  assert.deepEqual(found('9OO1O1-l234567'), [['resident', '9OO1O1-l234567']]);
  assert.deepEqual(found('０１０－１２３４－５６７８'), [['phone', '０１０－１２３４－５６７８']]);
});

test('주소는 상세 주소까지 한 덩어리로 찾는다', () => {
  assert.deepEqual(found('주소: 서울특별시 강남구 가나로 123, 101동 1001호 (우편)'), [['address', '서울특별시 강남구 가나로 123, 101동 1001호']]);
  assert.deepEqual(found('경기도 성남시 분당구 가나로12번길 34-5 다라빌딩 7층'), [['address', '경기도 성남시 분당구 가나로12번길 34-5 다라빌딩 7층']]);
  assert.deepEqual(found('부산광역시 해운대구 가나동 12-3 101 동 1001 호'), [['address', '부산광역시 해운대구 가나동 12-3 101 동 1001 호']]);
  assert.deepEqual(found('본점은 서울에 있고 3개 지점을 둔다'), []);
});

test('이름표나 직함이 붙은 이름을 찾고 서식의 말은 뺀다', () => {
  for (const text of ['성명: 홍길동', '성 명  홍 길 동', '대표이사 홍길동 (인)', '예금주 홍길동', '성명(한글) 홍길동', '홍길동 부장', '담당자\t홍길동']) assert.deepEqual(found(text).map(([kind, name]) => [kind, name.replace(/\s/g, '')]), [['name', '홍길동']], text);
  for (const text of ['성명 주민등록번호 주소', '대표이사 변경의 건', '담당자 연락처', '전략실 이사', '채무자 하나산업개발', '신청인 서명란', '대표이사는 이사회의 결의로 정한다', '성명 및 주소', '수익자나 그 밖의 이해관계인', '수익자 명부를 비치한다', '담당자 국 장']) assert.deepEqual(found(text), [], text);
});

test('날짜, 금액, 문서 번호는 찾지 않는다', () => {
  for (const text of ['2026-12-28', '계약일 2026. 12. 28.', '1,234,567,890원', '제2026-001-0001호', '2026-12-28-001', '2023 2024 2025 2026', '3.14159265', '제10조 제2항']) assert.deepEqual(found(text), [], text);
});

test('표의 성명 칸 아래와, 이름표 없이 다시 나온 이름도 찾는다', () => {
  const rows = [
    row(['번호', 0], ['성명', 50], ['생년월일', 120]),
    row(['1', 0], ['홍길동', 50], ['1990-01-01', 120]),
    row(['2', 0], ['김하나', 50], ['1991-02-03', 120]),
    row(['합계', 50]),
    row(['위 홍길동은 확인합니다', 0]),
  ];
  assert.deepEqual(findPrivate(rows).map(({ kind, text }) => `${kind} ${text}`), ['name 홍길동', 'birth 1990-01-01', 'name 김하나', 'birth 1991-02-03', 'name 홍길동']);
});

test('줄이 바뀌며 끊긴 번호는 두 줄을 함께 가린다', () => {
  const [found, ...rest] = findPrivate([row(['번호는 900101-', 0]), row(['1234567 이다', 0])]);
  assert.equal(rest.length, 0);
  assert.deepEqual([found.kind, found.text, found.spans], ['resident', '900101-1234567', [{ row: 0, from: 4, to: 11 }, { row: 1, from: 0, to: 7 }]]);
});

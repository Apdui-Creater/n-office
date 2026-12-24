import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { toolsFor, type Group } from '../src/file-tools.ts';

/** 화면 파일은 여기서 불러올 수 없어, 적어 둔 도구 이름만 읽는다. */
const known = (file: string, list: string): string[] =>
  [...readFileSync(file, 'utf8').split(`export const ${list}`)[1].split('\n];')[0].matchAll(/tool: '(\w+)', name/g)].map(([, tool]) => tool);

const listed = (groups: Group[], bench: Group['bench']): string[] => groups.flatMap((group) => (group.bench === bench && 'tools' in group ? group.tools : [])).sort();

test('PDF, 한글, 사진은 그 형식의 도구를 빠짐없이 보여 준다', () => {
  const pdf = known('src/pdf/organizer.ts', 'PDF_TOOLS');
  assert.deepEqual(listed(toolsFor('pdf'), 'pdf'), pdf.filter((tool) => tool !== 'document' && tool !== 'album').sort());
  assert.deepEqual(listed(toolsFor('hwp'), 'hwp'), known('src/hwp/bench.ts', 'HWP_TOOLS').sort());
  assert.deepEqual(listed(toolsFor('photo'), 'photo'), known('src/images/tools.ts', 'TOOLS').sort());
});

test('발표 파일은 슬라이드 도구를 빠짐없이 보여 준다', () => {
  assert.deepEqual(listed(toolsFor('pptx'), 'deck'), known('src/deck/bench.ts', 'DECK_TOOLS').sort());
});

test('Word와 엑셀은 PDF로 바꾸는 도구부터 보여 준다', () => {
  for (const kind of ['docx', 'xlsx'] as const) {
    const [first] = toolsFor(kind);
    assert.equal(first.bench === 'pdf' && first.tools[0], 'document');
    assert.equal(first.bench === 'pdf' && first.tools.includes('word'), false);
  }
});

import type { CommandRegistry, EditorContext } from 'ooxml-core/xlsx/ui';
import { COLORS, fonts, Toolbar, type Deed, type Swatch } from './tools.ts';

const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];
const FORMATS: [value: string, name: string][] = [
  ['General', '일반'],
  ['#,##0', '숫자 1,234'],
  ['#,##0.00', '숫자 1,234.00'],
  ['"₩"#,##0', '금액 ₩1,234'],
  ['0%', '백분율 12%'],
  ['0.00%', '백분율 12.34%'],
  ['yyyy-mm-dd', '날짜 2026-01-31'],
  ['yyyy"년" m"월" d"일"', '날짜 2026년 1월 31일'],
  ['h:mm', '시간 13:30'],
  ['@', '글자 그대로'],
];
const FILLS: Swatch[] = [
  ['노랑', 'FFFF00', '#ffff00'], ['연한 노랑', 'FFF2CC', '#fff2cc'], ['연한 주황', 'FCE4D6', '#fce4d6'], ['연한 초록', 'D8EEE8', '#d8eee8'], ['연한 파랑', 'DDEBF7', '#ddebf7'],
  ['연한 보라', 'E4DFEC', '#e4dfec'], ['연한 분홍', 'FADBE5', '#fadbe5'], ['연한 회색', 'F2F2F2', '#f2f2f2'], ['회색', 'BFBFBF', '#bfbfbf'], ['초록', '00836D', '#00836d'],
  ['남색', '1F3864', '#1f3864'], ['빨강', 'C00000', '#c00000'], ['검정', '000000', '#000000'], ['흰색', 'FFFFFF', '#ffffff'], ['없음', 'none', 'transparent'],
];
const BORDERS: [name: string, preset: string][] = [
  ['모든 테두리', 'all'], ['바깥쪽 테두리', 'outside'], ['굵은 바깥쪽 테두리', 'thickOutside'], ['위쪽', 'top'], ['아래쪽', 'bottom'], ['왼쪽', 'left'], ['오른쪽', 'right'], ['아래쪽 두 줄', 'doubleBottom'], ['테두리 없음', 'none'],
];

/** 엑셀 문서를 고치는 도구 줄. 편집 부품의 명령을 이름으로 부른다. 명령의 이름은 tests/smoke.ts 가 확인한다. */
export class SheetBar extends Toolbar {
  private commands: CommandRegistry;
  private context: EditorContext;

  constructor(host: HTMLElement, context: EditorContext, back: () => void) {
    super(back);
    this.context = context;
    this.commands = context.commands;
    const dialog = true;
    const color = (value: string) => (value === 'none' ? { auto: true } : { rgb: `FF${value.replace('#', '').toUpperCase()}` });
    this.fill(
      host,
      this.combo('font-name', '글꼴', fonts(), () => this.value('home.font-name'), (value) => this.run('home.font-name', value)),
      this.combo('font-size', '글자 크기(pt)', SIZES, () => this.value('home.font-size'), (value) => this.run('home.font-size', value)),
      this.group(
        this.press('bold', '굵게 (Ctrl+B)', this.held('home.bold')),
        this.press('italic', '기울임 (Ctrl+I)', this.held('home.italic')),
        this.press('underline', '밑줄 (Ctrl+U)', this.held('home.underline')),
        this.press('strike', '취소선', this.held('home.strikethrough')),
        this.palette('ink', '글자 색', COLORS.map(([name, value]) => [name, value, value]), (value) => this.run('home.font-color', color(value))),
        this.palette('fill', '칸 색', FILLS, (value) => this.run('home.fill-color', color(value))),
        this.menu('border', '테두리', '', [...BORDERS.map(([name, preset]): [string, Deed] => [name, this.deed('home.borders', preset)]), ['자세히', this.deed('home.borders-more'), dialog]]),
      ),
      this.group(
        this.press('left', '왼쪽 맞춤', this.held('home.align-left')),
        this.press('center', '가운데 맞춤', this.held('home.align-center')),
        this.press('right', '오른쪽 맞춤', this.held('home.align-right')),
        this.press('wrap', '칸 안에서 줄 바꾸기', this.held('home.wrap-text')),
        this.menu('merge-cells', '칸 합치기와 나누기', '', [
          ['합치고 가운데 맞춤', this.deed('home.merge-center')],
          ['합치기', this.deed('home.merge-cells')],
          ['줄마다 합치기', this.deed('home.merge-across')],
          ['합친 칸 나누기', this.deed('home.unmerge')],
        ]),
      ),
      this.group(
        this.formats(),
        this.press('more-digits', '소수 자리 늘리기', this.deed('home.decimal-increase')),
        this.press('fewer-digits', '소수 자리 줄이기', this.deed('home.decimal-decrease')),
      ),
      this.group(
        this.menu('sum', '합계와 함수', '합계', [
          ['합계', this.deed('home.autosum')],
          ['평균', this.deed('home.autosum-average')],
          ['숫자의 개수', this.deed('home.autosum-count')],
          ['가장 큰 값', this.deed('home.autosum-max')],
          ['가장 작은 값', this.deed('home.autosum-min')],
          ['다른 함수 찾기', this.deed('formulas.insert-function'), dialog],
        ]),
        this.menu('grid', '행과 열, 시트 넣고 빼기', '행·열', [
          ['위에 행 넣기', this.deed('cells.insert-rows')],
          ['왼쪽에 열 넣기', this.deed('cells.insert-columns')],
          ['칸 넣기', this.deed('cells.insert-split'), dialog],
          ['행 지우기', this.deed('cells.delete-rows')],
          ['열 지우기', this.deed('cells.delete-columns')],
          ['칸 지우기', this.deed('cells.delete-split'), dialog],
          ['시트 넣기', this.deed('sheet.insert')],
          ['시트 지우기', this.deed('sheet.delete')],
        ]),
        this.menu('sort', '정렬과 필터', '정렬·필터', [
          ['작은 것부터', this.deed('data.sort-asc')],
          ['큰 것부터', this.deed('data.sort-desc')],
          ['기준을 정해 정렬', this.deed('data.sort-custom'), dialog],
          ['필터 켜기와 끄기', this.deed('data.filter')],
          ['걸러 낸 것 모두 보기', this.deed('data.filter-clear')],
        ]),
        this.menu('view', '틀 고정과 인쇄 설정', '보기·인쇄', [
          ['고른 칸의 위와 왼쪽 고정', this.deed('view.freeze-panes')],
          ['첫 행 고정', this.deed('view.freeze-top-row')],
          ['첫 열 고정', this.deed('view.freeze-first-column')],
          ['고정 풀기', this.deed('view.unfreeze')],
          ['고른 칸만 인쇄', this.deed('page.print-area-set')],
          ['인쇄할 칸 지우기', this.deed('page.print-area-clear')],
          ['페이지 설정', this.deed('page.setup'), dialog],
        ]),
      ),
      this.group(
        this.press('letters', '칸 모양 자세히 (Ctrl+1)', this.deed('home.number-settings'), '칸 모양', dialog),
        this.press('replace', '찾아 바꾸기 (Ctrl+H)', this.deed('home.replace'), '찾아 바꾸기', dialog),
      ),
    );
  }

  private run(id: string, value?: unknown): void {
    void this.commands.run(id, value).catch(console.error);
  }

  private value(id: string): string {
    return this.commands.get(id)?.value?.(this.context) ?? '';
  }

  private deed(id: string, value?: unknown): Deed {
    return { run: () => this.run(id, value), enabled: () => this.commands.isEnabled(id) };
  }

  /** 켜고 끄는 것 */
  private held(id: string): Deed {
    return { ...this.deed(id), pressed: () => this.commands.get(id)?.checked?.(this.context) ?? false };
  }

  private formats(): HTMLElement {
    const id = 'home.number-format';
    const made = this.select('표시 형식', [...FORMATS, ['', '사용자 지정']], (value) => value && this.run(id, value));
    made.options[FORMATS.length].hidden = true;
    this.watch.push(() => {
      made.value = this.value(id);
      if (made.selectedIndex < 0) made.value = '';
      made.disabled = !this.commands.isEnabled(id);
    });
    return made;
  }
}

import { button, element } from './dom.ts';
import type { Item, Marker } from './marker.ts';

/** 왼쪽 칸의 '표시'. 칠한 곳과 메모를 차례로 늘어놓는다. */
export class LightsPane {
  readonly body = element('div', { className: 'side-body' });
  /** 칠한 것을 넣은 새 PDF 를 만든다. 묶음에는 없다. */
  onSave?: () => void;
  private marker: Marker;
  private stale = true;
  private drawing = 0;

  constructor(marker: Marker) {
    this.marker = marker;
    marker.onChange = () => {
      this.stale = true;
      if (!this.body.hidden) this.draw();
    };
  }

  draw(): void {
    if (!this.stale) return;
    this.stale = false;
    void this.fill().catch(console.error);
  }

  private async fill(): Promise<void> {
    const turn = ++this.drawing;
    const { items } = this.marker;
    if (!items.length) {
      this.body.replaceChildren(element('p', { className: 'side-note' }, '위의 [형광펜]을 누르면 펜으로 긋듯이 칠할 수 있습니다. 글을 끌어 고르면 복사하거나 메모를 붙일 수 있습니다. 표시한 곳은 여기에 모이고, 원본 파일은 바뀌지 않습니다.'));
      return;
    }
    const rows = await Promise.all(items.map(async (item) => this.row(item, await this.marker.quoteOf(item))));
    if (turn !== this.drawing) return;
    const lost = items.filter((item) => this.marker.pageOf(item) === undefined).length;
    this.body.replaceChildren(
      ...(this.onSave && lost < items.length ? [element('div', { className: 'light-save' }, button('표시를 넣어 PDF로 저장', this.onSave, { className: 'primary' }))] : []),
      ...rows.slice(0, rows.length - lost),
      ...(lost ? [element('p', { className: 'side-note' }, '문서가 바뀌어 자리를 찾지 못한 표시입니다.'), ...rows.slice(rows.length - lost)] : []),
    );
  }

  private row(item: Item, quote: string): HTMLElement {
    const { light } = item;
    const page = this.marker.pageOf(item);
    const text = quote.replace(/\s+/g, ' ').slice(0, 200) || '칠한 글을 알 수 없음';
    const row = button('', () => void this.marker.show(item).catch(console.error), { className: 'side-item light-item', disabled: page === undefined });
    row.style.setProperty('--light', light.color);
    row.append(element('span', { className: 'light-quote' }, text));
    if (page !== undefined) row.append(element('span', { className: 'side-page' }, String(page + 1)));
    if (light.memo) row.append(element('span', { className: 'light-memo' }, light.memo));
    if (page !== undefined) return row;
    return element('div', { className: 'light-lost' }, row, button('지우기', () => this.marker.remove(item)));
  }
}

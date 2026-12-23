import { escape, plain } from '../word/xml.ts';

/** 적힌 그대로 되돌려 쓸 수 있는 XML 마디. 글과 속성은 손대지 않은 글자로 둔다. */
export interface Tag {
  name: string;
  /** 앞의 빈칸까지 넣은 속성들 */
  attrs: string;
  inside: Piece[];
}
export type Piece = Tag | string;

export const isTag = (piece: Piece | undefined): piece is Tag => typeof piece === 'object';
export const tag = (name: string, attrs = '', ...inside: Piece[]): Tag => ({ name, attrs, inside });

const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<\/[^>]*>|<([^\s/>]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|[^<]+/g;

/** 맨 바깥 마디와 그 앞에 적힌 것 */
export function readTree(xml: string): { head: string; root: Tag } {
  const top = tag('');
  const open = [top];
  for (const [all, raw, name, attrs, closed] of xml.replace(/^\ufeff/, '').matchAll(TOKEN)) {
    const { inside } = open[open.length - 1];
    if (name) {
      const made = tag(name, attrs.trimEnd());
      inside.push(made);
      if (!closed) open.push(made);
    } else if (raw !== undefined) inside.push(escape(raw));
    else if (all.startsWith('</')) {
      if (open.length === 1) throw new Error('닫는 표시가 맞지 않는 XML');
      open.pop();
    } else inside.push(all);
  }
  const at = top.inside.findIndex(isTag);
  if (at < 0 || open.length !== 1) throw new Error('끝이 잘린 XML');
  return { head: top.inside.slice(0, at).join(''), root: top.inside[at] as Tag };
}

export function writeTree(piece: Piece): string {
  const parts: string[] = [];
  const write = (piece: Piece): void => {
    if (typeof piece === 'string') return void parts.push(piece);
    const { name, attrs, inside } = piece;
    if (!inside.length) return void parts.push(`<${name}${attrs}/>`);
    parts.push(`<${name}${attrs}>`);
    for (const each of inside) write(each);
    parts.push(`</${name}>`);
  };
  write(piece);
  return parts.join('');
}

export const copy = (from: Tag): Tag => ({ ...from, inside: from.inside.map((each) => (isTag(each) ? copy(each) : each)) });

export const child = (from: Tag | undefined, name: string): Tag | undefined => from?.inside.find((each): each is Tag => isTag(each) && each.name === name);
export const children = (from: Tag, name: string): Tag[] => from.inside.filter((each): each is Tag => isTag(each) && each.name === name);

export function attr({ attrs }: Tag, name: string): string | undefined {
  const found = attrs.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`));
  return found ? plain(found[1] ?? found[2]) : undefined;
}

export const textIn = ({ inside }: Tag): string => plain(inside.filter((each) => typeof each === 'string').join(''));

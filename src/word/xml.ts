/** 이름공간을 뗀 XML 마디. Web Worker 에는 DOMParser 가 없어 필요한 만큼만 읽는다. */
export interface Node {
  name: string;
  attrs: Record<string, string>;
  inside: (Node | string)[];
}

const local = (name: string) => name.slice(name.indexOf(':') + 1);

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export const plain = (text: string) =>
  text.includes('&')
    ? text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, code: string) => {
        if (code[0] !== '#') return NAMED[code] ?? all;
        const value = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
        return value <= 0x10ffff ? String.fromCodePoint(value) : '';
      })
    : text;

export function parse(xml: string): Node {
  const root: Node = { name: '', attrs: {}, inside: [] };
  const open = [root];
  const token = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[?!][^>]*>|<\/[^>]*>|<([^\s/>]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|[^<]+/g;
  for (const [all, raw, name, attrs, closed] of xml.matchAll(token)) {
    const { inside } = open[open.length - 1];
    if (name) {
      const node: Node = { name: local(name), attrs: {}, inside: [] };
      for (const [, key, double, single] of attrs.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) node.attrs[local(key)] = plain(double ?? single);
      inside.push(node);
      if (!closed) open.push(node);
    } else if (raw !== undefined) inside.push(raw);
    else if (all.startsWith('</')) {
      if (open.length === 1) throw new Error('닫는 표시가 맞지 않는 XML');
      open.pop();
    } else if (all[0] !== '<') inside.push(plain(all));
  }
  const top = root.inside.find((node): node is Node => typeof node !== 'string');
  if (!top || open.length !== 1) throw new Error('끝이 잘린 XML');
  return top;
}

export const nodes = (node: Node | undefined): Node[] => (node?.inside ?? []).filter((each): each is Node => typeof each !== 'string');
export const all = (node: Node | undefined, name: string): Node[] => nodes(node).filter((each) => each.name === name);

/** 경로를 따라 내려가 처음 만나는 마디 */
export function find(node: Node | undefined, ...path: string[]): Node | undefined {
  for (const name of path) node = nodes(node).find((each) => each.name === name);
  return node;
}

export const number = (node: Node | undefined, name: string, otherwise = 0): number => {
  const value = Number(node?.attrs[name] || NaN);
  return Number.isFinite(value) ? value : otherwise;
};

export const textOf = (node: Node | undefined): string => (node?.inside ?? []).map((each) => (typeof each === 'string' ? each : textOf(each))).join('');

/** XML 에 적을 수 없는 제어 글자는 뺀다. */
export const escape = (text: string): string =>
  text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

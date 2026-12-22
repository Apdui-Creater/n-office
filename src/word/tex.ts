import { all, find, nodes, parse, textOf, type Node } from './xml.ts';

const FENCES: Record<string, string> = { '': '.', '{': '\\{', '}': '\\}', '⟨': '\\langle', '⟩': '\\rangle', '⌈': '\\lceil', '⌉': '\\rceil', '⌊': '\\lfloor', '⌋': '\\rfloor', '‖': '\\|' };
const ACCENTS: Record<string, string> = { '\u0305': 'overline', '\u0302': 'hat', '\u0303': 'tilde', '\u20d7': 'vec', '\u0307': 'dot', '\u0308': 'ddot', '\u0301': 'acute', '\u0300': 'grave', '\u030c': 'check' };
const BIG: Record<string, string> = { '∑': '\\sum', '∏': '\\prod', '∫': '\\int', '∬': '\\iint', '∭': '\\iiint', '∮': '\\oint' };
const SIGNS: Record<string, string> = { '\\': '\\backslash ', '^': '\\hat{}', '~': '\\sim ' };

/** equation.ts 가 만든 Word 수식을 TeX 로 적는다. 연산 기호와 그리스 글자는 글자 그대로 둔다. */
export const texOf = (xml: string): string => tex(parse(`<m>${xml}</m>`)).trim();

const tex = (node: Node | undefined): string => nodes(node).map(piece).join('');

function piece(node: Node): string {
  const part = (name: string) => tex(find(node, name)).trim();
  const script = (name: 'sub' | 'sup') => (part(name) ? `${name === 'sub' ? '_' : '^'}{${part(name)}}` : '');
  switch (node.name) {
    case 'r':
      return textOf(find(node, 't')).replace(/[\\{}$%&#_^~]/g, (sign) => SIGNS[sign] ?? `\\${sign}`);
    case 'f':
      if (find(node, 'fPr', 'type')?.attrs.val === 'noBar') return `{${part('num')} \\atop ${part('den')}}`;
      return `\\frac{${part('num')}}{${part('den')}}`;
    case 'rad':
      return `\\sqrt${part('deg') ? `[${part('deg')}]` : ''}{${part('e')}}`;
    case 'sSub':
    case 'sSup':
    case 'sSubSup':
      return `{${part('e')}}${script('sub')}${script('sup')}`;
    case 'nary':
      return `${BIG[find(node, 'naryPr', 'chr')?.attrs.val ?? ''] ?? '\\int'}${script('sub')}${script('sup')} ${part('e')}`;
    case 'limLow':
      return `\\lim${part('lim') ? `_{${part('lim')}}` : ''} `;
    case 'acc':
      return `\\${ACCENTS[find(node, 'accPr', 'chr')?.attrs.val ?? ''] ?? 'hat'}{${part('e')}}`;
    case 'd': {
      const [open, close] = ['begChr', 'endChr'].map((name) => find(node, 'dPr', name)?.attrs.val ?? '').map((sign) => FENCES[sign] ?? sign);
      return `\\left${open} ${part('e')} \\right${close}`;
    }
    case 'm':
      return `\\begin{matrix}${all(node, 'mr').map((row) => all(row, 'e').map(tex).join(' & ')).join(' \\\\ ')}\\end{matrix}`;
    default:
      return '';
  }
}

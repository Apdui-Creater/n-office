import { escape } from './xml.ts';

/** 한글의 수식 글을 Word 수식으로 바꾼다. 모르는 낱말은 글로 남긴다. */
export function equation(script: string): string {
  const words = script.match(/"[^"]*"|<=|>=|!=|==|->|<-|\+-|-\+|[A-Za-z]+|\d+(?:\.\d+)?|[~`]|[^\sA-Za-z\d]/g) ?? [];
  return new Reader(words).row();
}

const SYMBOLS: Record<string, string> = {
  times: '×', div: '÷', cdot: '·', bullet: '•', '+-': '±', pm: '±', plusminus: '±', '-+': '∓', mp: '∓', '<=': '≤', leq: '≤', le: '≤', '>=': '≥', geq: '≥', ge: '≥', '!=': '≠', neq: '≠', '==': '≡', equiv: '≡', approx: '≈', sim: '∼', simeq: '≃', cong: '≅', propto: '∝',
  inf: '∞', infty: '∞', infinity: '∞', partial: '∂', nabla: '∇', '->': '→', rarrow: '→', '<-': '←', larrow: '←', lrarrow: '↔', uparrow: '↑', downarrow: '↓', therefore: '∴', because: '∵', in: '∈', notin: '∉', owns: '∋', subset: '⊂', supset: '⊃', subseteq: '⊆', supseteq: '⊇', cap: '∩', cup: '∪', emptyset: '∅', forall: '∀', exist: '∃', cdots: '⋯', ldots: '…', vdots: '⋮', ddots: '⋱', deg: '°', prime: '′', angle: '∠', triangle: '△', perp: '⊥', '~': ' ', '`': '\u2009', '#': ' ', '&': ' ',
};
const GREEK = 'alpha α beta β gamma γ delta δ epsilon ε zeta ζ eta η theta θ iota ι kappa κ lambda λ mu μ nu ν xi ξ omicron ο pi π rho ρ sigma σ tau τ upsilon υ phi φ chi χ psi ψ omega ω GAMMA Γ DELTA Δ THETA Θ LAMBDA Λ XI Ξ PI Π SIGMA Σ UPSILON Υ PHI Φ PSI Ψ OMEGA Ω'.split(' ');
for (let i = 0; i < GREEK.length; i += 2) SYMBOLS[GREEK[i]] = GREEK[i + 1];
const BIG: Record<string, string> = { sum: '∑', prod: '∏', int: '∫', dint: '∬', tint: '∭', oint: '∮' };
const ACCENTS: Record<string, string> = { bar: '\u0305', overline: '\u0305', hat: '\u0302', tilde: '\u0303', vec: '\u20d7', dot: '\u0307', ddot: '\u0308', acute: '\u0301', grave: '\u0300', check: '\u030c' };
const FENCES: Record<string, string> = { '.': '', lbrace: '{', rbrace: '}', '<': '⟨', '>': '⟩', langle: '⟨', rangle: '⟩', lceil: '⌈', rceil: '⌉', lfloor: '⌊', rfloor: '⌋', line: '|', dline: '‖' };
const FONTS = new Set(['rm', 'it', 'bold', 'rmbold', 'left', 'right', 'size']);
const FUNCTIONS = new Set(['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'log', 'ln', 'exp', 'max', 'min', 'arg', 'det', 'mod', 'gcd']);
const TABLES: Record<string, [string, string]> = { matrix: ['', ''], pmatrix: ['(', ')'], bmatrix: ['[', ']'], dmatrix: ['|', '|'], cases: ['{', ''], eqalign: ['', ''], pile: ['', ''], lpile: ['', ''], rpile: ['', ''] };

const run = (text: string, upright = false) => (text ? `<m:r>${upright ? '<m:rPr><m:sty m:val="p"/></m:rPr>' : ''}<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/></w:rPr><m:t xml:space="preserve">${escape(text)}</m:t></m:r>` : '');
const box = (name: string, inside: string) => `<m:${name}>${inside}</m:${name}>`;

class Reader {
  private words: string[];
  private at = 0;

  constructor(words: string[]) {
    this.words = words;
  }

  private get word(): string | undefined {
    return this.words[this.at];
  }

  /** 묶음이나 표의 칸이 끝나, 뒤에 이어질 것이 없다. */
  private get ended(): boolean {
    return this.word === undefined || ['}', '&', '#', 'right', 'over', 'atop'].includes(this.word.toLowerCase());
  }

  private takes(...words: string[]): boolean {
    if (!words.includes(this.word?.toLowerCase() ?? '')) return false;
    this.at++;
    return true;
  }

  /** 닫는 표시까지 읽는다. over 와 atop 은 앞뒤에 놓인 것 하나씩을 묶는다. */
  row(...ends: string[]): string {
    const made: string[] = [];
    while (this.word !== undefined && this.word !== '}' && !ends.includes(this.word.toLowerCase())) {
      if (this.takes('over', 'atop')) {
        const flat = this.words[this.at - 1].toLowerCase() === 'atop';
        const above = made.pop() ?? '';
        made.push(box('f', `${flat ? '<m:fPr><m:type m:val="noBar"/></m:fPr>' : ''}${box('num', above)}${box('den', this.scripted())}`));
      } else made.push(this.scripted());
    }
    return made.join('');
  }

  private scripted(): string {
    const big = BIG[this.word?.toLowerCase() ?? ''];
    const lim = !big && this.word?.toLowerCase() === 'lim';
    const base = big || lim ? (this.at++, '') : this.one();
    let sub = '';
    let sup = '';
    for (;;) {
      if (this.takes('_', 'sub', 'from')) sub += this.one();
      else if (this.takes('^', 'sup', 'to')) sup += this.one();
      else break;
    }
    if (big) return `<m:nary><m:naryPr><m:chr m:val="${big}"/>${sub ? '' : '<m:subHide m:val="1"/>'}${sup ? '' : '<m:supHide m:val="1"/>'}</m:naryPr>${box('sub', sub)}${box('sup', sup)}${box('e', this.ended ? '' : this.scripted())}</m:nary>`;
    if (lim) return box('limLow', box('e', run('lim', true)) + box('lim', sub));
    if (sub && sup) return box('sSubSup', box('e', base) + box('sub', sub) + box('sup', sup));
    if (sub) return box('sSub', box('e', base) + box('sub', sub));
    if (sup) return box('sSup', box('e', base) + box('sup', sup));
    return base;
  }

  private one(): string {
    const { word } = this;
    if (word === undefined || word === '}') return '';
    this.at++;
    const lower = word.toLowerCase();
    if (word === '{') {
      const inside = this.row();
      this.takes('}');
      return inside;
    }
    if (word[0] === '"') return run(word.slice(1, -1), true);
    if (lower === 'sqrt') return box('rad', `<m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/>${box('e', this.one())}`);
    if (lower === 'root') {
      const degree = this.one();
      this.takes('of');
      return box('rad', box('deg', degree) + box('e', this.one()));
    }
    if (lower === 'left') {
      const open = this.fence();
      const inside = this.row('right');
      const close = this.takes('right') ? this.fence() : '';
      return fenced(open, close, inside);
    }
    if (TABLES[lower]) {
      const [open, close] = TABLES[lower];
      if (!this.takes('{')) return run(word);
      const rows: string[][] = [[]];
      while (this.word !== undefined && this.word !== '}') {
        rows.at(-1)!.push(this.row('&', '#'));
        if (this.takes('#')) rows.push([]);
        else this.takes('&');
      }
      this.takes('}');
      const wide = Math.max(...rows.map((cells) => cells.length));
      const grid = box('m', `<m:mPr><m:mcs><m:mc><m:mcPr><m:count m:val="${wide}"/><m:mcJc m:val="${lower === 'cases' || lower === 'lpile' ? 'left' : 'center'}"/></m:mcPr></m:mc></m:mcs></m:mPr>${rows.map((cells) => box('mr', Array.from({ length: wide }, (_, i) => box('e', cells[i] ?? '')).join(''))).join('')}`);
      return open || close ? fenced(open, close, grid) : grid;
    }
    if (ACCENTS[lower]) return `<m:acc><m:accPr><m:chr m:val="${ACCENTS[lower]}"/></m:accPr>${box('e', this.one())}</m:acc>`;
    if (FONTS.has(lower)) return this.scripted();
    if (FUNCTIONS.has(lower)) return run(lower, true);
    return run(SYMBOLS[word] ?? SYMBOLS[lower] ?? word);
  }

  private fence(): string {
    const { word = '' } = this;
    const sign = FENCES[word.toLowerCase()] ?? word;
    // 모르는 낱말은 괄호가 아니라 식의 일부로 둔다.
    if (/^[a-z\d]/i.test(sign)) return '';
    this.at++;
    return sign;
  }
}

const fenced = (open: string, close: string, inside: string) => `<m:d><m:dPr><m:begChr m:val="${escape(open)}"/><m:endChr m:val="${escape(close)}"/></m:dPr>${box('e', inside)}</m:d>`;

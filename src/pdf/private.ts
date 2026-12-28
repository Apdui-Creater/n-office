/** 글에서 가려야 할 듯한 것을 찾는다. 자리는 밖에서 셈하고, 여기서는 글만 본다. */

export type PrivateKind = 'resident' | 'passport' | 'license' | 'card' | 'account' | 'phone' | 'email' | 'address' | 'name' | 'birth' | 'company';

/** 목록에 보여 주는 차례. 회사 번호는 널리 알려진 것이 많아 처음에는 골라 두지 않는다. */
export const KINDS: { kind: PrivateKind; name: string; off?: true }[] = [
  { kind: 'resident', name: '주민·외국인등록번호' },
  { kind: 'passport', name: '여권번호' },
  { kind: 'license', name: '운전면허번호' },
  { kind: 'card', name: '카드번호' },
  { kind: 'account', name: '계좌번호' },
  { kind: 'phone', name: '전화번호' },
  { kind: 'email', name: '이메일' },
  { kind: 'address', name: '주소' },
  { kind: 'name', name: '이름' },
  { kind: 'birth', name: '생년월일' },
  { kind: 'company', name: '사업자·법인등록번호', off: true },
];

/** 한 줄에 놓인 글 조각. x 와 w 는 줄이 가는 방향으로 잰다. */
export interface Cell {
  /** 줄의 글에서 시작하는 자리 */
  from: number;
  text: string;
  x: number;
  w: number;
}

/** 글 한 줄. 멀리 떨어진 조각 사이에는 탭이 들어 있다. */
export interface Row {
  page: string;
  text: string;
  cells: Cell[];
}

export interface Found {
  kind: PrivateKind;
  text: string;
  page: string;
  /** 줄이 바뀌면 둘 이상이다. */
  spans: { row: number; from: number; to: number }[];
}

type Range = { kind: PrivateKind; from: number; to: number };

const digits = (text: string) => text.replace(/\D/g, '');

/** 글자 인식이 헷갈리는 글자를 숫자와 붙임표로 바꾼다. 글자 수는 그대로다. */
export function plain(text: string): string {
  return text
    .replace(/[０-９Ａ-Ｚａ-ｚ＠．：（）]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) - 0xfee0))
    .replace(/[‐‑‒–—―−－ㅡ─]/g, '-')
    .replace(/[\u00a0\u2000-\u200a\u3000]/g, ' ')
    .replace(/(?<![A-Za-z])[\dOoQlI|][\dOoQlI|-]{4,}(?![A-Za-z])/g, (run) => (digits(run).length * 2 >= run.length ? run.replace(/[OoQ]/g, '0').replace(/[lI|]/g, '1') : run));
}

/** 카드번호의 끝자리 확인 */
function isCard(number: string): boolean {
  const sum = [...number].reverse().reduce((total, letter, i) => {
    const doubled = Number(letter) * (i % 2 ? 2 : 1);
    return total + (doubled > 9 ? doubled - 9 : doubled);
  }, 0);
  return sum % 10 === 0;
}

/** 법인등록번호의 끝자리 확인 */
const isFirm = (number: string): boolean => (10 - ([...number.slice(0, 12)].reduce((sum, letter, i) => sum + Number(letter) * (i % 2 ? 2 : 1), 0) % 10)) % 10 === Number(number[12]);

/** 사업자등록번호의 끝자리 확인 */
function isBusiness(number: string): boolean {
  const weights = [1, 3, 7, 1, 3, 7, 1, 3, 5];
  const sum = weights.reduce((total, weight, i) => total + Number(number[i]) * weight, 0) + Math.floor((Number(number[8]) * 5) / 10);
  return (10 - (sum % 10)) % 10 === Number(number[9]);
}

const isBirth = (six: string): boolean => /^\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/.test(six);

const BANK = /계\s*좌|은\s*행|예\s*금|입\s*금|농\s*협|수\s*협|신\s*협|금\s*고|뱅크|우체국|account/i;
const CITY = '(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|충청[남북]|전북|전남|전라[남북]|경북|경남|경상[남북]|제주)(?:특별자치시|특별자치도|특별시|광역시|도|시)?';
const STREET = '(?:[가-힣]{1,6}(?:읍|면)\\s*)?[가-힣\\d·.]{1,14}(?:로|길|동|리|가)\\s*(?:\\d+(?:번?길|가)\\s*)?(?:산\\s*)?\\d+(?:-\\d+)?(?:번지)?(?!\\d)';
const DETAIL = '(?:[ ,]{0,6}[가-힣A-Za-z]{2,15}(?= [A-Za-z\\d]{1,5} ?(?:동|층|호)(?![가-힣]))|[ ,]{0,6}\\d{1,5} ?(?:동|층|호)|[ ,]{0,6}\\(?[가-힣A-Za-z\\d·-]{1,20} ?(?:아파트|빌딩|타워|빌라|센터|오피스텔|동|층|호)(?![가-힣])\\)?)*';
const DATE = '(?:19|20)\\d{2}\\s?[.\\-/년]\\s?(?:0?[1-9]|1[0-2])\\s?[.\\-/월]\\s?(?:0?[1-9]|[12]\\d|3[01])(?!\\d)\\s?일?';
const BORN = /생\s*년\s*월\s*일|생\s*일|출\s*생/;

const RESIDENT = /(?:주\s*민|외\s*국\s*인)[^\d]{0,20}$/;
/** 숫자가 모자라거나 넘치는 주민등록번호. 붙임표 뒤는 숫자로 읽지 못한 글자까지 잡는다. */
const ROUGH = '(?:\\d(?:[ \\t]?\\d){4,6}[ \\t]{0,3}[-~][ \\t]{0,3}[\\dA-Za-z*](?:[ \\t]?[\\dA-Za-z*]){0,8}|\\d(?:[ \\t]{0,3}\\d){9,14})';

/** 앞의 것이 먼저 자리를 차지한다. ok 는 찾은 글, 그 앞의 글, 그 뒤의 글을 보고 고른다. */
const RULES: { kind: PrivateKind; find: RegExp; ok?: (text: string, before: string, after: string) => boolean | PrivateKind }[] = [
  { kind: 'email', find: /(?<![A-Za-z\d._%+-])[A-Za-z\d._%+-]{1,64} ?@ ?[A-Za-z\d-]{1,63}(?: ?\. ?[A-Za-z\d-]{1,63}){0,4} ?\. ?[A-Za-z]{2,24}/g },
  {
    kind: 'resident',
    // 칸마다 한 글자씩 적은 서식도 있다.
    find: /(?<![\d-])\d(?:[ \t]?\d){5}[ \t]?[-~]?[ \t]?[\d*](?:[ \t]?[\d*]){6}(?![\d-])/g,
    ok: (text, before) => {
      const number = text.replace(/[^\d*]/g, '');
      if (/법\s*인\s*(?:등\s*록)?\s*번\s*호[^가-힣]*$/.test(before)) return 'company';
      const birth = isBirth(number.slice(0, 6)) && /[1-8]/.test(number[6]);
      // 이름표도 붙임표도 없이 한 글자씩 떨어진 숫자는 표의 값일 때가 많다.
      const spread = !/[-~]/.test(text) && (text.match(/[ \t]/g)?.length ?? 0) > 1;
      if (/주\s*민|외\s*국\s*인/.test(before)) return true;
      if (/^\d+$/.test(number) && isFirm(number) && !(birth && !/[-~]/.test(text)) && /^(?:1[1-9]|2[0-9])/.test(number) && /[01]/.test(number[6])) return 'company';
      return birth && !spread;
    },
  },
  // 글자 인식은 이어진 같은 숫자를 빠뜨리거나 더 읽기도 한다. 이름표가 있거나 생년월일로 시작하면 자릿수가 달라도 끝까지 잡는다.
  {
    kind: 'resident',
    find: new RegExp(`(?<![\\d-])${ROUGH}(?![\\d-])`, 'g'),
    ok: (text, before) => {
      if (RESIDENT.test(before)) return true;
      const [front, back = ''] = text.split(/[-~]/).map((part) => part.replace(/\s/g, ''));
      return isBirth(front) && /^[1-8][\d*]{4,7}$/.test(back) && !BANK.test(before);
    },
  },
  { kind: 'license', find: /(?<![\d-])(?:(?:서울|부산|대구|인천|광주|대전|울산|경기|강원|충[북남]|전[북남]|경[북남]|제주) ?\d{0,2}|1[1-9]|2[0-8]) ?- ?\d{2} ?- ?\d{6} ?- ?\d{2}(?![\d-])/g },
  { kind: 'passport', find: /(?<![A-Za-z\d])(?:[MSRODG]\d{8}|[MSRODG]\d{3}[A-Z]\d{4}|P[MSRODG]\d{7})(?![A-Za-z\d])/g },
  { kind: 'passport', find: /(?<![A-Za-z\d])[A-Z]{1,2} ?\d{3} ?[A-Z\d] ?\d{3,4}(?![A-Za-z\d])/g, ok: (_, before) => /여\s*권|passport/i.test(before) },
  {
    kind: 'card',
    find: /(?<![\d-])(?:[\d*]{4}(?:[- ]?[\d*]{4}){3}|3[47]\d{2}[- ]?\d{6}[- ]?\d{5})(?![\d-])/g,
    ok: (text, before) => {
      const number = digits(text);
      if (number.length < 8 || /^(?:(?:19|20)\d{2} ?){4}$/.test(text)) return false;
      return /카\s*드/.test(before) || (number.length < 15 ? text.includes('*') : /^[2-9]/.test(number) && (isCard(number) || /^\d{4}-\d{4}-/.test(text)));
    },
  },
  {
    kind: 'phone',
    find: /(?<![\d-]|\d\.)(?:\+? ?82[-. ]{0,2}(?:\(0\))?[-. ]?0?(?:1[016789]|2|[3-6]\d|70)|\(?0(?:1[016789]|2|[3-6]\d|70|80|50\d)\)?)[-. )]{0,3}[\d*]{3,4}[-. ]{0,3}\d{4}(?![\d-]|\.\d)/g,
    ok: (text) => /^0?1[016789]/.test(digits(text)) || /[-. )]/.test(text.slice(2)),
  },
  { kind: 'phone', find: /(?<![\d-])10[-. ]?\d{4}[-. ]?\d{4}(?![\d-])/g, ok: (_, before) => /(?:휴\s*대|전\s*화|연\s*락|핸\s*드\s*폰|mobile|tel)[^\d]{0,12}$/i.test(before) },
  {
    kind: 'company',
    find: /(?<![\d-])\d{3} ?- ?\d{2} ?- ?\d{5}(?![\d-])/g,
    ok: (text, before) => !BANK.test(before) && (/사\s*업\s*자|등\s*록\s*번\s*호/.test(before) || isBusiness(digits(text))),
  },
  {
    kind: 'account',
    find: /(?<![\d-])\d{2,6}(?: ?- ?\d{1,8}){1,4}(?![\d-])/g,
    ok: (text, before) => {
      const { length } = digits(text);
      if (BANK.test(before)) return length >= 9 && length <= 16 && !/^(?:19|20)\d{2} ?- ?\d{1,2} ?- ?\d{1,2}$/.test(text);
      // 해로 시작하는 것은 날짜나 문서 번호다.
      return !/^(?:19|20)\d{2} ?-/.test(text) && (text.match(/-/g)?.length ?? 0) >= 2 && length >= 11 && length <= 14;
    },
  },
  { kind: 'account', find: /(?<![\d-])\d(?: ?\d){9,15}(?![\d-])/g, ok: (_, before, after) => BANK.test(before) || BANK.test(after) },
  { kind: 'address', find: new RegExp(`(?<![가-힣])${CITY}\\s*(?:[가-힣]{1,6}(?:시|군|구)\\s*){0,3}${STREET}${DETAIL}`, 'g') },
  { kind: 'address', find: new RegExp(`(?<![가-힣])(?:[가-힣]{1,5}(?:시|군|구)\\s+){1,3}${STREET}${DETAIL}`, 'g') },
  { kind: 'birth', find: new RegExp(`(?<!\\d)${DATE}`, 'g'), ok: (_, before, after) => BORN.test(before) || /^[\s.]*(?:생|출생)/.test(after) },
  { kind: 'birth', find: /(?<![\d.])\d{2} ?[.\-/년] ?(?:0?[1-9]|1[0-2]) ?[.\-/월] ?(?:0?[1-9]|[12]\d|3[01])(?!\d)/g, ok: (_, before) => BORN.test(before) },
  { kind: 'birth', find: /(?<![\d-])\d{6}(?![\d-])/g, ok: (text, before) => /(?:생\s*년\s*월\s*일|주\s*민\s*(?:등\s*록)?\s*번\s*호)[^\d]{0,12}$/.test(before) && isBirth(text) },
];

const SURNAMES = '김이박최정강조윤장임한오서신권황안송류유전홍고문양손배백허남심노하곽성차주우구나진지엄채원천방공현함변염여추도소석선설마길연위표명기반왕금옥육인맹제모탁국은편용';
const DOUBLE = '남궁|황보|제갈|선우|사공|독고|서문';
const LABELS =
  '성\\s*명|이\\s*름|성\\s*함|(?:(?:각자|공동)\\s*)?대\\s*표(?:\\s*자)?|(?:(?:사\\s*내|사\\s*외|기타\\s*비상무)\\s*)?이\\s*사|(?:(?:비\\s*)?상\\s*근\\s*)?감\\s*사|대\\s*표\\s*이\\s*사|대\\s*표\\s*자|예\\s*금\\s*주|담\\s*당(?:\\s*자)?|신\\s*청\\s*인|위\\s*임\\s*인|수\\s*임\\s*인|대\\s*리\\s*인|(?:연\\s*대\\s*)?보\\s*증\\s*인|임\\s*대\\s*인|임\\s*차\\s*인|매\\s*도\\s*인|매\\s*수\\s*인|채\\s*무\\s*자|채\\s*권\\s*자|계\\s*약\\s*자|수\\s*익\\s*자|세\\s*대\\s*주|소\\s*유\\s*자|작\\s*성\\s*자|책\\s*임\\s*자|상\\s*속\\s*인|고\\s*객\\s*명|주\\s*주\\s*명?|배\\s*우\\s*자|환\\s*자\\s*명?';
const TITLES = '대표이사|대표|회장|사장|부회장|부사장|전무|상무|이사|감사|본부장|센터장|부장|차장|과장|대리|주임|사원|팀장|실장|변호사|회계사|세무사|교수|님|씨|귀하|드림|올림|배상|\\((?:인|서명)\\)';
const NAME = `(?:(?:${DOUBLE})\\s?[가-힣]{1,2}|[${SURNAMES}]\\s{1,3}[가-힣]\\s{1,3}[가-힣]|[${SURNAMES}]\\s?[가-힣]{2}|[${SURNAMES}]\\s{0,3}[가-힣])`;
const TAIL = '(?=(?:은|는|이|가|을|를|의|과|와|께|님|씨)?(?![가-힣])|\\s?\\()';
const NAMED = new RegExp(`(?<![가-힣])(?:${LABELS})(?:\\s*\\([가-힣A-Za-z\\s]{1,8}\\))?[\\s:;·,.\\-(\\[|]{1,8}(${NAME})${TAIL}`, 'g');
const TITLED = new RegExp(`(?<![가-힣])((?:(?:${DOUBLE})[가-힣]{1,2}|[${SURNAMES}][가-힣]{2}))[ \\t]{0,2}(?:${TITLES})(?![가-힣])`, 'g');
const HEADS = /^(?:성명|이름|성함|대표자?|예금주|담당자?|고객명|주주명?|신청인|대표이사|작성자|책임자|참석자|직원명|임원명|성명\(.{1,6}\))$/;
/** 이름처럼 생겼지만 서식에 흔한 말 */
const COMMON = new Set(
  '주소,주소지,주민,주민번,전화,전화번,연락,연락처,이메일,전자우,인감,인감도,성별,성명,생년,기재,기재란,서명,서명란,지분,지분율,주식,주식수,주주,주주총,이상,이하,이사,이사회,신청,신청서,신청일,신청인,연월일,소재지,소속,직위,직책,위임,위임장,위임인,유의,유의사,명부,전원,각자,각각,모두,나머,변경,변경전,변경후,현주소,본인,본인은,관계,금액,은행,계좌,날인,구분,비고,전결,이름,국적,정보,명단,표시,인적,인적사,확인,명의,방법,제출,제출일,이력,원본,사본,한글,영문,한자,여부,유무,변호사,회계사,대표,대표자,대표이,담당,담당자,채권자,채무자,신용,신규,기타,기준,기관,이자,이용,지급,지정,성립,해당,보증인,주요,공동,연대,연대보,우편,우편번,전체,고객,고객명,현재,이전,이후,성과,제공,수신,설명,안내,정관,임원,임직원,주임,차장,과장,고문,선임,원장,장소,장래,전문,남자,여자,배우자,위치,위탁,도장,동의,한편,권리,권한,유한,공인,공증인,소유자,소유주,조합,조합원,조합장,정기,임시,선출,선정,임명,신임,전임,사외이,하기,상기,이외,이에,이를,이와,이의,이는,정원은,이미지,심사역,지명권,공무원'.split(','),
);

/** 이름으로 볼 만한가. 흔한 말과 부서 이름은 뺀다. */
function isName(text: string): boolean {
  const name = text.replace(/\s/g, '');
  return !COMMON.has(name) && !COMMON.has(name.slice(0, 2)) && !/(?:팀|실|부|처|국|과|점|회|사|란|율|액|률|서|일자|번호|를|에|는|의|께)$/.test(name.length > 2 ? name : '');
}

/** 한 줄에서 찾는다. 겹치면 먼저 찾은 것을 남긴다. */
export function inLine(text: string): Range[] {
  const line = plain(text);
  const made: Range[] = [];
  const put = (kind: PrivateKind, from: number, to: number) => {
    if (!made.some((each) => each.from < to && each.to > from)) made.push({ kind, from, to });
  };
  for (const { kind, find, ok } of RULES) {
    for (const match of line.matchAll(find)) {
      const { index } = match;
      const all = match[0].trimEnd();
      const good = ok?.(all, line.slice(Math.max(0, index - 30), index), line.slice(index + all.length, index + all.length + 10)) ?? true;
      if (good) put(good === true ? kind : good, index, index + all.length);
    }
  }
  for (const find of [NAMED, TITLED]) {
    find.lastIndex = 0;
    for (let match = find.exec(line); match; match = find.exec(line)) {
      const [all, name] = match;
      const from = match.index + (find === NAMED ? all.length - name.length : 0);
      // 두 글자는 흔한 말과 헷갈리므로 이름을 적는 칸에서만 이름으로 본다.
      const short = name.replace(/\s/g, '').length < 3 && !/^(?:성\s*명|이\s*름|성\s*함|예\s*금\s*주|고\s*객\s*명)/.test(all);
      if (isName(name) && !short) put('name', from, from + name.length);
      // '대표이사 신청인 홍길동'처럼 이름이 아닌 말이 이름표일 수도 있다.
      else find.lastIndex = Math.max(match.index + 1, from);
    }
  }
  return made.sort((a, b) => a.from - b.from);
}

/** 표의 제목과 그 아래에 적히는 것. 칸 사이가 좁으면 옆 칸의 글이 이어져 있기도 하다. */
const COLUMNS: { kind: PrivateKind; head: RegExp; value: RegExp }[] = [
  { kind: 'name', head: HEADS, value: new RegExp(`^\\s*(${NAME})(?=\\s*$|\\s+[\\d(])`) },
  { kind: 'birth', head: /^생년월일/, value: new RegExp(`(?<!\\d)(${DATE}|\\d{2}[.\\-/]\\d{1,2}[.\\-/]\\d{1,2}(?!\\d)|\\d{6}(?![\\d-]))`) },
  { kind: 'resident', head: /^(?:주민|외국인)(?:등록)?번호/, value: new RegExp(`(?<!\\d)(${ROUGH}|\\d{6})(?!\\d)|^\\s*([1-8]\\d{6})\\s*$`) },
  { kind: 'account', head: /^(?:은행)?(?:입금|환불|송금|수취|출금|예금)?계좌(?:번호)?$/, value: /(?<!\d)(?!(?:19|20)\d\d ?- ?\d{1,2} ?- ?\d{1,2}(?!\d))(\d[\d -]{7,20}\d)(?!\d)/ },
  { kind: 'passport', head: /^여권번호/, value: /(?<![A-Z\d])([A-Z]{1,2} ?\d{3} ?[A-Z\d] ?\d{3,4})(?!\d)/ },
  { kind: 'phone', head: /^(?:연락처|(?:휴대)?전화(?:번호)?|휴대폰(?:번호)?|핸드폰(?:번호)?|팩스(?:번호)?|tel|fax|mobile)$/i, value: /(?<![A-Za-z\d])(\(?\+?\d[\d() .-]{6,16}\d)(?!\d)/ },
  { kind: 'address', head: /^(?:주소|주소지|거주지|소재지)$/, value: /^\s*(.*[가-힣].*\d.*)$/ },
];

function underHeads(rows: Row[]): { row: number; range: Range }[] {
  return rows.flatMap((head, at) =>
    head.cells.flatMap((cell, i) => {
      const label = cell.text.replace(/\s/g, '');
      const column = COLUMNS.find((each) => each.head.test(label));
      if (!column) return [];
      const { kind, value } = column;
      const made: { row: number; range: Range }[] = [];
      // 제목은 가운데에, 값은 왼쪽에 맞춘 표가 많다. 옆 제목까지의 사이를 모두 그 칸으로 본다.
      const reach = cell.w * 2.5;
      const left = Math.max(cell.x - reach, head.cells[i - 1] ? head.cells[i - 1].x + head.cells[i - 1].w : -Infinity);
      const right = Math.min(cell.x + cell.w + reach, head.cells[i + 1]?.x ?? Infinity);
      for (let row = at + 1, misses = 0; row < rows.length && rows[row].page === head.page && misses < 3; row++) {
        const middle = cell.x + cell.w / 2;
        const near = [...rows[row].cells].sort((a, b) => Math.abs(a.x + a.w / 2 - middle) - Math.abs(b.x + b.w / 2 - middle));
        const [own] = near.flatMap(({ from, text, x, w }) => {
          const match = x < right && x + w > left && (x > left - cell.w || x + w / 2 > left) ? value.exec(plain(text)) : null;
          const own = match?.[1] ?? match?.[2];
          if (!match || !own || (kind === 'name' && !isName(own))) return [];
          const start = from + match.index + match[0].indexOf(own);
          return [{ from: start, to: start + own.trimEnd().length }];
        });
        misses = own ? 0 : misses + 1;
        if (own) made.push({ row, range: { kind, ...own } });
      }
      return made;
    }),
  );
}

/** 줄 끝에서 끊긴 번호와 주소. 바로 아래에 이어지는 글을 붙여서 본다. 좁은 칸의 주소는 세 줄이 넘기도 한다. */
function overLines(rows: Row[], columns: { row: number; range: Range }[]): Found[] {
  const made: Found[] = [];
  const isTaken = (row: number, from: number, to: number) => made.some(({ spans }) => spans.some((span) => span.row === row && span.from < to && span.to > from));
  for (const [i, row] of rows.entries()) {
    for (const cell of row.cells) {
      let head = cell.text.trimEnd();
      // 표의 칸에 홀로 든 번호는 아래 칸의 번호와 이어지지 않는다.
      const number = /[\d\-‐–—]$/.test(head) && !columns.some((each) => each.row === i && each.range.from < cell.from + head.length && each.range.to >= cell.from + head.length);
      if (!number && !/[시군구도]|로|길|동|읍|면|리/.test(head)) continue;
      const lines = [{ row: i, at: 0, from: cell.from, length: head.length }];
      let best: { kind: PrivateKind; from: number; to: number; text: string } | undefined;
      for (let at = i + 1, misses = 0; at < rows.length && misses < 2 && lines.length < 5; at++) {
        const under = rows[at].page === row.page ? rows[at].cells.find(({ x, w }) => x < cell.x + cell.w && x + w > cell.x) : undefined;
        if (!under) {
          misses++;
          continue;
        }
        misses = 0;
        const tail = under.text.trim();
        // 주소는 낱말 사이에서도, 낱말 안에서도 줄이 바뀐다.
        const [found] = ['', ' ']
          .flatMap((joint) => {
            const text = head + joint + tail;
            const start = head.length + joint.length;
            return inLine(text)
              .filter(({ kind, from, to }) => (kind === 'address' || (lines.length === 1 && kind !== 'name' && number && !joint && /^[\d\-‐–—]/.test(tail))) && from < lines[0].length && to > start)
              .map((range) => ({ ...range, text, start }));
          })
          .sort((a, b) => b.to - b.start - (a.to - a.start));
        if (!found) {
          // "서울특별시 / 강남구 / 테헤란로 123"처럼 셋째 줄까지 보아야 주소인 것을 안다.
          if (best || lines.length > 1 || !/(?:시|도|군|구|읍|면|동|리|로|길)$/.test(tail)) break;
          lines.push({ row: at, at: head.length + 1, from: under.from + under.text.indexOf(tail), length: tail.length });
          head += ` ${tail}`;
          continue;
        }
        best = found;
        head = found.text;
        lines.push({ row: at, at: found.start, from: under.from + under.text.indexOf(tail), length: tail.length });
        if (found.kind !== 'address' || found.to < head.replace(/[\s,]+$/, '').length) break;
      }
      if (!best) continue;
      const { kind, from, to, text } = best;
      const spans = lines.flatMap((line) => {
        const [start, end] = [Math.max(from, line.at), Math.min(to, line.at + line.length)];
        return end > start ? [{ row: line.row, from: line.from + start - line.at, to: line.from + end - line.at }] : [];
      });
      if (!spans.some((span) => isTaken(span.row, span.from, span.to))) made.push({ kind, page: row.page, text: text.slice(from, to), spans });
    }
  }
  return made;
}

/** 줄마다 찾은 뒤, 찾은 이름은 이름표가 없는 곳에서도 찾는다. */
export function findPrivate(rows: Row[]): Found[] {
  const ranges = rows.map(({ text }) => inLine(text));
  const put = (row: number, range: Range) => {
    if (range.to > range.from && !ranges[row].some((each) => each.from < range.to && each.to > range.from)) ranges[row].push(range);
  };
  const columns = underHeads(rows);
  const over = overLines(rows, columns);
  // 이어서 찾은 것이 한 줄만 보고 찾은 것보다 맞다.
  for (const { spans } of over) for (const { row, from, to } of spans) ranges[row] = ranges[row].filter((each) => each.to <= from || each.from >= to);
  for (const { row, range } of columns) put(row, range);
  const names = new Set(rows.flatMap(({ text }, i) => ranges[i].filter(({ kind }) => kind === 'name').map(({ from, to }) => text.slice(from, to).replace(/\s/g, ''))));
  for (const name of names) {
    if (name.length < 3) continue; // 두 글자 이름은 다른 말의 일부일 때가 많다
    const find = new RegExp(`(?<![가-힣])${[...name].join('\\s{0,3}')}`, 'g');
    for (const [i, { text }] of rows.entries()) for (const match of text.matchAll(find)) put(i, { kind: 'name', from: match.index, to: match.index + match[0].length });
  }
  const taken = (row: number, { from, to }: Range) => over.some(({ spans }) => spans.some((span) => span.row === row && span.from < to && span.to > from));
  return [
    ...rows.flatMap(({ page, text }, row) => ranges[row].filter((range) => !taken(row, range)).map(({ kind, from, to }): Found => ({ kind, page, text: text.slice(from, to).replace(/\s+/g, ' ').trim(), spans: [{ row, from, to }] }))),
    ...over,
  ].sort((a, b) => a.spans[0].row - b.spans[0].row || a.spans[0].from - b.spans[0].from);
}

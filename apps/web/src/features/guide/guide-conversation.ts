import mn from '@tugeel/shared/i18n/mn.json';
import { queryTerms } from '@tugeel/shared/text';
import { ARTICLES, type Article } from './content';
import { ambiguousReturn, searchGuide, words, type HelpHit } from './help-search';
const t = mn.guideHelp;
export interface Turn {
  question: string;
  reply: string;
  hit?: HelpHit;
  choices?: string[];
  pending?: 'loss' | 'returns' | 'payroll' | 'receipt';
  error?: string;
}
export function guideFor(article: Article, query: string) {
  return searchGuide(query, undefined, article)[0] ?? searchGuide('', undefined, article)[0];
}
function lookup(slug: string, query: string) {
  const article = ARTICLES.find((a) => a.slug === slug);
  return article ? guideFor(article, query) : undefined;
}
export function manualTurn(question: string, previous?: Turn, current?: string): Turn {
  const terms = words(question);
  const raw = queryTerms(question)
    .map((term) => term.phonetic)
    .join(' ');
  const has = (...names: string[]) => names.some((name) => terms.includes(name));
  const short = terms.length <= 6;
  if (/^(sain (baina u|bnu|u)|sainu|hello|hi|mend)$/.test(raw)) return { question, reply: t.greet };
  if (/^(baiarla|baiarlala|thanks|ok|okei|oilgolo)$/.test(raw))
    return { question, reply: t.thanks };
  const next = previous?.pending;
  // A number only has a meaning while the matching list of choices is visible.
  if (next && previous?.choices && /^[123]$/.test(raw)) {
    const selected = previous.choices[Number(raw) - 1];
    if (selected) return { ...manualTurn(selected, previous, current), question };
  }

  if (
    (terms.includes('orlog') &&
      terms.every((term) => ['orlog', 'bara', 'barimt', 'padan'].includes(term))) ||
    (next === 'receipt' && /^(tim|ugui)$/.test(raw))
  ) {
    return {
      question,
      reply: t.receiptQuestion,
      pending: 'receipt',
      choices: [...t.examples.slice(0, 2), t.cancelReceipt],
    };
  }
  const receiptContext = next === 'receipt' || previous?.hit?.to === '/inventory/receipts';
  if (
    receiptContext &&
    short &&
    !has(
      'borlul',
      'tsalin',
      'butsa',
      'zarlag',
      'une',
      'tolog',
      'zahial',
      'tailan',
      'horogd',
      'dutagd',
      'nilulegch',
      'hariltsagch',
      'negj',
      'uramsh',
      'hongololt',
      'hugatsa',
    )
  ) {
    if (has('ustga', 'tsutsal', 'norog'))
      return { question, reply: '', hit: lookup('receipt-cancel', question) };
    if (has('zasah') || (next === 'receipt' && has('batl')))
      return { question, reply: '', hit: lookup('orlogo-zasah', question) };
    if (has('shine', 'usge', 'burtg', 'neme', 'avah', 'shiv') || /^(av|shine)/.test(raw))
      return { question, reply: '', hit: lookup('receipt-create', question) };
  }
  const loss =
    has('horogd', 'dutagd', 'gemt', 'evder') &&
    !has('tolog', 'tsalin', 'pos', 'kas', 'hugatsa', 'hiamd');
  const pay = /tsalin|sutg/.test(raw);
  const noCharge = /tolulehgu|totsohgu|jolochor bish|ajiltnar bish/.test(raw);
  const writeOff = noCharge || /baigul|kompan|akt|ursd/.test(raw);
  const employee = /tolul|hariutsul|hund tots|avlaga|jolochor|ajiltnar/.test(raw);
  const charge =
    raw ===
    queryTerms(t.countNo)
      .map((term) => term.phonetic)
      .join(' ');
  const unsure = /^(tim|ugui|ugu|tiim|ug|1|2|3)$/.test(raw);
  if (next === 'payroll' && short && (has('tolog') || raw === 'tim')) {
    return {
      question,
      reply: '',
      hit: lookup('toollogo', 'Зөрүүг ажилтнуудад хувиар хувааж цалингаас суутгах'),
    };
  }
  if (
    loss ||
    ((next === 'loss' || next === 'payroll' || previous?.hit?.article.slug === 'stock-loss') &&
      short &&
      (employee ||
        writeOff ||
        unsure ||
        charge ||
        pay ||
        has('joloch', 'ajilt', 'hund') ||
        /^(ehnih|hoirdoh|dara|teged)/.test(raw)))
  ) {
    if ((pay || (next === 'payroll' && unsure)) && !charge)
      return {
        question,
        reply: t.payrollQuestion,
        pending: 'payroll',
        choices: [t.countYes, t.countNo],
      };
    const hit = lookup('stock-loss', 'Жолоочийн хорогдол');
    const conflict = writeOff && employee && !noCharge;
    if (
      !conflict &&
      (writeOff || employee || charge || (next === 'loss' && has('joloch', 'ajilt')))
    ) {
      return { question, reply: (writeOff ? t.writeOff : t.charge) + ' ' + t.chargeHelp, hit };
    }
    const driver = has('joloch') || previous?.choices?.includes(t.driver);
    return {
      question,
      reply: unsure ? t.noChoice : driver ? t.questionLoss : t.whoLoss,
      pending: 'loss',
      choices: [driver ? t.driver : t.employee, t.company, t.payrollChoice],
    };
  }
  if (ambiguousReturn(question, current) || (next === 'returns' && short && unsure))
    return {
      question,
      reply: t.returnQuestion,
      pending: 'returns',
      choices: [t.supplierReturn, t.wholesaleReturn, t.shopReturn],
    };
  if (
    next === 'returns' &&
    short &&
    !has('orlog', 'une', 'tohir', 'tsalin', 'tolog', 'zarlag', 'tailan', 'zahial')
  ) {
    if (has('nilulegch', 'hot'))
      return { question, reply: '', hit: lookup('niiluulegchiin-butsaalt', 'Буцаалт үүсгэх') };
    if (/boni|hariltsagch|agulah/.test(raw))
      return { question, reply: '', hit: lookup('customer-returns', 'Нягтлан буцаалт бүртгэх') };
    if (/supermarket|kas|pos|zal/.test(raw))
      return { question, reply: '', hit: lookup('office-returns', 'Баримтыг олох') };
  }
  if (previous?.pending === 'returns' && short && /^(hevle|batl|zasah|ustga|tsuts)/.test(raw))
    return { ...previous, question };
  const last = previous?.hit;
  const followUp =
    last &&
    short &&
    (/^(teged|dara|tunig|ene|terig|hevle|batl|zasah|alda|tsuts|hana|ali )/.test(raw) ||
      (terms.length === 1 &&
        !has('orlog', 'tsalin', 'tolog', 'zarlag', 'tailan', 'zahial', 'une', 'butsa')));
  const same = followUp ? searchGuide(question, undefined, last.article)[0] : undefined;
  const hit = same ?? searchGuide(question, current)[0];
  if (
    !hit &&
    previous?.pending &&
    short &&
    /^(tim|ugui|neg|oilgohgui|ali|todorhoi|teged|dara)/.test(raw)
  )
    return { ...previous, question };
  if (!hit && last && /^(teged|dara|ali|oilgohgui|oilgosongui|todruul)/.test(raw))
    return { question, reply: t.helpful, hit: last };
  return { question, reply: hit ? '' : t.clarify, hit };
}

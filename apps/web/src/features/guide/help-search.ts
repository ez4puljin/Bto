import { queryTerms } from '@tugeel/shared/text';
import { ARTICLES, type Article } from './content';

// Links can only come from this map or the app's own menu, never from a model response.
const destinations: Record<string, string> = {
  'receipt-create': '/inventory/receipts',
  'receipt-notes': '/inventory/receipts',
  'padaan-hongololt': '/inventory/receipts',
  'orlogo-zasah': '/inventory/receipts',
  'movement-history': '/inventory/movements',
  'hodolgoon-2-tal': '/inventory/moves',
  'expiry-markdown': '/inventory/expiry',
  'niiluulegchiin-butsaalt': '/inventory/supplier-returns',
  'customer-returns': '/inventory/customer-returns',
  'stock-supplier-filter': '/inventory/stock',
  'stock-problems': '/inventory/stock-problems',
  'low-stock-filters': '/inventory/low-stock',
  'tasarsan-baraa': '/inventory/stock-outs',
  'zarlaga-hiih': '/inventory/issues',
  'zarlaga-une-hevleh': '/inventory/issues',
  toollogo: '/inventory/counts',
  'profit-board': '/reports/profit-board',
  'supplier-location-prices': '/pricing/settings',
  'automatic-prices': '/pricing/settings',
  'price-changes-labels': '/pricing/changes',
  'product-ai': '/catalog/products',
  'product-category': '/catalog/products',
  'base-unit-change': '/catalog/products',
  'receipt-cancel': '/inventory/receipts',
  'stock-loss': '/inventory/issues',
  'product-create': '/catalog/products',
  'stock-documents': '/reports/stock-documents',
  'payroll-kpi': '/hr/payroll/runs',
  'eeljiin-tootsoo': '/hr/payroll/turns',
  'banknii-huulga': '/finance/bank-statements',
  'office-returns': '/pos/office-returns',
  'bonus-promotion': '/pricing/discounts',
  'shift-close': '/pos/shifts',
  'niiluulegchiin-tootsoo': '/finance/suppliers',
  'guilgee-zasah': '/finance/transactions',
  'dood-uldegdel-avtomat-zahialga': '/procurement/reorder',
  'zahialga-pdf-ilgeeh': '/procurement/orders',
  'zahialga-arhivlah': '/procurement/orders',
  'marketing-images': '/ai/marketing',
  'freight-class': '/catalog/freight-classes',
  positions: '/hr/positions',
};
const aliases: Record<string, string> = {
  'stock-loss': 'хорогдол хариуцуулах төлүүлэх эвдэрсэн гэмтэл хүнд тооцох дутаасан',
  'movement-history': 'хөдөлгөөн түүх үлдэгдэл хасагдсан шалгах',
  'receipt-cancel': 'орлого устгах цуцлах ноорог',
  'receipt-create': 'орлого авах авна үүсгэх нэмэх бүртгэх шивэх',
  'orlogo-zasah': 'баталсан орлого засах өөрчлөх буруу',
  'receipt-notes': 'падаан унших зураг pdf',
  'niiluulegchiin-butsaalt': 'нийлүүлэгчид буцаах хот буцаалт',
  'customer-returns': 'харилцагч буцаах бөөний',
  'office-returns': 'заал касс пос борлуулалт буцаах',
  'padaan-hongololt': 'падаан хөнгөлөлт урамшуулал',
  'expiry-markdown': 'хугацаа хямдруулах хямдрал алдагдал хугацааны хяналт',
  'supplier-location-prices': 'нийлүүлэгч үнэ үнийн тохиргоо',
  toollogo: 'тооллого тоолох',
  'profit-board': 'ашгийн самбар ашиг',
  'product-create': 'бараа шинээр нэмэх бүртгэл',
  'bonus-promotion': 'нэмэх үнэгүй урамшуулал',
  'marketing-images': 'маркетинг зураг',
  'stock-documents': 'бараа материалын тайлан баримт',
};
// Rank topics before generic actions. A verb like "print" or "generate" on its own
// must never select a document. These words may still distinguish two sections.
const actions = new Set(
  'garg hevle neme burtg shiv zasah ustga tsutsal usge orul avah solih batl shalg tohir neh harah haah bodoh iavul ilge tavih unshu hasah toloh tsugluul haih totsoh'.split(
    ' ',
  ),
);
const stop = new Set(
  'iaj herhen hana hanas zavar tailbarla iagad bolohgui der ene ium iamar baina bna hideg bolgoh boloh gesen gsn nadad heled ogoh helj ogoch mini heregtei hih juram arga gej songoh ajildag'.split(
    ' ',
  ),
);
// Fold common inflected stems only. Arbitrary four-character prefixes confuse different subjects.
const roots =
  'horogd joloch dutagd gemt aldag tsalin uldegd burtg nilulegch hariltsagch hiamd hugatsa uramsh aldang bara ajilt zahial orlog zarlag borlul tailan guilge bank hulga tolog dans agulah ashig sambar padan zardal butsa barimt shoshg shiv garg hevle neme ustga usge orul batl shalg tohir ilge unshu hodolg tolul hariutsul bichig evder hudaldan'.split(
    ' ',
  );
function root(w: string): string {
  if (w === 'suri') return 'sur';
  if (w.startsWith('negj')) return 'negj';
  if (w.startsWith('horgod')) return 'horogd';
  if (w === 'une' || w === 'uner' || /^uni(n|g|ig|h)$/.test(w)) return 'une';
  if (w.startsWith('zasa') || w.startsWith('zasv')) return 'zasah';
  if (w.startsWith('bodog') || w.startsWith('bodo')) return 'bodoh';
  if (w.startsWith('hasag')) return 'hasag';
  if (w.startsWith('dutaa') || w.startsWith('dutas')) return 'dutagd';
  if (w.startsWith('hudulg')) return 'hodolg';
  if (w.startsWith('evde')) return 'evder';
  if (w.startsWith('zaln')) return 'zal';
  if (w.startsWith('toots') || w.startsWith('totsu')) return 'totsoh';
  if (w.startsWith('tsuts')) return 'tsutsal';
  return roots.find((prefix) => w.startsWith(prefix)) ?? w;
}
export function words(text: string) {
  const words = queryTerms(text.replace(/(\d+)\s*\+\s*(\d+)/g, ' bonusdeal ')).map(({ phonetic }) =>
    root(phonetic),
  );
  return [...new Set(words.filter((w) => (w.length >= 3 || w === 'ai') && !stop.has(w)))];
}
const defaults: Record<string, string> = {
  'expiry-markdown': 'Хугацааны хямдрал нийтлэх',
  'niiluulegchiin-butsaalt': 'Буцаалт үүсгэх',
  'payroll-kpi': 'Сар бүр хийх',
  'office-returns': 'Баримтыг олох',
};
const index = ARTICLES.map((article) => {
  const [intro = '', ...parts] = article.source.split(/(?=^## )/m);
  const sections = (parts.length ? parts : [intro]).map((source) => ({
    source,
    heading: new Set(words(source.split('\n')[0] ?? '')),
    body: new Set(words(source)),
  }));
  return {
    article,
    to: destinations[article.slug],
    intro,
    sections,
    title: new Set(words(article.title + ' ' + (aliases[article.slug] ?? ''))),
    summary: new Set(words(article.summary)),
  };
});
export interface HelpHit {
  article: Article;
  to: string | undefined;
  passage: string;
  score: number;
}
const generic = new Set([
  'bara',
  'ajilt',
  'joloch',
  'shine',
  'ajil',
  'hereg',
  'sarin',
  'ajila',
  'ner',
  'medelel',
]);
export function ambiguousReturn(query: string, current?: string) {
  const terms = words(query);
  return (
    terms.includes('butsa') &&
    !['/inventory/customer-returns', '/inventory/supplier-returns', '/pos/office-returns'].includes(
      current ?? '',
    ) &&
    terms.every(
      (t) =>
        ['bara', 'butsa', 'gesen', 'husej', 'shine', 'boloh', 'bolohgui'].includes(t) ||
        actions.has(t),
    )
  );
}
export function searchGuide(question: string, current?: string, only?: Article): HelpHit[] {
  const terms = words(question).slice(0, 20);
  if (terms.includes('bara') && terms.includes('negj') && terms.includes('solih'))
    terms.push('sur');

  const topics = terms.filter((t) => !actions.has(t) && !generic.has(t));
  const productCreation =
    terms.includes('bara') && terms.some((t) => ['shine', 'burtg', 'neme', 'usge'].includes(t));
  const results: HelpHit[] = [];
  for (const { article, to, intro, sections, title, summary } of index) {
    if (only && only !== article) continue;
    const here = only === article || (!!current && current === to);
    const isProduct = productCreation && article.slug === 'product-create' && !topics.length;
    if (!terms.length && (!here || (!only && question.trim()))) continue;
    if (
      !only &&
      terms.length &&
      article.slug === 'stock-loss' &&
      !terms.some((t) => ['horogd', 'dutagd', 'gemt', 'evder', 'tolul', 'hariutsul'].includes(t)) &&
      !(terms.includes('totsoh') && terms.includes('hund'))
    )
      continue;
    let score = 0,
      passage = '';
    for (const section of sections) {
      let points = 0,
        matched = 0,
        strong = 0,
        weak = 0;
      for (const term of terms) {
        const topic = topics.includes(term);
        const inTitle = title.has(term),
          heading = section.heading.has(term),
          body = section.body.has(term),
          introHit = summary.has(term);
        if (!inTitle && !heading && !body && !introHit) continue;
        matched++;
        if (topic) {
          if (inTitle || heading) strong++;
          else weak++;
        }
        const weight = topic ? 1 : generic.has(term) ? 0.25 : 0.6;
        points +=
          weight * ((inTitle ? 8 : 0) + (heading ? 6 : 0) + (introHit ? 2 : 0) + (body ? 1 : 0));
      }
      if (terms.length && !isProduct) {
        if (!only && topics.length === 0 && !(terms.includes('hund') && terms.includes('totsoh')))
          continue;
        if (
          !matched ||
          (!strong &&
            weak < 2 &&
            !here &&
            !(article.slug === 'stock-loss' && terms.includes('hund') && terms.includes('totsoh')))
        )
          continue;
        if (!strong && topics.length > 0 && !weak) continue;
      }
      const focus =
        terms.includes('hevle') && sections.some((part) => part.source.startsWith('## Хэвлэх'))
          ? 'Хэвлэх'
          : article.slug === 'expiry-markdown' && terms.includes('aldang')
            ? 'Алданги хэзээ'
            : article.slug === 'payroll-kpi' && terms.includes('bodoh')
              ? 'Сар бүр хийх'
              : article.slug === 'payroll-kpi' &&
                  terms.includes('tsalin') &&
                  terms.includes('tolog')
                ? 'Тооллогын дутагдлыг'
                : undefined;
      const preferred = focus ?? defaults[article.slug];
      const focused = !!preferred && section.source.startsWith('## ' + preferred);
      const rank =
        points +
        matched +
        strong * 2 +
        (here ? 3 : 0) +
        (focused ? (focus ? 18 : 1) : 0) +
        (isProduct ? 5 : 0);
      if (rank > score) {
        score = rank;
        passage = section.source === intro ? intro : [intro, section.source].join('\n');
      }
    }
    if (score) results.push({ article, to, score, passage });
  }
  return results.sort((a, b) => b.score - a.score).slice(0, 5);
}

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
  toollogo: '/inventory/stocktakes',
  'profit-board': '/reports/profit-board',
  'supplier-location-prices': '/pricing/settings',
  'automatic-prices': '/pricing/settings',
  'price-changes-labels': '/pricing/changes',
  'product-ai': '/catalog/products',
  'product-category': '/catalog/products',
  'base-unit-change': '/catalog/products',
};
const aliases: Record<string, string> = {
  'receipt-create':
    'орлого авах авна үүсгэх нэмэх бүртгэх шивэх шинэ бараа orlogo avah avna uusgeh burtgeh shiveh nemeh',
  'receipt-notes': 'падаан унших зураг pdf padaan unshih zurag',
  'orlogo-zasah': 'баталсан орлого засах өөрчлөх буруу orlogo zasah uurchluh',
  'movement-history':
    'хөдөлгөөн түүх үлдэгдэл хасагдсан шалгах hodolgoon hudulguun tuuh uldegdel hasagdsan shalgah',
  'niiluulegchiin-butsaalt': 'нийлүүлэгчид буцаах буцаалт niiluulegch butsaah butsaalt',
  'customer-returns': 'харилцагч буцаах худалдан авагч hariltsagch butsaalt',
  'padaan-hongololt': 'падаан хөнгөлөлт урамшуулал padaan hungulult uramshuulal',
  'expiry-markdown':
    'хугацаа хямдруулах хямдрал урамшуулал алданги hugatsaa hyamdruulah hyamdral aldagdal',
  'supplier-location-prices': 'нийлүүлэгч үнэ үнийн тохиргоо niiluulegch une uniin tohirgoo',
  'low-stock-filters': 'бага үлдэгдэл baga uldegdel',
  toollogo: 'тооллого тоолох toollogo tooloh',
  'profit-board': 'ашгийн самбар ашиг ashgiin ashig sambar',
  'product-ai': 'бараа бүртгэл baraa burtgel',
};
const stop = new Set(
  'яаж хэрхэн хаанаас хаана заавар тайлбарла яагаад болохгүй дээр энэ үү вэ юм юу бараа барааны ямар байна хийх хийдэг болгох болох yaj yaaj herhen haanaas haana zaavar tailbarla deer ene baraa hiih baina boloh ve uu'.split(
    ' ',
  ),
);
function words(text: string) {
  return (text.toLowerCase().match(/[\p{L}\d]+/gu) ?? [])
    .filter((word) => word.length >= 3 && !stop.has(word))
    .map((word) => word.replace(/(?:ийн|аас|оос|ээс|ууд|ийг|ыг|ын|аа|oo|iig|iin|nii)$/u, ''))
    .filter((word) => word.length >= 3);
}
const defaultSection: Record<string, string> = {
  'expiry-markdown': 'Хугацааны хямдрал нийтлэх',
  'niiluulegchiin-butsaalt': 'Буцаалт үүсгэх',
};
const indexed = ARTICLES.map((article) => {
  const [intro = '', ...parts] = article.source.split(/(?=^## )/m);
  const sections = (parts.length ? parts : [intro]).map((source) => ({
    source,
    heading: words(source.split('\n')[0] ?? ''),
    body: words(source),
  }));
  return {
    article,
    to: destinations[article.slug],
    intro,
    sections,
    title: words(article.title + ' ' + (aliases[article.slug] ?? '')),
  };
});
function match(term: string, tokens: string[]) {
  return tokens.some((w) => w === term)
    ? 1
    : tokens.some((w) => w.length >= 4 && term.length >= 4 && w.slice(0, 4) === term.slice(0, 4))
      ? 0.65
      : 0;
}
export interface HelpHit {
  article: Article;
  to: string | undefined;
  passage: string;
  score: number;
}
export function searchGuide(question: string, current?: string): HelpHit[] {
  const terms = [...new Set(words(question.replace(/хямдруул\p{L}*/giu, 'хямдрал')))].slice(0, 12);
  return indexed
    .flatMap(({ article, to, intro, sections, title }) => {
      const here = !!current && current === to;
      if (!terms.length && !here) return [];
      let score = 0,
        passage = '';
      for (const section of sections) {
        let hits = 0;
        const points = terms.reduce((total, term) => {
          const hit =
            match(term, title) * 7 + match(term, section.heading) * 3 + match(term, section.body);
          if (hit > 0) hits++;
          return total + hit;
        }, 0);
        if (terms.length && (hits === 0 || (points < 3 && hits < 2))) continue;
        const preferred = defaultSection[article.slug];
        const rank =
          points +
          (here ? 3 : 0) +
          hits * 2 +
          (preferred && section.source.startsWith('## ' + preferred) ? 1.5 : 0);
        if (rank > score) {
          score = rank;
          passage = section.source === intro ? intro : [intro, section.source].join('\n');
        }
      }
      return score ? [{ article, to, score, passage }] : [];
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
}

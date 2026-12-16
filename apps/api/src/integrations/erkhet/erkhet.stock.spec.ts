import { ErkhetPageError } from './erkhet.journal';
import { readStockReport } from './erkhet.stock';

// The shape Erkhet wrote on 2026-12-16 (names made up): a two-row heading, then a location's row,
// an account's row and the item rows with nine numbers each.
const head = `<table class="report-table"><thead><tr class="text-center"><td>Код</td><td>Нэр</td>
  <td> Эхний үлдэгдэл </td><td> Орлого </td><td> Зарлага </td><td> Эцсийн үлдэгдэл </td><td>Нэгж өртөг</td></tr>
  <tr><td>Тоо</td><td>Дүн</td><td>Тоо</td><td>Дүн</td><td>Тоо</td><td>Дүн</td><td>Тоо</td><td>Дүн</td></tr></thead>`;

const heading = (group: string, code: string, name: string): string =>
  `<tr  data-value-gr1-5 style="text-align:right" class="tr-underline" igroup="${group}" iid="5"><td style="padding-left: 0px; text-align:left">${code}</td><td style="text-align:left">${name}</td>${'<td></td>'.repeat(9)}</tr>`;

const item = (code: string, name: string, numbers: string[]): string =>
  `<tr style="text-align:right; " data-value sum  gr1-5 gr1-5-gr2-40 class="" igroup="inventory_id" iid="1"><td style="padding-left: 60px; text-align:left">${code}</td><td style="text-align:left">${name}</td>\n${numbers
    .map((number) => ` <td>${number}</td>\n`)
    .join('')}</tr>`;

const nine = (closingQty: string, closingAmount: string): string[] => [
  '1.00',
  '10.00',
  '0.00',
  '0.00',
  '0.00',
  '0.00',
  closingQty,
  closingAmount,
  '0.00',
];

describe("Erkhet's stock report", () => {
  it('reads each item’s closing count and amount under its location', () => {
    const html =
      head +
      heading('inv_location_id', '03', 'Заал') +
      heading('account_id', '150101', 'Бэлэн бүтээгдэхүүн, бараа') +
      item('506029', 'Цаас &amp; салфетка', nine('72.00', '972,000.00')) +
      item('102059', 'Архи', nine('-3.00', '-0.00')) +
      heading('inv_location_id', '08', 'Заалны архи') +
      heading('account_id', '150101', 'Бэлэн бүтээгдэхүүн, бараа') +
      item('102059', 'Архи', nine('5.50', '55,000.00')) +
      '</table>';
    expect(readStockReport(html)).toEqual([
      {
        location: '03',
        itemCode: '506029',
        itemName: 'Цаас & салфетка',
        qty: '72.00',
        amount: '972000.00',
      },
      { location: '03', itemCode: '102059', itemName: 'Архи', qty: '-3.00', amount: '0.00' },
      { location: '08', itemCode: '102059', itemName: 'Архи', qty: '5.50', amount: '55000.00' },
    ]);
  });

  it('sums an item that stands under two accounts of one location', () => {
    const html =
      head +
      heading('inv_location_id', '13', 'Гэр ахуй') +
      heading('account_id', '150001', 'Түүхий эд') +
      item('905063', 'Ор', nine('-8.00', '-80.00')) +
      heading('account_id', '150101', 'Бараа') +
      item('905063', 'Ор', nine('10.25', '102.50'));
    expect(readStockReport(html)).toEqual([
      { location: '13', itemCode: '905063', itemName: 'Ор', qty: '2.25', amount: '22.50' },
    ]);
  });

  it('refuses a page that is not the report', () => {
    expect(() => readStockReport('<html><body>Нэвтрэх</body></html>')).toThrow(ErkhetPageError);
    expect(() => readStockReport(head + item('1', 'x', nine('1.00', '1.00')))).toThrow(
      ErkhetPageError,
    );
  });

  it('reads a location without items as no balance', () => {
    expect(readStockReport(head + heading('inv_location_id', '13', 'Гэр ахуй'))).toEqual([]);
  });
});

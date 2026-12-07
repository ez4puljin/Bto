import { ErkhetPageError } from './erkhet.journal';
import { partySums, readDebtReport, readTrialBalance } from './erkhet.reports';

// The shapes Erkhet wrote on 2026-12-07 (names made up): a heading of two rows, account rows with
// `igroup="account_id"`, party rows with `igroup="tr__customer_id"`, a total row without amounts.
const head = `<table class="report-table text-right"><thead class="text-center">
  <tr class="text-center"><td rowspan="2">Код</td><td rowspan="2">Нэр</td>
  <td colspan="2"> Эхний үлдэгдэл </td><td colspan="2"> Гүйлгээ </td><td colspan="2"> Эцсийн үлдэгдэл </td></tr>
  <tr><td>Дебет</td><td>Кредит</td><td>Дебет</td><td>Кредит</td><td>Дебет</td><td>Кредит</td></tr>
  </thead><tbody>`;
const tail = `</tbody><tr data-value-sum><td></td><td>НИЙТ ДҮН:</td><td></td><td></td><td></td><td></td><td></td><td></td></tr></table>`;

const row = (code: string, name: string, cells: string[], group = 'account_id'): string =>
  `<tr style="text-align:right" ' data-value sum class="False" igroup="${group}" iid="5"><td style="padding-left: 0px' text-align:left">${code}</td><td style="text-align:left">${name}</td>${cells
    .map((cell) => ` <td>${cell}</td>`)
    .join('')} </tr>`;

describe("Erkhet's trial balance", () => {
  it('reads each account’s closing balance, a negative debit as a credit balance', () => {
    const html =
      head +
      row('100101', 'Касс', ['49,077,570.00', '0.00', '0.00', '0.00', '49,077,570.00', '0.00']) +
      row('110107', 'Хаан пос', [
        '-9,819,415,682.51',
        '0.00',
        '0.00',
        '0.00',
        '-9,819,415,682.51',
        '0.00',
      ]) +
      row('310101', 'Өглөг &amp; бусад', [
        '0.00',
        '1,014,079,792.95',
        '5.00',
        '0.00',
        '0.00',
        '1,014,079,787.95',
      ]) +
      row('610101', 'Өртөг', [
        '580,741,509,933.99',
        '0.00',
        '0.00',
        '0.00',
        '580,741,509,933.99',
        '0.00',
      ]) +
      tail;
    expect(readTrialBalance(html)).toEqual([
      { code: '100101', name: 'Касс', balance: '49077570.00' },
      { code: '110107', name: 'Хаан пос', balance: '-9819415682.51' },
      { code: '310101', name: 'Өглөг & бусад', balance: '-1014079787.95' },
      { code: '610101', name: 'Өртөг', balance: '580741509933.99' },
    ]);
  });

  it('refuses a page without accounts and an account twice', () => {
    expect(() => readTrialBalance('<html>Нэвтрэх</html>')).toThrow(ErkhetPageError);
    const twice =
      head +
      row('100101', 'Касс', ['1.00', '0.00', '0.00', '0.00', '1.00', '0.00']) +
      row('100101', 'Касс', ['1.00', '0.00', '0.00', '0.00', '1.00', '0.00']) +
      tail;
    expect(() => readTrialBalance(twice)).toThrow(ErkhetPageError);
  });
});

describe("Erkhet's receivables and payables", () => {
  const html =
    head +
    row('120101', 'Борлуулалтын авлага', ['', '', '', '', '', '']) +
    row(
      '00',
      'Захирал',
      ['2,620,800.00', '', '0.00', '0.00', '2,620,800.00', ''],
      'tr__customer_id',
    ) +
    row(
      '023',
      'Түрээс',
      ['', '197,873,090.00', '0.00', '0.00', '', '197,873,090.00'],
      'tr__customer_id',
    ) +
    row('10000', 'Тэг', ['', '0.00', '0.00', '0.00', '', '0.00'], 'tr__customer_id') +
    row('310101', 'Өглөг', ['', '', '', '', '', '']) +
    row(
      '50637',
      'Нийлүүлэгч',
      ['', '1,000.00', '0.00', '0.00', '', '1,000.00'],
      'tr__customer_id',
    ) +
    row('50637', 'Нийлүүлэгч', ['', '500.50', '0.00', '0.00', '', '500.50'], 'tr__customer_id') +
    tail;

  it('reads every party under its account', () => {
    expect(readDebtReport(html)).toEqual([
      { account: '120101', partyCode: '00', partyName: 'Захирал', balance: '2620800.00' },
      { account: '120101', partyCode: '023', partyName: 'Түрээс', balance: '-197873090.00' },
      { account: '120101', partyCode: '10000', partyName: 'Тэг', balance: '0.00' },
      { account: '310101', partyCode: '50637', partyName: 'Нийлүүлэгч', balance: '-1000.00' },
      { account: '310101', partyCode: '50637', partyName: 'Нийлүүлэгч', balance: '-500.50' },
    ]);
  });

  it('sums the parties per account exactly', () => {
    expect(partySums(readDebtReport(html))).toEqual(
      new Map([
        ['120101', '-195252290.00'],
        ['310101', '-1500.50'],
      ]),
    );
  });

  it('refuses a party before any account', () => {
    const orphan =
      head +
      row('00', 'Захирал', ['1.00', '', '0.00', '0.00', '1.00', ''], 'tr__customer_id') +
      tail;
    expect(() => readDebtReport(orphan)).toThrow(ErkhetPageError);
  });
});

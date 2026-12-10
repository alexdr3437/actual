import { groupByCategory, parseReceiptsFile } from './parse';

function file(receipts: unknown[], extra: object = {}) {
  return JSON.stringify({
    format: 'receipt-ingest',
    version: 1,
    receipts,
    ...extra,
  });
}

const nations = {
  id: 'hash-1',
  date: '2026-11-11',
  payee: ' Nations Fresh Foods ',
  amount: -1595,
  notes: '#receipt',
  lines: [
    { amount: -1050, category: 'Food', notes: 'BANANAS' },
    { amount: -545, category: 'Toiletries', notes: 'SOAP' },
  ],
};

describe('parseReceiptsFile', () => {
  it('reads receipts with their items in cents', () => {
    expect(parseReceiptsFile(file([nations]))).toEqual([
      {
        id: 'hash-1',
        date: '2026-11-11',
        payee: 'Nations Fresh Foods',
        amount: -1595,
        notes: '#receipt',
        items: [
          { name: 'BANANAS', category: 'Food', amount: -1050 },
          { name: 'SOAP', category: 'Toiletries', amount: -545 },
        ],
      },
    ]);
  });

  it('adds the items up per category, in the order they first appear', () => {
    const [receipt] = parseReceiptsFile(
      file([
        {
          ...nations,
          amount: -1000,
          lines: [
            { amount: -100, category: 'Food' },
            { amount: -200, category: 'Toiletries' },
            { amount: -300, category: 'Food' },
            { amount: -400 },
          ],
        },
      ]),
    );
    expect(receipt.items[3]).toEqual({
      name: null,
      category: null,
      amount: -400,
    });
    expect(groupByCategory(receipt.items)).toEqual([
      { category: 'Food', amount: -400 },
      { category: 'Toiletries', amount: -200 },
      { category: null, amount: -400 },
    ]);
  });

  it('allows a receipt without notes', () => {
    const [receipt] = parseReceiptsFile(file([{ ...nations, notes: '' }]));
    expect(receipt.notes).toBeNull();
  });

  it('rejects receipts whose lines do not add up', () => {
    expect(() =>
      parseReceiptsFile(file([{ ...nations, amount: -1600 }])),
    ).toThrow(
      'Receipt 1 (2026-11-11): the lines add up to -15.95, not -16.00.',
    );
  });

  it.each([
    ['an id', { id: '' }, 'Receipt 1 has no id'],
    ['a date', { date: '11/11/2026' }, 'Receipt 1 has no date'],
    ['a payee', { payee: ' ' }, 'has no payee'],
    ['an amount in cents', { amount: -15.95 }, 'has no amount'],
    ['lines', { lines: [] }, 'has no lines'],
    [
      'line amounts in cents',
      { lines: [{ amount: -15.95 }] },
      'line 1 has no amount',
    ],
  ])('rejects receipts without %s', (_name, change, message) => {
    expect(() => parseReceiptsFile(file([{ ...nations, ...change }]))).toThrow(
      message,
    );
  });

  it('rejects files that are not receipts files', () => {
    expect(() => parseReceiptsFile('not json')).toThrow('not valid JSON');
    expect(() => parseReceiptsFile('[]')).toThrow('not a receipts file');
    expect(() => parseReceiptsFile(file([], { version: 2 }))).toThrow(
      'Unsupported receipts file version: 2',
    );
  });
});

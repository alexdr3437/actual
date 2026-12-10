import { receipts2json } from './receipts2json';

function file(receipts: unknown[], extra: object = {}) {
  return JSON.stringify({
    format: 'receipt-ingest',
    version: 1,
    receipts,
    ...extra,
  });
}

const nations = {
  date: '2026-11-11',
  payee: ' Nations Fresh Foods ',
  amount: -1595,
  notes: '#receipt',
  lines: [
    { amount: -1050, category: 'Food', notes: 'BANANAS' },
    { amount: -545, category: 'Toiletries', notes: 'SOAP' },
  ],
};

describe('receipts2json', () => {
  it('turns receipts into split transactions in dollars', () => {
    expect(receipts2json(file([nations]))).toEqual([
      {
        amount: -15.95,
        date: '2026-11-11',
        payee_name: 'Nations Fresh Foods',
        imported_payee: 'Nations Fresh Foods',
        notes: '#receipt',
        subtransactions: [
          { amount: -10.5, category: 'Food', notes: null },
          { amount: -5.45, category: 'Toiletries', notes: null },
        ],
      },
    ]);
  });

  it('adds the lines up per category, in the order they first appear', () => {
    const [receipt] = receipts2json(
      file([
        {
          ...nations,
          amount: -1000,
          lines: [
            { amount: -100, category: 'Food', notes: 'A' },
            { amount: -200, category: 'Toiletries', notes: 'B' },
            { amount: -300, category: 'Food', notes: 'C' },
            { amount: -400, notes: 'D' },
          ],
        },
      ]),
    );
    expect(receipt.subtransactions).toEqual([
      { amount: -4, category: 'Food', notes: null },
      { amount: -2, category: 'Toiletries', notes: null },
      { amount: -4, category: null, notes: null },
    ]);
  });

  it('allows lines without a category or notes', () => {
    const [receipt] = receipts2json(
      file([{ ...nations, notes: '', lines: [{ amount: -1595 }] }]),
    );
    expect(receipt.notes).toBeNull();
    expect(receipt.subtransactions).toEqual([
      { amount: -15.95, category: null, notes: null },
    ]);
  });

  it('rejects receipts whose lines do not add up', () => {
    expect(() => receipts2json(file([{ ...nations, amount: -1600 }]))).toThrow(
      'Receipt 1 (2026-11-11): the lines add up to -15.95, not -16.',
    );
  });

  it.each([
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
    expect(() => receipts2json(file([{ ...nations, ...change }]))).toThrow(
      message,
    );
  });

  it('rejects files that are not receipts files', () => {
    expect(() => receipts2json('not json')).toThrow('not valid JSON');
    expect(() => receipts2json('[]')).toThrow('not a receipts file');
    expect(() => receipts2json(file([], { version: 2 }))).toThrow(
      'Unsupported receipts file version: 2',
    );
  });
});

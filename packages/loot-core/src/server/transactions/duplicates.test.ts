import * as db from '#server/db';
import type { TransactionEntity } from '#types/models';

import {
  autoMergeDuplicates,
  countAutoMerges,
  duplicatePairKey,
  findDuplicateGroups,
  findDuplicates,
  planAutoMerges,
} from './duplicates';
import type { FindDuplicatesOptions, PayeeNames } from './duplicates';
import { mergeTransactions } from './merge';

function trans(
  id: string,
  date: string,
  extra: Partial<TransactionEntity> = {},
): TransactionEntity {
  return { id, account: 'acct', amount: -500, date, ...extra };
}

const defaults: FindDuplicatesOptions = {
  windowDays: 3,
  excludeBothImported: false,
  grouping: 'pairs',
  dismissed: [],
  includeDismissed: false,
};

function ids(groups: ReturnType<typeof findDuplicateGroups>) {
  return groups.map(group => group.transactions.map(t => t.id));
}

describe('findDuplicateGroups', () => {
  it('pairs transactions within the date window', () => {
    const groups = findDuplicateGroups(
      [
        trans('a', '2026-01-01'),
        trans('b', '2026-01-04'),
        trans('c', '2026-01-08'),
      ],
      defaults,
    );
    expect(ids(groups)).toEqual([['a', 'b']]);
  });

  it('honours a zero-day window', () => {
    const transactions = [trans('a', '2026-01-01'), trans('b', '2026-01-02')];
    expect(
      findDuplicateGroups(transactions, { ...defaults, windowDays: 0 }),
    ).toEqual([]);
    expect(
      ids(findDuplicateGroups(transactions, { ...defaults, windowDays: 1 })),
    ).toEqual([['a', 'b']]);
  });

  it('counts days across month boundaries', () => {
    const groups = findDuplicateGroups(
      [trans('a', '2026-01-31'), trans('b', '2026-02-02')],
      { ...defaults, windowDays: 2 },
    );
    expect(ids(groups)).toEqual([['a', 'b']]);
  });

  it('needs the same account and amount', () => {
    const groups = findDuplicateGroups(
      [
        trans('a', '2026-01-01'),
        trans('b', '2026-01-01', { amount: -501 }),
        trans('c', '2026-01-01', { account: 'other' }),
      ],
      defaults,
    );
    expect(groups).toEqual([]);
  });

  it('skips split children, starting balances and transfers to different accounts', () => {
    const groups = findDuplicateGroups(
      [
        trans('a', '2026-01-01', { is_child: true }),
        trans('b', '2026-01-01', { starting_balance_flag: true }),
        trans('c', '2026-01-01', { transfer_id: 'x', payee: 'p1' }),
        trans('d', '2026-01-01', { transfer_id: 'y', payee: 'p2' }),
      ],
      defaults,
    );
    expect(groups).toEqual([]);
  });

  it('optionally skips pairs that both came from bank sync with different ids', () => {
    const transactions = [
      trans('a', '2026-01-01', { imported_id: 'bank-1' }),
      trans('b', '2026-01-01', { imported_id: 'bank-2' }),
      trans('c', '2026-01-01'),
    ];
    const groups = findDuplicateGroups(transactions, {
      ...defaults,
      excludeBothImported: true,
    });
    expect(ids(groups)).toEqual([
      ['a', 'c'],
      ['b', 'c'],
    ]);
  });

  it('hides dismissed pairs unless asked to show them', () => {
    const transactions = [trans('a', '2026-01-01'), trans('b', '2026-01-02')];
    const dismissed = [duplicatePairKey('b', 'a')];
    expect(
      findDuplicateGroups(transactions, { ...defaults, dismissed }),
    ).toEqual([]);
    const shown = findDuplicateGroups(transactions, {
      ...defaults,
      dismissed,
      includeDismissed: true,
    });
    expect(shown.map(group => group.dismissed)).toEqual([true]);
  });

  it('joins overlapping pairs into one group', () => {
    const transactions = [
      trans('a', '2026-01-01'),
      trans('b', '2026-01-03'),
      trans('c', '2026-01-05'),
    ];
    expect(ids(findDuplicateGroups(transactions, defaults))).toEqual([
      ['b', 'c'],
      ['a', 'b'],
    ]);
    const groups = findDuplicateGroups(transactions, {
      ...defaults,
      grouping: 'groups',
    });
    expect(ids(groups)).toEqual([['a', 'b', 'c']]);
    expect(groups[0].pairKeys).toHaveLength(2);
  });

  it('predicts the kept transaction like merging does', () => {
    const [group] = findDuplicateGroups(
      [
        trans('manual', '2026-01-01'),
        trans('synced', '2026-01-02', { imported_id: 'bank-1' }),
      ],
      defaults,
    );
    expect(group.keepId).toBe('synced');
  });
});

describe('findDuplicates', () => {
  beforeEach(global.emptyDatabase());
  afterEach(global.emptyDatabase());

  it('keeps the predicted transaction when merging oldest first', async () => {
    await db.insertAccount({ id: 'one', name: 'one' });
    for (const notes of ['first', 'second', 'third']) {
      await db.insertTransaction({
        account: 'one',
        date: '2026-01-01',
        amount: -500,
        notes,
      });
    }

    const [group] = await findDuplicates({ ...defaults, grouping: 'groups' });
    expect(group.transactions).toHaveLength(3);

    const [first, ...rest] = group.transactions;
    let keptId = first.id;
    for (const trans of rest) {
      keptId = await mergeTransactions([{ id: keptId }, { id: trans.id }]);
    }

    expect(keptId).toBe(group.keepId);
    expect(await findDuplicates(defaults)).toEqual([]);
  });
});

describe('planAutoMerges', () => {
  const p = { payee: 'payee1' };

  function stepIds(
    transactions: TransactionEntity[],
    dismissed: string[] = [],
    payeeNames: PayeeNames = new Map(),
  ) {
    return planAutoMerges(transactions, dismissed, payeeNames).map(
      step => step.ids,
    );
  }

  it('treats payees whose names differ only in whitespace as the same', () => {
    const names = new Map([
      ['payee1', 'Tst-Cafe Sepoli  Cate'],
      ['payee2', ' Tst-Cafe\tSepoli Cate '],
      ['payee3', 'tst-cafe sepoli cate'],
      ['payee4', 'Cafe Sepoli Cate'],
    ]);
    expect(
      stepIds(
        [
          trans('a', '2026-01-01', { payee: 'payee1' }),
          trans('b', '2026-01-01', { payee: 'payee2' }),
        ],
        [],
        names,
      ),
    ).toEqual([['a', 'b']]);
    // case and other characters still have to match
    expect(
      stepIds(
        [
          trans('a', '2026-01-01', { payee: 'payee1' }),
          trans('c', '2026-01-01', { payee: 'payee3' }),
          trans('d', '2026-01-01', { payee: 'payee4' }),
        ],
        [],
        names,
      ),
    ).toEqual([]);
  });

  it('compares payees with no name by id', () => {
    const names = new Map([
      ['payee1', ''],
      ['payee2', '  '],
    ]);
    expect(
      stepIds(
        [
          trans('a', '2026-01-01', { payee: 'payee1' }),
          trans('b', '2026-01-01', { payee: 'payee2' }),
        ],
        [],
        names,
      ),
    ).toEqual([]);
  });

  it('merges same date, payee and amount when nothing is lost', () => {
    expect(
      stepIds([
        trans('a', '2026-01-01', { ...p, notes: 'lemonade stand' }),
        trans('b', '2026-01-01', { ...p, category: 'cat' }),
      ]),
    ).toEqual([['a', 'b']]);
  });

  it('needs the same date and the same, non-empty payee', () => {
    expect(
      stepIds([
        trans('a', '2026-01-01', p),
        trans('b', '2026-01-02', p),
        trans('c', '2026-01-01', { payee: 'payee2' }),
        trans('d', '2026-01-03'),
        trans('e', '2026-01-03'),
      ]),
    ).toEqual([]);
  });

  it.each([
    ['notes', { notes: 'x' }, { notes: 'y' }],
    ['category', { category: 'c1' }, { category: 'c2' }],
    ['schedule', { schedule: 's1' }, { schedule: 's2' }],
    ['bank id', { imported_id: 'bank-1' }, { imported_id: 'bank-2' }],
    ['imported payee', { imported_payee: 'X' }, { imported_payee: 'Y' }],
  ])('skips pairs with different %s', (_, a, b) => {
    expect(
      stepIds([
        trans('a', '2026-01-01', { ...p, ...a }),
        trans('b', '2026-01-01', { ...p, ...b }),
      ]),
    ).toEqual([]);
  });

  it('skips splits, transfers and removing a reconciled transaction', () => {
    expect(
      stepIds([
        trans('a', '2026-01-01', p),
        trans('b', '2026-01-01', { ...p, is_parent: true }),
      ]),
    ).toEqual([]);
    expect(
      stepIds([
        trans('a', '2026-01-01', p),
        trans('b', '2026-01-01', { ...p, transfer_id: 't' }),
      ]),
    ).toEqual([]);
    // equal dates keep the second one, so `a` would be removed
    expect(
      stepIds([
        trans('a', '2026-01-01', { ...p, reconciled: true }),
        trans('b', '2026-01-01', p),
      ]),
    ).toEqual([]);
  });

  it('skips dismissed pairs', () => {
    const transactions = [
      trans('a', '2026-01-01', p),
      trans('b', '2026-01-01', p),
    ];
    expect(stepIds(transactions, [duplicatePairKey('a', 'b')])).toEqual([]);
  });

  it('checks each merge against the fields merged so far', () => {
    // a+b would give notes "x"; c's "y" would then be lost
    expect(
      stepIds([
        trans('a', '2026-01-01', { ...p, notes: 'x' }),
        trans('b', '2026-01-01', p),
        trans('c', '2026-01-01', { ...p, notes: 'y' }),
      ]),
    ).toEqual([['a', 'b']]);
  });
});

describe('autoMergeDuplicates', () => {
  beforeEach(global.emptyDatabase());
  afterEach(global.emptyDatabase());

  it('merges only the safe pairs and keeps their data', async () => {
    await db.insertAccount({ id: 'one', name: 'one' });
    await db.insertPayee({ id: 'payee1', name: 'Patreon' });
    const base = { account: 'one', date: '2026-11-17', amount: -2427 };
    await db.insertTransaction({
      ...base,
      payee: 'payee1',
      notes: 'lemonade stand',
    });
    await db.insertTransaction({ ...base, payee: 'payee1' });
    await db.insertTransaction({ ...base, payee: 'payee1', notes: 'other' });
    await db.insertTransaction({
      ...base,
      amount: -100,
      payee: 'payee1',
      notes: 'a',
    });
    await db.insertTransaction({
      ...base,
      amount: -100,
      payee: 'payee1',
      notes: 'b',
    });

    expect(await countAutoMerges({ dismissed: [] })).toBe(1);
    expect(await autoMergeDuplicates({ dismissed: [] })).toEqual({ merged: 1 });

    const rows = await db.all<{ amount: number; notes: string | null }>(
      'SELECT amount, notes FROM v_transactions ORDER BY amount, notes',
    );
    expect(rows).toEqual([
      { amount: -2427, notes: 'lemonade stand' },
      { amount: -2427, notes: 'other' },
      { amount: -100, notes: 'a' },
      { amount: -100, notes: 'b' },
    ]);
    expect(await countAutoMerges({ dismissed: [] })).toBe(0);
  });
});

describe('autoMergeDuplicates with duplicate payee records', () => {
  beforeEach(global.emptyDatabase());
  afterEach(global.emptyDatabase());

  it('merges across payees whose names match after normalizing whitespace', async () => {
    await db.insertAccount({ id: 'one', name: 'one' });
    await db.insertPayee({ id: 'cafe1', name: 'Tst-Cafe Sepoli  Cate' });
    await db.insertPayee({ id: 'cafe2', name: 'Tst-Cafe Sepoli Cate ' });
    await db.insertPayee({ id: 'cafe3', name: 'Cafe Sepoli Cate' });
    const base = { account: 'one', date: '2026-11-12', amount: -1695 };
    await db.insertTransaction({ ...base, payee: 'cafe1' });
    await db.insertTransaction({ ...base, payee: 'cafe2' });
    await db.insertTransaction({ ...base, payee: 'cafe3' });

    expect(await countAutoMerges({ dismissed: [] })).toBe(1);
    expect(await autoMergeDuplicates({ dismissed: [] })).toEqual({ merged: 1 });

    const rows = await db.all<{ payee: string }>(
      'SELECT payee FROM v_transactions ORDER BY payee',
    );
    expect(rows).toHaveLength(2);
    expect(rows.map(row => row.payee)).toContain('cafe3');
  });
});

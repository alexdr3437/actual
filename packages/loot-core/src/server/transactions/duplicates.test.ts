import * as db from '#server/db';
import type { TransactionEntity } from '#types/models';

import {
  duplicatePairKey,
  findDuplicateGroups,
  findDuplicates,
} from './duplicates';
import type { FindDuplicatesOptions } from './duplicates';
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

import { aqlQuery } from '#server/aql';
import { validForMerge } from '#shared/merge';
import { q } from '#shared/query';
import type { TransactionEntity } from '#types/models';

import { determineKeepDrop } from './merge';

export type FindDuplicatesOptions = {
  /** Largest number of days between two transactions that still pair them */
  windowDays: number;
  /** Skip pairs where both came from bank sync with different bank ids */
  excludeBothImported: boolean;
  /** One entry per pair, or one per connected set of pairs */
  grouping: 'pairs' | 'groups';
  /** Pair keys (see {@link duplicatePairKey}) marked as not duplicates */
  dismissed: string[];
  /** Return dismissed pairs as well, flagged as dismissed */
  includeDismissed: boolean;
};

export type DuplicateGroup = {
  /** Stable key: the sorted transaction ids joined with `|` */
  id: string;
  /** Oldest first */
  transactions: TransactionEntity[];
  /** The transaction that merging would keep */
  keepId: TransactionEntity['id'];
  /** The candidate pairs that make up this entry */
  pairKeys: string[];
  /** Every pair in this entry was marked as not a duplicate */
  dismissed: boolean;
};

export function duplicatePairKey(aId: string, bId: string): string {
  return aId < bId ? `${aId}|${bId}` : `${bId}|${aId}`;
}

function toDayNumber(date: string): number {
  const [year, month, day] = date.split('-').map(Number);
  return Date.UTC(year, month - 1, day) / 86_400_000;
}

function compareByDate(a: TransactionEntity, b: TransactionEntity): number {
  return a.date.localeCompare(b.date) || a.id.localeCompare(b.id);
}

function isBothImportedWithDifferentIds(
  a: TransactionEntity,
  b: TransactionEntity,
): boolean {
  return Boolean(
    a.imported_id && b.imported_id && a.imported_id !== b.imported_id,
  );
}

/**
 * Finds transactions that look like duplicates of each other: same account
 * and amount (what merging requires), dated within `windowDays` of each other.
 * Expects top-level transactions only (no split children).
 */
export function findDuplicateGroups(
  transactions: TransactionEntity[],
  options: FindDuplicatesOptions,
): DuplicateGroup[] {
  const windowDays = Math.max(0, Math.floor(options.windowDays));
  const dismissed = new Set(options.dismissed);

  const buckets = new Map<string, TransactionEntity[]>();
  for (const trans of transactions) {
    if (trans.is_child || trans.tombstone || trans.starting_balance_flag) {
      continue;
    }
    const bucketKey = `${trans.account}:${trans.amount}`;
    const bucket = buckets.get(bucketKey);
    if (bucket) {
      bucket.push(trans);
    } else {
      buckets.set(bucketKey, [trans]);
    }
  }

  const pairs: [TransactionEntity, TransactionEntity][] = [];
  for (const bucket of buckets.values()) {
    if (bucket.length < 2) {
      continue;
    }
    bucket.sort(compareByDate);
    const days = bucket.map(trans => toDayNumber(trans.date));
    for (let i = 0; i < bucket.length; i++) {
      for (let j = i + 1; j < bucket.length; j++) {
        if (days[j] - days[i] > windowDays) {
          break;
        }
        const a = bucket[i];
        const b = bucket[j];
        if (!validForMerge(a, b)) {
          continue;
        }
        if (
          options.excludeBothImported &&
          isBothImportedWithDifferentIds(a, b)
        ) {
          continue;
        }
        if (
          !options.includeDismissed &&
          dismissed.has(duplicatePairKey(a.id, b.id))
        ) {
          continue;
        }
        pairs.push([a, b]);
      }
    }
  }

  const groups =
    options.grouping === 'pairs'
      ? pairs.map(pair => [...pair])
      : connect(pairs);

  return groups
    .map(members => {
      const sorted = [...members].sort(compareByDate);
      const memberIds = new Set(sorted.map(trans => trans.id));
      const pairKeys = pairs
        .filter(([a, b]) => memberIds.has(a.id) && memberIds.has(b.id))
        .map(([a, b]) => duplicatePairKey(a.id, b.id));
      // Merging oldest first, as `transactions-merge` with [kept, next] each
      // time, ends with this one (with equal dates it keeps the second)
      const keep = sorted.reduce(
        (kept, trans) => determineKeepDrop(kept, trans).keep,
      );
      return {
        id: sorted
          .map(trans => trans.id)
          .sort()
          .join('|'),
        transactions: sorted,
        keepId: keep.id,
        pairKeys,
        dismissed: pairKeys.every(key => dismissed.has(key)),
      };
    })
    .sort(
      (a, b) =>
        b.transactions[0].date.localeCompare(a.transactions[0].date) ||
        a.id.localeCompare(b.id),
    );
}

/** Joins pairs that share a transaction into groups (union-find) */
function connect(
  pairs: [TransactionEntity, TransactionEntity][],
): TransactionEntity[][] {
  const parent = new Map<string, string>();
  const byId = new Map<string, TransactionEntity>();

  function find(id: string): string {
    let root = id;
    while (parent.get(root) !== root) {
      root = parent.get(root) ?? root;
    }
    parent.set(id, root);
    return root;
  }

  for (const [a, b] of pairs) {
    for (const trans of [a, b]) {
      if (!byId.has(trans.id)) {
        byId.set(trans.id, trans);
        parent.set(trans.id, trans.id);
      }
    }
    parent.set(find(a.id), find(b.id));
  }

  const groups = new Map<string, TransactionEntity[]>();
  for (const [id, trans] of byId) {
    const root = find(id);
    const group = groups.get(root);
    if (group) {
      group.push(trans);
    } else {
      groups.set(root, [trans]);
    }
  }
  return [...groups.values()];
}

export async function findDuplicates(
  options: FindDuplicatesOptions,
): Promise<DuplicateGroup[]> {
  const { data } = await aqlQuery(
    q('transactions').options({ splits: 'none' }).select('*'),
  );
  return findDuplicateGroups(data as TransactionEntity[], options);
}

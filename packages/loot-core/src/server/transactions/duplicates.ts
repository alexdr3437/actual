import { aqlQuery } from '#server/aql';
import * as db from '#server/db';
import { validForMerge } from '#shared/merge';
import { q } from '#shared/query';
import type { TransactionEntity } from '#types/models';

import { determineKeepDrop, mergeTransactions } from './merge';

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
  return findDuplicateGroups(await loadTopLevelTransactions(), options);
}

function isEmpty(value: unknown): boolean {
  return value == null || value === '';
}

function isCompatible(a: unknown, b: unknown): boolean {
  return isEmpty(a) || isEmpty(b) || a === b;
}

/** Payee id to payee name */
export type PayeeNames = ReadonlyMap<string, string>;

/** Trimmed, with every run of whitespace turned into one space */
export function normalizePayeeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ');
}

/**
 * What auto-merge compares payees by: the normalized name, so two payee
 * records named alike count as one; the id if the name is unknown or blank.
 */
function payeeKey(
  payee: TransactionEntity['payee'],
  payeeNames: PayeeNames,
): string | null {
  if (isEmpty(payee)) {
    return null;
  }
  const name = normalizePayeeName(payeeNames.get(payee as string) ?? '');
  return name ? `name:${name}` : `id:${payee}`;
}

/**
 * Strict test for merging without review: same account, date, amount and
 * payee (by normalized name), and merging `drop` into `keep` loses nothing.
 * Splits, transfers and reconciled transactions that would be removed are
 * never auto-merged.
 */
export function isSafeAutoMerge(
  keep: TransactionEntity,
  drop: TransactionEntity,
  payeeNames: PayeeNames,
): boolean {
  const keepPayee = payeeKey(keep.payee, payeeNames);
  const isPlain = (trans: TransactionEntity) =>
    !trans.is_parent &&
    !trans.is_child &&
    !trans.transfer_id &&
    !trans.starting_balance_flag &&
    !trans.tombstone;

  return (
    keep.id !== drop.id &&
    keep.account === drop.account &&
    keep.amount === drop.amount &&
    keep.date === drop.date &&
    keepPayee !== null &&
    keepPayee === payeeKey(drop.payee, payeeNames) &&
    isPlain(keep) &&
    isPlain(drop) &&
    isCompatible(keep.category, drop.category) &&
    isCompatible(keep.notes, drop.notes) &&
    isCompatible(keep.schedule, drop.schedule) &&
    (isEmpty(drop.imported_id) || drop.imported_id === keep.imported_id) &&
    (isEmpty(drop.imported_payee) ||
      drop.imported_payee === keep.imported_payee) &&
    !drop.reconciled
  );
}

export type AutoMergeStep = {
  /** Passed to `transactions-merge` in this order */
  ids: [TransactionEntity['id'], TransactionEntity['id']];
};

/**
 * The merges {@link autoMergeDuplicates} would run, in order. Within each set
 * of same account, amount, date and payee name, the kept transaction is
 * carried forward and each next one is merged in only if nothing would be
 * lost against the fields merged so far, and no pair involved was dismissed.
 */
export function planAutoMerges(
  transactions: TransactionEntity[],
  dismissedKeys: string[],
  payeeNames: PayeeNames,
): AutoMergeStep[] {
  const dismissed = new Set(dismissedKeys);
  const buckets = new Map<string, TransactionEntity[]>();
  for (const trans of transactions) {
    const payee = payeeKey(trans.payee, payeeNames);
    if (payee === null) {
      continue;
    }
    const key = JSON.stringify([
      trans.account,
      trans.amount,
      trans.date,
      payee,
    ]);
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.push(trans);
    } else {
      buckets.set(key, [trans]);
    }
  }

  const steps: AutoMergeStep[] = [];
  for (const bucket of buckets.values()) {
    if (bucket.length < 2) {
      continue;
    }
    bucket.sort(compareByDate);
    const [first, ...rest] = bucket;
    let kept = first;
    const merged = [first];
    for (const next of rest) {
      if (merged.some(m => dismissed.has(duplicatePairKey(m.id, next.id)))) {
        continue;
      }
      const { keep, drop } = determineKeepDrop(kept, next);
      if (!isSafeAutoMerge(keep, drop, payeeNames)) {
        continue;
      }
      steps.push({ ids: [kept.id, next.id] });
      // What mergeTransactions leaves on the kept row
      kept = {
        ...keep,
        category: keep.category || drop.category,
        notes: keep.notes || drop.notes,
        cleared: keep.cleared || drop.cleared,
        reconciled: keep.reconciled || drop.reconciled,
        schedule: keep.schedule || drop.schedule,
      };
      merged.push(next);
    }
  }
  return steps;
}

async function loadTopLevelTransactions(): Promise<TransactionEntity[]> {
  const { data } = await aqlQuery(
    q('transactions').options({ splits: 'none' }).select('*'),
  );
  return data as TransactionEntity[];
}

async function loadPayeeNames(): Promise<PayeeNames> {
  const rows = await db.all<{ id: string; name: string | null }>(
    'SELECT id, name FROM payees',
  );
  return new Map(rows.map(row => [row.id, row.name ?? '']));
}

export async function countAutoMerges({
  dismissed,
}: {
  dismissed: string[];
}): Promise<number> {
  const [transactions, payeeNames] = await Promise.all([
    loadTopLevelTransactions(),
    loadPayeeNames(),
  ]);
  return planAutoMerges(transactions, dismissed, payeeNames).length;
}

/** Runs every safe merge; registered as one undoable action */
export async function autoMergeDuplicates({
  dismissed,
}: {
  dismissed: string[];
}): Promise<{ merged: number }> {
  const [transactions, payeeNames] = await Promise.all([
    loadTopLevelTransactions(),
    loadPayeeNames(),
  ]);
  const steps = planAutoMerges(transactions, dismissed, payeeNames);
  let merged = 0;
  for (const { ids } of steps) {
    // Check again against the stored rows before each merge
    const [a, b] = await Promise.all(ids.map(id => db.getTransaction(id)));
    if (!a || !b || !isSafeAutoMerge(...keepDropOf(a, b), payeeNames)) {
      continue;
    }
    await mergeTransactions([{ id: a.id }, { id: b.id }]);
    merged++;
  }
  return { merged };
}

function keepDropOf(
  a: TransactionEntity,
  b: TransactionEntity,
): [TransactionEntity, TransactionEntity] {
  const { keep, drop } = determineKeepDrop(a, b);
  return [keep, drop];
}

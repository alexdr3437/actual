import { v4 as uuidv4 } from 'uuid';

import * as fs from '#platform/server/fs';
import * as db from '#server/db';
import { batchMessages } from '#server/sync';
import { batchUpdateTransactions } from '#server/transactions';
import * as monthUtils from '#shared/months';
import { makeChild, recalculateSplit } from '#shared/transactions';
import type { TransactionEntity } from '#types/models';

import { groupByCategory, parseReceiptsFile } from './parse';
import type { ParsedReceipt, ReceiptItem, ReceiptLine } from './parse';

/**
 * Receipts imported from receipt-ingest. Each waits for the transaction it
 * paid for; linking gives that transaction the receipt's categories (one
 * category sets it, several split it) and appends the receipt's notes.
 */

/**
 * A problem the user can do something about, such as a file that is not a
 * receipts file. Handlers return its message instead of failing.
 */
export class ReceiptError extends Error {}

export type ReceiptStatus = 'waiting' | 'linked' | 'ignored';

export type ReceiptEntity = {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  payee: string;
  /** Cents, negative for spending */
  amount: number;
  notes: string | null;
  /** What was bought, line by line */
  items: ReceiptItem[];
  /** The items added up per category: what linking applies */
  lines: ReceiptLine[];
  status: ReceiptStatus;
  transaction_id: string | null;
  /** When it was linked, as an ISO timestamp */
  linked_at: string | null;
  imported_at: string | null;
};

/** A transaction, as the receipts page shows it */
export type ReceiptTransaction = {
  id: string;
  account: string;
  account_name: string;
  date: string;
  amount: number;
  payee_name: string | null;
  imported_payee: string | null;
  category_name: string | null;
  notes: string | null;
  is_parent: boolean;
};

export type ReceiptView = ReceiptEntity & {
  /** For waiting receipts: transactions it could be linked to, closest first */
  candidates: ReceiptTransaction[];
  /** For linked receipts: the transaction, or null if it was deleted */
  transaction: ReceiptTransaction | null;
  /** Category names on the receipt that the budget doesn't have */
  unknown_categories: string[];
  /**
   * Whether "link all" links it: it has one candidate, which is no other
   * waiting receipt's candidate
   */
  auto_linkable: boolean;
};

export type ImportReceiptsResult = {
  added: number;
  updated: number;
  unchanged: number;
};

/** How far apart a receipt's date and its transaction's date may be */
const MATCH_DAYS = 7;

type DbReceipt = {
  id: string;
  date: number;
  payee: string;
  amount: number;
  notes: string | null;
  /** The items, as JSON. Receipts imported before items were kept have
   * one item per category, without a name */
  lines: string;
  status: ReceiptStatus;
  transaction_id: string | null;
  linked_at: string | null;
  imported_at: string | null;
  tombstone: 0 | 1;
};

/**
 * Adds the receipts in a file exported by receipt-ingest. A receipt seen
 * before (same id) is updated while it is still waiting, and left alone once
 * it is linked or ignored.
 */
export async function importReceipts({
  filepath,
}: {
  filepath: string;
}): Promise<ImportReceiptsResult> {
  let receipts: ParsedReceipt[];
  try {
    receipts = parseReceiptsFile(await fs.readFile(filepath));
  } catch (error) {
    throw new ReceiptError(
      error instanceof Error ? error.message : String(error),
    );
  }
  const result: ImportReceiptsResult = { added: 0, updated: 0, unchanged: 0 };
  const importedAt = new Date().toISOString();

  await batchMessages(async () => {
    for (const receipt of receipts) {
      const fields = {
        date: db.toDateRepr(receipt.date),
        payee: receipt.payee,
        amount: receipt.amount,
        notes: receipt.notes,
        lines: JSON.stringify(receipt.items),
      };
      const existing = await db.first<DbReceipt>(
        'SELECT * FROM receipts WHERE id = ?',
        [receipt.id],
      );

      if (!existing || existing.tombstone) {
        await db.insert('receipts', {
          id: receipt.id,
          ...fields,
          status: 'waiting',
          transaction_id: null,
          linked_at: null,
          imported_at: importedAt,
          tombstone: 0,
        });
        result.added++;
      } else if (
        existing.status === 'waiting' &&
        Object.entries(fields).some(
          ([key, value]) => existing[key as keyof DbReceipt] !== value,
        )
      ) {
        await db.update('receipts', { id: receipt.id, ...fields });
        result.updated++;
      } else if (
        existing.lines !== fields.lines &&
        sameCategories(parseItems(existing.lines), receipt.items)
      ) {
        // A linked or ignored receipt only takes new item details, such as
        // the item names an older import left out: they change nothing that
        // linking applied
        await db.update('receipts', { id: receipt.id, lines: fields.lines });
        result.updated++;
      } else {
        result.unchanged++;
      }
    }
  });

  return result;
}

/** Every receipt, newest first, with what it is or could be linked to */
export async function listReceipts(): Promise<ReceiptView[]> {
  const rows = await db.all<DbReceipt>(
    'SELECT * FROM receipts WHERE tombstone = 0 ORDER BY date DESC, id',
  );
  const receipts = rows.map(fromDb);
  const categoryNames = new Set(
    (await db.getCategories()).map(category => category.name),
  );

  // A transaction linked to one receipt is no candidate for another
  const linkedIds = new Set(
    receipts
      .filter(receipt => receipt.status === 'linked')
      .map(receipt => receipt.transaction_id),
  );

  const views: ReceiptView[] = [];
  for (const receipt of receipts) {
    const transaction =
      receipt.status === 'linked' && receipt.transaction_id
        ? await loadTransaction(receipt.transaction_id)
        : null;
    // A linked receipt whose transaction was deleted can be linked again
    const canLink =
      receipt.status === 'waiting' ||
      (receipt.status === 'linked' && !transaction);
    const candidates = canLink
      ? (await findCandidates(receipt)).filter(
          candidate => !linkedIds.has(candidate.id),
        )
      : [];

    views.push({
      ...receipt,
      candidates,
      transaction,
      unknown_categories: receipt.lines
        .map(line => line.category)
        .filter(
          (name): name is string => name != null && !categoryNames.has(name),
        ),
      auto_linkable: false,
    });
  }

  // How many waiting receipts each transaction is a candidate for
  const claims = new Map<string, number>();
  for (const view of views) {
    for (const candidate of view.candidates) {
      claims.set(candidate.id, (claims.get(candidate.id) ?? 0) + 1);
    }
  }
  for (const view of views) {
    view.auto_linkable =
      view.candidates.length === 1 && claims.get(view.candidates[0].id) === 1;
  }

  return views;
}

/** Links a waiting receipt to a transaction and applies it */
export async function linkReceipt({
  id,
  transactionId,
}: {
  id: string;
  transactionId: string;
}): Promise<void> {
  const receipt = await loadReceipt(id);
  if (
    receipt.status === 'linked' &&
    receipt.transaction_id &&
    (await db.getTransaction(receipt.transaction_id))
  ) {
    throw new ReceiptError('This receipt is linked already.');
  }

  const transaction = (await db.getTransaction(transactionId)) as
    | TransactionEntity
    | undefined;
  if (!transaction) {
    throw new ReceiptError('The transaction no longer exists.');
  }
  if (transaction.is_parent || transaction.is_child) {
    throw new ReceiptError('The transaction is split already.');
  }
  if (transaction.amount !== receipt.amount) {
    throw new ReceiptError(
      "The transaction's amount differs from the receipt's.",
    );
  }

  await batchMessages(async () => {
    await applyReceipt(receipt, transaction);
    await db.update('receipts', {
      id,
      status: 'linked',
      transaction_id: transactionId,
      linked_at: new Date().toISOString(),
    });
  });
}

/**
 * Links every waiting receipt that has exactly one candidate, unless another
 * waiting receipt could take that transaction too.
 */
export async function linkAllReceipts(): Promise<number> {
  const linkable = (await listReceipts()).filter(view => view.auto_linkable);
  for (const view of linkable) {
    await linkReceipt({ id: view.id, transactionId: view.candidates[0].id });
  }
  return linkable.length;
}

/**
 * Adds a waiting receipt as a new transaction in an account, for purchases
 * no bank transaction will show up for, and links it.
 */
export async function addReceiptTransaction({
  id,
  accountId,
}: {
  id: string;
  accountId: string;
}): Promise<string> {
  const receipt = await loadReceipt(id);
  if (receipt.status === 'linked') {
    throw new ReceiptError('This receipt is linked already.');
  }

  const transactionId = uuidv4();
  await batchMessages(async () => {
    const payee =
      (await db.getPayeeByName(receipt.payee))?.id ??
      (await db.insertPayee({ name: receipt.payee }));
    const transaction: TransactionEntity = {
      id: transactionId,
      account: accountId,
      date: receipt.date,
      amount: receipt.amount,
      payee,
      cleared: false,
    };
    await batchUpdateTransactions({ added: [transaction] });
    await applyReceipt(receipt, transaction);
    await db.update('receipts', {
      id,
      status: 'linked',
      transaction_id: transactionId,
      linked_at: new Date().toISOString(),
    });
  });
  return transactionId;
}

/** Forgets a receipt's link; the transaction keeps its categories */
export async function unlinkReceipt({ id }: { id: string }): Promise<void> {
  await loadReceipt(id);
  await db.update('receipts', {
    id,
    status: 'waiting',
    transaction_id: null,
    linked_at: null,
  });
}

export async function ignoreReceipt({ id }: { id: string }): Promise<void> {
  await loadReceipt(id);
  await db.update('receipts', { id, status: 'ignored' });
}

export async function restoreReceipt({ id }: { id: string }): Promise<void> {
  await loadReceipt(id);
  await db.update('receipts', { id, status: 'waiting' });
}

/**
 * Gives a transaction the receipt's categories: one line sets its category,
 * several split it. The receipt's notes are appended to its own.
 */
async function applyReceipt(
  receipt: ReceiptEntity,
  transaction: TransactionEntity,
) {
  const categoryIds = new Map<string, string>();
  for (const category of await db.getCategories()) {
    if (!categoryIds.has(category.name)) {
      categoryIds.set(category.name, category.id);
    }
  }
  const categoryOf = (line: ReceiptLine) =>
    (line.category && categoryIds.get(line.category)) || null;
  const notes = appendNotes(transaction.notes ?? null, receipt.notes);

  if (receipt.lines.length === 1) {
    await batchUpdateTransactions({
      updated: [
        withNulls({
          id: transaction.id,
          category: categoryOf(receipt.lines[0]),
          notes,
        }),
      ],
    });
    return;
  }

  const parent: TransactionEntity = {
    ...transaction,
    is_parent: true,
    category: undefined,
    notes: notes ?? undefined,
  };
  const { subtransactions = [] } = recalculateSplit({
    ...parent,
    subtransactions: receipt.lines.map((line, index) =>
      makeChild(parent, {
        amount: line.amount,
        category: categoryOf(line),
        notes: null,
        sort_order: -index,
      }),
    ),
  });
  await batchUpdateTransactions({
    added: subtransactions,
    updated: [
      withNulls({ id: transaction.id, is_parent: true, category: null, notes }),
    ],
  });
}

/**
 * An update that clears columns with null: the database needs null to clear
 * them, but TransactionEntity has no null for these fields.
 */
function withNulls(
  fields: Omit<Partial<TransactionEntity>, 'category' | 'notes'> & {
    id: string;
    category?: string | null;
    notes?: string | null;
  },
) {
  return fields as unknown as Partial<TransactionEntity>;
}

/** Adds notes after a transaction's own, unless they are there already */
function appendNotes(existing: string | null, added: string | null) {
  if (!added) {
    return existing || null;
  }
  if (!existing) {
    return added;
  }
  return existing.includes(added) ? existing : `${existing} ${added}`;
}

async function findCandidates(
  receipt: ReceiptEntity,
): Promise<ReceiptTransaction[]> {
  const from = db.toDateRepr(monthUtils.subDays(receipt.date, MATCH_DAYS));
  const to = db.toDateRepr(monthUtils.addDays(receipt.date, MATCH_DAYS));
  const rows = await db.all<DbTransactionRow>(
    `${TRANSACTION_SELECT}
     WHERE t.amount = ? AND t.date >= ? AND t.date <= ?
       AND t.is_parent = 0 AND t.is_child = 0 AND t.transfer_id IS NULL`,
    [receipt.amount, from, to],
  );
  const target = db.toDateRepr(receipt.date);
  return rows
    .map(toReceiptTransaction)
    .sort(
      (a, b) =>
        dayDistance(a.date, target) - dayDistance(b.date, target) ||
        a.id.localeCompare(b.id),
    );
}

async function loadTransaction(id: string): Promise<ReceiptTransaction | null> {
  const row = await db.first<DbTransactionRow>(
    `${TRANSACTION_SELECT} WHERE t.id = ?`,
    [id],
  );
  return row ? toReceiptTransaction(row) : null;
}

type DbTransactionRow = {
  id: string;
  account: string;
  account_name: string;
  date: number;
  amount: number;
  payee_name: string | null;
  imported_payee: string | null;
  category_name: string | null;
  notes: string | null;
  is_parent: number;
};

const TRANSACTION_SELECT = `
  SELECT t.id, t.account, a.name AS account_name, t.date, t.amount,
         p.name AS payee_name, t.imported_payee, c.name AS category_name,
         t.notes, t.is_parent
  FROM v_transactions t
  LEFT JOIN accounts a ON a.id = t.account
  LEFT JOIN payees p ON p.id = t.payee
  LEFT JOIN categories c ON c.id = t.category`;

function toReceiptTransaction(row: DbTransactionRow): ReceiptTransaction {
  return {
    ...row,
    date: db.fromDateRepr(row.date),
    is_parent: row.is_parent === 1,
  };
}

function dayDistance(date: string, target: number) {
  return Math.abs(
    monthUtils.differenceInCalendarDays(db.fromDateRepr(target), date),
  );
}

async function loadReceipt(id: string): Promise<ReceiptEntity> {
  const row = await db.first<DbReceipt>(
    'SELECT * FROM receipts WHERE id = ? AND tombstone = 0',
    [id],
  );
  if (!row) {
    throw new ReceiptError('No such receipt.');
  }
  return fromDb(row);
}

function fromDb(row: DbReceipt): ReceiptEntity {
  const { tombstone: _tombstone, ...rest } = row;
  const items = parseItems(row.lines);
  return {
    ...rest,
    date: db.fromDateRepr(row.date),
    items,
    lines: groupByCategory(items),
  };
}

function parseItems(json: string | null): ReceiptItem[] {
  const items: Array<Partial<ReceiptItem>> = JSON.parse(json || '[]');
  return items.map(item => ({
    name: item.name ?? null,
    category: item.category ?? null,
    amount: item.amount ?? 0,
  }));
}

function sameCategories(a: ReceiptItem[], b: ReceiptItem[]) {
  return (
    JSON.stringify(groupByCategory(a)) === JSON.stringify(groupByCategory(b))
  );
}

export type { ParsedReceipt };

/**
 * Reads a receipts file exported by receipt-ingest (`receipt-ingest export`).
 *
 * The file is JSON:
 *
 *   {
 *     "format": "receipt-ingest",
 *     "version": 1,
 *     "receipts": [{
 *       "id": "3f2a…",                   // stable: the scan's hash
 *       "date": "2026-11-11",            // YYYY-MM-DD
 *       "payee": "Nations Fresh Foods",
 *       "amount": -1595,                 // cents, negative for spending
 *       "notes": "#receipt",             // optional
 *       "lines": [                       // must add up to amount
 *         { "amount": -1050, "category": "Food", "notes": "BANANAS" },
 *         { "amount": -545, "category": "Toiletries", "notes": "SOAP" }
 *       ]
 *     }]
 *   }
 *
 * Each line is kept as an item, with its notes as the item's name. Linking
 * uses the items added up per category (see groupByCategory).
 */
export const RECEIPTS_FORMAT = 'receipt-ingest';

export type ReceiptLine = {
  /** A category name, matched to the budget's categories when linking */
  category: string | null;
  /** In cents */
  amount: number;
};

/** One line of a receipt */
export type ReceiptItem = {
  /** What was bought, as printed on the receipt */
  name: string | null;
  category: string | null;
  /** In cents, negative for spending */
  amount: number;
};

export type ParsedReceipt = {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  payee: string;
  /** In cents, negative for spending */
  amount: number;
  notes: string | null;
  items: ReceiptItem[];
};

export function parseReceiptsFile(contents: string): ParsedReceipt[] {
  let data: unknown;
  try {
    data = JSON.parse(contents);
  } catch {
    throw new Error('The file is not valid JSON.');
  }

  if (!isRecord(data) || data.format !== RECEIPTS_FORMAT) {
    throw new Error(
      `The file is not a receipts file (expected "format": "${RECEIPTS_FORMAT}").`,
    );
  }
  if (data.version !== 1) {
    throw new Error(
      `Unsupported receipts file version: ${String(data.version)}.`,
    );
  }
  if (!Array.isArray(data.receipts)) {
    throw new Error('The receipts file has no "receipts" list.');
  }

  return data.receipts.map((receipt: unknown, index: number) =>
    parseReceipt(receipt, index),
  );
}

function parseReceipt(receipt: unknown, index: number): ParsedReceipt {
  const where = `Receipt ${index + 1}`;
  if (!isRecord(receipt)) {
    throw new Error(`${where} is not an object.`);
  }

  const { id, date, payee, amount, notes, lines } = receipt;
  if (typeof id !== 'string' || id.trim() === '') {
    throw new Error(
      `${where} has no id (export the file again with a current receipt-ingest).`,
    );
  }
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`${where} has no date in YYYY-MM-DD format.`);
  }
  const label = `${where} (${date})`;
  if (typeof payee !== 'string' || payee.trim() === '') {
    throw new Error(`${label} has no payee.`);
  }
  if (!isCents(amount)) {
    throw new Error(`${label} has no amount in whole cents.`);
  }
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new Error(`${label} has no lines.`);
  }

  const items = lines.map((line: unknown, lineIndex: number): ReceiptItem => {
    if (!isRecord(line) || !isCents(line.amount)) {
      throw new Error(
        `${label}, line ${lineIndex + 1} has no amount in whole cents.`,
      );
    }
    return {
      name: optionalString(line.notes),
      category: optionalString(line.category),
      amount: line.amount,
    };
  });

  const total = items.reduce((sum, item) => sum + item.amount, 0);
  if (total !== amount) {
    throw new Error(
      `${label}: the lines add up to ${formatCents(total)}, not ${formatCents(amount)}.`,
    );
  }

  return {
    id: id.trim(),
    date,
    payee: payee.trim(),
    amount,
    notes: optionalString(notes),
    items,
  };
}

/** Cents per category, in the order the categories first appear */
export function groupByCategory(
  items: ReadonlyArray<Pick<ReceiptItem, 'category' | 'amount'>>,
): ReceiptLine[] {
  const byCategory = new Map<string | null, number>();
  for (const item of items) {
    byCategory.set(
      item.category,
      (byCategory.get(item.category) ?? 0) + item.amount,
    );
  }
  return [...byCategory].map(([category, amount]) => ({ category, amount }));
}

function formatCents(cents: number) {
  return (cents / 100).toFixed(2);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCents(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

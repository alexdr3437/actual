import { integerToAmount } from '#shared/util';

/**
 * Receipts exported by receipt-ingest, imported as transactions split by
 * category.
 *
 * The file is JSON:
 *
 *   {
 *     "format": "receipt-ingest",
 *     "version": 1,
 *     "receipts": [{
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
 * Lines are added up per category: a receipt becomes one split line per
 * category, and line notes (the items) are not imported. A receipt with a
 * single category has a single line, which is imported as that category
 * rather than as a split. Categories are matched to the budget's categories
 * by name in the import dialog.
 */
export const RECEIPTS_FORMAT = 'receipt-ingest';

export type ReceiptTransaction = {
  /** In dollars, like the other parsers' output */
  amount: number;
  date: string;
  payee_name: string;
  imported_payee: string;
  notes: string | null;
  subtransactions: Array<{
    /** In dollars */
    amount: number;
    /** A category name */
    category: string | null;
    notes: string | null;
  }>;
};

export function receipts2json(contents: string): ReceiptTransaction[] {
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

function parseReceipt(receipt: unknown, index: number): ReceiptTransaction {
  const where = `Receipt ${index + 1}`;
  if (!isRecord(receipt)) {
    throw new Error(`${where} is not an object.`);
  }

  const { date, payee, amount, notes, lines } = receipt;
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

  // Cents per category, in the order the categories first appear
  const byCategory = new Map<string | null, number>();
  lines.forEach((line: unknown, lineIndex: number) => {
    if (!isRecord(line) || !isCents(line.amount)) {
      throw new Error(
        `${label}, line ${lineIndex + 1} has no amount in whole cents.`,
      );
    }
    const category = optionalString(line.category);
    byCategory.set(category, (byCategory.get(category) ?? 0) + line.amount);
  });

  const total = [...byCategory.values()].reduce((sum, cents) => sum + cents, 0);
  if (total !== amount) {
    throw new Error(
      `${label}: the lines add up to ${integerToAmount(total)}, not ${integerToAmount(amount)}.`,
    );
  }

  return {
    amount: integerToAmount(amount),
    date,
    payee_name: payee.trim(),
    imported_payee: payee.trim(),
    notes: optionalString(notes),
    subtransactions: [...byCategory].map(([category, cents]) => ({
      amount: integerToAmount(cents),
      category,
      notes: null,
    })),
  };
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

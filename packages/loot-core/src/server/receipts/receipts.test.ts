import * as nodeFs from 'fs';
import * as os from 'os';
import * as path from 'path';

import * as db from '#server/db';
import { loadMappings } from '#server/db/mappings';

import { app } from './app';
import {
  addReceiptTransaction,
  ignoreReceipt,
  importReceipts,
  linkAllReceipts,
  linkReceipt,
  listReceipts,
  restoreReceipt,
  unlinkReceipt,
} from './receipts';

beforeEach(async () => {
  await global.emptyDatabase()();
  await loadMappings();
});

let dir: string;
beforeAll(() => {
  dir = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'receipts-'));
});
afterAll(() => {
  nodeFs.rmSync(dir, { recursive: true, force: true });
});

type FileReceipt = {
  id: string;
  date: string;
  payee: string;
  amount: number;
  notes?: string;
  lines: Array<{ amount: number; category?: string; notes?: string }>;
};

async function importFile(receipts: FileReceipt[]) {
  const filepath = path.join(dir, `${Math.random()}.json`);
  nodeFs.writeFileSync(
    filepath,
    JSON.stringify({ format: 'receipt-ingest', version: 1, receipts }),
  );
  return importReceipts({ filepath });
}

const nations: FileReceipt = {
  id: 'nations',
  date: '2026-11-11',
  payee: 'Nations Fresh Foods',
  amount: -1595,
  notes: '#receipt',
  lines: [
    { amount: -1050, category: 'Food' },
    { amount: -545, category: 'Toiletries' },
  ],
};

const fortinos: FileReceipt = {
  id: 'fortinos',
  date: '2026-11-28',
  payee: 'Fortinos',
  amount: -9849,
  notes: '#receipt',
  lines: [
    { amount: -4000, category: 'Food' },
    { amount: -5849, category: 'Food' },
  ],
};

async function prepare() {
  await db.insertAccount({ id: 'visa', name: 'Visa' });
  await db.insertAccount({ id: 'cash', name: 'Cash' });
  await db.insertCategoryGroup({ id: 'spending', name: 'Spending' });
  const food = await db.insertCategory({ name: 'Food', cat_group: 'spending' });
  const toiletries = await db.insertCategory({
    name: 'Toiletries',
    cat_group: 'spending',
  });
  return { food, toiletries };
}

function addBankTransaction(extra: {
  date: string;
  amount: number;
  notes?: string;
  account?: string;
}) {
  return db.insertTransaction({
    account: 'visa',
    imported_id: `bank-${Math.random()}`,
    ...extra,
  });
}

function children(parentId: string) {
  return db.all<{ amount: number; category: string | null }>(
    'SELECT amount, category FROM v_transactions WHERE parent_id = ? ORDER BY sort_order DESC',
    [parentId],
  );
}

describe('importing receipts', () => {
  test('adds them as waiting, and updates waiting ones on re-import', async () => {
    await prepare();
    expect(await importFile([nations])).toEqual({
      added: 1,
      updated: 0,
      unchanged: 0,
    });

    expect(
      await importFile([nations, { ...fortinos, payee: 'Fortino' }]),
    ).toEqual({ added: 1, updated: 0, unchanged: 1 });
    expect(await importFile([fortinos])).toEqual({
      added: 0,
      updated: 1,
      unchanged: 0,
    });

    const receipts = await listReceipts();
    expect(receipts.map(r => [r.id, r.status, r.payee])).toEqual([
      ['fortinos', 'waiting', 'Fortinos'],
      ['nations', 'waiting', 'Nations Fresh Foods'],
    ]);
    // Lines in one category are added up
    expect(receipts[0].lines).toEqual([{ category: 'Food', amount: -9849 }]);
  });

  test('leave linked receipts alone', async () => {
    await prepare();
    const bank = await addBankTransaction({
      date: '2026-11-12',
      amount: -1595,
    });
    await importFile([nations]);
    await linkReceipt({ id: 'nations', transactionId: bank });

    expect(await importFile([{ ...nations, payee: 'Other' }])).toEqual({
      added: 0,
      updated: 0,
      unchanged: 1,
    });
    expect((await listReceipts())[0].payee).toBe('Nations Fresh Foods');
  });
});

describe('listing receipts', () => {
  test('offers transactions with the same amount within a week, closest first', async () => {
    await prepare();
    const near = await addBankTransaction({
      date: '2026-11-12',
      amount: -1595,
    });
    const far = await addBankTransaction({ date: '2026-11-17', amount: -1595 });
    await addBankTransaction({ date: '2026-11-19', amount: -1595 }); // 8 days
    await addBankTransaction({ date: '2026-11-11', amount: -1596 });
    await importFile([nations]);

    const [receipt] = await listReceipts();
    expect(receipt.candidates.map(c => c.id)).toEqual([near, far]);
    expect(receipt.candidates[0]).toMatchObject({
      account_name: 'Visa',
      date: '2026-11-12',
      amount: -1595,
    });
    expect(receipt.auto_linkable).toBe(false);
  });

  test('flags categories the budget does not have', async () => {
    await prepare();
    await importFile([
      {
        ...nations,
        lines: [
          { amount: -1050, category: 'Food' },
          { amount: -545, category: 'Pets' },
        ],
      },
    ]);
    expect((await listReceipts())[0].unknown_categories).toEqual(['Pets']);
  });

  test('a transaction two receipts could take is linked by neither automatically', async () => {
    await prepare();
    await addBankTransaction({ date: '2026-11-12', amount: -1595 });
    await importFile([nations, { ...nations, id: 'nations-2' }]);

    const receipts = await listReceipts();
    expect(receipts.map(r => r.auto_linkable)).toEqual([false, false]);
    expect(await linkAllReceipts()).toBe(0);
  });
});

describe('linking receipts', () => {
  test('splits the transaction by category and keeps its bank data', async () => {
    const { food, toiletries } = await prepare();
    const bank = await addBankTransaction({
      date: '2026-11-12',
      amount: -1595,
      notes: 'groceries',
    });
    await importFile([nations]);

    await linkReceipt({ id: 'nations', transactionId: bank });

    const transaction = await db.getTransaction(bank);
    expect(transaction).toMatchObject({
      is_parent: true,
      category: null,
      notes: 'groceries #receipt',
      date: '2026-11-12',
    });
    expect(transaction.imported_id).toMatch(/^bank-/);
    expect(await children(bank)).toEqual([
      { amount: -1050, category: food },
      { amount: -545, category: toiletries },
    ]);

    const [receipt] = await listReceipts();
    expect(receipt.status).toBe('linked');
    expect(receipt.transaction).toMatchObject({ id: bank, is_parent: true });
    expect(receipt.linked_at).toEqual(expect.any(String));
  });

  test('with one category sets the category instead of splitting', async () => {
    const { food } = await prepare();
    const bank = await addBankTransaction({
      date: '2026-11-28',
      amount: -9849,
    });
    await importFile([fortinos]);

    await linkReceipt({ id: 'fortinos', transactionId: bank });

    expect(await db.getTransaction(bank)).toMatchObject({
      is_parent: false,
      category: food,
      notes: '#receipt',
    });
    expect(await children(bank)).toEqual([]);
  });

  test('link all links receipts with a single candidate', async () => {
    const { food } = await prepare();
    const bank = await addBankTransaction({
      date: '2026-11-29',
      amount: -9849,
    });
    await addBankTransaction({ date: '2026-11-12', amount: -1595 });
    await addBankTransaction({ date: '2026-11-13', amount: -1595 });
    await importFile([fortinos, nations]);

    expect(await linkAllReceipts()).toBe(1);

    const receipts = await listReceipts();
    expect(receipts.map(r => [r.id, r.status])).toEqual([
      ['fortinos', 'linked'],
      ['nations', 'waiting'],
    ]);
    expect((await db.getTransaction(bank)).category).toBe(food);
  });

  test('a linked transaction is no candidate for other receipts', async () => {
    await prepare();
    const bank = await addBankTransaction({
      date: '2026-11-12',
      amount: -1595,
    });
    await importFile([
      nations,
      { ...nations, id: 'other', lines: [{ amount: -1595 }] },
    ]);
    await linkReceipt({ id: 'nations', transactionId: bank });

    const other = (await listReceipts()).find(r => r.id === 'other');
    expect(other?.candidates).toEqual([]);
  });

  test('refuses transactions that are split or have another amount', async () => {
    await prepare();
    const bank = await addBankTransaction({
      date: '2026-11-12',
      amount: -1595,
    });
    const wrong = await addBankTransaction({
      date: '2026-11-12',
      amount: -100,
    });
    await importFile([nations, { ...nations, id: 'again' }]);
    await linkReceipt({ id: 'nations', transactionId: bank });

    await expect(
      linkReceipt({ id: 'again', transactionId: bank }),
    ).rejects.toThrow('split already');
    await expect(
      linkReceipt({ id: 'again', transactionId: wrong }),
    ).rejects.toThrow('amount differs');
  });

  test('a receipt whose transaction was deleted can be linked again', async () => {
    await prepare();
    const bank = await addBankTransaction({
      date: '2026-11-28',
      amount: -9849,
    });
    const replacement = await addBankTransaction({
      date: '2026-11-29',
      amount: -9849,
    });
    await importFile([fortinos]);
    await linkReceipt({ id: 'fortinos', transactionId: bank });
    await db.deleteTransaction({ id: bank });

    expect((await listReceipts())[0].transaction).toBeNull();
    await linkReceipt({ id: 'fortinos', transactionId: replacement });
    expect((await listReceipts())[0].transaction?.id).toBe(replacement);
  });
});

describe('other actions', () => {
  test('add as transaction creates a split transaction and links it', async () => {
    const { food, toiletries } = await prepare();
    await importFile([nations]);

    const id = await addReceiptTransaction({
      id: 'nations',
      accountId: 'cash',
    });

    expect(await db.getTransaction(id)).toMatchObject({
      account: 'cash',
      date: '2026-11-11',
      amount: -1595,
      is_parent: true,
      notes: '#receipt',
    });
    expect(await children(id)).toEqual([
      { amount: -1050, category: food },
      { amount: -545, category: toiletries },
    ]);
    const payee = await db.getPayee((await db.getTransaction(id)).payee);
    expect(payee?.name).toBe('Nations Fresh Foods');
    expect((await listReceipts())[0]).toMatchObject({
      status: 'linked',
      transaction_id: id,
    });
  });

  test('unlink, ignore and restore change only the receipt', async () => {
    await prepare();
    const bank = await addBankTransaction({
      date: '2026-11-28',
      amount: -9849,
    });
    await importFile([fortinos]);
    await linkReceipt({ id: 'fortinos', transactionId: bank });

    await unlinkReceipt({ id: 'fortinos' });
    expect((await listReceipts())[0]).toMatchObject({
      status: 'waiting',
      transaction_id: null,
    });
    // The transaction keeps its category
    expect((await db.getTransaction(bank)).category).not.toBeNull();

    await ignoreReceipt({ id: 'fortinos' });
    expect((await listReceipts())[0].status).toBe('ignored');
    await restoreReceipt({ id: 'fortinos' });
    expect((await listReceipts())[0].status).toBe('waiting');
  });
});

describe('the receipts app', () => {
  test('returns problems with a file instead of failing', async () => {
    await prepare();
    const filepath = path.join(dir, 'old-export.json');
    nodeFs.writeFileSync(
      filepath,
      JSON.stringify({
        format: 'receipt-ingest',
        version: 1,
        receipts: [{ ...nations, id: undefined }],
      }),
    );
    const response = await app.handlers['receipts-import']({ filepath });
    expect(response.result).toBeNull();
    expect(response.error).toMatch(/has no id/);

    expect(
      await app.handlers['receipts-link']({
        id: 'missing',
        transactionId: 'x',
      }),
    ).toEqual({ error: 'No such receipt.', result: null });
  });
});

describe('items', () => {
  test('are kept with their names, and re-importing names a linked receipt', async () => {
    await prepare();
    const bank = await addBankTransaction({
      date: '2026-11-28',
      amount: -9849,
    });
    // An older export, without item names
    await importFile([fortinos]);
    await linkReceipt({ id: 'fortinos', transactionId: bank });

    const named: FileReceipt = {
      ...fortinos,
      lines: [
        { amount: -4000, category: 'Food', notes: 'BREAD' },
        { amount: -5849, category: 'Food', notes: 'CHEESE' },
      ],
    };
    expect(await importFile([named])).toMatchObject({ updated: 1 });

    const [receipt] = await listReceipts();
    expect(receipt.status).toBe('linked');
    expect(receipt.transaction_id).toBe(bank);
    expect(receipt.items).toEqual([
      { name: 'BREAD', category: 'Food', amount: -4000 },
      { name: 'CHEESE', category: 'Food', amount: -5849 },
    ]);
    expect(receipt.lines).toEqual([{ category: 'Food', amount: -9849 }]);

    // Different categories would change what linking applied: left alone
    expect(
      await importFile([
        { ...named, lines: [{ amount: -9849, category: 'Toiletries' }] },
      ]),
    ).toMatchObject({ updated: 0, unchanged: 1 });
  });
});

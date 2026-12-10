import { createApp } from '#server/app';
import { mutator } from '#server/mutators';
import { undoable } from '#server/undo';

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

export type ReceiptsHandlers = {
  'receipts-list': typeof listReceipts;
  'receipts-import': typeof importReceipts;
  'receipts-link': typeof linkReceipt;
  'receipts-link-all': typeof linkAllReceipts;
  'receipts-add-transaction': typeof addReceiptTransaction;
  'receipts-unlink': typeof unlinkReceipt;
  'receipts-ignore': typeof ignoreReceipt;
  'receipts-restore': typeof restoreReceipt;
};

export const app = createApp<ReceiptsHandlers>();
app.method('receipts-list', listReceipts);
app.method('receipts-import', mutator(undoable(importReceipts)));
app.method('receipts-link', mutator(undoable(linkReceipt)));
app.method('receipts-link-all', mutator(undoable(linkAllReceipts)));
app.method(
  'receipts-add-transaction',
  mutator(undoable(addReceiptTransaction)),
);
app.method('receipts-unlink', mutator(undoable(unlinkReceipt)));
app.method('receipts-ignore', mutator(undoable(ignoreReceipt)));
app.method('receipts-restore', mutator(undoable(restoreReceipt)));

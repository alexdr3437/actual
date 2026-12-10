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
  ReceiptError,
  restoreReceipt,
  unlinkReceipt,
} from './receipts';

/** What a receipts action returns: its result, or why it could not be done */
export type ReceiptResult<T> =
  | { error: null; result: T }
  | { error: string; result: null };

/**
 * Turns a ReceiptError into a returned message, so the page can show it;
 * a thrown error would only show "Something internally went wrong".
 */
function returnErrors<Args, T>(
  action: (args: Args) => Promise<T>,
): (args: Args) => Promise<ReceiptResult<T>> {
  return async (args: Args) => {
    try {
      return { error: null, result: await action(args) };
    } catch (error) {
      if (error instanceof ReceiptError) {
        return { error: error.message, result: null };
      }
      throw error;
    }
  };
}

const importAction = returnErrors(importReceipts);
const linkAction = returnErrors(linkReceipt);
const linkAllAction = returnErrors(linkAllReceipts);
const addTransactionAction = returnErrors(addReceiptTransaction);
const unlinkAction = returnErrors(unlinkReceipt);
const ignoreAction = returnErrors(ignoreReceipt);
const restoreAction = returnErrors(restoreReceipt);

export type ReceiptsHandlers = {
  'receipts-list': typeof listReceipts;
  'receipts-import': typeof importAction;
  'receipts-link': typeof linkAction;
  'receipts-link-all': typeof linkAllAction;
  'receipts-add-transaction': typeof addTransactionAction;
  'receipts-unlink': typeof unlinkAction;
  'receipts-ignore': typeof ignoreAction;
  'receipts-restore': typeof restoreAction;
};

export const app = createApp<ReceiptsHandlers>();
app.method('receipts-list', listReceipts);
app.method('receipts-import', mutator(undoable(importAction)));
app.method('receipts-link', mutator(undoable(linkAction)));
app.method('receipts-link-all', mutator(undoable(linkAllAction)));
app.method('receipts-add-transaction', mutator(undoable(addTransactionAction)));
app.method('receipts-unlink', mutator(undoable(unlinkAction)));
app.method('receipts-ignore', mutator(undoable(ignoreAction)));
app.method('receipts-restore', mutator(undoable(restoreAction)));

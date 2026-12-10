BEGIN TRANSACTION;

-- Receipts imported from receipt-ingest, and the transaction each is linked to
CREATE TABLE IF NOT EXISTS receipts
  (id TEXT PRIMARY KEY,
   date INTEGER,
   payee TEXT,
   amount INTEGER,
   notes TEXT,
   lines TEXT,
   status TEXT DEFAULT 'waiting',
   transaction_id TEXT,
   linked_at TEXT,
   imported_at TEXT,
   tombstone INTEGER DEFAULT 0);

COMMIT;

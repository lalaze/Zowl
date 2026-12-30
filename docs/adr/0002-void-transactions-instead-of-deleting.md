# Void transactions instead of physically deleting them

Ordinary transaction deletion means voiding: append a terminal revision and exclude the transaction from current lists, statistics, and deduplication while retaining identity, provenance, and history. Physical deletion is reserved for account deletion or explicit permanent erasure. Voiding preserves explanations for disappearing financial facts without affecting the active ledger or preventing new posting. Queries, statistics, and duplicate detection must consistently exclude voided records, with a separate physical-erasure path for privacy.

The unique index on platform transaction IDs therefore covers only transactions that are not voided. A statement row whose payment was voided is posted again by default, and its review row says that it was voided before. That note is computed when the review is read, so it also covers a void after the upload. For a generic statement, whose IDs can start again, it needs the same amount and time as well as the same ID.

## Going back from migration 0025

The migration replaces one index and changes no row. A server from before it runs on the new schema, so a code rollback needs no schema change. To restore the old index as well, stop the server, back up the database and run:

```sql
BEGIN;
DROP INDEX `transactions_user_source_platform_id_unique`;
CREATE UNIQUE INDEX `transactions_user_source_platform_id_unique` ON `transactions` (`user_id`,`source`,`platform_transaction_id`) WHERE "transactions"."platform_transaction_id" is not null;
DELETE FROM `__drizzle_migrations` WHERE `created_at` = 1798655947172;
COMMIT;
```

`CREATE UNIQUE INDEX` fails, and `ROLLBACK` then leaves everything as it was, as soon as one user has two transactions with the same source and platform ID. That happens when a voided payment has been posted again. The old index then needs the ID removed from the voided copies first, inside the same transaction. That update cannot be undone from the column itself, but the revisions keep the ID in their provenance:

```sql
UPDATE transactions SET platform_transaction_id = NULL
WHERE voided_at IS NOT NULL AND platform_transaction_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM transactions AS other WHERE other.id <> transactions.id
    AND other.user_id = transactions.user_id AND other.source = transactions.source
    AND other.platform_transaction_id = transactions.platform_transaction_id);
```

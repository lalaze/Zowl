# Generate fixed expenses when the ledger is read

A recurring expense describes a schedule. Only the user can authorize a new transaction.
The home and import counts, fixed expense page and list API run the same synchronization
in one SQLite transaction. A scheduler would require a separate process on self-hosted installations.
The next read catches up every due period using the owner's calendar. Creation, schedule changes
and resumption start from today. Short months clamp the day without changing the rule.

This is a narrow exception to [ADR-0015](0015-read-only-api-tokens.md). A GET or HEAD with a
read-only token can materialize due dates, advance the cursor and associate existing payments.
It cannot create or change a ledger transaction, edit a rule or make a review decision for the user.

## Why store each occurrence

Computing dates alone loses skips, undo decisions and the identity of a retried confirmation.
Each rule and date has one occurrence. Pending entries use the current rule fields. Edits advance
their review versions. Posting and settlement commit together, and a unique index prevents a
payment from settling two dates. Archiving drops pending dates and retains settled history.

## Payments can arrive in either order

When the payment comes first, consider active CNY expenses within three calendar days on either
side, excluding payments already used. Auto-link only a single same-amount match whose normalized
merchant equals the nonempty payee. A variable amount allows payee suggestions only. Undo disables
auto-linking for that occurrence. Posting rechecks the matches the user acknowledged.

When the occurrence comes first, Ledger records its provenance and keeps the manual transaction
source for older clients. The posting time is local noon or the current instant if earlier that day.
A later expense of the same amount and currency within 84 hours of the active posting requires
duplicate review even when the merchant differs. This elapsed-time window spans three days on
either side of noon. Exact and nearby checks take precedence. Other recurring posts skip this
extra check so two different bills can cost the same.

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

The amount the user enters can differ from the rule, or the rule can have none. Posting therefore
also looks for payments of the entered amount in the same window, whatever the merchant. A payment
the user has not seen stops the posting with `EXPENSE_CHANGED`. The occurrence keeps the entered
amount, so every later read lists that payment as a match, the user can link it or record the expense
separately, and installed apps that only reload the list after a 409 can answer too. The version does
not change, because no reviewed fact did. Editing the rule clears the entered amount. An entered
amount never links a payment automatically.

When the occurrence comes first, Ledger records its provenance and keeps the manual transaction
source for older clients. The posting time is local noon or the current instant if earlier that day.
A later expense of the same amount and currency requires review if its date falls within three
calendar days before or after the active posting in the owner's ledger time zone, even when the
merchant differs. Exact and nearby checks take precedence. Recurring posts and their amendments
exclude payments already settling other occurrences. Recording separately overrides only an
acknowledged possible duplicate. Amending a transaction without changing its type, amount,
currency or time skips the three-day check and keeps the other duplicate checks.

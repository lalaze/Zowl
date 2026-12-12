# Give automated readers revocable, read-only API tokens

A budget bot needs ongoing access to its owner's ledger. A login session expires and also lets the
holder post, amend, and void transactions. A separate credential lets the operator grant read access
and revoke it without signing anyone out.

## Decision

The operator issues a named token for an existing account through the
[container CLI](../docker-deployment.md#manage-read-only-api-tokens). The token starts with
`zowl_pat_` followed by 32 random bytes encoded as base64url. The CLI prints it once. SQLite stores
its SHA-256 hash, owner, name, ID, creation time, and optional revocation time.

Only the `Authorization: Bearer` header can authenticate an API token. Each lookup checks revocation
and the owner's current account status. A revoked token or a disabled owner gets the same 401 as an
invalid session on a protected read. Re-enabling the owner restores access for unrevoked tokens.
Deleting the account deletes its tokens. Tokens have no expiry and survive logout and password changes.

Next.js runs `src/proxy.ts` on every path, including pages that accept Server Actions. For a bearer
with the token prefix, the proxy returns `403 READ_ONLY_TOKEN` for every method except GET and HEAD
before dispatch. The decision requires no database lookup, so it applies even to an invalid token.

## Consequences

The token resolves to the same user as a login session. Existing ownership and role checks apply.
It can read everything its owner can GET, including transactions, captures, settings, stored statements,
and screenshots. An administrator's token also reaches admin GET endpoints such as the account list.
There are no per-endpoint scopes.

The boundary depends on GET and HEAD remaining free of writes. We audited the API GET handlers and
their service calls when adding tokens. Keep mutations out of read handlers and page rendering.
A new read endpoint automatically becomes available to tokens whose owners can access it.

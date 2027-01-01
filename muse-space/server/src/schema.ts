// This Space stores no server-side data at all.
//
// In particular it never stores anyone's money-tracker personal API token
// (PAT): not the owner's, not a collaborator's, not in the browser either.
// The page is a pure guide; each person keeps their PAT in their own Muse
// Secure Vault as a custom connector (custom.money-tracker) and their own
// Muse does the bookkeeping. Migration 0005 dropped the old `connection`
// table (and every PAT row in it) for good.

export {};

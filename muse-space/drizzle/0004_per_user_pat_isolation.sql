CREATE TABLE connection_per_user (
  identity_key TEXT PRIMARY KEY,
  pat TEXT,
  needs_reconnect INTEGER NOT NULL DEFAULT 0,
  connected_at INTEGER,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO connection_per_user (identity_key, pat, needs_reconnect, connected_at, updated_at)
SELECT 'owner', pat, needs_reconnect, connected_at, updated_at FROM connection WHERE id = 1;
--> statement-breakpoint
DROP TABLE connection;
--> statement-breakpoint
ALTER TABLE connection_per_user RENAME TO connection;

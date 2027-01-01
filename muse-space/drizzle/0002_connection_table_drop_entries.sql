DROP TABLE entry_details;
--> statement-breakpoint
DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE connection (
  id INTEGER PRIMARY KEY,
  jwt TEXT,
  email TEXT,
  name TEXT,
  avatar TEXT,
  client_id TEXT,
  needs_relogin INTEGER NOT NULL DEFAULT 0,
  connected_at INTEGER,
  updated_at INTEGER NOT NULL
);

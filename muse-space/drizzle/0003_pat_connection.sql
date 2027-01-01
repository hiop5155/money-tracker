ALTER TABLE connection ADD COLUMN pat TEXT;
--> statement-breakpoint
ALTER TABLE connection DROP COLUMN jwt;
--> statement-breakpoint
ALTER TABLE connection DROP COLUMN email;
--> statement-breakpoint
ALTER TABLE connection DROP COLUMN name;
--> statement-breakpoint
ALTER TABLE connection DROP COLUMN avatar;
--> statement-breakpoint
ALTER TABLE connection DROP COLUMN client_id;
--> statement-breakpoint
ALTER TABLE connection RENAME COLUMN needs_relogin TO needs_reconnect;

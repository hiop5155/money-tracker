PRAGMA secure_delete = ON;
--> statement-breakpoint
CREATE TABLE _pat_wipe (x BLOB);
--> statement-breakpoint
INSERT INTO _pat_wipe (x) VALUES (zeroblob(262144));
--> statement-breakpoint
DROP TABLE _pat_wipe;

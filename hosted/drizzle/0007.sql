CREATE TABLE IF NOT EXISTS linked_charges (
 charge TEXT PRIMARY KEY, customer TEXT NOT NULL, created INTEGER NOT NULL, body TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS linked_customer ON linked_charges(customer,created);

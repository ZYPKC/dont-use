CREATE TABLE service (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, body TEXT NOT NULL);
--> statement-breakpoint
CREATE TABLE trips (id TEXT PRIMARY KEY, owner TEXT NOT NULL, pickup INTEGER NOT NULL, body TEXT NOT NULL);
--> statement-breakpoint
CREATE INDEX trips_owner ON trips(owner);

CREATE TABLE IF NOT EXISTS profiles (id TEXT PRIMARY KEY, body TEXT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS rates (id TEXT PRIMARY KEY, cents INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS trips_time ON trips(pickup);

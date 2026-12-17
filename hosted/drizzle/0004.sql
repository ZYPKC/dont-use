CREATE TABLE IF NOT EXISTS sms_events (
  id TEXT PRIMARY KEY, trip TEXT NOT NULL, phone TEXT NOT NULL,
  created INTEGER NOT NULL, expires INTEGER NOT NULL, body TEXT NOT NULL,
  state TEXT NOT NULL, sid TEXT UNIQUE, error TEXT, attempts INTEGER DEFAULT 0, retry INTEGER DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS sms_wait ON sms_events(state,retry,expires);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS sms_phone ON sms_events(phone,created);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS sms_preferences (phone TEXT PRIMARY KEY, stopped INTEGER NOT NULL, updated INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS sms_received (sid TEXT PRIMARY KEY, phone TEXT NOT NULL, created INTEGER NOT NULL, trip TEXT, body TEXT);


CREATE TABLE IF NOT EXISTS user_subscriptions (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','disabled')),
  token TEXT UNIQUE,
  request_note TEXT NOT NULL DEFAULT '' CHECK(length(request_note)<=500),
  review_note TEXT NOT NULL DEFAULT '' CHECK(length(review_note)<=500),
  created TEXT NOT NULL,
  updated TEXT NOT NULL,
  reviewed_at TEXT,
  CHECK((status='approved' AND token IS NOT NULL) OR (status<>'approved' AND token IS NULL))
);

CREATE INDEX IF NOT EXISTS user_subscriptions_status_updated ON user_subscriptions(status,updated);

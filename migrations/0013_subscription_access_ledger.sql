CREATE TABLE IF NOT EXISTS user_subscription_access_events (
  revision INTEGER PRIMARY KEY AUTOINCREMENT,
  schema_version INTEGER NOT NULL CHECK(schema_version=1),
  user_id TEXT NOT NULL CHECK(length(user_id) BETWEEN 1 AND 128),
  event_code TEXT NOT NULL CHECK(event_code IN ('requested','reapplied','approved','rejected','disabled','rotated')),
  previous_status TEXT CHECK(previous_status IS NULL OR previous_status IN ('pending','approved','rejected','disabled')),
  status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','disabled')),
  actor_id TEXT NOT NULL CHECK(length(actor_id) BETWEEN 1 AND 128),
  actor_role TEXT NOT NULL CHECK(actor_role IN ('user','admin')),
  occurred_at TEXT NOT NULL CHECK(length(occurred_at)=19),
  CHECK(
    (event_code='requested' AND previous_status IS NULL AND status='pending' AND actor_role='user') OR
    (event_code='reapplied' AND previous_status IN ('rejected','disabled') AND status='pending' AND actor_role='user') OR
    (event_code='approved' AND previous_status='pending' AND status='approved' AND actor_role='admin') OR
    (event_code='rejected' AND previous_status='pending' AND status='rejected' AND actor_role='admin') OR
    (event_code='disabled' AND previous_status='approved' AND status='disabled' AND actor_role='admin') OR
    (event_code='rotated' AND previous_status='approved' AND status='approved' AND actor_role='user')
  )
);

CREATE INDEX IF NOT EXISTS user_subscription_access_events_user_revision
  ON user_subscription_access_events(user_id, revision DESC);
CREATE INDEX IF NOT EXISTS user_subscription_access_events_code_revision
  ON user_subscription_access_events(event_code, revision DESC);

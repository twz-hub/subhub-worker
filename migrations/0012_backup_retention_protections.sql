CREATE TABLE backup_protection_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  revision INTEGER NOT NULL CHECK(revision BETWEEN 0 AND 9007199254740991)
);
INSERT INTO backup_protection_state(singleton,revision) VALUES(1,0);

CREATE TABLE backup_protections (
  name TEXT PRIMARY KEY NOT NULL REFERENCES backups(name) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
  protected_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  content_sha256 TEXT NOT NULL CHECK(length(content_sha256)=64 AND content_sha256 NOT GLOB '*[^a-f0-9]*'),
  CHECK(expires_at > protected_at)
);
CREATE INDEX backup_protections_expiry_idx ON backup_protections(expires_at);

CREATE TRIGGER backup_protections_revision_insert
AFTER INSERT ON backup_protections
BEGIN
  UPDATE backup_protection_state SET revision=revision+1 WHERE singleton=1;
END;
CREATE TRIGGER backup_protections_revision_update
AFTER UPDATE ON backup_protections
BEGIN
  UPDATE backup_protection_state SET revision=revision+1 WHERE singleton=1;
END;
CREATE TRIGGER backup_protections_revision_delete
AFTER DELETE ON backup_protections
BEGIN
  UPDATE backup_protection_state SET revision=revision+1 WHERE singleton=1;
END;

UPDATE sessions
SET expires_at = created_at + INTERVAL 30 DAY
WHERE expires_at IS NULL OR expires_at > created_at + INTERVAL 30 DAY;

ALTER TABLE sessions MODIFY expires_at DATETIME(3) NOT NULL;

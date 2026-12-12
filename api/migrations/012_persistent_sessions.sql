ALTER TABLE sessions MODIFY expires_at DATETIME(3) NULL;
UPDATE sessions SET expires_at = NULL WHERE expires_at > UTC_TIMESTAMP(3);

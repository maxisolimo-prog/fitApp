ALTER TABLE users
  MODIFY password_hash VARCHAR(255) NULL,
  ADD COLUMN google_subject VARBINARY(255) NULL,
  ADD UNIQUE KEY uq_users_google_subject (google_subject);

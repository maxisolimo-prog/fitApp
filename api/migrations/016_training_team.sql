CREATE TABLE IF NOT EXISTS training_invites (
  trainer_id BIGINT UNSIGNED NOT NULL,
  student_email VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  token_hash BINARY(32) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  PRIMARY KEY (trainer_id, student_email),
  UNIQUE KEY uq_training_invite_token (token_hash),
  KEY ix_training_invite_expiration (expires_at),
  CONSTRAINT fk_training_invite_trainer FOREIGN KEY (trainer_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS training_links (
  trainer_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  share_weight BOOLEAN NOT NULL DEFAULT FALSE,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (trainer_id, student_id),
  KEY ix_training_link_student (student_id, trainer_id),
  CONSTRAINT fk_training_link_trainer FOREIGN KEY (trainer_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_training_link_student FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS training_assignments (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
  trainer_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  title VARCHAR(100) NOT NULL,
  definition JSON NOT NULL,
  created_at DATETIME(3) NOT NULL,
  KEY ix_training_assignment_trainer (trainer_id, student_id, created_at),
  KEY ix_training_assignment_student (student_id, created_at),
  CONSTRAINT fk_training_assignment_link FOREIGN KEY (trainer_id, student_id)
    REFERENCES training_links(trainer_id, student_id) ON DELETE CASCADE
) ENGINE=InnoDB;

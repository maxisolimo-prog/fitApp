CREATE TABLE IF NOT EXISTS coach_memory (
  user_id BIGINT UNSIGNED PRIMARY KEY,
  version BIGINT UNSIGNED NOT NULL DEFAULT 0,
  content MEDIUMTEXT NULL,
  expires DATETIME(3) NULL,
  INDEX (expires),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS coach_feedback (
  user_id BIGINT UNSIGNED NOT NULL,
  workout_id VARBINARY(100) NOT NULL,
  day DATE NOT NULL,
  effort VARCHAR(16) NOT NULL,
  minutes INT NULL,
  PRIMARY KEY (user_id,workout_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS coach_policies (
  trainer_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  routine_id VARBINARY(100) NOT NULL,
  version INT NOT NULL,
  definition TEXT NOT NULL,
  PRIMARY KEY (trainer_id,student_id,routine_id),
  FOREIGN KEY (trainer_id,student_id) REFERENCES training_links(trainer_id,student_id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS coach_reviews (
  id CHAR(36) CHARACTER SET ascii PRIMARY KEY,
  trainer_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  actor_id BIGINT UNSIGNED NOT NULL,
  revision BIGINT UNSIGNED NOT NULL,
  version INT NOT NULL,
  state VARCHAR(20) NOT NULL,
  proposal TEXT NOT NULL,
  audit TEXT NOT NULL,
  changed DATETIME(3) NOT NULL,
  FOREIGN KEY (trainer_id,student_id) REFERENCES training_links(trainer_id,student_id) ON DELETE CASCADE
) ENGINE=InnoDB;

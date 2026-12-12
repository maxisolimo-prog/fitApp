ALTER TABLE users ADD COLUMN previous_weeks JSON NULL;
ALTER TABLE workouts ADD COLUMN is_partial BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE training_assignments ADD COLUMN accepted_at DATETIME(3) NULL;

-- For existing saved plans the actual acceptance time is unknown. Start measuring now.
UPDATE training_assignments a JOIN routines r
  ON r.user_id = a.student_id AND r.id = CONCAT('asignada-', a.id, '-1')
  SET a.accepted_at = UTC_TIMESTAMP(3) WHERE a.accepted_at IS NULL;

CREATE TABLE IF NOT EXISTS training_questions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  trainer_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  workout_id VARBINARY(400) NOT NULL,
  routine_name VARCHAR(100) NOT NULL,
  finished_at DATETIME(3) NOT NULL,
  question VARCHAR(1000) NOT NULL,
  reply VARCHAR(1000) NULL,
  created_at DATETIME(3) NOT NULL,
  answered_at DATETIME(3) NULL,
  KEY ix_questions_student (student_id, created_at),
  CONSTRAINT fk_question_link FOREIGN KEY (trainer_id, student_id)
    REFERENCES training_links(trainer_id, student_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Los enlaces sin destinatario tienen email NULL y se consumen una sola vez.
-- La clave única conserva el reemplazo de invitaciones dirigidas al mismo email.
ALTER TABLE training_invites
  DROP PRIMARY KEY,
  DROP INDEX uq_training_invite_token,
  MODIFY student_email VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
  ADD PRIMARY KEY (token_hash),
  ADD UNIQUE KEY uq_training_invite_email (trainer_id, student_email);

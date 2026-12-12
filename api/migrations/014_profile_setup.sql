ALTER TABLE users
  ADD COLUMN height_cm DOUBLE NULL AFTER weight,
  ADD COLUMN setup_stage ENUM('week','done') NULL AFTER height_cm;

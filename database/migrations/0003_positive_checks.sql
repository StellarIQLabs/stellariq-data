DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'campaigns_id_positive') THEN
    ALTER TABLE campaigns ADD CONSTRAINT campaigns_id_positive CHECK (id > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'campaigns_goal_positive') THEN
    ALTER TABLE campaigns ADD CONSTRAINT campaigns_goal_positive CHECK (goal > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'donations_amount_positive') THEN
    ALTER TABLE donations ADD CONSTRAINT donations_amount_positive CHECK (amount > 0);
  END IF;
END
$$;

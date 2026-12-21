ALTER TABLE campaigns ADD CONSTRAINT campaigns_id_positive CHECK (id > 0);
ALTER TABLE campaigns ADD CONSTRAINT campaigns_goal_positive CHECK (goal > 0);
ALTER TABLE donations ADD CONSTRAINT donations_amount_positive CHECK (amount > 0);

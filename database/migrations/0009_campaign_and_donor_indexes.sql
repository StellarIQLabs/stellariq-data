-- Open campaign listings ordered by deadline, and distinct donor counts per campaign.
CREATE INDEX IF NOT EXISTS campaigns_open_deadline_idx ON campaigns (open, deadline);
CREATE INDEX IF NOT EXISTS donations_campaign_donor_idx ON donations (campaign_id, donor);

ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS donor_count BIGINT NOT NULL DEFAULT 0;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS donation_count BIGINT NOT NULL DEFAULT 0;

WITH counts AS (
  SELECT
    campaign_id,
    COUNT(*) AS donation_count,
    COUNT(DISTINCT donor) AS donor_count
  FROM donations
  GROUP BY campaign_id
)
UPDATE campaigns
SET
  donor_count = counts.donor_count,
  donation_count = counts.donation_count,
  updated_at = NOW()
FROM counts
WHERE campaigns.id = counts.campaign_id;

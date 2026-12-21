-- Campaign ids are contract u32 values, so they need PostgreSQL BIGINT.
ALTER TABLE donations DROP CONSTRAINT donations_campaign_id_fkey;
ALTER TABLE campaigns ALTER COLUMN id TYPE BIGINT;
ALTER TABLE donations ALTER COLUMN campaign_id TYPE BIGINT;
ALTER TABLE donations ADD CONSTRAINT donations_campaign_id_fkey
  FOREIGN KEY (campaign_id) REFERENCES campaigns (id);

-- NOLOGIN keeps this as a privilege role. Grant it to a dedicated login used
-- by the history API after provisioning that login outside the migration.
DO $$
BEGIN
  CREATE ROLE stellariq_reader NOLOGIN;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;
GRANT USAGE ON SCHEMA public TO stellariq_reader;
GRANT SELECT ON TABLE campaigns, donations TO stellariq_reader;

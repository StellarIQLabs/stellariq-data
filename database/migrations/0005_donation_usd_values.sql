-- Historical native-XLM donation valuations; no market data is a normal null.
ALTER TABLE donations ADD COLUMN IF NOT EXISTS usd_value NUMERIC;
ALTER TABLE donations ADD COLUMN IF NOT EXISTS price_source TEXT;

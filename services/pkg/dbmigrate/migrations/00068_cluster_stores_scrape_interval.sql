-- +goose Up
-- How often a metrics store's series are scraped; empty reads as 15s. The release before names its columns, so it
-- reads and writes the table as it did and leaves this one alone.
ALTER TABLE cluster_stores ADD COLUMN IF NOT EXISTS scrape_interval TEXT;

-- +goose Down
ALTER TABLE cluster_stores DROP COLUMN IF EXISTS scrape_interval;

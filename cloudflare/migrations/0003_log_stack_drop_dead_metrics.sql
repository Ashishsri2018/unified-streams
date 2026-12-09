-- error.stack was set by the gateway logger but dropped by ingest.
ALTER TABLE log_events ADD COLUMN error_stack TEXT;

-- Dead schema: provider_metrics_1m / fleet_metrics_1m are written by nothing.
DROP TABLE IF EXISTS provider_metrics_1m;
DROP TABLE IF EXISTS fleet_metrics_1m;

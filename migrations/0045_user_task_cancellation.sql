-- Add a terminal cancellation marker without rebuilding either Tasks table.
ALTER TABLE user_tasks ADD COLUMN cancelled_at INTEGER;

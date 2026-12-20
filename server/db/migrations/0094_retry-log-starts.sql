ALTER TABLE `run_steps` ADD `replaced_by_retry` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `runs` ADD `retry_log_starts` text DEFAULT '[]' NOT NULL;
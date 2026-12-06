ALTER TABLE `projects` ADD `security_min_severity` text;--> statement-breakpoint
ALTER TABLE `projects` ADD `security_npm` integer;--> statement-breakpoint
ALTER TABLE `projects` ADD `security_npm_dir` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `settings` ADD `security_min_severity` text DEFAULT 'high' NOT NULL;--> statement-breakpoint
ALTER TABLE `settings` ADD `security_npm` integer DEFAULT false NOT NULL;
CREATE TABLE `agent_config` (
	`id` integer PRIMARY KEY NOT NULL,
	`source` text DEFAULT 'knecht' NOT NULL,
	`repo` text,
	`branch` text,
	`dir` text DEFAULT '' NOT NULL,
	`revision` text,
	`error` text
);
--> statement-breakpoint
CREATE TABLE `agent_config_files` (
	`path` text PRIMARY KEY NOT NULL,
	`content` blob NOT NULL
);

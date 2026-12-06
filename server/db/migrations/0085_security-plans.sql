CREATE TABLE `security_plans` (
	`project_id` integer PRIMARY KEY NOT NULL,
	`key` text NOT NULL,
	`plan` text NOT NULL,
	`planned_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);

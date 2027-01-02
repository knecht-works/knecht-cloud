CREATE TABLE `knecht_notes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`knecht_id` integer NOT NULL,
	`text` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`knecht_id`) REFERENCES `knechte`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `knecht_notes_knecht_id_idx` ON `knecht_notes` (`knecht_id`);
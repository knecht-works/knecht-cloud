ALTER TABLE `knecht_notes` ADD `origin` text;--> statement-breakpoint
ALTER TABLE `knecht_notes` ADD `project_id` integer REFERENCES projects(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `knecht_notes` ADD `session_id` integer REFERENCES sessions(id) ON DELETE set null;
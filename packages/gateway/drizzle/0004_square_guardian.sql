CREATE TABLE `device_skill_setting` (
	`device_id` text NOT NULL,
	`skill_name` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`device_id`, `skill_name`),
	FOREIGN KEY (`device_id`) REFERENCES `device`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `device_skill_setting_device_id_idx` ON `device_skill_setting` (`device_id`);
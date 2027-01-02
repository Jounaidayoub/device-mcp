CREATE TABLE `device_mcp_setting` (
	`device_id` text NOT NULL,
	`server_name` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`device_id`, `server_name`),
	FOREIGN KEY (`device_id`) REFERENCES `device`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `device_mcp_setting_device_id_idx` ON `device_mcp_setting` (`device_id`);
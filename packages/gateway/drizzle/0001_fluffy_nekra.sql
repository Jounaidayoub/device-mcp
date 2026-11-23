ALTER TABLE `device` ADD `active` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `device` ADD `revoked_at` integer;--> statement-breakpoint
CREATE INDEX `device_owner_id_idx` ON `device` (`owner_id`);
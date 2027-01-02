import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { user } from "./auth-schema";

export const devices = sqliteTable(
  "device",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    platform: text("platform").notNull(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (table) => [index("device_owner_id_idx").on(table.ownerId)],
);

export const deviceMcpSettings = sqliteTable(
  "device_mcp_setting",
  {
    deviceId: text("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    serverName: text("server_name").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.deviceId, table.serverName] }),
    index("device_mcp_setting_device_id_idx").on(table.deviceId),
  ],
);

export const deviceSkillSettings = sqliteTable(
  "device_skill_setting",
  {
    deviceId: text("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    skillName: text("skill_name").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.deviceId, table.skillName] }),
    index("device_skill_setting_device_id_idx").on(table.deviceId),
  ],
);

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Single-player game: one save slot (id = 1) holding the whole character
// state as JSON. The client owns the game rules; the server only persists.
export const saveState = sqliteTable("save_state", {
  id: integer("id").primaryKey(),
  data: text("data").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

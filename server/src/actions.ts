import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

const SAVE_ID = 1;

export const Actions = {
  getSave: defineAction({
    description: "Loads the single-player character save, or null when no character exists yet.",
    request: z.object({}),
    response: z.object({ data: z.string().nullable() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.saveState)
        .where(eq(schema.saveState.id, SAVE_ID))
        .limit(1);
      return { data: rows[0]?.data ?? null };
    },
  }),

  putSave: defineAction({
    description: "Stores the single-player character save (whole game state as JSON).",
    request: z.object({ data: z.string().min(2).max(200_000) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.saveState)
        .values({ id: SAVE_ID, data: args.data, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: schema.saveState.id,
          set: { data: args.data, updatedAt: new Date() },
        });
      return { ok: true };
    },
  }),

  resetSave: defineAction({
    description: "Deletes the character save so a new character can be created.",
    request: z.object({}),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.saveState).where(eq(schema.saveState.id, SAVE_ID));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;

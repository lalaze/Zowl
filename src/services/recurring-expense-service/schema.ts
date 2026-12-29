import { z } from "zod";
import { decimalToMinor } from "@/lib/money";

const version = z.number().int().positive();
const categoryId = z.string().trim().min(1).max(80).nullable();
const fields = z.object({
  name: z.string().trim().min(1).max(120),
  merchantName: z.string().trim().min(1).max(120).nullable(),
  amountMinor: z.number().int().positive().nullable(),
  categoryId,
  cadence: z.enum(["monthly", "yearly"]),
  dayOfMonth: z.number().int().min(1).max(31),
  monthOfYear: z.number().int().min(1).max(12).nullable(),
});
export const ruleSchema = fields.refine(
  (input) => (input.cadence === "monthly") === (input.monthOfYear === null),
);
export const changeSchema = fields.partial().extend({ version, paused: z.boolean().optional() }).strict();
export const versionSchema = z.object({ version });
export const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip"), version }),
  z.object({ action: z.literal("reopen"), version }),
  z.object({ action: z.literal("link"), version, transactionId: z.string().min(1) }),
  z.object({
    action: z.literal("post"), version,
    amount: z.string().trim().regex(/^\d{1,13}(\.\d{1,2})?$/).pipe(z.string().transform((s) => decimalToMinor(s))).pipe(z.number().positive()).optional(),
    date: z.iso.date(),
    categoryId: categoryId.optional(),
    acknowledgedTransactionIds: z.array(z.string()).default([]),
  }),
]);

import "dotenv/config";

import { parseArgs } from "node:util";

import { eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "../src/db/client";
import { users } from "../src/db/schema";
import { createApiTokenStore } from "../src/lib/auth/api-token-store";

const nonempty = z.string().trim().min(1);
const email = nonempty.toLowerCase();
const commandSchema = z.discriminatedUnion("command", [
  z.strictObject({ command: z.literal("create"), email, name: nonempty }),
  z.strictObject({ command: z.literal("list"), email }),
  z.strictObject({ command: z.literal("revoke"), id: nonempty }),
]);

function run([command, ...args]: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      email: { type: "string" },
      name: { type: "string" },
      id: { type: "string" },
    },
  });
  const input = commandSchema.safeParse({ command, ...values });
  if (!input.success) {
    throw new Error(`Usage: npx tsx scripts/api-token.ts
  create --email <email> --name <name>
  list --email <email>
  revoke --id <id>`);
  }

  const tokens = createApiTokenStore(db);
  if (input.data.command === "revoke") {
    if (!tokens.revoke(input.data.id)) {
      throw new Error("Token not found or already revoked");
    }
    return "Token revoked";
  }

  const user = db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, input.data.email))
    .get();
  if (!user) throw new Error("Account not found");
  if (input.data.command === "list") {
    return JSON.stringify(tokens.list(user.id), null, 2);
  }
  return tokens.issue(user.id, input.data.name).token;
}

try {
  console.log(run(process.argv.slice(2)));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

import { getPrismaClient } from "@narriflow/db/client";

/** The request's database. Every admin read and write goes through it. */
export function database() {
  const prisma = getPrismaClient();
  if (!prisma) throw new Error("DATABASE_URL is required for the admin dashboard");
  return prisma;
}

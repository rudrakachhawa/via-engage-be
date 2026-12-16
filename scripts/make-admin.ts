/**
 * Give a user the ADMIN role (or take it away with --remove).
 * The user must have signed in once so their row exists.
 *
 *   npx tsx scripts/make-admin.ts you@example.com
 *   npx tsx scripts/make-admin.ts you@example.com --remove
 */
import "dotenv/config";
import prisma from "../config/prisma";

async function main() {
    const email = process.argv[2];
    const remove = process.argv.includes("--remove");
    if (!email) {
        console.error("Usage: npx tsx scripts/make-admin.ts <email> [--remove]");
        process.exit(1);
    }
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
        console.error(`No user with email ${email}. Sign in to the app once first.`);
        process.exit(1);
    }
    await prisma.user.update({ where: { id: user.id }, data: { role: remove ? "USER" : "ADMIN" } });
    console.log(`${email} is now ${remove ? "USER" : "ADMIN"}.`);
}

main().finally(() => prisma.$disconnect());

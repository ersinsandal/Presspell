import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as typeof globalThis & { presspellPrisma?: PrismaClient };
export const prisma = globalForPrisma.presspellPrisma ?? new PrismaClient();
if (process.env.NODE_ENV !== 'production') globalForPrisma.presspellPrisma = prisma;
export { Prisma, PrismaClient } from '@prisma/client';

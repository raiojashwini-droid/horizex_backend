import { PrismaClient, Role } from '@prisma/client';
import bcrypt from 'bcrypt';

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Starting database seeding for Horizex Property Pro...');

  // 1. Create Default Master Company (required for user/tenant context)
  const company = await prisma.company.upsert({
    where: { code: 'HRZX' },
    update: {},
    create: {
      name: 'Horizex Real Estate Corp',
      code: 'HRZX',
      contactEmail: 'admin@horizex.com',
      contactPhone: '+1 (514) 555-0199',
      taxNumber: 'QC-12345678-RT0001',
    },
  });
  console.log(`✅ Company provisioned: ${company.name} (${company.id})`);

  // 2. Create Master Super Admin User
  const passwordHash = await bcrypt.hash('Admin@123456', 10);
  const superAdmin = await prisma.user.upsert({
    where: { email: 'admin@horizex.com' },
    update: {
      passwordHash,
      role: Role.ADMIN,
      isActive: true,
    },
    create: {
      companyId: company.id,
      email: 'admin@horizex.com',
      passwordHash,
      firstName: 'Admin',
      lastName: 'Administrator',
      phone: '+1 (514) 555-0100',
      role: Role.ADMIN,
    },
  });
  console.log(`✅ Super Admin created: ${superAdmin.email} (Password: Admin@123456)`);

  // 3. Seed Tenant & Owner Users
  const userPasswordHash = await bcrypt.hash('123456', 10);
  const tenantUser = await prisma.user.upsert({
    where: { email: 'tenant@property.com' },
    update: { passwordHash: userPasswordHash, role: Role.TENANT, isActive: true },
    create: {
      email: 'tenant@property.com',
      passwordHash: userPasswordHash,
      firstName: 'Demo',
      lastName: 'Tenant',
      role: Role.TENANT,
      phone: '+1 (514) 555-0191',
      companyId: company.id,
      isActive: true,
    },
  });

  await prisma.tenant.upsert({
    where: { email: 'tenant@property.com' },
    update: { isActive: true },
    create: {
      id: tenantUser.id,
      companyId: company.id,
      firstName: 'Demo',
      lastName: 'Tenant',
      email: 'tenant@property.com',
      phone: '+1 (514) 555-0191',
      isActive: true,
    },
  });

  await prisma.user.upsert({
    where: { email: 'owner@property.com' },
    update: { passwordHash: userPasswordHash, role: Role.OWNER, isActive: true },
    create: {
      email: 'owner@property.com',
      passwordHash: userPasswordHash,
      firstName: 'Demo',
      lastName: 'Owner',
      role: Role.OWNER,
      phone: '+1 (514) 555-0192',
      companyId: company.id,
      isActive: true,
    },
  });
  console.log('✅ Tenant & Owner seeded (tenant@property.com, owner@property.com / 123456).');

  console.log('🎉 Seeding successfully completed!');
}

main()
  .catch((e) => {
    console.error('❌ Seeding error:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });


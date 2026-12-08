const { PrismaClient } = require('@prisma/client');
const { hashPassword } = require('../dist/auth/password');

async function main() {
  const email = process.argv[2]?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (
    !email ||
    email.length > 255 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    throw new Error(
      'Provide the administrator email address as the first argument.',
    );
  }
  if (!password || password.length < 15 || password.length > 128) {
    throw new Error(
      'Set ADMIN_PASSWORD to a unique password of 15 to 128 characters.',
    );
  }
  const database = new PrismaClient();
  try {
    const result = await database.user.create({
      data: {
        email,
        firstName: 'System',
        lastName: 'Administrator',
        passwordHash: await hashPassword(password),
        role: { connect: { name: 'Administrator' } },
      },
      select: { id: true, email: true },
    });
    console.log('Created administrator:', result.email, result.id);
  } finally {
    await database.$disconnect();
  }
}

main().catch((error) => {
  console.error(
    error.code === 'P2002'
      ? 'An account already uses that email.'
      : error.message,
  );
  process.exitCode = 1;
});

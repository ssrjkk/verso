import "dotenv/config";
import { assertSeedAllowed, DEMO_ADMIN_EMAIL, DEMO_PASSWORD } from "../src/lib/demo-access";
import { prisma } from "../src/lib/prisma";
import { createCredentialUser, UserAlreadyExistsError } from "../src/lib/user-provisioning";

// Демо-сид создаёт пользователей с общеизвестным паролем. На проде это
// захват админки, поэтому запуск требует осознанного SEED_ALLOW=1.
assertSeedAllowed();

const USERS: Array<{ name: string; email: string; password: string; role: "ADMIN" | "MANAGER" | "VIEWER" }> = [
  { name: "Test Admin", email: DEMO_ADMIN_EMAIL, password: DEMO_PASSWORD, role: "ADMIN" },
  { name: "Editor", email: "editor@verso.dev", password: DEMO_PASSWORD, role: "MANAGER" },
  { name: "Viewer", email: "viewer@verso.dev", password: DEMO_PASSWORD, role: "VIEWER" },
];

const STAGES = [
  { id: "stage-draft", name: "Черновик", order: 0, color: "#8b8fa3", targetState: "DRAFT" },
  { id: "stage-review", name: "На ревью", order: 1, color: "#f5a524", targetState: "IN_REVIEW" },
  { id: "stage-published", name: "Опубликовано", order: 2, color: "#17c964", targetState: "PUBLISHED" },
  { id: "stage-archived", name: "Архив", order: 3, color: "#f97316", targetState: "ARCHIVED" },
];

const COLLECTIONS = [
  { name: "Страницы", slug: "pages", description: "Лендинги и страницы конструктора" },
  { name: "Статьи", slug: "posts", description: "Блог и новости" },
  { name: "Кейсы", slug: "cases", description: "Подборка работ и кейсов" },
];

async function ensureUser(u: (typeof USERS)[number]) {
  try {
    // Доверенное создание в обход HTTP-гейта ALLOW_SIGNUP: seed запускается
    // только локально/на throwaway-стенде под SEED_ALLOW=1. Пароль хэшируется
    // тем же scrypt, что и у Better Auth, поэтому вход работает как обычно.
    await createCredentialUser(prisma, {
      name: u.name,
      email: u.email,
      password: u.password,
      role: u.role,
    });
    console.log(`created: ${u.email}`);
  } catch (e) {
    if (!(e instanceof UserAlreadyExistsError)) throw e;
    // Роль выставляем ТОЛЬКО при создании: повторный сид не должен
    // затирать вручную изменённые роли (иначе разжалование откатывается).
    console.log(`exists (keep role): ${u.email}`);
    await prisma.user.update({
      where: { email: u.email },
      data: { name: u.name, emailVerified: true },
    });
  }
}

async function main() {
  for (const u of USERS) {
    await ensureUser(u);
  }

  for (const s of STAGES) {
    await prisma.workflowStage.upsert({
      where: { id: s.id },
      create: s,
      update: { name: s.name, order: s.order, color: s.color, targetState: s.targetState },
    });
  }

  for (const c of COLLECTIONS) {
    await prisma.collection.upsert({
      where: { slug: c.slug },
      create: c,
      update: {},
    });
  }

  console.log("seed ok");
}

main()
  .then(async () => {
    await prisma.$disconnect();
    process.exit(0);
  })
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });

import "dotenv/config";
import { createPrismaClient } from "../src/lib/prisma-client";
import {
  createCredentialUser,
  MAX_NAME_LENGTH,
  ProvisioningValidationError,
  UserAlreadyExistsError,
} from "../src/lib/user-provisioning";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "../src/lib/password-policy";

/**
 * `npm run admin:create` — создание администратора в обход HTTP-регистрации.
 *
 * Нужен для первичного bootstrap: с безопасным дефолтом ALLOW_SIGNUP=false
 * публичная подписка закрыта, и первый ADMIN появляется только здесь.
 * Также используется, чтобы добавить ещё одного администратора или
 * восстановить доступ, если все админы потеряли пароль.
 *
 * Запуск:
 *   npm run admin:create -- --email owner@example.com --name Owner
 *   ADMIN_EMAIL=owner@example.com ADMIN_PASSWORD='...' npm run admin:create
 *
 * Пароль можно передать через --password или ADMIN_PASSWORD; аргументы
 * командной строки видны в истории shell, поэтому предпочтительнее env или
 * ввод в защищённой сессии.
 */

const USAGE = `Использование:
  npm run admin:create -- --email <email> --password <password> [--name <name>]
  ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run admin:create

Требования к паролю: от ${MIN_PASSWORD_LENGTH} до ${MAX_PASSWORD_LENGTH} символов.
Имя: до ${MAX_NAME_LENGTH} символов; по умолчанию — часть email до @.
`;

type Field = "email" | "password" | "name";
interface Args {
  email?: string;
  password?: string;
  name?: string;
  help?: boolean;
}

function parseArgs(argv: string[]): Args {
  const out: Args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      out.help = true;
      continue;
    }
    if (arg === "--") continue;
    const match = /^--(email|password|name)(?:=(.*))?$/.exec(arg);
    if (!match) throw new Error(`Неизвестный аргумент: ${arg}`);
    const field = match[1] as Field;
    let value = match[2];
    if (value === undefined) {
      i += 1;
      if (i >= argv.length) throw new Error(`Не указано значение для --${field}`);
      value = argv[i];
    }
    out[field] = value;
  }
  return out;
}

function writeOut(text: string): void {
  process.stdout.write(text);
}

function writeErr(text: string): void {
  process.stderr.write(text);
}

async function main(): Promise<number> {
  let args: Args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    writeErr(`${e instanceof Error ? e.message : String(e)}\n\n${USAGE}`);
    return 2;
  }
  if (args.help) {
    writeOut(USAGE);
    return 0;
  }

  const email = args.email ?? process.env.ADMIN_EMAIL;
  const password = args.password ?? process.env.ADMIN_PASSWORD;
  const name = args.name ?? process.env.ADMIN_NAME;
  if (!email || !password) {
    writeErr(`Нужны --email и --password (или ADMIN_EMAIL и ADMIN_PASSWORD).\n\n${USAGE}`);
    return 2;
  }

  const prisma = createPrismaClient();
  try {
    const user = await createCredentialUser(prisma, { email, password, name, role: "ADMIN" });
    writeOut(`ADMIN создан: ${user.email} (${user.id})\n`);
    return 0;
  } catch (e) {
    if (e instanceof ProvisioningValidationError || e instanceof UserAlreadyExistsError) {
      writeErr(`${e.message}\n`);
      return 1;
    }
    throw e;
  } finally {
    await prisma.$disconnect();
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    writeErr(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exitCode = 1;
  },
);

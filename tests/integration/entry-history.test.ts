import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "@/lib/prisma-client";
import { appRouter } from "@/server/routers/_app";

vi.mock("@/lib/webhook-outbox", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/webhook-outbox")>();
  return { ...actual, kickWebhookDrain: vi.fn() };
});

let dir = "";
let prisma: PrismaClient;
const user = { id: "editor", name: "Editor", email: "editor@test.dev", role: "ADMIN" as const };

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "verso-entry-history-"));
  const dbFile = path.join(dir, "test.db").replace(/\\/g, "/");
  fs.closeSync(fs.openSync(dbFile, "a"));
  execSync("npx prisma migrate deploy", {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: `file:${dbFile}` },
    stdio: "pipe",
  });
  prisma = createPrismaClient(`file:${dbFile}`);
  await prisma.user.create({ data: user });
}, 180000);

afterAll(async () => {
  await prisma?.$disconnect();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

it("keeps an accurate revision history through builder edits, tags, rollback and publishing", async () => {
  const cms = appRouter.createCaller({ prisma, session: null, user });
  const collection = await cms.collection.create({ name: "Pages" });
  const entry = await cms.entry.create({ collectionId: collection.id, title: "Landing" });
  await cms.block.upsertMany({
    entryId: entry.id,
    blocks: [{ type: "HERO", order: 0, propsJson: '{"title":"Original"}' }],
  });
  await cms.entry.setTags({ entryId: entry.id, tags: ["news"] });
  const original = await cms.entry.get({ id: entry.id });
  expect(original?.revisions).toHaveLength(3);
  const target = original!.revisions[0];

  await cms.entry.setTags({ entryId: entry.id, tags: [" news ", "news"] });
  expect(await prisma.revision.count({ where: { entryId: entry.id } })).toBe(3);

  await cms.entry.update({ id: entry.id, title: "Changed", slug: "changed" });
  // Another page claims the former slug. Rollback must disambiguate it and
  // record the slug that was actually restored rather than the old snapshot.
  await cms.entry.create({ collectionId: collection.id, title: "Landing" });
  await cms.block.upsertMany({ entryId: entry.id, blocks: [] });
  await cms.entry.setTags({ entryId: entry.id, tags: ["other"] });
  await cms.entry.restoreRevision({ entryId: entry.id, revisionId: target.id });

  const restored = await cms.entry.get({ id: entry.id });
  expect(restored).toMatchObject({ title: "Landing", slug: "landing-2" });
  const snapshot = JSON.parse(restored!.revisions[0].snapshotJson);
  expect(snapshot.entry.slug).toBe(restored!.slug);
  expect(snapshot.tags).toEqual(["news"]);
  expect(snapshot.blocks).toEqual(JSON.parse(JSON.stringify(restored!.blocks)));
  expect(JSON.parse(restored!.blocks[0].propsJson).title).toBe("Original");

  const published = await cms.entry.publish({ id: entry.id });
  expect(published.status).toBe("PUBLISHED");
  const before = await prisma.revision.count({ where: { entryId: entry.id } });
  await cms.entry.publish({ id: entry.id });
  expect(await prisma.revision.count({ where: { entryId: entry.id } })).toBe(before);
});

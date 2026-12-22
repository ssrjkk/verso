import { describe, expect, it } from "vitest";
import { reconcileSavedBlockIds } from "@/lib/block-ids";

type Block = { cid: string; id?: string; title: string };

function block(cid: string, id?: string): Block {
  return { cid, id, title: cid };
}

describe("reconcileSavedBlockIds", () => {
  it("перестановка во время запроса не путает id: соответствие по cid", () => {
    // На сервер ушло a,b,c; пока ждали ответ, пользователь переставил c,a,b.
    const current = [block("c"), block("a"), block("b")];
    const merged = reconcileSavedBlockIds(current, ["a", "b", "c"], ["s1", "s2", "s3"]);

    expect(merged.map((b) => [b.cid, b.id])).toEqual([
      ["c", "s3"],
      ["a", "s1"],
      ["b", "s2"],
    ]);
  });

  it("блок, добавленный во время запроса, остаётся без серверного id", () => {
    const current = [block("a"), block("new")];
    const merged = reconcileSavedBlockIds(current, ["a"], ["s1"]);
    expect(merged).toEqual([block("a", "s1"), block("new")]);
  });

  it("пустой ответ не стирает уже известные id", () => {
    const current = [block("a", "old")];
    expect(reconcileSavedBlockIds(current, ["a"], [undefined])).toEqual([block("a", "old")]);
  });
});

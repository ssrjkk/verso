import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Providers, createQueryClient } from "@/app/providers";

describe("Providers", () => {
  it("оборачивает дерево trpc + react-query и рендерит детей", () => {
    const html = renderToStaticMarkup(
      <Providers>
        <span data-testid="child">дочерний узел</span>
      </Providers>,
    );

    expect(html).toContain("дочерний узел");
  });

  it("не повторяет 4xx и держит свежие данные при навигации", () => {
    const client = createQueryClient();
    const options = client.getDefaultOptions().queries;
    expect(options?.staleTime).toBe(30_000);

    const retry = options?.retry as (count: number, error: unknown) => boolean;
    expect(retry(0, { data: { code: "FORBIDDEN" } })).toBe(false);
    expect(retry(0, { data: { code: "INTERNAL_SERVER_ERROR" } })).toBe(true);
    expect(retry(2, new Error("network"))).toBe(false);
  });
});

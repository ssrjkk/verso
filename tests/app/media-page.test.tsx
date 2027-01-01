// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => {
  const state: { data: { user?: { id?: string; role?: string } } | null } = { data: null };
  return { state };
});

vi.mock("@/trpc/client", () => import("../helpers/trpc-mock").then((m) => ({ trpc: m.trpc })));
vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: mocks.state.data, isPending: false }),
}));

import {
  mutation,
  queryArgs,
  queryRefetch,
  resetTrpcMock,
  setMutation,
  setQuery,
  utilsMock,
} from "../helpers/trpc-mock";
import MediaPage from "@/app/(dashboard)/media/page";
import { labelInName } from "../helpers/label-in-name";

const ADMIN = { user: { id: "u-admin", role: "ADMIN" } };
const MANAGER = { user: { id: "u-mgr", role: "MANAGER" } };
const VIEWER = { user: { id: "u-vwr", role: "VIEWER" } };

const asUser = (user: typeof MANAGER | null) => {
  mocks.state.data = user;
};

const IMG = {
  id: "m1",
  filename: "oblogka.png",
  url: "/uploads/blog/oblogka.png",
  mimeType: "image/png",
  folder: "blog",
  sizeBytes: 2048,
  altText: "Обложка выпуска",
};
const PDF = {
  id: "m2",
  filename: "otchet.pdf",
  url: "/uploads/products/otchet.pdf",
  mimeType: "application/pdf",
  folder: "products",
  sizeBytes: 500,
  altText: "",
};
const ALT_IMG = "Alt-текст для oblogka.png";
const STATS = { total: 2, totalBytes: 2548, image: 1, pdf: 1, video: 0 };

function ready() {
  setQuery("media.list", { data: [IMG, PDF] });
  setQuery("media.stats", { data: STATS });
}

beforeEach(() => {
  resetTrpcMock();
  asUser(ADMIN);
  ready();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("медиатека: роли", () => {
  it("наблюдатель не видит медиатеку: только пояснение", () => {
    asUser(VIEWER);
    render(<MediaPage />);
    expect(screen.getByText(/Медиатека доступна редакторам/)).toBeTruthy();
    expect(screen.queryByLabelText("Загрузить файлы")).toBeNull();
    expect(screen.queryByLabelText(ALT_IMG)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Удалить/ })).toBeNull();
  });

  it("редактор правит alt и грузит, но не удаляет", () => {
    asUser(MANAGER);
    render(<MediaPage />);
    expect(screen.queryByText(/доступна редакторам/)).toBeNull();
    expect((screen.getByLabelText("Загрузить файлы") as HTMLInputElement).disabled).toBe(false);
    expect(screen.getByLabelText(ALT_IMG).hasAttribute("disabled")).toBe(false);
    expect(screen.queryByRole("button", { name: /^Удалить/ })).toBeNull();
  });

  it("администратор видит удаление", () => {
    render(<MediaPage />);
    expect(screen.getByRole("button", { name: "Удалить oblogka.png" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Удалить otchet.pdf" })).toBeTruthy();
  });
});

describe("медиатека: состояния", () => {
  it("пока список грузится — шесть каркасов, а не пустая сетка", () => {
    setQuery("media.list", { isPending: true, data: undefined });
    const { container } = render(<MediaPage />);
    expect(container.querySelectorAll(".skeleton")).toHaveLength(6);
    expect(screen.queryByText("Ничего не найдено")).toBeNull();
  });

  it("ошибка списка — честный баннер с повтором", () => {
    setQuery("media.list", { isError: true, error: new Error("503") });
    render(<MediaPage />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Не удалось загрузить медиатеку: 503");
    fireEvent.click(within(alert).getByRole("button", { name: "Повторить" }));
    expect(queryRefetch("media.list")).toHaveBeenCalled();
  });

  it("статистика пересчитана в человекочитаемые байты", () => {
    render(<MediaPage />);
    const line = screen.getByText(/Всего файлов/).textContent ?? "";
    expect(line).toContain("Всего файлов: 2");
    expect(line).toContain("2.5 КБ");
    expect(line).toContain("image 1");
    expect(line).toContain("video 0");
  });

  it("не-картинки подписаны типом, а не битой miniature", () => {
    render(<MediaPage />);
    expect(screen.getByText("PDF")).toBeTruthy();
    expect(screen.getByAltText("Обложка выпуска")).toBeTruthy();
    expect(screen.getByText("blog · 2.0 КБ")).toBeTruthy();
    expect(screen.getByText("products · 500 Б")).toBeTruthy();
    expect(screen.getByText("otchet.pdf").getAttribute("title")).toBe("otchet.pdf");
  });

  it("пустой результат отличается от пустого фильтра", () => {
    setQuery("media.list", { data: [] });
    render(<MediaPage />);
    expect(screen.getByText("Ничего не найдено")).toBeTruthy();

    cleanup();
    ready();
    render(<MediaPage />);
    fireEvent.change(screen.getByLabelText("Тип файла"), { target: { value: "video" } });
    expect(screen.getByText("Нет файлов выбранного типа")).toBeTruthy();
    expect(screen.queryByText("Ничего не найдено")).toBeNull();
  });
});

describe("медиатека: фильтры", () => {
  it("фильтр по типу работает на клиенте и не дёргает сервер", () => {
    render(<MediaPage />);
    const calls = () => (queryArgs("media.list") ?? [{}])[0];
    fireEvent.change(screen.getByLabelText("Тип файла"), { target: { value: "pdf" } });
    expect(screen.queryByAltText("Обложка выпуска")).toBeNull();
    expect(screen.getByText("otchet.pdf")).toBeTruthy();
    expect(calls()).toEqual({ folder: undefined, search: undefined, limit: 200 });
  });

  it("папка уходит в запрос, «Все папки» — undefined", () => {
    render(<MediaPage />);
    fireEvent.change(screen.getByLabelText("Папка"), { target: { value: "blog" } });
    expect(queryArgs("media.list")?.[0]).toEqual({ folder: "blog", search: undefined, limit: 200 });
    fireEvent.change(screen.getByLabelText("Папка"), { target: { value: "all" } });
    expect(queryArgs("media.list")?.[0]).toEqual({ folder: undefined, search: undefined, limit: 200 });
  });

  it("поиск уходит на сервер как search", async () => {
    render(<MediaPage />);
    fireEvent.change(screen.getByLabelText("Поиск"), { target: { value: "otchet" } });
    await waitFor(() =>
      expect(queryArgs("media.list")?.[0]).toEqual({ folder: undefined, search: "otchet", limit: 200 }),
    );
  });

  it("неполная страница предлагает показать ещё и поднимает limit", () => {
    setQuery("media.list", { data: [IMG] });
    setQuery("media.stats", { data: { ...STATS, total: 5 } });
    render(<MediaPage />);
    expect(screen.getByText("Показано 1 из 5")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Показать ещё" }));
    expect(queryArgs("media.list")?.[0]).toMatchObject({ limit: 400 });
  });
});

describe("медиатека: alt-текст", () => {
  it("без изменения поля запрос на сервер не уходит", () => {
    render(<MediaPage />);
    fireEvent.blur(screen.getByLabelText(ALT_IMG));
    expect(mutation("media.updateAlt").mutate).not.toHaveBeenCalled();
  });

  it("изменение сохраняется на blur, а не на каждое нажатие", () => {
    render(<MediaPage />);
    const alt = screen.getByLabelText(ALT_IMG);
    fireEvent.change(alt, { target: { value: "Логотип" } });
    expect(mutation("media.updateAlt").mutate).not.toHaveBeenCalled();
    fireEvent.blur(alt);
    expect(mutation("media.updateAlt").mutate).toHaveBeenCalledWith({ id: "m1", altText: "Логотип" });
    expect(utilsMock("media.list.invalidate")).toHaveBeenCalled();
  });
});

describe("медиатека: загрузка", () => {
  function mockFetch(handler: (...args: unknown[]) => Response | Promise<Response>) {
    const fn = vi.fn(handler);
    vi.stubGlobal("fetch", fn);
    return fn;
  }

  it("файл уходит на /api/upload с папкой и alt, после успеха сетка инвалидируется", async () => {
    const fn = mockFetch(() => Response.json({ asset: { id: "test-asset" } }, { status: 201 }));
    render(<MediaPage />);
    fireEvent.change(screen.getByLabelText("Alt-текст для загрузки"), { target: { value: "новая картинка" } });
    fireEvent.change(screen.getByLabelText("Папка загрузки"), { target: { value: "og" } });
    const input = screen.getByLabelText("Загрузить файлы") as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["aaa"], "promo.png", { type: "image/png" })] } });
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(1));
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/upload");
    expect(init.method).toBe("POST");
    const form = init.body as FormData;
    expect(form.get("folder")).toBe("og");
    expect(form.get("altText")).toBe("новая картинка");
    expect((form.get("file") as File).name).toBe("promo.png");
    await waitFor(() => expect(utilsMock("media.list.invalidate")).toHaveBeenCalled());
    expect(utilsMock("media.stats.invalidate")).toHaveBeenCalled();
    await waitFor(() => expect(input.value).toBe(""));
  });

  it("несколько файлов грузятся по очереди", async () => {
    const fn = mockFetch(() => Response.json({ asset: { id: "test-asset" } }, { status: 201 }));
    render(<MediaPage />);
    fireEvent.change(screen.getByLabelText("Загрузить файлы"), {
      target: {
        files: [
          new File(["1"], "a.png", { type: "image/png" }),
          new File(["2"], "b.pdf", { type: "application/pdf" }),
        ],
      },
    });
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(2));
    const folders = fn.mock.calls.map((c) => ((c[1] as RequestInit).body as FormData).get("folder"));
    expect(folders).toEqual(["root", "root"]);
  });

  it("серверная ошибка загрузки показана человеку, а не проглочена", async () => {
    mockFetch(() => Response.json({ error: "Файл больше 10 МБ" }, { status: 413 }));
    render(<MediaPage />);
    fireEvent.change(screen.getByLabelText("Загрузить файлы"), {
      target: { files: [new File(["x"], "big.png", { type: "image/png" })] },
    });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Файл больше 10 МБ");
    expect(screen.queryByText("Загрузка…")).toBeNull();
    expect(utilsMock("media.list.invalidate")).not.toHaveBeenCalled();
  });


  it("reports partial success, uploads later files, and retries only the rejected file", async () => {
    const attempts: string[] = [];
    let rejectB = true;
    const fn = mockFetch((_url, init) => {
      const file = ((init as RequestInit).body as FormData).get("file") as File;
      attempts.push(file.name);
      return file.name === "b.pdf" && rejectB
        ? Response.json({ error: "Rejected by server" }, { status: 413 })
        : Response.json({ asset: { id: "test-asset" } }, { status: 201 });
    });
    render(<MediaPage />);
    const user = userEvent.setup();
    const input = screen.getByLabelText("Загрузить файлы") as HTMLInputElement;
    const a = new File(["a"], "a.png", { type: "image/png" });
    const b = new File(["b"], "b.pdf", { type: "application/pdf" });
    const c = new File(["c"], "c.png", { type: "image/png" });
    await user.upload(input, [a, b, c]);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Загружено: 2 из 3");
    expect(alert.textContent).toContain("b.pdf");
    expect(alert.textContent).toContain("Rejected by server");
    expect(attempts).toEqual(["a.png", "b.pdf", "c.png"]);
    expect(utilsMock("media.list.invalidate")).toHaveBeenCalledTimes(1);
    expect(utilsMock("media.stats.invalidate")).toHaveBeenCalledTimes(1);
    expect(input.value).toBe("");
    rejectB = false;
    await user.upload(input, [b]);
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(attempts).toEqual(["a.png", "b.pdf", "c.png", "b.pdf"]);
  });

  it.each(["network rejection", "gateway failure", "invalid success response", "missing asset confirmation", "empty asset id", "unexpected success status"])(
    "distinguishes %s from an HTTP rejection, refreshes after an uncertain result and never auto-retries",
    async (uncertainResult) => {
      const attempts: string[] = [];
      mockFetch((_url, init) => {
        const name = (((init as RequestInit).body as FormData).get("file") as File).name;
        attempts.push(name);
        if (name !== "lost.png") return Response.json({ error: "Refused" }, { status: 400 });
        if (uncertainResult === "gateway failure") return Response.json({ error: "Bad gateway" }, { status: 502 });
        if (uncertainResult === "invalid success response") return new Response("Not JSON", { status: 201 });
        if (uncertainResult === "missing asset confirmation") return Response.json({ error: "Proxy misroute" }, { status: 201 });
        if (uncertainResult === "empty asset id") return Response.json({ asset: { id: "" } }, { status: 201 });
        if (uncertainResult === "unexpected success status") return Response.json({ asset: { id: "test-asset" } }, { status: 200 });
        return Promise.reject(new Error("Lost response"));
      });
      render(<MediaPage />);
      const input = screen.getByLabelText("Загрузить файлы") as HTMLInputElement;
      await userEvent.upload(input, [
        new File(["a"], "lost.png", { type: "image/png" }),
        new File(["b"], "rejected.png", { type: "image/png" }),
      ]);
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("Загружено: 0 из 2");
      expect(alert.textContent).toContain("Не подтверждено");
      expect(alert.textContent).toContain("lost.png");
      expect(alert.textContent).toContain("Проверьте медиатеку");
      expect(alert.textContent).toContain("rejected.png");
      expect(alert.textContent).toContain("Refused");
      expect(attempts).toEqual(["lost.png", "rejected.png"]);
      expect(utilsMock("media.list.invalidate")).toHaveBeenCalledTimes(1);
      expect(utilsMock("media.stats.invalidate")).toHaveBeenCalledTimes(1);
      expect(input.value).toBe("");
    },
  );

  it("all rejected batches or empty selections do not invalidate or hide errors", async () => {
    const fn = mockFetch(() => Response.json({ error: "Refused" }, { status: 400 }));
    render(<MediaPage />);
    const input = screen.getByLabelText("Загрузить файлы") as HTMLInputElement;
    fireEvent.change(input, { target: { files: [] } });
    expect(fn).not.toHaveBeenCalled();
    const user = userEvent.setup();
    const a = new File(["a"], "a.png", { type: "image/png" });
    const b = new File(["b"], "b.pdf", { type: "application/pdf" });
    await user.upload(input, [a, b]);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Загружено: 0 из 2");
    expect(alert.textContent).toContain("a.png");
    expect(alert.textContent).toContain("b.pdf");
    expect(fn).toHaveBeenCalledTimes(2);
    expect(input.value).toBe("");
    expect(utilsMock("media.list.invalidate")).not.toHaveBeenCalled();
    expect(utilsMock("media.stats.invalidate")).not.toHaveBeenCalled();
    await user.upload(input, [a, b]);
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(4));
  });

  it("failed refresh does not misreport a successful upload as a failed upload", async () => {
    const fn = mockFetch(() => Response.json({ asset: { id: "test-asset" } }, { status: 201 }));
    utilsMock("media.list.invalidate").mockRejectedValue(new Error("Refresh failed"));
    render(<MediaPage />);
    const input = screen.getByLabelText("Загрузить файлы") as HTMLInputElement;
    await userEvent.upload(input, new File(["a"], "a.png", { type: "image/png" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Загружено: 1 из 1");
    expect(alert.textContent).toContain("Не удалось обновить медиатеку");
    expect(fn).toHaveBeenCalledTimes(1);
    expect(utilsMock("media.stats.invalidate")).toHaveBeenCalled();
    expect(input.value).toBe("");
  });

  it("на время загрузки состояние видно", async () => {
    let release: (r: Response) => void = () => {};
    mockFetch(() => new Promise<Response>((res) => (release = res)));
    render(<MediaPage />);
    fireEvent.change(screen.getByLabelText("Загрузить файлы"), {
      target: { files: [new File(["x"], "a.png", { type: "image/png" })] },
    });
    await waitFor(() => expect(screen.getByText("Загрузка…")).toBeTruthy());
    release(Response.json({ asset: { id: "test-asset" } }, { status: 201 }));
    await waitFor(() => expect(screen.getByText(/max 10MB/)).toBeTruthy());
  });
});

describe("медиатека: удаление", () => {
  it("клик только открывает подтверждение, файл удаляется после согласия", () => {
    render(<MediaPage />);
    fireEvent.click(screen.getByRole("button", { name: "Удалить oblogka.png" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("будет удалён с диска");
    expect(dialog.textContent).toContain("восстановить файл нельзя");
    expect(mutation("media.remove").mutate).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Удалить файл" }));
    expect(mutation("media.remove").mutate).toHaveBeenCalledWith({ id: "m1" });
  });

  it("отмена ничего не удаляет", () => {
    render(<MediaPage />);
    fireEvent.click(screen.getByRole("button", { name: "Удалить otchet.pdf" }));
    fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect(mutation("media.remove").mutate).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("ошибка удаления остаётся в диалоге и не закрывает его", () => {
    setMutation("media.remove", { error: new Error("файл занят"), isError: true });
    const { rerender } = render(<MediaPage />);
    fireEvent.click(screen.getByRole("button", { name: "Удалить otchet.pdf" }));
    fireEvent.click(screen.getByRole("button", { name: "Удалить файл" }));
    rerender(<MediaPage />);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("alert").textContent).toContain("файл занят");
  });

  it("пока удаление идёт, диалог не закрыть и кнопка не нажать", () => {
    const { rerender } = render(<MediaPage />);
    fireEvent.click(screen.getByRole("button", { name: "Удалить otchet.pdf" }));
    setMutation("media.remove", { isPending: true });
    rerender(<MediaPage />);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Выполняется…" }).hasAttribute("disabled")).toBe(true);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("медиатека: доступное имя содержит видимую метку (WCAG 2.5.3)", () => {
  it("ни одна подпись на кнопке не противоречит её aria-label", () => {
    render(<MediaPage />);
    const { checked, offenders } = labelInName(screen.getAllByRole("button"));
    // На странице два кнопочных действия с текстом: «Удалить» для каждого файла
    // (фильтр типа — select, загрузка — label+input), поэтому порог два.
    expect(checked).toBeGreaterThanOrEqual(2);
    expect(offenders).toEqual([]);
  });
});

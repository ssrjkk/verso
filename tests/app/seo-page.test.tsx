// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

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
  queryRefetch,
  resetTrpcMock,
  setMutation,
  setQuery,
  utilsMock,
} from "../helpers/trpc-mock";
import SeoPage from "@/app/(dashboard)/seo/page";
import { labelInName } from "../helpers/label-in-name";

const ADMIN = { user: { id: "u-admin", role: "ADMIN" } };
const MANAGER = { user: { id: "u-mgr", role: "MANAGER" } };
const VIEWER = { user: { id: "u-vwr", role: "VIEWER" } };

const asUser = (user: typeof MANAGER | null) => {
  mocks.state.data = user;
};

const REDIR_ON = {
  id: "r1",
  fromPath: "/old-news",
  toPath: "/news",
  statusCode: 301,
  isActive: true,
  hits: 42,
};
const REDIR_OFF = {
  id: "r2",
  fromPath: "/staryj",
  toPath: "/old",
  statusCode: 302,
  isActive: false,
  hits: 0,
};

function ready() {
  setQuery("seo.redirects", { data: [REDIR_ON, REDIR_OFF] });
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

describe("seo: роли", () => {
  it("наблюдатель видит список, но не создаёт и не переключает", () => {
    // upsertRedirect/toggleRedirect — editorProcedure, removeRedirect —
    // adminProcedure (content.ts:242-280).
    asUser(VIEWER);
    render(<SeoPage />);
    expect(screen.getByText(/Редиректы создаёт редактор/)).toBeTruthy();
    expect(screen.queryByLabelText("Старый путь")).toBeNull();
    expect(screen.queryByRole("button", { name: "Добавить" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^(Выключить|Включить) / })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Удалить редирект/ })).toBeNull();
    // список при этом остаётся читаемым
    expect(screen.getByText("/old-news → /news")).toBeTruthy();
  });

  it("редактор создаёт и переключает, но не удаляет", () => {
    asUser(MANAGER);
    render(<SeoPage />);
    expect(screen.getByLabelText("Старый путь")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Выключить /old-news" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Включить /staryj" })).toBeTruthy();
    // видимая подпись «Выкл»/«Вкл» входит в доступное имя — Label in Name (2.5.3)
    expect(screen.getByRole("button", { name: "Выключить /old-news" }).textContent).toBe("Выкл");
    expect(screen.queryByRole("button", { name: /^Удалить редирект/ })).toBeNull();
  });

  it("администратор видит удаление", () => {
    render(<SeoPage />);
    expect(screen.getByRole("button", { name: "Удалить редирект /old-news" })).toBeTruthy();
  });
});

describe("seo: создание редиректа", () => {
  it("пустые поля блокируют кнопку", () => {
    render(<SeoPage />);
    expect(screen.getByRole("button", { name: "Добавить" }).hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByLabelText("Старый путь"), { target: { value: "/a" } });
    expect(screen.getByRole("button", { name: "Добавить" }).hasAttribute("disabled")).toBe(true);
    expect(mutation("seo.upsertRedirect").mutate).not.toHaveBeenCalled();
  });

  it("кириллический slug не проходит валидацию и объясняет причину", () => {
    render(<SeoPage />);
    fireEvent.change(screen.getByLabelText("Старый путь"), { target: { value: "/Новости-компании" } });
    fireEvent.change(screen.getByLabelText("Новый путь"), { target: { value: "/news" } });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("невалиден");
    expect(screen.getByRole("button", { name: "Добавить" }).hasAttribute("disabled")).toBe(true);
  });

  it("отправляется обрезанное значение и выбранный код", () => {
    render(<SeoPage />);
    fireEvent.change(screen.getByLabelText("Старый путь"), { target: { value: "  /old-page  " } });
    fireEvent.change(screen.getByLabelText("Новый путь"), { target: { value: " /blog/old " } });
    fireEvent.change(screen.getByLabelText("Код статуса"), { target: { value: "302" } });
    fireEvent.click(screen.getByRole("button", { name: "Добавить" }));
    expect(mutation("seo.upsertRedirect").mutate).toHaveBeenCalledWith({
      fromPath: "/old-page",
      toPath: "/blog/old",
      statusCode: 302,
    });
  });

  it("успех инвалидирует список", () => {
    render(<SeoPage />);
    fireEvent.change(screen.getByLabelText("Старый путь"), { target: { value: "/x" } });
    fireEvent.change(screen.getByLabelText("Новый путь"), { target: { value: "/y" } });
    fireEvent.click(screen.getByRole("button", { name: "Добавить" }));
    expect(utilsMock("seo.redirects.invalidate")).toHaveBeenCalled();
  });

  it("ошибка создания видна, а не молча игнорируется", () => {
    setMutation("seo.upsertRedirect", { error: new Error("путь уже занят"), isError: true });
    const { rerender } = render(<SeoPage />);
    fireEvent.change(screen.getByLabelText("Старый путь"), { target: { value: "/x" } });
    fireEvent.change(screen.getByLabelText("Новый путь"), { target: { value: "/y" } });
    fireEvent.click(screen.getByRole("button", { name: "Добавить" }));
    rerender(<SeoPage />);
    expect(screen.getByRole("alert").textContent).toContain("путь уже занят");
  });
});

describe("seo: список", () => {
  it("пока список грузится — каркасы, а не «редиректов пока нет»", () => {
    setQuery("seo.redirects", { isPending: true, data: undefined });
    render(<SeoPage />);
    expect(screen.getByRole("status").getAttribute("aria-label")).toBe("Загрузка редиректов");
    expect(screen.queryByText("Редиректов пока нет.")).toBeNull();
  });

  it("пустой список назван пустым списком", () => {
    setQuery("seo.redirects", { data: [] });
    render(<SeoPage />);
    expect(screen.getByText("Редиректов пока нет.")).toBeTruthy();
  });

  it("ошибка списка — баннер с повтором", () => {
    setQuery("seo.redirects", { isError: true, error: new Error("500") });
    render(<SeoPage />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Не удалось загрузить редиректы: 500");
    fireEvent.click(within(alert).getByRole("button", { name: "Повторить" }));
    expect(queryRefetch("seo.redirects")).toHaveBeenCalled();
  });

  it("переключение отдаёт противоположный флаг", () => {
    render(<SeoPage />);
    fireEvent.click(screen.getByRole("button", { name: "Выключить /old-news" }));
    expect(mutation("seo.toggleRedirect").mutate).toHaveBeenCalledWith({ id: "r1", isActive: false });
    fireEvent.click(screen.getByRole("button", { name: "Включить /staryj" }));
    expect(mutation("seo.toggleRedirect").mutate).toHaveBeenCalledWith({ id: "r2", isActive: true });
  });

  it("счётчик hits показан в строке", () => {
    render(<SeoPage />);
    expect(screen.getByText("hits 42")).toBeTruthy();
    expect(screen.getByText(/301 · активен/)).toBeTruthy();
    expect(screen.getByText(/302 · выкл/)).toBeTruthy();
  });

  it("удаление требует подтверждения и называет счётчик, который пропадёт", () => {
    render(<SeoPage />);
    fireEvent.click(screen.getByRole("button", { name: "Удалить редирект /old-news" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("начнут отдавать 404");
    expect(dialog.textContent).toContain("hits (42)");
    expect(mutation("seo.removeRedirect").mutate).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Удалить редирект" }));
    expect(mutation("seo.removeRedirect").mutate).toHaveBeenCalledWith({ id: "r1" });
  });

  it("отмена удаления не трогает сервер", () => {
    render(<SeoPage />);
    fireEvent.click(screen.getByRole("button", { name: "Удалить редирект /staryj" }));
    fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect(mutation("seo.removeRedirect").mutate).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("seo: OG-превью", () => {
  it("каждое поле подписано", () => {
    render(<SeoPage />);
    for (const label of ["title", "description", "image", "url"]) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
  });

  it("длинномер показывает норму цветом, а не мигает одинаково", () => {
    render(<SeoPage />);
    const title = screen.getByLabelText("title");
    const desc = screen.getByLabelText("description");
    expect((screen.getByText(/title: 0\/60/).className)).toContain("opacity-60");
    fireEvent.change(title, { target: { value: "a".repeat(45) } });
    expect(screen.getByText(/title: 45\/60/).className).toContain("emerald");
    fireEvent.change(title, { target: { value: "a".repeat(55) } });
    expect(screen.getByText(/title: 55\/60/).className).toContain("amber");
    fireEvent.change(title, { target: { value: "a".repeat(70) } });
    expect(screen.getByText(/title: 70\/60/).className).toContain("red");
    fireEvent.change(desc, { target: { value: "b".repeat(200) } });
    expect(screen.getByText(/description: 200\/160/).className).toContain("red");
  });

  it("превью получает введённые значения", () => {
    render(<SeoPage />);
    fireEvent.change(screen.getByLabelText("title"), { target: { value: "Как писать редиректы" } });
    expect(screen.getAllByText("Как писать редиректы")).toHaveLength(2);
  });
});

describe("seo: sitemap", () => {
  it("предпросмотр показывает XML", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response('<?xml version="1.0"?>', { status: 200 }))),
    );
    render(<SeoPage />);
    fireEvent.click(screen.getByRole("button", { name: "Предпросмотр" }));
    expect(await screen.findByText('<?xml version="1.0"?>')).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("не-ok ответ не притворяется пустым sitemap", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("boom", { status: 500 }))),
    );
    render(<SeoPage />);
    fireEvent.click(screen.getByRole("button", { name: "Предпросмотр" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("sitemap.xml ответил 500");
    expect(screen.queryByText("<?xml version=\"1.0\"?>")).toBeNull();
  });

  it("кнопка не нажимается второй раз во время загрузки", async () => {
    let release: (r: Response) => void = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((res) => (release = res))));
    render(<SeoPage />);
    fireEvent.click(screen.getByRole("button", { name: "Предпросмотр" }));
    expect(screen.getByRole("button", { name: "Загрузка…" }).hasAttribute("disabled")).toBe(true);
    release(Response.json("<xml/>"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Предпросмотр" })).toBeTruthy());
  });

  it("скачивание отдаёт blob с правильным типом и именем", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("<url/>", { status: 200 }))),
    );
    const clicks: string[] = [];
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function patched(this: HTMLAnchorElement) {
      clicks.push(this.download);
    };
    const seen: { blob?: Blob } = {};
    vi.stubGlobal("URL", Object.assign(URL, {
      createObjectURL: (b: Blob) => {
        seen.blob = b;
        return "blob:fake";
      },
      revokeObjectURL: vi.fn(),
    }));
    render(<SeoPage />);
    fireEvent.click(screen.getByRole("button", { name: "Скачать" }));
    await waitFor(() => expect(clicks).toEqual(["sitemap.xml"]));
    expect(seen.blob?.type).toBe("application/xml");
    HTMLAnchorElement.prototype.click = origClick;
  });

  it("скачивание при ошибке говорит о ней, а не качает пустоту", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("", { status: 503 }))));
    const create = vi.fn(() => "blob:x");
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
    render(<SeoPage />);
    fireEvent.click(screen.getByRole("button", { name: "Скачать" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Скачать не удалось");
    expect(create).not.toHaveBeenCalled();
  });
});

describe("seo: доступное имя содержит видимую метку (WCAG 2.5.3)", () => {
  it("ни одна подпись на кнопке не противоречит её aria-label", () => {
    render(<SeoPage />);
    const { checked, offenders } = labelInName(screen.getAllByRole("button"));
    expect(checked).toBeGreaterThan(3);
    expect(offenders).toEqual([]);
  });
});

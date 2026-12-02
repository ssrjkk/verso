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
} from "../helpers/trpc-mock";
import SettingsPage from "@/app/(dashboard)/settings/page";
import { labelInName } from "../helpers/label-in-name";

const ADMIN = { user: { id: "u-admin", role: "ADMIN" } };
const MANAGER = { user: { id: "u-mgr", role: "MANAGER" } };
const VIEWER = { user: { id: "u-vwr", role: "VIEWER" } };

const KEY = {
  id: "k1",
  name: "Ключ интеграции",
  scope: "READ",
  prefix: "vrs_live_ab",
  expiresAt: "2027-05-01T00:00:00.000Z",
  lastUsedAt: null,
};

function asUser(user: typeof ADMIN | null) {
  mocks.state.data = user;
}

beforeEach(() => {
  resetTrpcMock();
  asUser(ADMIN);
  setQuery("apiKey.list", { data: [KEY] });
  setQuery("webhook.list", {
    data: [
      {
        id: "w1",
        name: "Crmpush",
        url: "https://example.dev/hook",
        events: "entry.published",
        isActive: true,
        lastStatus: null,
        lastDeliveryAt: null,
      },
    ],
  });
  setQuery("user.list", { data: [{ id: "u2", name: "Editor", email: "e@x.dev", role: "MANAGER" }] });
  setQuery("webhook.deliveries", { data: [] });
});

afterEach(() => {
  cleanup();
  document.body.style.overflow = "";
  vi.restoreAllMocks();
});

describe("шлюзы прав на странице настроек", () => {
  it("VIEWER не получает ни одного заведомоForbidden-раздела", () => {
    asUser(VIEWER);
    render(<SettingsPage />);
    expect(screen.queryByRole("heading", { name: /API-ключи/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Вебхуки" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Пользователи" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Выпустить/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Добавить/ })).toBeNull();
    expect(screen.getByText(/доступны администратору/)).toBeTruthy();
    // И запросы не уходят на сервер: сервер ответил бы FORBIDDEN.
    expect(queryArgs("apiKey.list")?.[1]).toEqual({ enabled: false });
    expect(queryArgs("webhook.list")?.[1]).toEqual({ enabled: false });
  });

  it("MANAGER тоже вне страницы: права на ключи и вебхуки только у ADMIN", () => {
    asUser(MANAGER);
    render(<SettingsPage />);
    expect(screen.queryByRole("heading", { name: "Вебхуки" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Настройки" })).toBeTruthy();
    expect(queryArgs("user.list")?.[1]).toEqual({ enabled: false });
  });

  it("ADMIN видит разделы и подписанные поля", () => {
    render(<SettingsPage />);
    expect(screen.getByRole("heading", { name: "Настройки · API-ключи" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Вебхуки" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Пользователи" })).toBeTruthy();
    // placeholder не является доступным именем — каждое поле обязано иметь label.
    expect(screen.getByLabelText("Название ключа")).toBeTruthy();
    expect(screen.getByLabelText("Область")).toBeTruthy();
    expect(screen.getByLabelText("Срок действия")).toBeTruthy();
    expect(screen.getByLabelText("URL приёмника")).toBeTruthy();
    expect(screen.getByLabelText("Секрет подписи")).toBeTruthy();
  });

  it("поле секрета не автозаполняется и URL валидируется типом", () => {
    render(<SettingsPage />);
    expect(screen.getByLabelText("Секрет подписи").getAttribute("autocomplete")).toBe("new-password");
    expect(screen.getByLabelText("URL приёмника").getAttribute("type")).toBe("url");
  });
});

describe("выпуск и отзыв ключа", () => {
  it("пустое название блокирует выпуск", () => {
    render(<SettingsPage />);
    expect((screen.getByRole("button", { name: /Выпустить/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("выпуск шлёт trimmed название и ISO-дату", async () => {
    const user = userEvent.setup();
    setMutation("apiKey.create", { result: { raw: "vrs_live_secret" } });
    render(<SettingsPage />);
    await user.type(screen.getByLabelText("Название ключа"), "  Новый  ");
    // Date-инпут в jsdom заполняется напрямую: нативного пикера нет, а
    // посимвольный ввод зависел бы от его реализации.
    fireEvent.change(screen.getByLabelText("Срок действия"), { target: { value: "2027-05-01" } });
    await user.click(screen.getByRole("button", { name: /Выпустить/ }));
    expect(mutation("apiKey.create").mutate).toHaveBeenCalledWith(
      { name: "Новый", scope: "READ", expiresAt: new Date("2027-05-01").toISOString() },
      expect.any(Object),
    );
    await waitFor(() => expect(screen.getByText("vrs_live_secret")).toBeTruthy());
  });

  it("ошибка создания ключа показана, а не проглочена", async () => {
    const user = userEvent.setup();
    setMutation("apiKey.create", { error: new Error("Название занято") });
    const { rerender } = render(<SettingsPage />);
    await user.type(screen.getByLabelText("Название ключа"), "дубль");
    await user.click(screen.getByRole("button", { name: /Выпустить/ }));
    // Мок не перерисовывает дерево сам (в отличие от TanStack Query), поэтому
    // isError становится видимым только на следующем рендере той же страницы.
    rerender(<SettingsPage />);
    expect(screen.getByRole("alert").textContent).toContain("Название занято");
  });

  it("отзыв требует подтверждения в диалоге", async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.click(screen.getByRole("button", { name: "Отозвать Ключ интеграции" }));
    expect(mutation("apiKey.revoke").mutate).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Восстановить тот же ключ нельзя");
    await user.click(within(dialog).getByRole("button", { name: "Отозвать" }));
    expect(mutation("apiKey.revoke").mutate).toHaveBeenCalledWith({ id: "k1" });
  });

  it("отмена отзыва не отправляет мутацию", async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.click(screen.getByRole("button", { name: "Отозвать Ключ интеграции" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Отмена" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mutation("apiKey.revoke").mutate).not.toHaveBeenCalled();
  });

  it("в pending подтверждение и кнопка ряда заблокированы", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<SettingsPage />);
    await user.click(screen.getByRole("button", { name: "Отозвать Ключ интеграции" }));
    await screen.findByRole("dialog");
    setMutation("apiKey.revoke", { isPending: true });
    rerender(<SettingsPage />);
    const dialog = screen.getByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Выполняется…" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await user.click(confirm);
    expect(mutation("apiKey.revoke").mutate).not.toHaveBeenCalled();
    // Второй клик по строке во время запроса невозможен.
    expect(
      (screen.getByRole("button", { name: "Отозвать Ключ интеграции" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    // Escape в середине запроса не закрывает диалог.
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("ошибка отзыва остаётся в диалоге, а не закрывает его", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<SettingsPage />);
    await user.click(screen.getByRole("button", { name: "Отозвать Ключ интеграции" }));
    const dialog = await screen.findByRole("dialog");
    setMutation("apiKey.revoke", { error: new Error("Ключ уже отозван") });
    await user.click(within(dialog).getByRole("button", { name: "Отозвать" }));
    rerender(<SettingsPage />);
    expect(screen.getByRole("dialog").textContent).toContain("Ключ уже отозван");
  });
});

describe("срок действия ключа", () => {
  it("вместо нативного prompt() открывается диалог с полем даты", async () => {
    const user = userEvent.setup();
    const confirmSpy = vi.spyOn(window, "confirm").mockImplementation(() => true);
    const promptSpy = vi.spyOn(window, "prompt").mockImplementation(() => null);
    render(<SettingsPage />);
    await user.click(screen.getByRole("button", { name: "Expiry" }));
    const dialog = await screen.findByRole("dialog");
    const field = within(dialog).getByLabelText("Дата окончания");
    expect(field.getAttribute("type")).toBe("date");
    fireEvent.change(field, { target: { value: "2028-01-15" } });
    await user.click(within(dialog).getByRole("button", { name: "Сохранить" }));
    expect(mutation("apiKey.updateExpiry").mutate).toHaveBeenCalledWith({
      id: "k1",
      expiresAt: new Date("2028-01-15").toISOString(),
    });
    expect(promptSpy).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("кнопка «Сделать бессрочным» шлёт null", async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.click(screen.getByRole("button", { name: "Expiry" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Сделать бессрочным" }));
    await user.click(within(dialog).getByRole("button", { name: "Сохранить" }));
    expect(mutation("apiKey.updateExpiry").mutate).toHaveBeenCalledWith({ id: "k1", expiresAt: null });
  });

  it("диалог предзаполнен текущей датой ключа", async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.click(screen.getByRole("button", { name: "Expiry" }));
    const dialog = await screen.findByRole("dialog");
    const field = within(dialog).getByLabelText("Дата окончания") as HTMLInputElement;
    expect(field.value).toBe("2027-05-01");
    expect(dialog.textContent).toContain("Ключ интеграции");
  });
});

describe("вебхуки", () => {
  it("добавить можно только с названием и URL", () => {
    render(<SettingsPage />);
    const add = screen.getByRole("button", { name: /Добавить/ }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
  });

  it("удаление вебхука требует подтверждения", async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.click(screen.getByRole("button", { name: "Удалить Crmpush" }));
    expect(mutation("webhook.remove").mutate).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Удалить вебхук" }));
    expect(mutation("webhook.remove").mutate).toHaveBeenCalledWith({ id: "w1" });
  });

  it("переключение и тест шлют правильный id", async () => {
    const user = userEvent.setup();
    setMutation("webhook.test", { result: { ok: true } });
    render(<SettingsPage />);
    await user.click(screen.getByRole("button", { name: "Выключить Crmpush" }));
    expect(mutation("webhook.toggle").mutate).toHaveBeenCalledWith({ id: "w1", isActive: false });
    await user.click(screen.getByRole("button", { name: "Тест доставки Crmpush" }));
    expect(mutation("webhook.test").mutate).toHaveBeenCalledWith({ id: "w1" });
  });

  // WCAG 2.5.3: доступное имя обязано включать то, что написано на кнопке.
  // «Проверить Crmpush» при видимом «Тест» ломает и голосовое управление, и
  // e2e-локатор по видимому тексту — он так и упал в живом браузере.
  it("видимая метка каждой кнопки со словом входит в её доступное имя", () => {
    render(<SettingsPage />);
    const { checked, offenders } = labelInName(screen.getAllByRole("button"));
    expect(checked).toBeGreaterThan(6);
    expect(offenders).toEqual([]);
  });
});

describe("состояния загрузки и ошибки", () => {
  it("ошибка списка ключей — alert с повтором, а не пустой список", async () => {
    const user = userEvent.setup();
    setQuery("apiKey.list", { isError: true, error: new Error("Сервер недоступен") });
    render(<SettingsPage />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Сервер недоступен");
    await user.click(within(alert).getByRole("button", { name: "Повторить" }));
    expect(queryRefetch("apiKey.list")).toHaveBeenCalled();
  });

  it("ошибка списка вебхуков не маскируется пустым списком и не трогает ключи", () => {
    setQuery("webhook.list", { isError: true, error: new Error("Вебхуки недоступны") });
    render(<SettingsPage />);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert").textContent).toContain("Вебхуки недоступны");
    expect(screen.queryByText("Crmpush")).toBeNull();
    expect(screen.getByText(/Ключ интеграции/)).toBeTruthy();
  });

  it("пустой список — честное «Доставок пока нет»", () => {
    render(<SettingsPage />);
    expect(screen.getByText("Доставок пока нет.")).toBeTruthy();
  });
});

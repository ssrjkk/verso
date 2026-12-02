// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState, type ReactNode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConfirmDialog, Modal } from "@/components/modal";

function focused(): Element | null {
  return document.activeElement;
}

afterEach(() => {
  cleanup();
  document.body.style.overflow = "";
});

function Toggle({ children }: { children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Открыть
      </button>
      {open ? children(() => setOpen(false)) : null}
    </>
  );
}

describe("Modal", () => {
  it("означен как модальный диалог и связан с заголовком", () => {
    render(
      <Modal title="Новая запись" onClose={() => {}}>
        <input aria-label="Название" />
      </Modal>,
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const labelledBy = dialog.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy as string)?.textContent).toBe("Новая запись");
  });

  it("забирает фокус себе и возвращает его открывшей кнопке при закрытии", async () => {
    const user = userEvent.setup();
    render(
      <Toggle>
        {(close) => (
          <Modal title="Форма" onClose={close}>
            <input aria-label="Название" />
          </Modal>
        )}
      </Toggle>,
    );
    await user.click(screen.getByRole("button", { name: "Открыть" }));
    const dialog = await waitFor(() => {
      const d = screen.getByRole("dialog");
      expect(focused()).toBe(d);
      return d;
    });
    expect(dialog.getAttribute("tabindex")).toBe("-1");

    await user.click(screen.getByRole("button", { name: "Закрыть" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(focused()).toBe(screen.getByRole("button", { name: "Открыть" }));
  });

  it("Escape закрывает, Tab не выходит за пределы панели", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <Modal title="Форма" onClose={onClose}>
        <input aria-label="Первое" />
        <button type="button">Сохранить</button>
      </Modal>,
    );
    const dialog = screen.getByRole("dialog");
    const close = screen.getByRole("button", { name: "Закрыть" });
    const first = screen.getByLabelText("Первое");
    const last = screen.getByRole("button", { name: "Сохранить" });

    expect(focused()).toBe(dialog);
    await user.tab();
    expect(focused()).toBe(close);
    await user.tab();
    expect(focused()).toBe(first);
    await user.tab();
    expect(focused()).toBe(last);
    // Из последнего — цикл внутрь, а не в невидимую таблицу под подложкой.
    await user.tab();
    expect(focused()).toBe(close);
    await user.tab({ shift: true });
    expect(focused()).toBe(last);
    await user.tab({ shift: true });
    expect(focused()).toBe(first);
    await user.tab({ shift: true });
    expect(focused()).toBe(close);
    // Обратный Tab из самой панели тоже остаётся в диалоге.
    await user.tab({ shift: true });
    expect(focused()).toBe(last);

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("клик по подложке закрывает, клик внутри панели — нет", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <Modal title="Форма" onClose={onClose}>
        <button type="button">Внутри</button>
      </Modal>,
    );
    await user.click(screen.getByRole("button", { name: "Внутри" }));
    expect(onClose).not.toHaveBeenCalled();

    const overlay = screen.getByRole("dialog").parentElement as HTMLElement;
    await user.click(overlay);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("пока открыт — фон не скроллится, после закрытия восстанавливается", async () => {
    const user = userEvent.setup();
    render(
      <Toggle>
        {(close) => (
          <Modal title="Форма" onClose={close}>
            <span>контент</span>
          </Modal>
        )}
      </Toggle>,
    );
    expect(document.body.style.overflow).toBe("");
    await user.click(screen.getByRole("button", { name: "Открыть" }));
    await waitFor(() => expect(document.body.style.overflow).toBe("hidden"));
    await user.click(screen.getByRole("button", { name: "Закрыть" }));
    await waitFor(() => expect(document.body.style.overflow).toBe(""));
  });

  // Регрессия на собственный баг: onClose — новая стрелка на каждый рендер
  // родителя. Виси эффект на нём, перерендер возвращал бы фокус на первое поле
  // и пользователь терял бы позицию в форме.
  it("перерендер родителя с новым onClose не переключает фокус", async () => {
    const user = userEvent.setup();
    // onClose — новая стрелка на каждый рендер родителя, как на реальных
    // страницах. Виси эффект на нём, перерендер возвращал бы фокус на первое
    // поле и пользователь терял бы позицию в форме.
    function Host({ tick }: { tick: number }) {
      return (
        <Modal title="Форма" onClose={() => void tick}>
          <input aria-label="Первое" />
          <input aria-label="Второе" />
        </Modal>
      );
    }
    const { rerender } = render(<Host tick={0} />);
    const second = screen.getByLabelText("Второе");
    await user.click(second);
    expect(focused()).toBe(second);
    act(() => rerender(<Host tick={1} />));
    expect(focused()).toBe(second);
  });
});

describe("ConfirmDialog", () => {
  it("действие только по подтверждению, отмена ничего не делает", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(
      <ConfirmDialog
        title="Удалить запись?"
        body="Каскад на блоки и ревизии."
        confirmLabel="Удалить"
        destructive
        onConfirm={onConfirm}
        onClose={onClose}
      />,
    );
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
    // Фокус не на «Удалить»: Enter вслепую не должен уничтожать запись.
    expect(focused()).toBe(screen.getByRole("dialog"));
    expect(screen.getByText("Каскад на блоки и ревизии.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Удалить" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Отмена" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("в состоянии pending подтверждение заблокировано", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        title="Удалить запись?"
        body="?"
        confirmLabel="Удалить"
        pending
        onConfirm={onConfirm}
        onClose={() => {}}
      />,
    );
    const confirm = screen.getByRole("button", { name: "Выполняется…" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await user.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

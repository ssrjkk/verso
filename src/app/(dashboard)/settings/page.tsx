"use client";
import { errorReason } from "@/lib/trpc-error";
import { useState } from "react";
import { trpc } from "@/trpc/client";
import { useSession } from "@/lib/auth-client";
import { ConfirmDialog, Modal } from "@/components/modal";
import { can, roleOf } from "@/lib/client-roles";

const inputCls = "rounded-sm border bg-transparent px-3 py-2 text-sm";
const labelCls = "text-xs font-semibold uppercase tracking-wide opacity-60";

function ErrorBanner({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="rounded-sm border border-red-300 p-3 text-sm text-red-700 dark:text-red-400"
    >
      {text}
      <button
        type="button"
        onClick={onRetry}
        className="ml-3 rounded-sm border px-3 py-1 text-xs font-semibold text-current"
      >
        Повторить
      </button>
    </div>
  );
}

export default function SettingsPage() {
  const utils = trpc.useUtils();
  const { data: session } = useSession();
  // apiKey.*, webhook.list/create/remove/test/deliveries и user.list — это
  // adminProcedure (src/server/routers/content.ts, user.ts). Для MANAGER и
  // VIEWER эти запросы всегда дают FORBIDDEN, и раньше страница показывала
  // пустые списки с рабочими на вид кнопками.
  const isAdmin = can.admin(roleOf(session?.user as { role?: string } | undefined));

  const keysQuery = trpc.apiKey.list.useQuery(undefined, { enabled: isAdmin });
  const webhooksQuery = trpc.webhook.list.useQuery(undefined, { enabled: isAdmin });
  const { data: users } = trpc.user.list.useQuery(undefined, { enabled: isAdmin });
  const { data: deliveries = [] } = trpc.webhook.deliveries.useQuery(undefined, {
    enabled: isAdmin,
  });

  const create = trpc.apiKey.create.useMutation({ onSuccess: () => utils.apiKey.list.invalidate() });
  const revoke = trpc.apiKey.revoke.useMutation({
    onSuccess: () => {
      setPendingRevoke(null);
      utils.apiKey.list.invalidate();
    },
  });
  const updateExpiry = trpc.apiKey.updateExpiry.useMutation({
    onSuccess: () => {
      setExpiryEdit(null);
      utils.apiKey.list.invalidate();
    },
  });

  const whCreate = trpc.webhook.create.useMutation({ onSuccess: () => utils.invalidate() });
  const whToggle = trpc.webhook.toggle.useMutation({ onSuccess: () => utils.invalidate() });
  const whRemove = trpc.webhook.remove.useMutation({ onSuccess: () => utils.invalidate() });
  const whTest = trpc.webhook.test.useMutation({
    onSuccess: (d) => {
      setTestResult(JSON.stringify(d));
      // lastStatus/lastDeliveryAt пишутся сервером до ответа mutation —
      // инвалидация сразу подтягивает их в строку endpoint'а.
      void utils.webhook.list.invalidate();
      void utils.webhook.deliveries.invalidate();
    },
  });
  const setRole = trpc.user.setRole.useMutation({
    onSuccess: () => utils.user.list.invalidate(),
    onError: (e) => setUserError(errorReason(e)),
  });

  const [name, setName] = useState("");
  const [scope, setScope] = useState<"READ" | "READ_WRITE">("READ");
  const [expiry, setExpiry] = useState("");
  const [lastRaw, setLastRaw] = useState<string | null>(null);

  const [whForm, setWhForm] = useState({ name: "", url: "", secret: "", events: "entry.published,entry.updated" });
  const [testResult, setTestResult] = useState<string | null>(null);
  const [userError, setUserError] = useState<string | null>(null);

  const [pendingRevoke, setPendingRevoke] = useState<{ id: string; name: string } | null>(null);
  const [pendingWhRemove, setPendingWhRemove] = useState<{ id: string; name: string } | null>(null);
  const [expiryEdit, setExpiryEdit] = useState<{ id: string; name: string; value: string } | null>(null);

  if (!isAdmin) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-display text-2xl font-extrabold">Настройки</h1>
        <p className="rounded-sm border border-dashed p-4 text-sm opacity-70">
          API-ключи, вебхуки и роли пользователей доступны администратору. Контент
          вам доступен в разделе «Коллекции».
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-4">
        <h1 className="font-display text-2xl font-extrabold">Настройки · API-ключи</h1>
        {lastRaw && (
          <div className="break-all rounded-sm border border-accent p-3 text-sm">
            Новый ключ (показывается один раз):{" "}
            <code className="rounded bg-ink-950/5 px-1.5 py-0.5 font-mono dark:bg-white/10">{lastRaw}</code>{" "}
            <button
              type="button"
              onClick={() => void navigator.clipboard.writeText(lastRaw)}
              className="ml-2 rounded-sm border px-2 py-1 text-xs font-semibold hover:border-accent"
            >
              Скопировать
            </button>
          </div>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <label htmlFor="apikey-name" className={labelCls}>
              Название ключа
            </label>
            <input
              id="apikey-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Название ключа…"
              autoComplete="off"
              className={inputCls}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="apikey-scope" className={labelCls}>
              Область
            </label>
            <select
              id="apikey-scope"
              value={scope}
              onChange={(e) => setScope(e.target.value as typeof scope)}
              className={inputCls}
            >
              <option value="READ">READ</option>
              <option value="READ_WRITE">READ_WRITE</option>
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="apikey-expiry" className={labelCls}>
              Срок действия
            </label>
            <input
              id="apikey-expiry"
              type="date"
              value={expiry}
              onChange={(e) => setExpiry(e.target.value)}
              className={inputCls}
            />
          </div>
          <button
            type="button"
            disabled={!name.trim() || create.isPending}
            onClick={() =>
              create.mutate(
                { name: name.trim(), scope, ...(expiry ? { expiresAt: new Date(expiry).toISOString() } : {}) },
                { onSuccess: (d) => { setLastRaw(d.raw); setName(""); setExpiry(""); } },
              )
            }
            className="rounded-sm bg-accent-strong px-4 py-2 text-sm text-white hover:bg-accent-deep disabled:opacity-50"
          >
            {create.isPending ? "Выпуск…" : "Выпустить"}
          </button>
        </div>
        {create.isError ? (
          <p role="alert" className="text-sm text-red-700 dark:text-red-400">
            {errorReason(create.error)}
          </p>
        ) : null}
        {keysQuery.isError ? (
          <ErrorBanner
            text={`Не удалось загрузить ключи: ${errorReason(keysQuery.error)}`}
            onRetry={() => void keysQuery.refetch()}
          />
        ) : null}
        {(keysQuery.data ?? []).map((k) => (
          <div
            key={k.id}
            data-testid="api-key-row"
            className="flex flex-wrap items-center justify-between gap-2 rounded-sm border p-3 text-sm"
          >
            <span>
              {k.name} · {k.scope} · {k.prefix}… ·{" "}
              {k.expiresAt ? `до ${new Date(k.expiresAt).toLocaleDateString()}` : "бессрочный"} ·{" "}
              {k.lastUsedAt ? `использован ${new Date(k.lastUsedAt).toLocaleString()}` : "не использовался"}
            </span>
            <span className="flex gap-2">
              <button
                type="button"
                onClick={() =>
                  setExpiryEdit({
                    id: k.id,
                    name: k.name,
                    value: k.expiresAt ? new Date(k.expiresAt).toISOString().slice(0, 10) : "",
                  })
                }
                className="text-xs underline"
              >
                Expiry
              </button>
              <button
                type="button"
                onClick={() => setPendingRevoke({ id: k.id, name: k.name })}
                disabled={revoke.isPending}
                aria-label={`Отозвать ${k.name}`}
                className="text-xs text-red-700 underline dark:text-red-400 disabled:opacity-50"
              >
                Отозвать
              </button>
            </span>
          </div>
        ))}
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="font-display text-xl font-extrabold">Вебхуки</h2>
        {testResult && (
          <pre className="overflow-auto whitespace-pre-wrap break-all rounded-sm border p-2 text-xs">{testResult}</pre>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <label htmlFor="webhook-name" className={labelCls}>
              Название
            </label>
            <input
              id="webhook-name"
              value={whForm.name}
              onChange={(e) => setWhForm({ ...whForm, name: e.target.value })}
              placeholder="Приём заявок"
              autoComplete="off"
              className={inputCls}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="webhook-url" className={labelCls}>
              URL приёмника
            </label>
            <input
              id="webhook-url"
              type="url"
              value={whForm.url}
              onChange={(e) => setWhForm({ ...whForm, url: e.target.value })}
              placeholder="https://…"
              autoComplete="off"
              className={inputCls}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="webhook-secret" className={labelCls}>
              Секрет подписи
            </label>
            <input
              id="webhook-secret"
              value={whForm.secret}
              onChange={(e) => setWhForm({ ...whForm, secret: e.target.value })}
              placeholder="secret"
              autoComplete="new-password"
              className={inputCls}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="webhook-events" className={labelCls}>
              События через запятую
            </label>
            <input
              id="webhook-events"
              value={whForm.events}
              onChange={(e) => setWhForm({ ...whForm, events: e.target.value })}
              placeholder="events csv"
              className={inputCls}
            />
          </div>
          <button
            type="button"
            disabled={!whForm.name.trim() || !whForm.url.trim() || whCreate.isPending}
            onClick={() => whCreate.mutate(whForm)}
            className="rounded-sm bg-accent-strong px-4 py-2 text-sm text-white hover:bg-accent-deep disabled:opacity-50"
          >
            {whCreate.isPending ? "Добавление…" : "Добавить"}
          </button>
        </div>
        {whCreate.isError ? (
          <p role="alert" className="text-sm text-red-700 dark:text-red-400">
            {errorReason(whCreate.error)}
          </p>
        ) : null}
        {webhooksQuery.isError ? (
          <ErrorBanner
            text={`Не удалось загрузить вебхуки: ${errorReason(webhooksQuery.error)}`}
            onRetry={() => void webhooksQuery.refetch()}
          />
        ) : null}
        {(webhooksQuery.data ?? []).map((w) => (
          <div
            key={w.id}
            data-testid="webhook-row"
            className="flex flex-wrap items-center justify-between gap-2 rounded-sm border p-3 text-sm"
          >
            <span className="break-all">{w.name} · {w.url} · {w.events} · {w.isActive ? "активен" : "выкл"} · {w.lastStatus ? `статус ${w.lastStatus}` : "не доставлялся"}{w.lastDeliveryAt ? ` (${new Date(w.lastDeliveryAt).toLocaleString()})` : ""}</span>
            <span className="flex gap-2 text-xs">
              <button
                type="button"
                onClick={() => whToggle.mutate({ id: w.id, isActive: !w.isActive })}
                disabled={whToggle.isPending}
                aria-label={`${w.isActive ? "Выключить" : "Включить"} ${w.name}`}
                className="underline disabled:opacity-50"
              >
                {w.isActive ? "Выкл" : "Вкл"}
              </button>
              <button
                type="button"
                onClick={() => whTest.mutate({ id: w.id })}
                disabled={whTest.isPending}
                aria-label={`${whTest.isPending ? "Отправка" : "Тест"} доставки ${w.name}`}
                className="underline disabled:opacity-50"
              >
                {whTest.isPending ? "Отправка…" : "Тест"}
              </button>
              <button
                type="button"
                onClick={() => setPendingWhRemove({ id: w.id, name: w.name })}
                disabled={whRemove.isPending}
                aria-label={`Удалить ${w.name}`}
                className="text-red-700 underline dark:text-red-400 disabled:opacity-50"
              >
                Удалить
              </button>
            </span>
          </div>
        ))}
      </section>

      <section className="flex flex-col gap-3" aria-label="Доставки вебхуков">
        <h2 className="font-display text-xl font-extrabold">Последние доставки</h2>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <p className="opacity-70">
            Статус outbox: PENDING/DELIVERING ждут повтора, FAILED — попытки исчерпаны.
          </p>
          <button
            type="button"
            onClick={() => void utils.webhook.deliveries.invalidate()}
            className="rounded-sm border px-2 py-1 font-semibold hover:border-accent"
          >
            Обновить
          </button>
        </div>
        {deliveries.length === 0 ? (
          <p className="text-sm opacity-70">Доставок пока нет.</p>
        ) : (
          deliveries.map((d) => (
            <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-sm border p-3 text-sm">
              <span className="break-all">
                {new Date(d.createdAt).toLocaleString()} · {d.endpoint.name} · {d.event} ·{" "}
                <span
                  className={
                    d.status === "FAILED"
                      ? "font-semibold text-red-700 dark:text-red-400"
                      : d.status === "DELIVERED"
                        ? "text-green-800 dark:text-green-400"
                        : "font-semibold"
                  }
                >
                  {d.status}
                </span>{" "}
                · попыток {d.attempts}
                {d.responseStatus ? ` · HTTP ${d.responseStatus}` : ""}
              </span>
              {d.error && (
                <span className="w-full break-all text-xs text-red-700 dark:text-red-400">{d.error}</span>
              )}
            </div>
          ))
        )}
      </section>

      <section className="flex flex-col gap-4" aria-label="Пользователи">
        <h2 className="font-display text-xl font-extrabold">Пользователи</h2>
        {userError && (
          <p role="alert" className="rounded-sm border border-red-500/50 p-3 text-sm text-red-700 dark:text-red-400">
            {userError}
          </p>
        )}
        {(users ?? []).map((u) => (
          <div key={u.id} className="flex flex-wrap items-center justify-between gap-2 rounded-sm border p-3 text-sm">
            <span className="break-all">
              {u.name} · {u.email}
            </span>
            <label className="flex items-center gap-2 text-xs">
              Роль
              <select
                value={u.role}
                aria-label={`Роль пользователя ${u.email}`}
                onChange={(e) => {
                  setUserError(null);
                  if (e.target.value !== u.role) setRole.mutate({ userId: u.id, role: e.target.value as "ADMIN" | "MANAGER" | "VIEWER" });
                }}
                className="rounded-sm border bg-transparent px-2 py-1 text-sm"
              >
                <option value="ADMIN">ADMIN</option>
                <option value="MANAGER">MANAGER</option>
                <option value="VIEWER">VIEWER</option>
              </select>
            </label>
          </div>
        ))}
      </section>

      {expiryEdit ? (
        <Modal title="Срок действия ключа" onClose={() => { if (!updateExpiry.isPending) setExpiryEdit(null); }}>
          <div className="flex flex-col gap-3 text-sm">
            <p className="opacity-70">
              Ключ «{expiryEdit.name}». Пустое значение снимает ограничение по времени.
            </p>
            <div className="flex flex-col gap-1">
              <label htmlFor="expiry-edit-date" className={labelCls}>
                Дата окончания
              </label>
              <input
                id="expiry-edit-date"
                type="date"
                value={expiryEdit.value}
                onChange={(e) => setExpiryEdit({ ...expiryEdit, value: e.target.value })}
                className={inputCls}
              />
            </div>
            {updateExpiry.isError ? (
              <p role="alert" className="text-red-700 dark:text-red-400">
                {errorReason(updateExpiry.error)}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={updateExpiry.isPending}
                onClick={() =>
                  updateExpiry.mutate({
                    id: expiryEdit.id,
                    expiresAt: expiryEdit.value ? new Date(expiryEdit.value).toISOString() : null,
                  })
                }
                className="rounded-sm bg-accent-strong px-4 py-2 text-sm font-semibold text-white hover:bg-accent-deep disabled:opacity-50"
              >
                {updateExpiry.isPending ? "Сохранение…" : "Сохранить"}
              </button>
              <button
                type="button"
                disabled={updateExpiry.isPending}
                onClick={() => setExpiryEdit({ ...expiryEdit, value: "" })}
                className="rounded-sm border px-4 py-2 text-sm hover:border-accent disabled:opacity-50"
              >
                Сделать бессрочным
              </button>
              <button
                type="button"
                onClick={() => setExpiryEdit(null)}
                className="rounded-sm border px-4 py-2 text-sm hover:border-accent"
              >
                Отмена
              </button>
            </div>
          </div>
        </Modal>
      ) : null}

      {pendingRevoke ? (
        <ConfirmDialog
          title="Отозвать ключ?"
          destructive
          pending={revoke.isPending}
          confirmLabel="Отозвать"
          body={
            <>
              <p>
                Ключ «{pendingRevoke.name}» перестанет работать немедленно — все интеграции
                с ним получат 401. Восстановить тот же ключ нельзя, только выпустить новый.
              </p>
              {revoke.isError ? (
                <p role="alert" className="mt-2 font-semibold text-red-700 dark:text-red-400">
                  {errorReason(revoke.error)}
                </p>
              ) : null}
            </>
          }
          onConfirm={() => revoke.mutate({ id: pendingRevoke.id })}
          onClose={() => {
            if (!revoke.isPending) setPendingRevoke(null);
          }}
        />
      ) : null}

      {pendingWhRemove ? (
        <ConfirmDialog
          title="Удалить вебхук?"
          destructive
          pending={whRemove.isPending}
          confirmLabel="Удалить вебхук"
          body={
            <>
              <p>
                Эндпоинт «{pendingWhRemove.name}» будет удалён вместе с очередью его доставок.
                Ждущие события уйдут без повторных попыток.
              </p>
              {whRemove.isError ? (
                <p role="alert" className="mt-2 font-semibold text-red-700 dark:text-red-400">
                  {errorReason(whRemove.error)}
                </p>
              ) : null}
            </>
          }
          onConfirm={() => whRemove.mutate({ id: pendingWhRemove.id })}
          onClose={() => {
            if (!whRemove.isPending) setPendingWhRemove(null);
          }}
        />
      ) : null}
    </div>
  );
}

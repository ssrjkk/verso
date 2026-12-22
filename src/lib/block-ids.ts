/**
 * Сопоставление серверных id блоков с локальными по клиентскому `cid`.
 *
 * `block.upsertMany` удаляет и пересоздаёт все блоки и возвращает id в порядке
 * отправленного payload. За время запроса список могли переставить, удалить
 * или дополнить, поэтому индекс ответа нельзя применять к текущему массиву:
 * id должен получить ровно тот блок, который уходил на сервер.
 */
export interface BlockWithCid {
  cid: string;
  id?: string;
}

export function reconcileSavedBlockIds<T extends BlockWithCid>(
  blocks: readonly T[],
  sentCids: readonly string[],
  savedIds: readonly (string | undefined)[],
): T[] {
  const idByCid = new Map<string, string>();
  sentCids.forEach((cid, i) => {
    const id = savedIds[i];
    if (id) idByCid.set(cid, id);
  });
  return blocks.map((block) => {
    const id = idByCid.get(block.cid);
    return id ? { ...block, id } : block;
  });
}

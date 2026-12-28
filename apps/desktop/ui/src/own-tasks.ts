import { useCallback, useEffect, useRef, useState } from "react";
import type { IpcRequest, OwnTask } from "@learningxxx/contracts";
import { invoke, onHostPush } from "./host-api.ts";
import { HIDDEN_EVENT, readHidden, writeHidden } from "./hidden-todos.ts";

/** Where 나의 할 일 was before it became one of the app's records. */
const oldKey = (scope: string) => `learningxxx.tasks:${scope}`;

/** The old list, when there is one still to hand over. */
export function readOldTasks(storage: Pick<Storage, "getItem">, scope: string): { id: string; text: string; done: boolean }[] {
  try {
    const value: unknown = JSON.parse(storage.getItem(oldKey(scope)) ?? "[]");
    return Array.isArray(value) ? value.filter((x) => x && typeof x.id === "string" && typeof x.text === "string" && x.text.trim() && typeof x.done === "boolean")
      .map((x) => ({ id: x.id, text: x.text.slice(0, 300), done: x.done })).slice(0, 500) : [];
  } catch { return []; }
}

/** Handed over: kept under another name, so nothing the student wrote is thrown away. */
export function retireOldTasks(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">, scope: string): void {
  try {
    const value = storage.getItem(oldKey(scope));
    if (value === null) return;
    storage.setItem(`${oldKey(scope)}:moved`, value);
    storage.removeItem(oldKey(scope));
  } catch { /* handed over again next time; the same items are not added twice */ }
}

/** 나의 할 일 of the current school account, kept in step when Claude Code or a new window changes it. */
export function useOwnTasks(scope: string) {
  const [state, setState] = useState<{ scope: string; tasks: OwnTask[] }>({ scope: "", tasks: [] });
  const [error, setError] = useState("");
  const current = useRef(scope);
  current.current = scope;
  const load = useCallback(async () => {
    if (!scope) return;
    const old = readOldTasks(window.localStorage, scope);
    if (old.length) {
      const moved = await invoke("tasks.import", { tasks: old });
      if (moved.ok) retireOldTasks(window.localStorage, scope);
    }
    const r = await invoke("tasks.list", {});
    if (current.current !== scope) return;
    if (!r.ok) { setError(r.error.message); return; }
    setState({ scope, tasks: r.data.tasks }); setError("");
    // One account's list; with several accounts in view each window copy stays as it is.
    if (scope.includes("|")) return;
    if (r.data.hidden === null) { void invoke("tasks.setHidden", { accountKey: scope, keys: [...readHidden(window.localStorage, scope)].slice(-2000) }); return; }
    const here = readHidden(window.localStorage, scope), there = new Set(r.data.hidden);
    if (here.size !== there.size || [...there].some((k) => !here.has(k))) { writeHidden(window.localStorage, scope, there); window.dispatchEvent(new Event(HIDDEN_EVENT)); }
  }, [scope]);
  useEffect(() => { void load(); return onHostPush((push) => { if (push.kind === "tasks.changed") void load(); }); }, [load]);
  const apply = useCallback((r: Awaited<ReturnType<typeof invoke<"tasks.save">>>) => {
    if (r.ok) { setState({ scope, tasks: r.data.tasks }); setError(""); } else setError(r.error.message);
    return r.ok;
  }, [scope]);
  const save = useCallback(async (input: IpcRequest<"tasks.save">) => apply(await invoke("tasks.save", input)), [apply]);
  const remove = useCallback(async (id: string) => apply(await invoke("tasks.remove", { id })), [apply]);
  return { tasks: state.scope === scope ? state.tasks : [], error, save, remove };
}

import type {
    ShortcutGroup,
    ShortcutStatusEntry,
    ShortcutStatusKind,
} from "../ShareTypes";

export type { ShortcutGroup, ShortcutStatusEntry, ShortcutStatusKind };

export interface ShortcutUpdateResult {
    ok: boolean;
    attemptedKey: string;
    activeKey: string;
    status: ShortcutStatusEntry;
    reason?: string;
}

export interface GlobalShortcutAdapter {
    register: (accelerator: string, callback: () => void) => boolean;
    unregister: (accelerator: string) => void;
    isRegistered?: (accelerator: string) => boolean;
}

export function getShortcutStatusId(
    group: ShortcutGroup,
    name: string,
): string {
    return `${group}.${name}`;
}

function normalizeAcceleratorKey(key: string): string {
    return key.trim().toLowerCase();
}

export interface ShortcutRegistry {
    registerInitial: (
        group: ShortcutGroup,
        name: string,
        key: string,
        callback: () => void,
    ) => ShortcutStatusEntry;
    updateHotkey: (
        group: ShortcutGroup,
        name: string,
        oldKey: string,
        nextKey: string,
        callback: () => void,
    ) => ShortcutUpdateResult;
    getStatus: (
        group: ShortcutGroup,
        name: string,
    ) => ShortcutStatusEntry | undefined;
    getAllStatuses: () => Record<string, ShortcutStatusEntry>;
    getFailedStatuses: () => ShortcutStatusEntry[];
    clear: () => void;
}

/**
 * 全局快捷键注册表与状态追踪：
 * - 启动注册与设置页改键统一经此管理，记录每项的真实注册状态（registered / failed / unset）与失败原因
 * - 改键失败时绝不把失败组合键标记为生效；若旧键原本生效则尝试回滚，若旧键原本也失败则保持 failed 状态
 */
export function createShortcutRegistry(
    adapter: GlobalShortcutAdapter,
): ShortcutRegistry {
    const statuses = new Map<string, ShortcutStatusEntry>();
    /** normalized accelerator -> owner id */
    const activeOwners = new Map<string, string>();

    function releaseOwner(id: string, key: string) {
        const norm = normalizeAcceleratorKey(key);
        if (!norm) return;
        if (activeOwners.get(norm) === id) {
            activeOwners.delete(norm);
        }
    }

    function setOwner(id: string, key: string) {
        const norm = normalizeAcceleratorKey(key);
        if (!norm) return;
        activeOwners.set(norm, id);
    }

    function findConflictOwner(id: string, key: string): string | undefined {
        const norm = normalizeAcceleratorKey(key);
        if (!norm) return undefined;
        const owner = activeOwners.get(norm);
        if (owner && owner !== id) {
            return owner;
        }
        return undefined;
    }

    function registerInitial(
        group: ShortcutGroup,
        name: string,
        rawKey: string,
        callback: () => void,
    ): ShortcutStatusEntry {
        const id = getShortcutStatusId(group, name);
        const key = (rawKey ?? "").trim();

        if (!key) {
            const entry: ShortcutStatusEntry = {
                id,
                group,
                name,
                key: "",
                status: "unset",
            };
            statuses.set(id, entry);
            return entry;
        }

        const conflictOwner = findConflictOwner(id, key);
        if (conflictOwner) {
            const entry: ShortcutStatusEntry = {
                id,
                group,
                name,
                key,
                status: "failed",
                reason: "与应用内其他快捷键冲突",
            };
            statuses.set(id, entry);
            return entry;
        }

        try {
            const ok = adapter.register(key, callback);
            if (ok) {
                setOwner(id, key);
                const entry: ShortcutStatusEntry = {
                    id,
                    group,
                    name,
                    key,
                    status: "registered",
                };
                statuses.set(id, entry);
                return entry;
            }
            const entry: ShortcutStatusEntry = {
                id,
                group,
                name,
                key,
                status: "failed",
                reason: "可能已被其他程序占用或组合键无效",
            };
            statuses.set(id, entry);
            return entry;
        } catch (error) {
            console.error(
                `[SHORTCUT_REGISTER_EXCEPTION] ${id} (${key}):`,
                error,
            );
            const entry: ShortcutStatusEntry = {
                id,
                group,
                name,
                key,
                status: "failed",
                reason: "快捷键格式无效或系统注册异常",
            };
            statuses.set(id, entry);
            return entry;
        }
    }

    function updateHotkey(
        group: ShortcutGroup,
        name: string,
        rawOldKey: string,
        rawNextKey: string,
        callback: () => void,
    ): ShortcutUpdateResult {
        const id = getShortcutStatusId(group, name);
        const oldKey = (rawOldKey ?? "").trim();
        const nextKey = (rawNextKey ?? "").trim();
        const prev = statuses.get(id);
        const oldWasRegistered =
            Boolean(oldKey) &&
            (prev
                ? prev.status === "registered" &&
                  normalizeAcceleratorKey(prev.key) ===
                      normalizeAcceleratorKey(oldKey)
                : activeOwners.get(normalizeAcceleratorKey(oldKey)) === id);

        if (!nextKey) {
            if (oldWasRegistered && oldKey) {
                try {
                    adapter.unregister(oldKey);
                } catch (unregError) {
                    console.warn(
                        `[HOTKEY_UNREGISTER_WARN] ${id} (${oldKey}):`,
                        unregError,
                    );
                }
                releaseOwner(id, oldKey);
            }
            const status: ShortcutStatusEntry = {
                id,
                group,
                name,
                key: "",
                status: "unset",
            };
            statuses.set(id, status);
            return {
                ok: true,
                attemptedKey: "",
                activeKey: "",
                status,
            };
        }

        const conflictOwner = findConflictOwner(id, nextKey);
        if (conflictOwner) {
            const keptStatus: ShortcutStatusEntry = prev
                ? { ...prev }
                : oldKey
                  ? {
                        id,
                        group,
                        name,
                        key: oldKey,
                        status: "failed",
                        reason: "可能已被其他程序占用或组合键无效",
                    }
                  : { id, group, name, key: "", status: "unset" };
            statuses.set(id, keptStatus);
            const reason = "与应用内其他快捷键冲突";
            return {
                ok: false,
                attemptedKey: nextKey,
                activeKey: keptStatus.key,
                status: keptStatus,
                reason,
            };
        }

        if (oldWasRegistered && oldKey) {
            try {
                adapter.unregister(oldKey);
            } catch (unregError) {
                console.warn(
                    `[HOTKEY_UNREGISTER_WARN] ${id} (${oldKey}):`,
                    unregError,
                );
            }
            releaseOwner(id, oldKey);
        }

        let ok = false;
        let failReason = "可能已被其他程序占用或组合键无效";
        try {
            ok = adapter.register(nextKey, callback);
        } catch (error) {
            console.error(`[HOTKEY_REGISTER_ERROR] ${id} (${nextKey}):`, error);
            ok = false;
            failReason = "快捷键格式无效或系统注册异常";
        }

        if (ok) {
            setOwner(id, nextKey);
            const status: ShortcutStatusEntry = {
                id,
                group,
                name,
                key: nextKey,
                status: "registered",
            };
            statuses.set(id, status);
            return {
                ok: true,
                attemptedKey: nextKey,
                activeKey: nextKey,
                status,
            };
        }

        console.warn(`[HOTKEY_REGISTER_CONFLICT] ${id}: ${nextKey}`);

        if (
            oldWasRegistered &&
            oldKey &&
            normalizeAcceleratorKey(oldKey) !== normalizeAcceleratorKey(nextKey)
        ) {
            let restored = false;
            try {
                restored = adapter.register(oldKey, callback);
            } catch (rollbackError) {
                console.error(
                    `[HOTKEY_ROLLBACK_ERROR] ${id} (${oldKey}):`,
                    rollbackError,
                );
                restored = false;
            }
            if (restored) {
                setOwner(id, oldKey);
                const status: ShortcutStatusEntry = {
                    id,
                    group,
                    name,
                    key: oldKey,
                    status: "registered",
                };
                statuses.set(id, status);
                return {
                    ok: false,
                    attemptedKey: nextKey,
                    activeKey: oldKey,
                    status,
                    reason: `${failReason}，已恢复原快捷键`,
                };
            }
            console.error(`[HOTKEY_ROLLBACK_FAILED] ${id}: ${oldKey}`);
            const status: ShortcutStatusEntry = {
                id,
                group,
                name,
                key: oldKey,
                status: "failed",
                reason: "新快捷键注册失败且原快捷键恢复失败",
            };
            statuses.set(id, status);
            return {
                ok: false,
                attemptedKey: nextKey,
                activeKey: oldKey,
                status,
                reason: status.reason,
            };
        }

        const fallbackStatus: ShortcutStatusEntry = oldKey
            ? {
                  id,
                  group,
                  name,
                  key: oldKey,
                  status: "failed",
                  reason: prev?.reason || failReason,
              }
            : {
                  id,
                  group,
                  name,
                  key: "",
                  status: "unset",
              };
        statuses.set(id, fallbackStatus);
        return {
            ok: false,
            attemptedKey: nextKey,
            activeKey: fallbackStatus.key,
            status: fallbackStatus,
            reason: failReason,
        };
    }

    function getAllStatuses(): Record<string, ShortcutStatusEntry> {
        const result: Record<string, ShortcutStatusEntry> = {};
        for (const [k, v] of statuses.entries()) {
            result[k] = { ...v };
        }
        return result;
    }

    function getFailedStatuses(): ShortcutStatusEntry[] {
        return Array.from(statuses.values())
            .filter((entry) => entry.status === "failed")
            .map((entry) => ({ ...entry }));
    }

    return {
        registerInitial,
        updateHotkey,
        getStatus: (group, name) => {
            const entry = statuses.get(getShortcutStatusId(group, name));
            return entry ? { ...entry } : undefined;
        },
        getAllStatuses,
        getFailedStatuses,
        clear: () => {
            statuses.clear();
            activeOwners.clear();
        },
    };
}

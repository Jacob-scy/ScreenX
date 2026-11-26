import type { setting } from "../../src/ShareTypes";
import type { GetValue, SettingPath } from "./renderStore";

const UNSAFE_PATH_SEGMENTS = new Set([
    "__proto__",
    "prototype",
    "constructor",
]);

function isSafeStorePath(keyPath: string): boolean {
    if (typeof keyPath !== "string" || keyPath.length === 0) {
        return false;
    }
    const segments = keyPath.split(".");
    for (const seg of segments) {
        if (seg.length === 0 || UNSAFE_PATH_SEGMENTS.has(seg)) {
            return false;
        }
    }
    return true;
}

export { isSafeStorePath, xset, xget };

function xset<P extends SettingPath>(
    store: Record<string, unknown>,
    keyPath: P,
    value: GetValue<setting, P> | (unknown & {}),
): void {
    if (!isSafeStorePath(keyPath)) {
        console.warn(`[store] 已拦截不安全的设置路径写入: ${String(keyPath)}`);
        return;
    }
    const pathx = keyPath.split(".");
    let obj: Record<string, unknown> = store;
    for (let i = 0; i < pathx.length; i++) {
        const p = pathx[i];
        if (i === pathx.length - 1) {
            obj[p] = value;
        } else {
            const next = Object.hasOwn(obj, p) ? obj[p] : undefined;
            const isTraversable =
                next !== null &&
                typeof next === "object" &&
                (next.constructor === Object || Array.isArray(next));
            if (!isTraversable) {
                const nextKey = pathx[i + 1];
                if (nextKey !== "" && !Number.isNaN(Number(nextKey))) {
                    obj[p] = [];
                } else {
                    obj[p] = {};
                }
            }
            obj = obj[p] as Record<string, unknown>;
        }
    }
}

function xget<P extends SettingPath>(
    store: Record<string, unknown>,
    keyPath: P,
): GetValue<setting, P> {
    if (!isSafeStorePath(keyPath)) {
        return undefined as GetValue<setting, P>;
    }
    const pathx = keyPath.split(".");
    let current: unknown = store;
    for (const seg of pathx) {
        if (
            current === null ||
            typeof current !== "object" ||
            !Object.hasOwn(current, seg)
        ) {
            return undefined as GetValue<setting, P>;
        }
        current = (current as Record<string, unknown>)[seg];
    }
    return current as GetValue<setting, P>;
}

import { describe, expect, it, vi } from "vitest";
import {
    type DialogOwnerWindowLike,
    withWin32DialogOwner,
} from "../src/main/win32-dialog-owner";

function makeFakeOwner(events: string[]): DialogOwnerWindowLike & {
    destroyed: boolean;
} {
    const win = {
        destroyed: false,
        isDestroyed() {
            return this.destroyed;
        },
        setAlwaysOnTop(flag: boolean, level?: string) {
            events.push(`owner.setAlwaysOnTop:${flag}:${level ?? ""}`);
        },
        show() {
            events.push("owner.show");
        },
        moveTop() {
            events.push("owner.moveTop");
        },
        focus() {
            events.push("owner.focus");
        },
        close() {
            events.push("owner.close");
            this.destroyed = true;
        },
        destroy() {
            events.push("owner.destroy");
            this.destroyed = true;
        },
    };
    return win;
}

describe("win32-dialog-owner - Windows 原生保存/错误对话框属主窗口协调", () => {
    it("win32 上先创建并聚焦置顶属主窗口，再执行 onOwnerReady(hideClip)，最后带父句柄打开对话框并在 finally 关闭", async () => {
        const events: string[] = [];
        let createdBounds: {
            x: number;
            y: number;
            width: number;
            height: number;
        } | null = null;
        let ownerSeenByDialog: DialogOwnerWindowLike | undefined;

        const res = await withWin32DialogOwner(
            {
                platform: "win32",
                getWorkArea: () => ({
                    x: 100,
                    y: 50,
                    width: 1600,
                    height: 900,
                }),
                createOwnerWindow: (bounds) => {
                    createdBounds = bounds;
                    events.push("owner.create");
                    return makeFakeOwner(events);
                },
            },
            async (owner) => {
                ownerSeenByDialog = owner;
                events.push("dialog.open");
                return "C:\\Users\\Demo\\Pictures\\shot.png";
            },
            {
                onOwnerReady: () => {
                    events.push("hideClip");
                },
            },
        );

        expect(res).toBe("C:\\Users\\Demo\\Pictures\\shot.png");
        expect(createdBounds).toEqual({ x: 900, y: 500, width: 1, height: 1 });
        expect(ownerSeenByDialog).toBeDefined();
        expect(events).toEqual([
            "owner.create",
            "owner.setAlwaysOnTop:true:modal-panel",
            "owner.show",
            "owner.moveTop",
            "owner.focus",
            "hideClip",
            "dialog.open",
            "owner.close",
        ]);
    });

    it("win32 上对话框抛异常时仍可靠关闭属主窗口不泄漏", async () => {
        const events: string[] = [];
        const fakeOwner = makeFakeOwner(events);

        await expect(
            withWin32DialogOwner(
                {
                    platform: "win32",
                    getWorkArea: () => ({
                        x: 0,
                        y: 0,
                        width: 1920,
                        height: 1080,
                    }),
                    createOwnerWindow: () => fakeOwner,
                },
                async () => {
                    events.push("dialog.throw");
                    throw new Error("COM dialog failed");
                },
            ),
        ).rejects.toThrow("COM dialog failed");

        expect(fakeOwner.destroyed).toBe(true);
        expect(events.at(-1)).toBe("owner.close");
    });

    it("win32 上创建属主窗口失败时降级为无父窗口调用且不中断保存流程", async () => {
        const events: string[] = [];
        const onLog = vi.fn();

        const res = await withWin32DialogOwner(
            {
                platform: "win32",
                getWorkArea: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
                createOwnerWindow: () => {
                    throw new Error("window create failed");
                },
                onLog,
            },
            async (owner) => {
                events.push(`dialog.open:hasOwner=${Boolean(owner)}`);
                return "fallback-ok";
            },
            {
                onOwnerReady: () => {
                    events.push("hideClip");
                },
            },
        );

        expect(res).toBe("fallback-ok");
        expect(events).toEqual(["hideClip", "dialog.open:hasOwner=false"]);
        expect(onLog).toHaveBeenCalledWith(
            "warn",
            "win32_dialog_owner_create_failed",
            undefined,
            expect.any(Error),
        );
    });

    it("darwin / linux 严格隔离：不创建属主窗口，直接走原有无父窗口路径", async () => {
        const createOwnerWindow = vi.fn();
        const events: string[] = [];

        for (const platform of ["darwin", "linux"] as const) {
            const res = await withWin32DialogOwner(
                {
                    platform,
                    getWorkArea: () => ({
                        x: 0,
                        y: 0,
                        width: 1440,
                        height: 900,
                    }),
                    createOwnerWindow,
                },
                async (owner) => {
                    events.push(`${platform}:owner=${String(owner)}`);
                    return `${platform}-ok`;
                },
            );
            expect(res).toBe(`${platform}-ok`);
        }

        expect(createOwnerWindow).not.toHaveBeenCalled();
        expect(events).toEqual([
            "darwin:owner=undefined",
            "linux:owner=undefined",
        ]);
    });
});

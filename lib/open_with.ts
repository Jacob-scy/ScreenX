import { renderSendSync } from "./ipc";

const { execFile } =
    require("node:child_process") as typeof import("node:child_process");
const path = require("node:path") as typeof import("node:path");

export interface OpenWithCommandSpec {
    file: string;
    args: string[];
    options?: {
        cwd?: string;
        windowsHide?: boolean;
    };
}

export function buildOpenWithCommand(
    targetPath: string,
    opts?: {
        platform?: NodeJS.Platform;
        env?: NodeJS.ProcessEnv;
        runPath?: string;
    },
): OpenWithCommandSpec | null {
    if (!targetPath) {
        return null;
    }
    const platform = opts?.platform ?? process.platform;
    const env = opts?.env ?? process.env;

    switch (platform) {
        case "win32": {
            const sysRoot = env.SystemRoot || "C:\\Windows";
            const rundll32 = path.win32.join(
                sysRoot,
                "System32",
                "rundll32.exe",
            );
            const dllEntry = `${path.win32.join(sysRoot, "System32", "shell32.dll")},OpenAs_RunDLL`;
            return {
                file: rundll32,
                args: [dllEntry, targetPath],
                options: { windowsHide: true },
            };
        }
        case "linux": {
            const runPath = opts?.runPath ?? renderSendSync("runPath", []);
            const desktop = (env.XDG_SESSION_DESKTOP ?? "").trim();
            const binName =
                desktop === "KDE" ? "kde-open-with" : "gtk-open-with";
            const libDir = path.posix.join(runPath, "lib");
            return {
                file: path.posix.join(libDir, binName),
                args: [targetPath],
                options: { cwd: libDir },
            };
        }
        case "darwin": {
            return {
                file: "open",
                args: [targetPath],
            };
        }
        default:
            return null;
    }
}

function open(targetPath: string) {
    const spec = buildOpenWithCommand(targetPath);
    if (!spec) {
        return;
    }
    execFile(spec.file, spec.args, spec.options ?? {});
}

export default open;

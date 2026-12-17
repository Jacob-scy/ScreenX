import { execFileSync } from "node:child_process";
import {
    mkdirSync,
    mkdtempSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import yauzl from "yauzl";
import {
    LEGACY_PORTABLE_DIR_NAME,
    PORTABLE_DATA_DIR_NAME,
    PORTABLE_MARKER_FILE,
    resolveUserDataPath,
} from "../src/main/user-data-path";

const portableZipHelper = require("../scripts/portable-zip-marker") as {
    PORTABLE_MARKER_FILE: string;
    isWindowsPortableZip: (p: string) => boolean;
    resolve7zaPath: () => string | null;
    injectPortableMarkerIntoZip: (zipPath: string) => void;
};

const createdDirs: string[] = [];

function makeTempDir() {
    const dir = mkdtempSync(join(tmpdir(), "screenx-portable-test-"));
    createdDirs.push(dir);
    return dir;
}

function listZipEntries(zipPath: string): Promise<string[]> {
    return new Promise((resolveList, reject) => {
        const entries: string[] = [];
        yauzl.open(zipPath, { lazyEntries: true }, (err, zipfile) => {
            if (err || !zipfile) {
                reject(err ?? new Error("Failed to open zip"));
                return;
            }
            zipfile.readEntry();
            zipfile.on("entry", (entry) => {
                entries.push(entry.fileName);
                zipfile.readEntry();
            });
            zipfile.on("end", () => {
                zipfile.close();
                resolveList(entries);
            });
            zipfile.on("error", reject);
        });
    });
}

afterEach(() => {
    for (const dir of createdDirs.splice(0)) {
        try {
            rmSync(dir, { recursive: true, force: true });
        } catch {}
    }
});

describe("resolveUserDataPath - 便携版标记检测与目录选择", () => {
    it("无便携标记时返回空串，保持安装版默认 %APPDATA%\\ScreenX 路径不变", () => {
        const exeDir = makeTempDir();
        const runPath = join(exeDir, "resources", "app");
        mkdirSync(runPath, { recursive: true });

        const res = resolveUserDataPath({
            argv: [],
            execPath: join(exeDir, "ScreenX.exe"),
            runPath,
            isPackaged: true,
        });

        expect(res).toEqual({
            userDataPath: "",
            mode: "default",
            isPortable: false,
        });
    });

    it("打包态检测到 exe 同目录存在 portable.flag 时，配置落点切到 exe 同目录 data/ 子目录", () => {
        const exeDir = makeTempDir();
        const runPath = join(exeDir, "resources", "app");
        mkdirSync(runPath, { recursive: true });
        const markerPath = join(exeDir, PORTABLE_MARKER_FILE);
        writeFileSync(markerPath, "portable\n", "utf8");

        const res = resolveUserDataPath({
            argv: [],
            execPath: join(exeDir, "ScreenX.exe"),
            runPath,
            isPackaged: true,
        });

        expect(res).toEqual({
            userDataPath: join(exeDir, PORTABLE_DATA_DIR_NAME),
            mode: "portable-marker",
            isPortable: true,
            markerPath,
        });
    });

    it("CLI --userData 优先级高于 portable.flag，供自动化与隔离测试使用", () => {
        const exeDir = makeTempDir();
        const customDir = join(exeDir, "custom-userdata");
        writeFileSync(join(exeDir, PORTABLE_MARKER_FILE), "portable\n", "utf8");

        const res = resolveUserDataPath({
            argv: [`--userData=${customDir}`],
            execPath: join(exeDir, "ScreenX.exe"),
            runPath: join(exeDir, "resources", "app"),
            isPackaged: true,
        });

        expect(res).toEqual({
            userDataPath: resolve(customDir),
            mode: "cli",
            isPortable: false,
        });
    });

    it("preload_config 支持相对路径并优先于 portable.flag", () => {
        const exeDir = makeTempDir();
        const runPath = join(exeDir, "resources", "app");
        mkdirSync(runPath, { recursive: true });
        writeFileSync(join(exeDir, "preload_config"), "./custom_cfg\n", "utf8");
        writeFileSync(join(exeDir, PORTABLE_MARKER_FILE), "portable\n", "utf8");

        const res = resolveUserDataPath({
            argv: [],
            execPath: join(exeDir, "ScreenX.exe"),
            runPath,
            isPackaged: true,
        });

        expect(res.mode).toBe("preload-config");
        expect(res.userDataPath).toBe(resolve(exeDir, "./custom_cfg"));
        expect(res.isPortable).toBe(false);
    });

    it("兼容旧版 portable/ 目录（不存在 portable.flag 时回退识别）", () => {
        const exeDir = makeTempDir();
        const runPath = join(exeDir, "resources", "app");
        const legacyDir = join(exeDir, LEGACY_PORTABLE_DIR_NAME);
        mkdirSync(runPath, { recursive: true });
        mkdirSync(legacyDir, { recursive: true });

        const res = resolveUserDataPath({
            argv: [],
            execPath: join(exeDir, "ScreenX.exe"),
            runPath,
            isPackaged: true,
        });

        expect(res).toEqual({
            userDataPath: legacyDir,
            mode: "portable-dir",
            isPortable: true,
            markerPath: legacyDir,
        });
    });
});

describe("portable-zip-marker - 便携版打包产物自动携带 portable.flag", () => {
    it("只匹配 Windows 便携 zip，不匹配 NSIS 安装包、macOS zip 与源码 zip", () => {
        expect(
            portableZipHelper.isWindowsPortableZip(
                "/build/ScreenX-1.0.0-win.zip",
            ),
        ).toBe(true);
        expect(
            portableZipHelper.isWindowsPortableZip(
                "C:\\build\\ScreenX-1.0.0-win.zip",
            ),
        ).toBe(true);
        expect(
            portableZipHelper.isWindowsPortableZip(
                "/build/ScreenX-Setup-1.0.0.exe",
            ),
        ).toBe(false);
        expect(
            portableZipHelper.isWindowsPortableZip(
                "/build/ScreenX-1.0.0-mac-arm64.zip",
            ),
        ).toBe(false);
        expect(
            portableZipHelper.isWindowsPortableZip(
                "/release/v1.0.0/ScreenX-1.0.0-source.zip",
            ),
        ).toBe(false);
    });

    it("向便携 zip 根目录注入 portable.flag 且与 ScreenX.exe 同级", async () => {
        const dir = makeTempDir();
        const fakeExe = join(dir, "ScreenX.exe");
        writeFileSync(fakeExe, "MZ-stub", "utf8");
        const zipPath = join(dir, "ScreenX-1.0.0-win.zip");

        const path7za = portableZipHelper.resolve7zaPath();
        if (path7za) {
            execFileSync(path7za, ["a", "-tzip", zipPath, fakeExe], {
                stdio: "pipe",
            });
        } else if (process.platform === "win32") {
            execFileSync(
                "powershell",
                [
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-Command",
                    `Compress-Archive -Path '${fakeExe.replace(/'/g, "''")}' -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`,
                ],
                { stdio: "pipe" },
            );
        } else {
            execFileSync("zip", ["-j", "-q", zipPath, fakeExe], {
                stdio: "pipe",
            });
        }

        portableZipHelper.injectPortableMarkerIntoZip(zipPath);

        const entries = await listZipEntries(zipPath);
        expect(entries).toContain("ScreenX.exe");
        expect(entries).toContain(PORTABLE_MARKER_FILE);
    });
});

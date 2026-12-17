// @ts-check
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const PORTABLE_MARKER_FILE = "portable.flag";
const PORTABLE_MARKER_CONTENT =
    "ScreenX Portable Mode marker file.\nWhen present next to ScreenX.exe, ScreenX stores configuration and user data in ./data.\n";

/**
 * 判断构建产物是否为 Windows 便携版 zip（不匹配 NSIS 安装包、macOS zip 或源码 zip）
 * @param {string} artifactPath
 * @returns {boolean}
 */
function isWindowsPortableZip(artifactPath) {
    const base = path.basename(artifactPath).toLowerCase();
    return (
        base.endsWith(".zip") &&
        base.includes("-win") &&
        !base.includes("source")
    );
}

/**
 * 解析 electron-builder 内置且可执行的 7za 路径
 * @returns {string | null}
 */
function resolve7zaPath() {
    try {
        const eb = require.resolve("electron-builder");
        const ab = require.resolve("app-builder-lib", { paths: [eb] });
        const sevenZipBinPath = require.resolve("7zip-bin", {
            paths: [ab, eb],
        });
        const { path7za } = require(sevenZipBinPath);
        if (path7za && fs.existsSync(path7za)) {
            if (process.platform !== "win32") {
                try {
                    fs.accessSync(path7za, fs.constants.X_OK);
                } catch {
                    return null;
                }
            }
            return path7za;
        }
    } catch {}
    return null;
}

/**
 * 向 Windows 便携版 zip 根目录注入 portable.flag 标记文件，不修改 win-unpacked 目录（避免污染安装版）
 * @param {string} zipPath
 */
function injectPortableMarkerIntoZip(zipPath) {
    if (!fs.existsSync(zipPath)) {
        throw new Error(`Portable zip not found: ${zipPath}`);
    }
    const tmpDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "screenx-portable-flag-"),
    );
    const markerFile = path.join(tmpDir, PORTABLE_MARKER_FILE);
    try {
        fs.writeFileSync(markerFile, PORTABLE_MARKER_CONTENT, "utf8");
        const path7za = resolve7zaPath();
        if (path7za) {
            execFileSync(path7za, ["a", "-tzip", zipPath, markerFile], {
                stdio: "pipe",
            });
            return;
        }
        if (process.platform === "win32") {
            const escapedZip = zipPath.replace(/'/g, "''");
            const escapedMarker = markerFile.replace(/'/g, "''");
            execFileSync(
                "powershell",
                [
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-Command",
                    `Add-Type -AssemblyName System.IO.Compression.FileSystem; $z = [System.IO.Compression.ZipFile]::Open('${escapedZip}', 'Update'); $e = $z.GetEntry('${PORTABLE_MARKER_FILE}'); if ($e) { $e.Delete() }; [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z, '${escapedMarker}', '${PORTABLE_MARKER_FILE}') | Out-Null; $z.Dispose()`,
                ],
                { stdio: "pipe" },
            );
            return;
        }
        execFileSync("zip", ["-j", "-q", zipPath, markerFile], {
            stdio: "pipe",
        });
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

module.exports = {
    PORTABLE_MARKER_FILE,
    PORTABLE_MARKER_CONTENT,
    isWindowsPortableZip,
    resolve7zaPath,
    injectPortableMarkerIntoZip,
};

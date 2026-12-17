import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import minimist from "minimist";

/** 便携版标记文件名（放置在 ScreenX.exe 同级目录） */
export const PORTABLE_MARKER_FILE = "portable.flag";

/** 便携版用户数据子目录名（位于 ScreenX.exe 同级目录下：./data） */
export const PORTABLE_DATA_DIR_NAME = "data";

/** 历史兼容：旧版 portable 目录名 */
export const LEGACY_PORTABLE_DIR_NAME = "portable";

export type UserDataPathMode =
    | "cli"
    | "preload-config"
    | "portable-marker"
    | "portable-dir"
    | "default";

export interface ResolvedUserDataPath {
    userDataPath: string;
    mode: UserDataPathMode;
    isPortable: boolean;
    markerPath?: string;
}

export interface UserDataFsDeps {
    existsSync: (p: string) => boolean;
    isFile: (p: string) => boolean;
    isDirectory: (p: string) => boolean;
    readFileSync: (p: string) => string;
}

const defaultFsDeps: UserDataFsDeps = {
    existsSync: (p) => existsSync(p),
    isFile: (p) => {
        try {
            return statSync(p).isFile();
        } catch {
            return false;
        }
    },
    isDirectory: (p) => {
        try {
            return statSync(p).isDirectory();
        } catch {
            return false;
        }
    },
    readFileSync: (p) => readFileSync(p, "utf8"),
};

export interface ResolveUserDataPathOptions {
    argv: string[];
    execPath: string;
    runPath: string;
    isPackaged: boolean;
    fsDeps?: UserDataFsDeps;
}

/**
 * 解析应用 userData 目录：
 * 1. CLI --userData（最高优先级，供测试与自动化脚本使用）
 * 2. preload_config 文件（exe 同级目录优先，其次 runPath）
 * 3. 便携标记文件 portable.flag（打包态检测 exe 同级目录，开发态检测 runPath）-> 落盘到同级 data/ 子目录
 * 4. 兼容旧版 portable/ 目录
 * 5. 无任何标记时返回空串，保持 Electron 默认 %APPDATA%\ScreenX 行为不变（安装版不受影响）
 */
export function resolveUserDataPath(
    options: ResolveUserDataPathOptions,
): ResolvedUserDataPath {
    const fsDeps = options.fsDeps ?? defaultFsDeps;
    const parsedArgs = minimist(options.argv);
    const cliUserData =
        typeof parsedArgs.userData === "string"
            ? parsedArgs.userData.trim()
            : "";
    if (cliUserData) {
        return {
            userDataPath: resolve(cliUserData),
            mode: "cli",
            isPortable: false,
        };
    }

    const exeDir = dirname(options.execPath);
    const candidateDirs = options.isPackaged
        ? Array.from(new Set([exeDir, options.runPath]))
        : [options.runPath];

    for (const dir of candidateDirs) {
        const preloadFile = join(dir, "preload_config");
        if (fsDeps.existsSync(preloadFile) && fsDeps.isFile(preloadFile)) {
            try {
                const raw = fsDeps.readFileSync(preloadFile).trim();
                if (raw) {
                    const target = raw.startsWith(".")
                        ? resolve(dir, raw)
                        : resolve(raw);
                    return {
                        userDataPath: target,
                        mode: "preload-config",
                        isPortable: false,
                        markerPath: preloadFile,
                    };
                }
            } catch {}
        }
    }

    const portableBaseDir = options.isPackaged ? exeDir : options.runPath;
    const markerPath = join(portableBaseDir, PORTABLE_MARKER_FILE);
    if (fsDeps.existsSync(markerPath) && fsDeps.isFile(markerPath)) {
        return {
            userDataPath: join(portableBaseDir, PORTABLE_DATA_DIR_NAME),
            mode: "portable-marker",
            isPortable: true,
            markerPath,
        };
    }

    for (const dir of candidateDirs) {
        const legacyPortableDir = join(dir, LEGACY_PORTABLE_DIR_NAME);
        if (
            fsDeps.existsSync(legacyPortableDir) &&
            fsDeps.isDirectory(legacyPortableDir)
        ) {
            return {
                userDataPath: legacyPortableDir,
                mode: "portable-dir",
                isPortable: true,
                markerPath: legacyPortableDir,
            };
        }
    }

    return {
        userDataPath: "",
        mode: "default",
        isPortable: false,
    };
}

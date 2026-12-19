// @ts-check
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, execSync } = require("node:child_process");
const yauzl = require("yauzl");
const {
    PORTABLE_MARKER_FILE,
    injectPortableMarkerIntoZip,
    isWindowsPortableZip,
} = require("./scripts/portable-zip-marker");

function ensureDir(dir) {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
}

/**
 * @param {string} url
 */
async function downloadBuffer(url) {
    console.log(url);
    const b = await (await fetch(url)).arrayBuffer();
    return Buffer.from(b);
}
/**
 * @param {string} url
 * @param {string} targetDir
 */
async function download(url, targetDir) {
    const b = await downloadBuffer(url);
    ensureDir(targetDir);
    const fileName = url.split("/").at(-1);
    if (fileName) fs.writeFileSync(path.join(targetDir, fileName), b);
}
/**
 * @param {string} url
 * @param {string} targetDir
 */
async function downloadUnzip(url, targetDir) {
    const b = await downloadBuffer(url);
    ensureDir(targetDir);
    const fileName = url.split("/").at(-1);
    return new Promise((resolve, reject) => {
        yauzl.fromBuffer(b, { lazyEntries: true }, (err, zipfile) => {
            if (err) throw err;
            zipfile.readEntry();
            console.log(`开始解压 ${fileName} 到 ${targetDir}`);
            zipfile.on("entry", (entry) => {
                const filePath = path.join(targetDir, entry.fileName);
                if (/\/$/.test(entry.fileName)) {
                    ensureDir(filePath);
                    zipfile.readEntry();
                } else {
                    zipfile.openReadStream(entry, (err, readStream) => {
                        if (err) throw err;
                        ensureDir(path.dirname(filePath));
                        const writeStream = fs.createWriteStream(filePath);
                        readStream.pipe(writeStream);
                        writeStream.on("finish", () => {
                            zipfile.readEntry();
                        });
                    });
                }
            });
            zipfile.on("end", () => {
                zipfile.close();
                resolve(true);
            });
        });
    });
}

/**
 * @param {string} dir
 */
function checkPath(dir) {
    return (
        fs.existsSync(dir) &&
        (fs.statSync(dir).isFile() ||
            (fs.statSync(dir).isDirectory() && fs.readdirSync(dir).length > 0))
    );
}

const arch =
    (process.env.npm_config_arch || process.env.M_ARCH || process.arch) ===
    "arm64"
        ? "arm64"
        : "x64";

const platform = process.platform;
const platformMap = { linux: "linux", win32: "win", darwin: "mac" };
/**
 * @type {"linux"|"win"|"mac"}
 */
const platform2 = platformMap[platform];

// const githubUrl = "https://gh-proxy.com/https://github.com" || true;
const githubUrl = "https://github.com";

const beforePack = async () => {
    if (!checkPath("./assets/onnx/ppocr/ppocr6_small_rec.onnx")) {
        ensureDir("./assets/onnx/ppocr");
        await downloadUnzip(
            `${githubUrl}/xushengfeng/eSearch-OCR/releases/download/4.0.0/ppocr_v6_small.zip`,
            "./assets/onnx/ppocr/",
        );
    }
    if (!checkPath("./assets/onnx/ppocr/doc_cls.onnx")) {
        await download(
            `${githubUrl}/xushengfeng/eSearch-OCR/releases/download/8.1.0/doc_cls.onnx`,
            "./assets/onnx/ppocr/",
        );
    }
    if (!checkPath("./assets/onnx/seg")) {
        ensureDir("./assets/onnx/seg");
        await download(
            `${githubUrl}/xushengfeng/eSearch-seg/releases/download/1.0.0/seg.onnx`,
            "./assets/onnx/seg/",
        );
    }
    if (process.platform === "win32" && !checkPath("./lib/copy.exe")) {
        fs.writeFileSync(
            "./lib/copy.exe",
            await downloadBuffer(
                `${githubUrl}/xushengfeng/ctrlc/releases/download/0.1.0/copy.exe`,
            ),
        );
    }
};

/**
 * @type import("electron-builder").Configuration
 */
const build = {
    productName: "ScreenX",
    appId: "com.personal.screenx",
    executableName: "ScreenX",
    directories: {
        output: "build",
    },
    icon: "./assets/logo",
    electronDist: path.resolve(__dirname, "node_modules/electron/dist"),
    npmRebuild: false,
    fileAssociations: [
        {
            ext: "svg",
            mimeType: "image/svg+xml",
            role: "Editor",
        },
        {
            ext: "png",
            mimeType: "image/png",
            role: "Editor",
        },
        {
            ext: "jpg",
            mimeType: "image/jpeg",
            role: "Editor",
        },
    ],
    asar: false,
    artifactName: `\${productName}-\${version}-\${platform}.\${ext}`,
    beforePack: beforePack,
    linux: {
        category: "Utility",
        target: [
            { target: "tar.gz", arch },
            { target: "deb", arch },
            { target: "rpm", arch },
            { target: "AppImage", arch },
        ],
        files: [
            "!assets/logo/icon.icns",
            "!assets/logo/icon.ico",
            "!node_modules/onnxruntime-node/bin/napi-v3/win32",
            "!node_modules/onnxruntime-node/bin/napi-v3/darwin",
        ],
    },
    deb: {
        depends: ["ffmpeg"],
    },
    rpm: {
        depends: ["ffmpeg-free"],
    },
    mac: {
        icon: "./assets/branding/ScreenX.icns",
        identity: null,
        notarize: false,
        hardenedRuntime: false,
        gatekeeperAssess: false,
        artifactName: "${productName}-${version}-mac-${arch}.${ext}",
        extendInfo: {
            NSScreenCaptureUsageDescription:
                "ScreenX 需要屏幕录制权限以截取屏幕画面与滚动长截图。",
            NSAppleEventsUsageDescription:
                "ScreenX 需要辅助功能与自动化权限以模拟复制当前选区文本。",
        },
        files: [
            "!release/**",
            "!upload_to_r2/**",
            "!build/**",
            "!temp/**",
            "!scripts/**",
            "!docs/**",
            "!*.zip",
            "!*.exe",
            "!*.dmg",
            "!lib/copy.exe",
            "!lib/gtk-open-with",
            "!lib/kde-open-with",
            "!assets/logo/icon.ico",
            "!assets/branding/ScreenX.ico",
            "!assets/branding/screenx-icon.ico",
            "!node_modules/onnxruntime-node/bin/**/win32",
            "!node_modules/onnxruntime-node/bin/**/linux",
        ],
        target: [
            {
                target: "dmg",
                arch: arch,
            },
            {
                target: "zip",
                arch: arch,
            },
        ],
    },
    dmg: {
        writeUpdateInfo: false,
    },
    win: {
        icon: "./assets/branding/ScreenX.ico",
        // 代码签名（可选，缺省不签名、不伪造签名）：
        // 有 Authenticode 证书时，通过环境变量提供，打包即自动对主程序 / 安装包 / 卸载器做签名；
        // 未提供证书时保持未签名产物。
        //  - CSC_CERT_FILE：.pfx / .p12 证书文件路径（或由 electron-builder 自动读取 CSC_LINK）
        //  - CSC_KEY_PASSWORD：证书密码（或 CSC_KEY_PASSWORD 标准环境变量）
        //  - CSC_SUBJECT_NAME：从 Windows 证书库按主题名选择证书（与证书文件二选一）
        signtoolOptions: {
            certificateFile: process.env.CSC_CERT_FILE || undefined,
            certificatePassword: process.env.CSC_KEY_PASSWORD || undefined,
            certificateSubjectName: process.env.CSC_SUBJECT_NAME || undefined,
            signingHashAlgorithms: ["sha256"],
        },
        target: [
            {
                target: "nsis",
                arch: arch,
            },
            {
                target: "zip",
                arch: arch,
            },
        ],
        files: [
            "!release/**",
            "!upload_to_r2/**",
            "!build/**",
            "!temp/**",
            "!scripts/**",
            "!docs/**",
            "!*.zip",
            "!*.exe",
            "!lib/gtk-open-with",
            "!lib/kde-open-with",
            "!assets/logo/icon.icns",
            "!assets/logo/1024x1024.png",
            "!assets/logo/512x512.png",
            "!node_modules/onnxruntime-node/bin/**/linux",
            "!node_modules/onnxruntime-node/bin/**/darwin",
        ],
    },
    nsis: {
        oneClick: false,
        allowToChangeInstallationDirectory: true,
        differentialPackage: false,
        artifactName: "${productName}-Setup-${version}.${ext}",
        installerIcon: "./assets/branding/ScreenX.ico",
        uninstallerIcon: "./assets/branding/ScreenX.ico",
        installerHeaderIcon: "./assets/branding/ScreenX.ico",
        shortcutName: "ScreenX",
    },
    afterPack: async (c) => {
        const localsPath = path.join(c.appOutDir, "locales");
        const suportLan = fs
            .readdirSync(path.join(__dirname, "lib/translate"))
            .filter((file) => {
                return (
                    file.endsWith(".json") &&
                    !file.startsWith("source") &&
                    !file.startsWith(".")
                );
            })
            .map((i) => i.replace(".json", ""))
            .concat("zh-HANS")
            .map((i) => i.split("-")[0]);
        if (c.electronPlatformName === "darwin") {
            const appName = `${c.packager.appInfo.productFilename}.app`;
            const appBundlePath = path.join(c.appOutDir, appName);
            if (fs.existsSync(appBundlePath)) {
                console.log(
                    `[afterPack] Applying ad-hoc signature to ${appBundlePath}...`,
                );
                execFileSync(
                    "codesign",
                    ["--force", "--deep", "--sign", "-", appBundlePath],
                    { stdio: "inherit" },
                );
                execFileSync(
                    "codesign",
                    ["--verify", "--deep", "--strict", appBundlePath],
                    { stdio: "inherit" },
                );
                console.log("[afterPack] Ad-hoc signature verified.");
            }
            return;
        }
        if (process.platform !== "darwin")
            try {
                const files = fs
                    .readdirSync(localsPath)
                    .filter(
                        (i) =>
                            !suportLan.includes(
                                i.replace(".pak", "").split("-")[0],
                            ),
                    );
                for (const i of files) {
                    fs.rmSync(path.join(localsPath, i));
                }
                console.log("移除原生语言包");
            } catch (error) {
                console.log(error);
            }
    },
    afterAllArtifactBuild: async (buildResult) => {
        const winPortableZips = (buildResult.artifactPaths || []).filter(
            isWindowsPortableZip,
        );
        for (const zipPath of winPortableZips) {
            injectPortableMarkerIntoZip(zipPath);
            console.log(
                `[afterAllArtifactBuild] Added ${PORTABLE_MARKER_FILE} to ${zipPath}`,
            );
        }
        return [];
    },
};

const archFilter = arch === "arm64" ? "x64" : "arm64";
const otherPlatform = Object.keys(platformMap).filter((i) => i !== platform);

/** @type {string[]|undefined} */
// @ts-ignore
const files = build[platform2]?.files;

// 移除 onnxruntime-node 对应平台非目标架构二进制
files?.push(
    platform === "darwin"
        ? `!node_modules/onnxruntime-node/bin/**/${platform}/${archFilter}`
        : `!node_modules/onnxruntime-node/bin/napi-v3/${platform}/${archFilter}`,
);

// 移除 uiohook-napi/prebuilds
for (const i of otherPlatform) {
    files?.push(`!node_modules/uiohook-napi/prebuilds/${i}-arm64`);
    files?.push(`!node_modules/uiohook-napi/prebuilds/${i}-x64`);
}
files?.push(`!node_modules/uiohook-napi/prebuilds/${platform}-${archFilter}`);

if (arch !== process.arch) {
    execSync("pnpm install --force"); // 安装node-screenshots
}

// 移除 node-screenshots其他平台架构
const nodeScreenshotsList = [
    "win32-x64-msvc",
    "win32-ia32-msvc",
    "win32-arm64-msvc",
    "linux-x64-gnu",
    "linux-x64-musl",
    "linux-arm64-gnu",
    "linux-loong64-gnu",
    "darwin-x64",
    "darwin-arm64",
];
for (const i of nodeScreenshotsList) {
    for (const j of otherPlatform) {
        if (i.startsWith(j)) {
            files?.push(`!node_modules/node-screenshots-${i}`);
        }
    }
    if (i.startsWith(platform)) {
        if (!i.startsWith(`${platform}-${arch}`)) {
            files?.push(`!node_modules/node-screenshots-${i}`);
        }
    }
}

const ignoreDir = [
    ".*",
    "tsconfig*",
    "*.md",
    "*.js",
    "*.yaml",
    "**/*.map",
    "**/*.ts",
    "src",
    "docs",
    "script",
    "test",
    // 非运行时资产：发布站点静态文件 / 站点部署配置 / 开发草稿 / 本地打包日志 / lint 配置
    "release-site",
    "deploy-site",
    "scratch",
    "dist-r3.log",
    "biome.json",
    "node_modules/**/*.flow",
    "node_modules/**/*.md",
    "node_modules/**/*.h", // uiohook
    "node_modules/**/*.c", // uiohook
    "node_modules/**/demo*", // js-clipper
    "node_modules/js-clipper/vendor",
    "node_modules/onnxruntime-node/script",
    "node_modules/**/**esm**",
    "node_modules/**/*.es*",
    "node_modules/esearch-ocr/dist/esearch-ocr.js",
];
const ignoreModule = [
    "qr-scanner-wechat",
    "tar",
    "hotkeys-js",
    "hex-to-css-filter",
    "dkh-ui",
    "xtranslator",
    "fabric",
    "jsdom",
    "canvas",
    "remarkable",
    "autolinker",
    "chroma-js",
    "parse5",
    "source-map",
    "acorn",
    "cssstyle",
    "psl",
    "js-clipper",
    "iso-639-3-to-1",
    "fuse.js",
    "iconv-lite",
    "esprima",
    "decimal.js",
    "@xushengfeng/fasttext_wasm",
    "tar-fs",
    "node-abi",
    "tr46",
    "argparse",
    "mediabunny",
    "picture_match",
];
for (const i of ignoreModule) {
    ignoreDir.push(`node_modules/${i}`);
}
for (let i of ignoreDir) {
    i = `!${i}`;
    files?.push(i);
}

module.exports = build;

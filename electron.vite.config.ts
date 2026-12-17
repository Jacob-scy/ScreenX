import { defineConfig } from "electron-vite";
import { ViteImageOptimizer } from "vite-plugin-image-optimizer";
import { analyzer } from "vite-bundle-analyzer";
import * as path from "node:path";
import { tmpdir } from "node:os";

export default defineConfig(({ mode }) => ({
    main: {
        build: {
            minify: false,
        },
    },
    renderer: {
        worker: {
            format: "es",
        },
        optimizeDeps: {
            exclude: [
                "node-screenshots",
                "onnxruntime-node",
                "uiohook-napi",
                "esearch-ocr",
                "esearch-seg",
            ],
        },
        build: {
            rollupOptions: {
                input: {
                    editor: path.resolve(__dirname, "src/renderer/editor.html"),
                    clip: path.resolve(__dirname, "src/renderer/capture.html"),
                    setting: path.resolve(
                        __dirname,
                        "src/renderer/setting.html",
                    ),
                    ding: path.resolve(__dirname, "src/renderer/ding.html"),
                    browser_bg: path.resolve(
                        __dirname,
                        "src/renderer/browser_bg.html",
                    ),
                    translate: path.resolve(
                        __dirname,
                        "src/renderer/translate.html",
                    ),
                    toast: path.resolve(__dirname, "src/renderer/toast.html"),
                },
            },
            assetsInlineLimit: 0,
            minify: false,
            sourcemap: true,
        },
        plugins: [
            ViteImageOptimizer({
                cache: true,
                cacheLocation: path.join(tmpdir(), "ScreenX_build"),
                logStats: false,
                include: /.*\svg$/,
            }),
            mode === "analyze" ? analyzer() : undefined,
        ],
        define: {
            "process.platform": "process.platform",
        },
    },
}));

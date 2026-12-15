# deploy-site — ScreenX 站点与下载站部署

用于重建 / 复现 ScreenX 的两套静态服务（均由 nginx 容器提供，只监听回环地址，由宿主机反向代理对外提供域名与 TLS）：

| 服务 | 容器内根目录 | 宿主机来源 | 默认端口 | 对外域名 |
| :--- | :--- | :--- | :--- | :--- |
| `screenx-web` | `/usr/share/nginx/html` | `../release-site` | `127.0.0.1:8090` | `https://screenx.jacobscy.xyz/` |
| `screenx-download` | `/usr/share/nginx/files` | `$SCREENX_DOWNLOADS_DIR` | `127.0.0.1:8091` | `https://download.jacobscy.xyz/` |

## 文件说明

- `docker-compose.yml`：两个 nginx 服务定义，端口与下载目录均可通过环境变量覆盖。
- `web.conf`：官网站点配置（自定义 404、`/favicon.ico`、`/release`、`/privacy` 重定向、`server_tokens off`、静态资源缓存、HTML 不缓存、安全响应头）。
- `download.conf`：下载站配置（文件直供、按扩展名设置 `Content-Type` 与长缓存、`latest.json` 短缓存 + 跨域、JSON 404、目录列举关闭）。

## 环境变量

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `SCREENX_WEB_PORT` | `8090` | 官网宿主机端口 |
| `SCREENX_DOWNLOAD_PORT` | `8091` | 下载站宿主机端口 |
| `SCREENX_DOWNLOADS_DIR` | `$HOME/devlab/public-downloads` | 下载产物根目录（宿主机路径） |

## 生产环境（宿主机 8090 / 8091）

```bash
cd deploy-site
docker compose up -d          # 项目名固定为 screenx-sites
docker compose ps
curl -I http://127.0.0.1:8090/healthz
curl -I http://127.0.0.1:8091/healthz
```

> 生产环境在宿主机上重启容器属于变更操作，执行前请确认当前没有待验证的站点改动；

## 本地隔离预览（推荐用于验证，不影响生产）

用独立项目名 + 独立端口启动，避免触碰正在运行的 `8090/8091` 容器：

```bash
cd deploy-site
SCREENX_WEB_PORT=18090 SCREENX_DOWNLOAD_PORT=18091 \
  SCREENX_DOWNLOADS_DIR=/tmp/fixture-downloads \
  docker compose -p screenx-sites-preview up -d

# 验证后回收
docker compose -p screenx-sites-preview down
```

## 配置语法校验（无需起容器）

```bash
docker run --rm --entrypoint nginx -v "$PWD/web.conf":/etc/nginx/conf.d/default.conf:ro nginx:alpine -t
docker run --rm --entrypoint nginx -v "$PWD/download.conf":/etc/nginx/conf.d/default.conf:ro nginx:alpine -t
```

## 回归检查

改动站点或部署配置后，先跑这两组检查（在仓库根目录执行）：

```bash
# 静态检查：配置关键指令、内部链接/锚点、平台与托管口径、scroll-margin、移动导航、校验和一致性
node scripts/check-release-site.mjs

# 运行时检查（需本机有 electron，即仓库依赖装好）：390px 布局与交互、锚点遮挡、hash 与后退、复制按钮
pnpm run check:site:layout

# 两组一起跑
pnpm run check:site:all
```

`check-release-site.mjs` 零依赖，可放进任意 CI；`check-release-site-layout.mjs` 会真实渲染页面并测量布局，
运行到剪贴板用例时会短暂显示一个 390×844 的窗口（浏览器要求文档处于焦点才能写剪贴板）。

## 下载站目录约定

```text
$SCREENX_DOWNLOADS_DIR/
└── screenx/
    ├── latest.json                      # 版本元数据（短缓存 + CORS）
    └── v1.0.0/
        ├── ScreenX-Setup-1.0.0.exe
        ├── ScreenX-1.0.0-win.zip
        ├── ScreenX-1.0.0-mac-arm64.zip
        ├── ScreenX-1.0.0-source.zip
        └── SHA256SUMS.txt
```

站点不生成、也不假设任何产物存在：文件缺失时下载站返回 JSON 404，站点侧按下述实际情况如实标注。

## 历史说明

`scripts/deploy-site.js`、`scripts/publish-r2.js`（Cloudflare Pages / R2）为早期发布通道，已不再使用；当前生产以本目录的 nginx + compose 为准。两者的脚本本体暂未删除，清理时需同步更新 `package.json` 的 `release` 流水线。

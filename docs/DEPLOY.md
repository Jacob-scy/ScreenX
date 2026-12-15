# ScreenX 发布与部署

> 适用：ScreenX v1.0.0（Windows x64 / macOS Apple Silicon）
> 最后更新：2026-12-15
> 部署方式：宿主机 Docker + nginx 容器（官网 + 下载站），桌面端本地打包分发

## 1. 拓扑

```text
浏览器
  │
  ├─ https://screenx.jacobscy.xyz/   → 宿主机反代 → 127.0.0.1:8090  screenx-web      (release-site/)
  └─ https://download.jacobscy.xyz/ → 宿主机反代 → 127.0.0.1:8091  screenx-download (public-downloads/)
```

两套服务均为 `nginx:alpine`，只监听回环地址，配置与启动方式见 [`deploy-site/README.md`](../deploy-site/README.md)。
宿主机反向代理只负责域名与 TLS，站点行为（404、缓存、Content-Type、重定向）全部由 `deploy-site/*.conf` 决定。

## 2. 目录约定

| 路径 | 内容 | 是否入库 |
| :--- | :--- | :--- |
| `release-site/` | 官网静态站（首页 / 版本发布 / 隐私说明 / 404） | 是 |
| `deploy-site/` | nginx 与 compose 部署配置 | 是 |
| `$HOME/devlab/public-downloads/screenx/` | 下载产物与 `latest.json` | 否（宿主机构建产物） |
| `build/` | electron-builder 本地构建输出 | 否（已 gitignore） |

下载站目录结构：

```text
public-downloads/screenx/
├── latest.json
└── v1.0.0/
    ├── ScreenX-Setup-1.0.0.exe
    ├── ScreenX-1.0.0-win.zip
    ├── ScreenX-1.0.0-mac-arm64.zip
    ├── ScreenX-1.0.0-source.zip
    └── SHA256SUMS.txt
```

## 3. 构建产物

| 资产 | 平台 | 说明 |
| :--- | :--- | :--- |
| `ScreenX-Setup-<v>.exe` | Windows x64 | NSIS 安装包，带快捷方式与卸载向导 |
| `ScreenX-<v>-win.zip` | Windows x64 | 绿色便携版 |
| `ScreenX-<v>-mac-arm64.zip` | macOS arm64 | `build/` 中的 zip 产物（当前尚未上传下载站） |
| `ScreenX-<v>-source.zip` | — | GPL-3.0 对应源码归档 |
| `latest.json` | — | 版本元数据，官网 `script.js` 拉取后刷新下载按钮 |

## 4. 部署步骤

```bash
# 1. 更新站点文件（release-site/ 为容器挂载目录，改完即生效，无需重启）
git pull

# 2. 首次或配置变更时启动/重建容器
cd deploy-site
SCREENX_DOWNLOADS_DIR="$HOME/devlab/public-downloads" docker compose up -d

# 3. 验证
curl -I http://127.0.0.1:8090/healthz
curl -I http://127.0.0.1:8091/healthz
curl -I http://127.0.0.1:8090/release             # 期望 301 → /release.html
curl -I http://127.0.0.1:8091/screenx/latest.json # 期望 200 application/json
```

配置改动在合入前应先做语法校验与隔离预览（18090/18091），命令见 `deploy-site/README.md`。

## 5. 回归检查

```bash
node scripts/check-release-site.mjs        # 站点与部署配置静态检查
```

检查项覆盖：部署配置关键指令、页面链接与锚点、移动导航、scroll-margin、平台与托管口径、sitemap、校验和复制按钮等。

## 6. 常见问题

**Q1：访问 `/release`、`/privacy` 返回 404？**
站点源文件是 `release.html` / `privacy.html`，短链依赖 `deploy-site/web.conf` 的 301 规则；容器未挂载该配置即会 404。

**Q2：下载站所有链接 502？**
`download.jacobscy.xyz` 的宿主机反代指向 `127.0.0.1:8091`，容器退出后即 502。用 `docker compose ps` 确认 `screenx-download` 是否在运行，并检查挂载目录是否存在。

**Q3：改了站点文件但浏览器还是旧的？**
HTML 为 `no-cache`，CSS/JS 为 7 天缓存且未做内容指纹，样式改动后需强刷（Cmd/Ctrl+Shift+R）。如需长效缓存，应在构建时给静态资源加内容哈希。

**Q4：nginx 报 `unknown directive` 或配置校验失败？**
用 `docker run --rm --entrypoint nginx -v "$PWD/web.conf":/etc/nginx/conf.d/default.conf:ro nginx:alpine -t` 单独校验，避免影响运行中的容器。

**Q5：GPL-3.0 合规要求？**
公开发布二进制时须同时提供对应源码：保留根目录 `LICENSE` 与上游 `xushengfeng` 署名，`NOTICE.md` 说明演进，并把源码归档放进下载站（`ScreenX-<v>-source.zip`）。

**Q6：历史上的 Cloudflare Pages / R2 流程还能用吗？**
`scripts/deploy-site.js`、`scripts/publish-r2.js` 属于早期发布通道，已不在当前部署路径上（生产由本机 nginx 容器提供）。如重新启用需自行验证域名与缓存策略，且不要与本文档描述的 8090/8091 容器混用。

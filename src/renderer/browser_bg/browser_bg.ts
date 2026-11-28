import { ele, initDKH, p, view } from "dkh-ui";

if (typeof process !== "undefined" && process.platform === "darwin") {
    document.documentElement.dataset.platform = "darwin";
}

initDKH({ pureStyle: true });

const pEl = view("y")
    .style({
        width: "100vw",
        height: "100vh",
        alignItems: "center",
        justifyContent: "center",
    })
    .addInto();
const h1 = ele("h1")
    .addInto(pEl)
    .bindSet((v: string, el) => {
        el.innerText = v;
    });
const details = view().addInto(pEl);

const search = new URLSearchParams(location.search);

const defaultTitles: Record<string, string> = {
    "did-fail-load": "加载失败",
    "render-process-gone": "进程崩溃",
    unresponsive: "页面未响应",
    "certificate-error": "证书错误",
};

if (navigator.onLine) {
    const type = search.get("type") ?? "";
    const title = search.get("title") || defaultTitles[type] || "";
    if (title) {
        h1.sv(title);
    }
    if (type === "did-fail-load") {
        const codeLabel = search.get("code_label") || "错误代码：";
        const desLabel = search.get("des_label") || "错误描述：";
        details
            .clear()
            .add([
                p(`${codeLabel}${search.get("err_code") ?? ""}`),
                p(`${desLabel}${search.get("err_des") ?? ""}`),
            ]);
    }
} else {
    h1.sv(search.get("offline_title") || "无网络连接");
}

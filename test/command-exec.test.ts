import { describe, expect, it } from "vitest";
import { buildOpenWithCommand } from "../lib/open_with";
import { parseCommandArgv } from "../src/renderer/screenShot/screenShot";

describe("buildOpenWithCommand - open_with 参数数组构造（防命令注入）", () => {
    it("win32: 含空格、括号与 & 注入载荷的路径均作为独立参数传给 rundll32", () => {
        const trickyPath = "D:\\My Shots\\test (1) & calc.exe.png";
        const spec = buildOpenWithCommand(trickyPath, {
            platform: "win32",
            env: { SystemRoot: "C:\\Windows" },
        });
        expect(spec).toEqual({
            file: "C:\\Windows\\System32\\rundll32.exe",
            args: [
                "C:\\Windows\\System32\\shell32.dll,OpenAs_RunDLL",
                trickyPath,
            ],
            options: { windowsHide: true },
        });
    });

    it("linux: 直接读取 XDG_SESSION_DESKTOP 并通过 cwd + args 调用，不拼接 cd &&", () => {
        const trickyPath = "/tmp/ScreenX/a; rm -rf /; .png";
        const kdeSpec = buildOpenWithCommand(trickyPath, {
            platform: "linux",
            env: { XDG_SESSION_DESKTOP: "KDE\n" },
            runPath: "/opt/ScreenX/",
        });
        expect(kdeSpec).toEqual({
            file: "/opt/ScreenX/lib/kde-open-with",
            args: [trickyPath],
            options: { cwd: "/opt/ScreenX/lib" },
        });

        const gtkSpec = buildOpenWithCommand(trickyPath, {
            platform: "linux",
            env: { XDG_SESSION_DESKTOP: "GNOME" },
            runPath: "/opt/ScreenX",
        });
        expect(gtkSpec).toEqual({
            file: "/opt/ScreenX/lib/gtk-open-with",
            args: [trickyPath],
            options: { cwd: "/opt/ScreenX/lib" },
        });
    });

    it("darwin: 含反引号与 $() 的文件名原样作为单参数传给 open", () => {
        const trickyPath = '/tmp/ScreenX/`touch /tmp/pwn` "$(id)".png';
        const spec = buildOpenWithCommand(trickyPath, {
            platform: "darwin",
        });
        expect(spec).toEqual({
            file: "open",
            args: [trickyPath],
        });
    });

    it("空路径返回 null", () => {
        expect(buildOpenWithCommand("")).toBeNull();
    });
});

describe("parseCommandArgv - 外部截屏器命令安全切分", () => {
    it("解析标准 Linux 截屏命令与参数", () => {
        expect(
            parseCommandArgv("flameshot full -p /dev/shm/screenx-img.png"),
        ).toEqual({
            file: "flameshot",
            args: ["full", "-p", "/dev/shm/screenx-img.png"],
        });
    });

    it("保留 Windows 反斜杠并正确解析双引号包裹的含空格路径", () => {
        expect(
            parseCommandArgv(
                '"C:\\Program Files\\Tool\\cap.exe" -o "D:\\My Shots\\img.png"',
            ),
        ).toEqual({
            file: "C:\\Program Files\\Tool\\cap.exe",
            args: ["-o", "D:\\My Shots\\img.png"],
        });
    });

    it("拦截未加引号的管道、分号、&&、反引号、$()、重定向与换行", () => {
        expect(parseCommandArgv("flameshot full; calc.exe")).toBeNull();
        expect(parseCommandArgv("flameshot full && whoami")).toBeNull();
        expect(parseCommandArgv("scrot - | cat")).toBeNull();
        expect(parseCommandArgv("flameshot `id`")).toBeNull();
        expect(parseCommandArgv("flameshot $(id)")).toBeNull();
        expect(parseCommandArgv("flameshot > /tmp/x.png")).toBeNull();
        expect(parseCommandArgv("flameshot\ncalc")).toBeNull();
    });

    it("拦截空串与未闭合引号", () => {
        expect(parseCommandArgv("   ")).toBeNull();
        expect(
            parseCommandArgv('"C:\\Program Files\\Tool\\cap.exe -o a.png'),
        ).toBeNull();
    });

    it("拦截 Windows .bat / .cmd 批处理文件（含大小写、引号包裹与末尾点号绕过），放行 powershell.exe", () => {
        expect(parseCommandArgv("C:\\Tools\\cap.bat -o a.png")).toBeNull();
        expect(parseCommandArgv('"C:\\Program Files\\cap.CMD" -o a.png')).toBeNull();
        expect(parseCommandArgv('"C:\\Tools\\cap.bat." -o a.png')).toBeNull();
        expect(
            parseCommandArgv('powershell.exe -File "D:\\Scripts\\cap.ps1"'),
        ).toEqual({
            file: "powershell.exe",
            args: ["-File", "D:\\Scripts\\cap.ps1"],
        });
    });
});

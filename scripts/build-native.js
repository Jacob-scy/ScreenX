// @ts-check
const { execSync } = require("node:child_process");

if (process.platform !== "win32") {
    console.log(
        `[build:native] Skip WinCapture.cs compilation on ${process.platform}`,
    );
    process.exit(0);
}

execSync(
    'powershell -ExecutionPolicy Bypass -Command "if (-not (Test-Path resources/bin/wincapture.exe)) { New-Item -ItemType Directory -Path resources/bin -Force | Out-Null; & \'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe\' /target:exe /optimize+ /out:resources/bin/wincapture.exe /r:System.Drawing.dll src/main/native/WinCapture.cs }"',
    { stdio: "inherit" },
);

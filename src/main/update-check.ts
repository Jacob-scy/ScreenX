export const LATEST_META_URLS = [
    "https://download.jacobscy.xyz/latest.json",
    "https://download.jacobscy.xyz/screenx/latest.json",
] as const;

export const RELEASE_PAGE_URL = "https://screenx.jacobscy.xyz/release";

const SEMVER_CORE_RE = /^\d+(\.\d+)*(-[\w.-]+)?$/;

export function normalizeVersion(v: string): string {
    return v.trim().replace(/^[vV]/, "");
}

export function versionCompare(v1: string, v2: string): number {
    const v1Arr = normalizeVersion(v1).split("-")[0].split(".");
    const v2Arr = normalizeVersion(v2).split("-")[0].split(".");
    const len = Math.max(v1Arr.length, v2Arr.length);
    for (let i = 0; i < len; i++) {
        const aRaw = Number(v1Arr.at(i) ?? 0);
        const bRaw = Number(v2Arr.at(i) ?? 0);
        const a = Number.isFinite(aRaw) ? aRaw : 0;
        const b = Number.isFinite(bRaw) ? bRaw : 0;
        if (a > b) {
            return 1;
        }
        if (a < b) {
            return -1;
        }
    }
    return 0;
}

export type UpdateCheckDecision =
    | { status: "update"; version: string; url: string }
    | { status: "up-to-date" }
    | { status: "ignored"; version: string }
    | { status: "invalid" };

export function evaluateLatestUpdate(
    raw: unknown,
    opts: {
        currentVersion: string;
        mode: string;
        ignoreVersion?: string;
        manual?: boolean;
        releasePageUrl?: string;
    },
): UpdateCheckDecision {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return { status: "invalid" };
    }
    const rawVer = (raw as Record<string, unknown>).version;
    if (typeof rawVer !== "string") {
        return { status: "invalid" };
    }
    const remoteVersion = normalizeVersion(rawVer);
    if (!remoteVersion || !SEMVER_CORE_RE.test(remoteVersion)) {
        return { status: "invalid" };
    }

    const currentVersion = normalizeVersion(opts.currentVersion);
    if (!currentVersion || !SEMVER_CORE_RE.test(currentVersion)) {
        return { status: "invalid" };
    }

    let hasUpdate = false;
    if (opts.mode === "dev") {
        hasUpdate = remoteVersion !== currentVersion;
    } else if (opts.mode === "小版本" || opts.manual) {
        hasUpdate = versionCompare(remoteVersion, currentVersion) > 0;
    } else {
        const remoteMajor = remoteVersion.split(".").at(0) ?? "0";
        const currentMajor = currentVersion.split(".").at(0) ?? "0";
        hasUpdate = versionCompare(remoteMajor, currentMajor) > 0;
    }

    if (!hasUpdate) {
        return { status: "up-to-date" };
    }

    const ignoreNorm = opts.ignoreVersion
        ? normalizeVersion(opts.ignoreVersion)
        : "";
    if (!opts.manual && ignoreNorm && ignoreNorm === remoteVersion) {
        return { status: "ignored", version: remoteVersion };
    }

    return {
        status: "update",
        version: remoteVersion,
        url: opts.releasePageUrl || RELEASE_PAGE_URL,
    };
}

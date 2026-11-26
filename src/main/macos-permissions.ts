export const MACOS_SCREEN_CAPTURE_PRIVACY_URL =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";

export const MACOS_ACCESSIBILITY_PRIVACY_URL =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";

export type MacMediaAccessStatus =
    | "not-determined"
    | "granted"
    | "denied"
    | "restricted"
    | "unknown";

export interface ScreenCapturePermissionDeps {
    platform?: NodeJS.Platform;
    forcePrompt?: boolean;
    getScreenAccessStatus: () => MacMediaAccessStatus;
    probeScreenCaptureRegistration?: () => Promise<void>;
    showGuideDialog: () => Promise<boolean>;
    openSystemSettings: (url: string) => Promise<unknown> | unknown;
}

export interface AccessibilityPermissionDeps {
    platform?: NodeJS.Platform;
    isTrustedAccessibility: (prompt: boolean) => boolean;
    showGuideDialog: () => Promise<boolean>;
    openSystemSettings: (url: string) => Promise<unknown> | unknown;
}

export function isScreenCaptureGranted(
    status: string,
    platform: NodeJS.Platform = process.platform,
): boolean {
    if (platform !== "darwin") {
        return true;
    }
    return status === "granted";
}

let screenPermissionPromptActive = false;
let accessibilityPermissionPromptActive = false;

export async function checkAndGuideMacScreenCapturePermission(
    deps: ScreenCapturePermissionDeps,
): Promise<boolean> {
    const platform = deps.platform ?? process.platform;
    if (platform !== "darwin") {
        return true;
    }

    let status = deps.getScreenAccessStatus();
    if (!deps.forcePrompt && isScreenCaptureGranted(status, platform)) {
        return true;
    }

    if (status === "not-determined" && deps.probeScreenCaptureRegistration) {
        try {
            await deps.probeScreenCaptureRegistration();
        } catch {
            // 忽略首次触发注册时的系统拒绝异常，随后统一复查状态
        }
        status = deps.getScreenAccessStatus();
        if (!deps.forcePrompt && isScreenCaptureGranted(status, platform)) {
            return true;
        }
    }

    if (screenPermissionPromptActive) {
        return false;
    }

    screenPermissionPromptActive = true;
    try {
        const shouldOpenSettings = await deps.showGuideDialog();
        if (shouldOpenSettings) {
            await deps.openSystemSettings(MACOS_SCREEN_CAPTURE_PRIVACY_URL);
        }
    } finally {
        screenPermissionPromptActive = false;
    }
    return false;
}

export async function checkAndGuideMacAccessibilityPermission(
    deps: AccessibilityPermissionDeps,
): Promise<boolean> {
    const platform = deps.platform ?? process.platform;
    if (platform !== "darwin") {
        return true;
    }

    if (deps.isTrustedAccessibility(false)) {
        return true;
    }

    if (accessibilityPermissionPromptActive) {
        return false;
    }

    accessibilityPermissionPromptActive = true;
    try {
        // 触发系统辅助功能列表注册，便于用户在设置列表中直接看到 ScreenX
        try {
            deps.isTrustedAccessibility(true);
        } catch {}
        const shouldOpenSettings = await deps.showGuideDialog();
        if (shouldOpenSettings) {
            await deps.openSystemSettings(MACOS_ACCESSIBILITY_PRIVACY_URL);
        }
    } finally {
        accessibilityPermissionPromptActive = false;
    }
    return false;
}

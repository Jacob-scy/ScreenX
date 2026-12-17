import {
    appendFileSync,
    existsSync,
    mkdirSync,
    renameSync,
    statSync,
} from "node:fs";
import { join } from "node:path";
import type { SaveLogEntry, SaveLogLevel } from "../ShareTypes";

export interface SaveLoggerFsDeps {
    existsSync: (p: string) => boolean;
    mkdirSync: (p: string, options: { recursive: true }) => void;
    appendFileSync: (p: string, data: string, encoding: "utf8") => void;
    statSize: (p: string) => number;
    renameSync: (oldPath: string, newPath: string) => void;
}

const defaultFsDeps: SaveLoggerFsDeps = {
    existsSync: (p) => existsSync(p),
    mkdirSync: (p, options) => {
        mkdirSync(p, options);
    },
    appendFileSync: (p, data, encoding) => {
        appendFileSync(p, data, encoding);
    },
    statSize: (p) => {
        try {
            return statSync(p).size;
        } catch {
            return 0;
        }
    },
    renameSync: (oldPath, newPath) => {
        renameSync(oldPath, newPath);
    },
};

const SENSITIVE_KEY_PATTERN =
    /(dataurl|base64|clipboard|screenshot|pixel|image|img|buffer|binary|svg|html|rtf|content|text|body|blob|secret|token|password)/i;

const MAX_STRING_LEN = 500;
const MAX_STACK_LEN = 2000;
const MAX_DEPTH = 4;
const MAX_KEYS = 40;
const MAX_ARRAY_ITEMS = 20;

function sanitizeString(value: string, maxLen = MAX_STRING_LEN): string {
    if (/data:image\//i.test(value)) {
        return "[REDACTED:data-image-url]";
    }
    const normalized = value.replace(/\r?\n/g, "\\n");
    if (normalized.length > maxLen) {
        return `${normalized.slice(0, maxLen)}...[truncated:${normalized.length}]`;
    }
    return normalized;
}

/**
 * 递归脱敏日志参数：
 * - 禁止记录截图像素、二进制 Buffer/Uint8Array、base64/dataURL、剪贴板与用户文本内容
 * - 仅保留路径、尺寸、字节长度、状态标识与异常堆栈等诊断元数据
 */
export function sanitizeLogValue(value: unknown, depth = 0): unknown {
    if (value === null || value === undefined) return value;
    if (typeof value === "boolean" || typeof value === "number") return value;
    if (typeof value === "string") return sanitizeString(value);
    if (typeof value === "bigint") return value.toString();
    if (typeof value === "function" || typeof value === "symbol") {
        return `[${typeof value}]`;
    }

    if (value instanceof Uint8Array || ArrayBuffer.isView(value)) {
        return { redactedBinary: true, byteLength: value.byteLength };
    }
    if (value instanceof ArrayBuffer) {
        return { redactedBinary: true, byteLength: value.byteLength };
    }
    if (value instanceof Error) {
        return {
            name: sanitizeString(value.name || "Error", 120),
            message: sanitizeString(value.message || "", MAX_STRING_LEN),
            stack: value.stack
                ? sanitizeString(value.stack, MAX_STACK_LEN)
                : undefined,
        };
    }

    if (depth >= MAX_DEPTH) {
        return "[MAX_DEPTH]";
    }

    if (Array.isArray(value)) {
        const sliced = value
            .slice(0, MAX_ARRAY_ITEMS)
            .map((item) => sanitizeLogValue(item, depth + 1));
        if (value.length > MAX_ARRAY_ITEMS) {
            sliced.push(`[+${value.length - MAX_ARRAY_ITEMS} more]`);
        }
        return sliced;
    }

    if (typeof value === "object") {
        const out: Record<string, unknown> = {};
        const entries = Object.entries(value as Record<string, unknown>);
        let count = 0;
        for (const [key, val] of entries) {
            if (count >= MAX_KEYS) {
                out._truncatedKeys = entries.length - MAX_KEYS;
                break;
            }
            count += 1;
            if (SENSITIVE_KEY_PATTERN.test(key)) {
                if (val instanceof Uint8Array || ArrayBuffer.isView(val)) {
                    out[key] = {
                        redacted: true,
                        byteLength: val.byteLength,
                    };
                } else if (typeof val === "string") {
                    out[key] = `[REDACTED:len=${val.length}]`;
                } else {
                    out[key] = "[REDACTED]";
                }
                continue;
            }
            out[key] = sanitizeLogValue(val, depth + 1);
        }
        return out;
    }

    return String(value);
}

export function formatErrorForLog(error: unknown): {
    name: string;
    message: string;
    stack?: string;
} {
    if (error instanceof Error) {
        return {
            name: sanitizeString(error.name || "Error", 120),
            message: sanitizeString(error.message || "", MAX_STRING_LEN),
            stack: error.stack
                ? sanitizeString(error.stack, MAX_STACK_LEN)
                : undefined,
        };
    }
    return {
        name: "Error",
        message: sanitizeString(String(error ?? "unknown"), MAX_STRING_LEN),
    };
}

export interface SaveFileLoggerOptions {
    userDataDir: string;
    fileName?: string;
    maxBytes?: number;
    fsDeps?: SaveLoggerFsDeps;
    now?: () => Date;
}

export interface SaveFileLogger {
    getLogsDir: () => string;
    getLogFilePath: () => string;
    log: (entry: SaveLogEntry) => boolean;
    info: (
        step: string,
        meta?: Record<string, unknown>,
        traceId?: string,
    ) => boolean;
    warn: (
        step: string,
        meta?: Record<string, unknown>,
        traceId?: string,
    ) => boolean;
    error: (
        step: string,
        error: unknown,
        meta?: Record<string, unknown>,
        traceId?: string,
    ) => boolean;
}

export function formatSaveLogLine(
    entry: SaveLogEntry,
    timestampIso: string,
): string {
    const level: SaveLogLevel =
        entry.level === "error" || entry.level === "warn"
            ? entry.level
            : "info";
    const source = sanitizeString(entry.source || "main", 40);
    const step = sanitizeString(entry.step || "unknown", 80);
    const tracePart = entry.traceId
        ? ` trace=${sanitizeString(entry.traceId, 64)}`
        : "";
    const payloadObj: Record<string, unknown> = {};
    if (entry.meta && Object.keys(entry.meta).length > 0) {
        payloadObj.meta = sanitizeLogValue(entry.meta);
    }
    if (entry.error) {
        payloadObj.error = sanitizeLogValue(entry.error);
    }
    let payloadStr = "";
    if (Object.keys(payloadObj).length > 0) {
        try {
            payloadStr = ` ${JSON.stringify(payloadObj)}`;
        } catch {
            payloadStr = ' {"meta":"[UNSERIALIZABLE]"}';
        }
    }
    return `[${timestampIso}] [${level.toUpperCase()}] [${source}] [${step}]${tracePart}${payloadStr}\n`;
}

/**
 * 创建保存链路持久化文件日志器：
 * - 落点：<userData>/logs/save.log（超过 maxBytes 自动轮转到 save.prev.log）
 * - 任何目录创建、轮转、写入失败均被捕获并静默返回 false，绝不影响主流程
 */
export function createSaveFileLogger(
    options: SaveFileLoggerOptions,
): SaveFileLogger {
    const fsDeps = options.fsDeps ?? defaultFsDeps;
    const now = options.now ?? (() => new Date());
    const fileName = options.fileName ?? "save.log";
    const prevFileName = fileName.replace(/\.log$/i, ".prev.log");
    const maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
    const logsDir = join(options.userDataDir, "logs");
    const logFilePath = join(logsDir, fileName);
    const prevLogFilePath = join(logsDir, prevFileName);

    function rotateIfNeeded() {
        if (maxBytes <= 0) return;
        if (!fsDeps.existsSync(logFilePath)) return;
        const size = fsDeps.statSize(logFilePath);
        if (size >= maxBytes) {
            fsDeps.renameSync(logFilePath, prevLogFilePath);
        }
    }

    function log(entry: SaveLogEntry): boolean {
        try {
            if (!fsDeps.existsSync(logsDir)) {
                fsDeps.mkdirSync(logsDir, { recursive: true });
            }
            rotateIfNeeded();
            const ts = entry.timestamp || now().toISOString();
            const line = formatSaveLogLine(entry, ts);
            fsDeps.appendFileSync(logFilePath, line, "utf8");
            return true;
        } catch {
            // 日志写入失败绝不影响主流程
            return false;
        }
    }

    return {
        getLogsDir: () => logsDir,
        getLogFilePath: () => logFilePath,
        log,
        info: (step, meta, traceId) =>
            log({ level: "info", source: "main", step, traceId, meta }),
        warn: (step, meta, traceId) =>
            log({ level: "warn", source: "main", step, traceId, meta }),
        error: (step, error, meta, traceId) =>
            log({
                level: "error",
                source: "main",
                step,
                traceId,
                meta,
                error: formatErrorForLog(error),
            }),
    };
}

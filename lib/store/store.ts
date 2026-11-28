const fs = require("node:fs") as typeof import("fs");
const path = require("node:path") as typeof import("path");

import { xget, xset } from "./parse";

import type { setting } from "../../src/ShareTypes";
import { safeJSONParse } from "../utils";
import type { GetValue, SettingPath } from "./renderStore";

type data = {
    [key: string]: unknown;
};

function isUnsafeMergeKey(key: string): boolean {
    return key === "__proto__" || key === "prototype" || key === "constructor";
}

function deepMerge(target: data, source: data): data {
    const result: data = {};
    for (const key of Object.keys(target)) {
        if (isUnsafeMergeKey(key)) {
            continue;
        }
        result[key] = target[key];
    }
    for (const key in source) {
        if (!Object.hasOwn(source, key) || isUnsafeMergeKey(key)) {
            continue;
        }
        if (
            source[key]?.constructor === Object &&
            target[key]?.constructor === Object
        ) {
            result[key] = deepMerge(target[key] as data, source[key] as data);
        } else if (!Object.hasOwn(result, key) || result[key] === undefined) {
            result[key] = source[key];
        }
    }
    return result;
}

class Store {
    private configPath: string;
    private data: data | undefined;
    private defaultData: data;

    constructor(op: { configPath: string; defaultData?: data }) {
        this.configPath = op.configPath;
        this.defaultData = op.defaultData || {};
        if (!fs.existsSync(this.configPath)) {
            this.init();
        }
        this.data = this.getStore();
    }

    setDefaultData(defaultData: setting) {
        this.defaultData = defaultData as unknown as data;
    }

    private ensureConfigDir() {
        const dir = path.dirname(this.configPath);
        if (dir && !fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
    }

    private init() {
        this.ensureConfigDir();
        fs.writeFileSync(this.configPath, "{}");
        this.data = {};
    }

    private getStore() {
        if (this.data) return this.data;
        let str = "{}";
        try {
            str = fs.readFileSync(this.configPath).toString() || "{}";
        } catch (error) {
            this.init();
        }
        return safeJSONParse<data>(str, {});
    }

    private setStore(data: data) {
        this.data = data;
        this.ensureConfigDir();
        fs.writeFileSync(this.configPath, JSON.stringify(data, null, 2));
    }

    path() {
        return this.configPath;
    }

    set<P extends SettingPath>(
        keyPath: P,
        value: GetValue<setting, P> | (unknown & {}),
    ): void {
        const store = this.getStore();
        xset(store, keyPath, value);
        this.setStore(store);
    }
    get<P extends SettingPath>(keyPath: P): GetValue<setting, P> {
        const store = this.getStore();
        const value = xget(store, keyPath);
        if (value !== undefined) return value;
        return xget(this.defaultData as Record<string, unknown>, keyPath);
    }

    clear() {
        this.init();
    }

    getAll() {
        const store = this.getStore();
        return deepMerge(store, this.defaultData);
    }
    setAll(data: data) {
        this.setStore(data);
    }
}

export default Store;

"use strict";

importScripts("shared.js");

const {
    CACHE_STORAGE_KEY,
    FLOOR_MAP,
    DEFAULT_SETTINGS,
    normalizeSettings,
    getCacheTtlMs,
    isValidWorkCode,
    isAllowedDlsiteUrl,
    buildWorkUrl
} = globalThis.DLsiteLinkerShared;

/**
 * 判定キャッシュの上限件数・スキーマバージョン・通信タイムアウト設定です。
 */
const CACHE_MAX_ENTRIES = 500;
const CACHE_SCHEMA_VERSION = 2;
const FETCH_TIMEOUT_MS = 8000;

/**
 * 現在の設定から判定キャッシュの有効期間（ミリ秒）を取得します。
 *
 * @returns {Promise<number>} 有効期間（ミリ秒）です。オフの場合は 0 を返します。
 */
async function getConfiguredCacheTtlMs() {
    try {
        const stored = await chrome.storage.sync.get({
            cacheTtlDays: DEFAULT_SETTINGS.cacheTtlDays
        });
        const { cacheTtlDays } = normalizeSettings(stored);
        return getCacheTtlMs(cacheTtlDays);
    } catch (_error) {
        return getCacheTtlMs(DEFAULT_SETTINGS.cacheTtlDays);
    }
}

/**
 * リダイレクト先URLから正規化済みのフロア識別子・R18区分・遷移先URLを抽出します。
 *
 * @param {string} finalUrl - リダイレクト後の最終URLです。
 * @param {string} code - 正規化済みの作品コードです。
 * @returns {{ isR18: boolean | null, floor: string, resolvedUrl: string }} 判定結果です。
 */
function classifyUrl(finalUrl, code) {
    const fallbackUrl = buildWorkUrl(code);

    try {
        const parsed = new URL(finalUrl);
        if (parsed.hostname.toLowerCase() !== "www.dlsite.com") {
            return { isR18: null, floor: "unknown", resolvedUrl: fallbackUrl };
        }

        const pathLower = parsed.pathname.toLowerCase();
        const segments = pathLower.split("/").filter(Boolean);
        const rawFloor = segments[0] || "";
        const canonicalFloor = rawFloor.replace(/-touch$/, "");

        // 年齢確認ページへ誘導された場合はR18作品とみなし、遷移先URLには作品URLを維持します。
        if (pathLower.includes("age_confirmation") || pathLower.includes("adultcheck")) {
            const knownFloor = FLOOR_MAP.get(canonicalFloor);
            if (knownFloor && knownFloor.isR18) {
                return {
                    isR18: true,
                    floor: knownFloor.id,
                    resolvedUrl: buildWorkUrl(code, knownFloor.id)
                };
            }
            return {
                isR18: true,
                floor: "age_confirmation",
                resolvedUrl: fallbackUrl
            };
        }

        // トップページやエラーページへ200 OKで誘導された場合の誤判定を防ぎます。
        const isWorkPage = (segments[1] === "work" || segments[1] === "announce") &&
            pathLower.includes("/product_id/");
        if (!isWorkPage) {
            return { isR18: null, floor: "unknown", resolvedUrl: fallbackUrl };
        }

        const floorInfo = FLOOR_MAP.get(canonicalFloor);
        if (floorInfo) {
            return {
                isR18: floorInfo.isR18,
                floor: floorInfo.id,
                resolvedUrl: finalUrl
            };
        }

        return {
            isR18: null,
            floor: canonicalFloor || "unknown",
            resolvedUrl: fallbackUrl
        };
    } catch (_error) {
        return { isR18: null, floor: "unknown", resolvedUrl: fallbackUrl };
    }
}

let cacheQueue = Promise.resolve();

/**
 * 保存と削除が重ならないように、キャッシュの操作を直列化して処理します。
 *
 * @param {{ code?: string, result?: object, clear?: boolean }} [options] - 操作オプションです。
 * @returns {Promise<object | number | null>} code指定時は該当キャッシュ（またはnull）、未指定時は有効件数です。
 */
function accessCache({ code, result, clear = false } = {}) {
    const operation = cacheQueue.then(async () => {
        const ttlMs = await getConfiguredCacheTtlMs();
        const cacheDisabled = ttlMs <= 0;
        const stored = await chrome.storage.local.get(CACHE_STORAGE_KEY);
        const cache = stored[CACHE_STORAGE_KEY] || {};
        const now = Date.now();
        let changed = false;

        for (const [key, entry] of Object.entries(cache)) {
            // キャッシュ無効時・スキーマ更新前の古いデータ・曖昧な年齢確認結果・有効期限切れのエントリを破棄します。
            if (
                clear ||
                cacheDisabled ||
                entry?.cacheVersion !== CACHE_SCHEMA_VERSION ||
                entry?.floor === "age_confirmation" ||
                !(entry.checkedAt + ttlMs > now)
            ) {
                delete cache[key];
                changed = true;
            }
        }

        if (!cacheDisabled && result && typeof code === "string" && isValidWorkCode(code)) {
            cache[code] = {
                ...result,
                cacheVersion: CACHE_SCHEMA_VERSION,
                checkedAt: now
            };
            const keys = Object.keys(cache);
            if (keys.length > CACHE_MAX_ENTRIES) {
                keys.sort((a, b) => cache[a].checkedAt - cache[b].checkedAt);
                for (const key of keys.slice(0, keys.length - CACHE_MAX_ENTRIES)) {
                    delete cache[key];
                }
            }
            changed = true;
        }

        const entries = Object.values(cache);
        if (changed) {
            if (entries.length > 0) {
                await chrome.storage.local.set({ [CACHE_STORAGE_KEY]: cache });
            } else {
                await chrome.storage.local.remove(CACHE_STORAGE_KEY);
            }
        }

        const alarm = await chrome.alarms.get(CACHE_STORAGE_KEY);
        if (!cacheDisabled && entries.length > 0) {
            const when = Math.min(...entries.map((entry) => entry.checkedAt)) + ttlMs;
            if (alarm?.scheduledTime !== when) {
                await chrome.alarms.create(CACHE_STORAGE_KEY, { when });
            }
        } else if (alarm) {
            await chrome.alarms.clear(CACHE_STORAGE_KEY);
        }

        if (typeof code === "string") {
            return cacheDisabled ? null : (cache[code] || null);
        }
        return entries.length;
    });

    cacheQueue = operation.catch(() => {});
    return operation;
}

chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === CACHE_STORAGE_KEY) {
        accessCache().catch(() => {});
    }
});
chrome.runtime.onStartup.addListener(() => {
    accessCache().catch(() => {});
});
chrome.runtime.onInstalled.addListener((details) => {
    accessCache().catch(() => {});
    if (details.reason === "install") {
        chrome.runtime.openOptionsPage();
    }
});
chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "sync" && changes.cacheTtlDays) {
        accessCache().catch(() => {});
    }
});

/**
 * DLsiteへ軽量リクエストを送り、リダイレクト先から対象フロアを判定します。
 *
 * @param {string} code - 正規化済みの作品コードです。
 * @returns {Promise<object>} 判定結果オブジェクトです。
 */
async function checkWorkFloor(code) {
    if (!isValidWorkCode(code)) {
        return {
            status: "error",
            isR18: null,
            floor: "error",
            finalUrl: "https://www.dlsite.com/",
            errorMessage: "無効な作品コードが指定されました。",
            fromCache: false
        };
    }

    const cached = await accessCache({ code });
    if (cached) {
        return { ...cached, fromCache: true };
    }

    const requestUrl = buildWorkUrl(code);

    try {
        let response = await fetch(requestUrl, {
            method: "HEAD",
            redirect: "follow",
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
        });

        // HEADメソッドが拒否された場合のみGETへフォールバックします。
        if (response.status === 405 || response.status === 501) {
            response = await fetch(requestUrl, {
                method: "GET",
                redirect: "follow",
                signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
            });
            if (response.body) {
                try {
                    await response.body.cancel();
                } catch (_cancelError) {
                    // ストリーム破棄時の例外は無視します。
                }
            }
        }

        if (response.status === 404) {
            return {
                status: "not_found",
                isR18: false,
                floor: "not_found",
                finalUrl: requestUrl,
                fromCache: false
            };
        }

        if (!response.ok) {
            throw new Error(`DLsiteからHTTP ${response.status}が返されました。`);
        }

        const finalUrl = response.url || requestUrl;
        const { isR18, floor, resolvedUrl } = classifyUrl(finalUrl, code);

        const result = {
            status: isR18 === null ? "unknown" : "ok",
            isR18,
            floor,
            finalUrl: resolvedUrl,
            fromCache: false
        };

        // 年齢確認ページで個別フロアを特定できなかった場合は、確認通過後に再判定できるようキャッシュしません。
        if (result.status === "ok" && result.floor !== "age_confirmation") {
            await accessCache({ code, result });
        }

        return result;
    } catch (error) {
        return {
            status: "error",
            isR18: null,
            floor: "error",
            finalUrl: requestUrl,
            errorMessage: error instanceof Error ? error.message : String(error),
            fromCache: false
        };
    }
}

/**
 * 送信元タブのすぐ右隣に新しいタブを開きます。
 *
 * @param {string} targetUrl - 開くURLです。
 * @param {chrome.runtime.MessageSender} sender - メッセージ送信元情報です。
 * @param {boolean} active - 新しいタブをアクティブにするかどうかです。
 * @returns {Promise<chrome.tabs.Tab>} 作成されたタブ情報です。
 */
async function openTabNextToSender(targetUrl, sender, active = true) {
    const createProperties = { url: targetUrl, active };
    if (sender?.tab && typeof sender.tab.index === "number") {
        createProperties.index = sender.tab.index + 1;
        if (typeof sender.tab.windowId === "number") {
            createProperties.windowId = sender.tab.windowId;
        }
        if (typeof sender.tab.id === "number") {
            createProperties.openerTabId = sender.tab.id;
        }
    }

    try {
        return await chrome.tabs.create(createProperties);
    } catch (_error) {
        return chrome.tabs.create({ url: targetUrl, active });
    }
}

/**
 * content.js・popup.js・options.js からのメッセージを処理します。
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.type !== "string") {
        return false;
    }

    if (message.type === "CHECK_RJ_AGE" || message.type === "CHECK_WORK_FLOOR") {
        const code = String(message.code || "").toUpperCase();
        checkWorkFloor(code)
            .then((result) => sendResponse(result))
            .catch((error) => {
                sendResponse({
                    status: "error",
                    isR18: null,
                    floor: "error",
                    finalUrl: isValidWorkCode(code) ? buildWorkUrl(code) : "https://www.dlsite.com/",
                    errorMessage: String(error),
                    fromCache: false
                });
            });
        return true;
    }

    if (message.type === "GET_CACHE_COUNT" || message.type === "CLEAR_CACHE") {
        accessCache({ clear: message.type === "CLEAR_CACHE" })
            .then((count) => sendResponse({ ok: true, count }))
            .catch(() => sendResponse({ ok: false }));
        return true;
    }

    if (message.type === "OPEN_TAB") {
        const targetUrl = String(message.url || "");
        const active = message.active !== false;
        if (isAllowedDlsiteUrl(targetUrl)) {
            openTabNextToSender(targetUrl, sender, active)
                .then(() => sendResponse({ ok: true }))
                .catch((error) => sendResponse({ ok: false, error: String(error) }));
            return true;
        }
        sendResponse({ ok: false, error: "許可されていないURLです。" });
        return false;
    }

    return false;
});

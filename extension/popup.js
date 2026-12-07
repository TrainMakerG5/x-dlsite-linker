"use strict";

const {
    CACHE_STORAGE_KEY,
    ALL_FLOOR_IDS,
    DEFAULT_SETTINGS,
    normalizeSettings
} = globalThis.DLsiteLinkerShared;

let statusTimerId = null;
let saveQueue = Promise.resolve();
let currentSettings = normalizeSettings(DEFAULT_SETTINGS);

/**
 * ステータスメッセージを一時的に表示します。
 *
 * @param {string} message - 表示するメッセージです。
 */
function showStatus(message) {
    const statusEl = document.getElementById("statusText");
    statusEl.textContent = message;

    if (statusTimerId !== null) {
        clearTimeout(statusTimerId);
    }
    statusTimerId = setTimeout(() => {
        if (statusEl.textContent === message) {
            statusEl.textContent = "";
        }
        statusTimerId = null;
    }, 2000);
}

/**
 * 保存されている判定キャッシュ件数をUIに反映します。
 *
 * @param {"GET_CACHE_COUNT" | "CLEAR_CACHE"} [type] - 送信するメッセージ種別です。
 * @returns {Promise<boolean>} 取得または削除に成功した場合は true です。
 */
async function updateCacheCount(type = "GET_CACHE_COUNT") {
    const cacheEl = document.getElementById("cacheCount");
    const clearBtn = document.getElementById("clearCacheBtn");

    if (currentSettings.cacheTtlDays === 0) {
        cacheEl.textContent = "キャッシュ: オフ";
        clearBtn.disabled = true;
        return true;
    }

    const result = await chrome.runtime.sendMessage({ type }).catch(() => null);
    cacheEl.textContent = result?.ok
        ? `キャッシュ: ${result.count}件（${currentSettings.cacheTtlDays}日間）`
        : "キャッシュ件数を取得できませんでした。";
    clearBtn.disabled = !result?.ok || result.count === 0;
    return Boolean(result?.ok);
}

/**
 * 現在の設定をポップアップUIへ反映します。
 *
 * @param {{ enabled: boolean, displayMode: string, r18Action: string, enabledPrefixes: string[], targetFloors: string[], cacheTtlDays: number }} settings - 正規化済みの設定です。
 */
function applySettingsToPopup(settings) {
    currentSettings = settings;

    const enabledToggle = document.getElementById("enabledToggle");
    if (enabledToggle) {
        enabledToggle.checked = settings.enabled;
    }
    const settingsBody = document.getElementById("settingsBody");
    if (settingsBody) {
        settingsBody.classList.toggle("settings-body--paused", !settings.enabled);
    }

    const displayRadio = document.querySelector(`input[name="displayMode"][value="${settings.displayMode}"]`);
    if (displayRadio) {
        displayRadio.checked = true;
    }

    const actionRadio = document.querySelector(`input[name="r18Action"][value="${settings.r18Action}"]`);
    if (actionRadio) {
        actionRadio.checked = true;
    }

    const prefixLabel = settings.enabledPrefixes.length > 0
        ? settings.enabledPrefixes.join(" / ")
        : "なし（リンク化オフ）";
    const floorLabel = `${settings.targetFloors.length} / ${ALL_FLOOR_IDS.length} フロア`;
    document.getElementById("configSummary").textContent =
        `対象コード: ${prefixLabel} ・ 対象フロア: ${floorLabel}`;
}

/**
 * 設定の一部を直列化して保存し、失敗時はUIを元の状態へ戻します。
 *
 * @param {Partial<{ enabled: boolean, displayMode: string, r18Action: string }>} partial - 更新する設定項目です。
 * @param {string} statusMessage - 保存成功時に表示するメッセージです。
 * @param {string} errorMessage - 保存失敗時に表示するメッセージです。
 * @returns {Promise<void>} 保存完了を示すPromiseです。
 */
function saveSettings(partial, statusMessage, errorMessage) {
    const previousSettings = currentSettings;
    const nextSettings = normalizeSettings({ ...currentSettings, ...partial });
    applySettingsToPopup(nextSettings);

    const payload = {};
    for (const key of Object.keys(partial)) {
        if (Object.prototype.hasOwnProperty.call(nextSettings, key)) {
            payload[key] = nextSettings[key];
        }
    }

    const operation = saveQueue.then(async () => {
        await chrome.storage.sync.set(payload);
        showStatus(statusMessage);
    });

    saveQueue = operation.catch(() => {
        applySettingsToPopup(previousSettings);
        showStatus(errorMessage);
    });
    return saveQueue;
}

/**
 * ポップアップの初期化処理を行います。
 */
async function initPopup() {
    try {
        const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
        applySettingsToPopup(normalizeSettings(stored));
    } catch (_error) {
        applySettingsToPopup(normalizeSettings(DEFAULT_SETTINGS));
        showStatus("設定の読み込みに失敗しました。");
    }

    document.getElementById("enabledToggle").addEventListener("change", (event) => {
        const enabled = event.target.checked;
        saveSettings(
            { enabled },
            enabled ? "リンク化を有効にしました。" : "リンク化を一時停止しました。",
            "オン・オフの保存に失敗しました。"
        );
    });

    for (const radio of document.querySelectorAll('input[name="displayMode"]')) {
        radio.addEventListener("change", (event) => {
            saveSettings(
                { displayMode: event.target.value },
                "表示形式を保存しました。",
                "表示形式の保存に失敗しました。"
            );
        });
    }

    for (const radio of document.querySelectorAll('input[name="r18Action"]')) {
        radio.addEventListener("change", (event) => {
            saveSettings(
                { r18Action: event.target.value },
                "クリック時の動作を保存しました。",
                "クリック時の動作の保存に失敗しました。"
            );
        });
    }

    document.getElementById("openOptionsBtn").addEventListener("click", () => {
        chrome.runtime.openOptionsPage();
    });

    document.getElementById("clearCacheBtn").addEventListener("click", async () => {
        const cleared = await updateCacheCount("CLEAR_CACHE");
        showStatus(cleared ? "キャッシュをクリアしました。" : "キャッシュをクリアできませんでした。");
    });

    chrome.storage.onChanged.addListener(async (changes, areaName) => {
        if (areaName === "sync") {
            try {
                const latest = await chrome.storage.sync.get(DEFAULT_SETTINGS);
                applySettingsToPopup(normalizeSettings(latest));
                if (changes.cacheTtlDays) {
                    updateCacheCount();
                }
            } catch (_error) {
                showStatus("設定の同期に失敗しました。");
            }
        } else if (areaName === "local" && changes[CACHE_STORAGE_KEY]) {
            updateCacheCount();
        }
    });

    await updateCacheCount();
}

document.addEventListener("DOMContentLoaded", initPopup);

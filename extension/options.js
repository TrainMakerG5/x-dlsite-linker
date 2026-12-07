"use strict";

const {
    CACHE_STORAGE_KEY,
    CODE_PREFIXES,
    FLOORS,
    ALL_FLOOR_IDS,
    R18_FLOOR_IDS,
    CACHE_TTL_OPTIONS,
    DEFAULT_SETTINGS,
    normalizeSettings
} = globalThis.DLsiteLinkerShared;

let statusTimerId = null;
let saveQueue = Promise.resolve();
let currentSettings = normalizeSettings(DEFAULT_SETTINGS);

/**
 * 画面上部に保存完了などのステータスメッセージを一時表示します。
 *
 * @param {string} message - 表示するメッセージです。
 */
function showStatus(message) {
    const banner = document.getElementById("statusBanner");
    banner.textContent = message;

    if (statusTimerId !== null) {
        clearTimeout(statusTimerId);
    }
    statusTimerId = setTimeout(() => {
        if (banner.textContent === message) {
            banner.textContent = "";
        }
        statusTimerId = null;
    }, 2200);
}

/**
 * 判定キャッシュ件数を取得してUIへ反映します。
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
        ? `キャッシュ: ${result.count}件`
        : "キャッシュ件数を取得できませんでした。";
    clearBtn.disabled = !result?.ok || result.count === 0;
    return Boolean(result?.ok);
}

/**
 * 判定キャッシュ保持期間のラジオボタン一覧を生成します。
 */
function renderCacheTtlOptions() {
    const container = document.getElementById("cacheTtlList");
    container.textContent = "";

    for (const option of CACHE_TTL_OPTIONS) {
        const label = document.createElement("label");
        label.className = "cache-ttl-option";

        const radio = document.createElement("input");
        radio.type = "radio";
        radio.name = "cacheTtlDays";
        radio.value = String(option.days);

        const text = document.createElement("span");
        text.textContent = option.label;

        label.appendChild(radio);
        label.appendChild(text);
        container.appendChild(label);
    }
}

/**
 * 作品コード種別（RJ / BJ / VJ）のチェックボックス一覧を生成します。
 */
function renderPrefixCheckboxes() {
    const container = document.getElementById("prefixList");
    container.textContent = "";

    for (const item of CODE_PREFIXES) {
        const label = document.createElement("label");
        label.className = "check-card";

        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.name = "enabledPrefix";
        checkbox.value = item.prefix;

        const body = document.createElement("span");
        body.className = "check-card-body";

        const title = document.createElement("span");
        title.className = "check-card-title";
        title.textContent = item.label;

        const sub = document.createElement("span");
        sub.className = "check-card-sub";
        sub.textContent = item.description;

        body.appendChild(title);
        body.appendChild(sub);
        label.appendChild(checkbox);
        label.appendChild(body);
        container.appendChild(label);
    }
}

/**
 * フロアごとのチェックボックス要素を生成して指定コンテナに追加します。
 *
 * @param {HTMLElement} container - 追加先の要素です。
 * @param {Array<{ id: string, label: string }>} floors - フロア定義配列です。
 */
function populateFloorGroup(container, floors) {
    container.textContent = "";

    for (const floor of floors) {
        const label = document.createElement("label");
        label.className = "check-card";

        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.name = "targetFloor";
        checkbox.value = floor.id;

        const body = document.createElement("span");
        body.className = "check-card-body";

        const title = document.createElement("span");
        title.className = "check-card-title";
        title.textContent = floor.label;

        const sub = document.createElement("span");
        sub.className = "check-card-sub";
        sub.textContent = `/${floor.id}/`;

        body.appendChild(title);
        body.appendChild(sub);
        label.appendChild(checkbox);
        label.appendChild(body);
        container.appendChild(label);
    }
}

/**
 * 全フロアのチェックボックス一覧を生成します。
 */
function renderFloorCheckboxes() {
    populateFloorGroup(
        document.getElementById("r18FloorList"),
        FLOORS.filter((floor) => floor.isR18)
    );
    populateFloorGroup(
        document.getElementById("allAgesFloorList"),
        FLOORS.filter((floor) => !floor.isR18)
    );
}

/**
 * 設定オブジェクトの内容をフォームUIへ反映します。
 *
 * @param {{ enabled: boolean, displayMode: string, r18Action: string, enabledPrefixes: string[], targetFloors: string[], cacheTtlDays: number }} settings - 正規化済み設定です。
 */
function applySettingsToForm(settings) {
    currentSettings = settings;

    const enabledToggle = document.getElementById("enabledToggle");
    if (enabledToggle) {
        enabledToggle.checked = settings.enabled;
    }
    const pausedNotice = document.getElementById("pausedNotice");
    if (pausedNotice) {
        pausedNotice.hidden = settings.enabled;
    }

    const displayRadio = document.querySelector(`input[name="displayMode"][value="${settings.displayMode}"]`);
    if (displayRadio) {
        displayRadio.checked = true;
    }

    const actionRadio = document.querySelector(`input[name="r18Action"][value="${settings.r18Action}"]`);
    if (actionRadio) {
        actionRadio.checked = true;
    }

    const prefixSet = new Set(settings.enabledPrefixes);
    for (const checkbox of document.querySelectorAll('input[name="enabledPrefix"]')) {
        checkbox.checked = prefixSet.has(checkbox.value);
    }

    const noPrefixNotice = document.getElementById("noPrefixNotice");
    if (noPrefixNotice) {
        noPrefixNotice.hidden = settings.enabledPrefixes.length > 0;
    }

    const floorSet = new Set(settings.targetFloors);
    for (const checkbox of document.querySelectorAll('input[name="targetFloor"]')) {
        checkbox.checked = floorSet.has(checkbox.value);
    }

    const summaryEl = document.getElementById("selectedFloorSummary");
    summaryEl.textContent = `${settings.targetFloors.length} / ${ALL_FLOOR_IDS.length} フロア選択中`;

    const isAllowMode = settings.r18Action === "allow";
    document.getElementById("allowModeNotice").hidden = !isAllowMode;
    document.getElementById("floorSection").classList.toggle("card--muted", isAllowMode);

    const cacheTtlRadio = document.querySelector(`input[name="cacheTtlDays"][value="${settings.cacheTtlDays}"]`);
    if (cacheTtlRadio) {
        cacheTtlRadio.checked = true;
    }
}

/**
 * 現在チェックされている作品コード種別の配列を取得します。
 *
 * @returns {string[]} 選択中のプレフィックス配列です。
 */
function getCheckedPrefixes() {
    return [...document.querySelectorAll('input[name="enabledPrefix"]:checked')]
        .map((el) => el.value);
}

/**
 * 現在チェックされている対象フロアIDの配列を取得します。
 *
 * @returns {string[]} 選択中のフロアID配列です。
 */
function getCheckedFloors() {
    return [...document.querySelectorAll('input[name="targetFloor"]:checked')]
        .map((el) => el.value);
}

/**
 * 設定の一部または全体を直列化して保存し、フォームUIへ反映します。
 *
 * @param {Partial<{ enabled: boolean, displayMode: string, r18Action: string, enabledPrefixes: string[], targetFloors: string[], cacheTtlDays: number }>} partial - 更新する設定項目です。
 * @param {string} statusMessage - 保存成功時に表示するメッセージです。
 * @returns {Promise<void>} 保存完了を示すPromiseです。
 */
function saveSettings(partial, statusMessage) {
    const previousSettings = currentSettings;
    const nextSettings = normalizeSettings({ ...currentSettings, ...partial });
    applySettingsToForm(nextSettings);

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
        applySettingsToForm(previousSettings);
        showStatus("設定の保存に失敗しました。");
    });
    return saveQueue;
}

/**
 * 設定画面の初期化処理を行います。
 */
async function initOptions() {
    renderPrefixCheckboxes();
    renderFloorCheckboxes();
    renderCacheTtlOptions();

    try {
        const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
        applySettingsToForm(normalizeSettings(stored));
    } catch (_error) {
        applySettingsToForm(normalizeSettings(DEFAULT_SETTINGS));
        showStatus("設定の読み込みに失敗しました。");
    }

    document.getElementById("enabledToggle").addEventListener("change", (event) => {
        const enabled = event.target.checked;
        saveSettings(
            { enabled },
            enabled ? "リンク化を有効にしました。" : "リンク化を一時停止しました。"
        );
    });

    for (const radio of document.querySelectorAll('input[name="displayMode"]')) {
        radio.addEventListener("change", (event) => {
            saveSettings({ displayMode: event.target.value }, "リンクの表示形式を保存しました。");
        });
    }

    for (const radio of document.querySelectorAll('input[name="r18Action"]')) {
        radio.addEventListener("change", (event) => {
            saveSettings({ r18Action: event.target.value }, "クリック時の動作を保存しました。");
        });
    }

    document.getElementById("prefixList").addEventListener("change", () => {
        saveSettings({ enabledPrefixes: getCheckedPrefixes() }, "リンク化する作品コードを保存しました。");
    });

    document.getElementById("floorSection").addEventListener("change", (event) => {
        if (event.target instanceof HTMLInputElement && event.target.name === "targetFloor") {
            saveSettings({ targetFloors: getCheckedFloors() }, "対象フロアの設定を保存しました。");
        }
    });

    document.getElementById("selectR18Btn").addEventListener("click", () => {
        saveSettings({ targetFloors: [...R18_FLOOR_IDS] }, "対象フロアをR18フロアのみに設定しました。");
    });

    document.getElementById("selectAllFloorsBtn").addEventListener("click", () => {
        saveSettings({ targetFloors: [...ALL_FLOOR_IDS] }, "すべてのフロアを対象に設定しました。");
    });

    document.getElementById("clearAllFloorsBtn").addEventListener("click", () => {
        saveSettings({ targetFloors: [] }, "すべてのフロア選択を解除しました。");
    });

    document.getElementById("resetSettingsBtn").addEventListener("click", async () => {
        await saveSettings(normalizeSettings(DEFAULT_SETTINGS), "初期設定に戻しました。");
        await updateCacheCount();
    });

    document.getElementById("cacheTtlList").addEventListener("change", async (event) => {
        if (event.target instanceof HTMLInputElement && event.target.name === "cacheTtlDays") {
            const days = Number(event.target.value);
            const message = days === 0
                ? "判定キャッシュをオフにしました。"
                : `判定キャッシュの保持期間を${days}日間に設定しました。`;
            await saveSettings({ cacheTtlDays: days }, message);
            await updateCacheCount();
        }
    });

    document.getElementById("clearCacheBtn").addEventListener("click", async () => {
        const cleared = await updateCacheCount("CLEAR_CACHE");
        showStatus(cleared ? "キャッシュをクリアしました。" : "キャッシュをクリアできませんでした。");
    });

    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === "sync") {
            const nextRaw = {
                enabled: changes.enabled ? changes.enabled.newValue : currentSettings.enabled,
                displayMode: changes.displayMode ? changes.displayMode.newValue : currentSettings.displayMode,
                r18Action: changes.r18Action ? changes.r18Action.newValue : currentSettings.r18Action,
                enabledPrefixes: changes.enabledPrefixes ? changes.enabledPrefixes.newValue : currentSettings.enabledPrefixes,
                targetFloors: changes.targetFloors ? changes.targetFloors.newValue : currentSettings.targetFloors,
                cacheTtlDays: changes.cacheTtlDays ? changes.cacheTtlDays.newValue : currentSettings.cacheTtlDays
            };
            applySettingsToForm(normalizeSettings(nextRaw));
            if (changes.cacheTtlDays) {
                updateCacheCount();
            }
        } else if (areaName === "local" && changes[CACHE_STORAGE_KEY]) {
            updateCacheCount();
        }
    });

    await updateCacheCount();
}

document.addEventListener("DOMContentLoaded", initOptions);

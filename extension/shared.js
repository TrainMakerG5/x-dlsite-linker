"use strict";

/**
 * 拡張機能全体（Service Worker・Content Script・Popup・Options）で共有する定数とヘルパー関数です。
 */
(() => {
    /**
     * 判定キャッシュのストレージキーです。
     * v1系との互換性を維持するためキー名は据え置いています。
     */
    const CACHE_STORAGE_KEY = "rjAgeCache";

    /**
     * 対応するDLsite作品コードのプレフィックス定義です。
     * entryFloor には、クリック時の初期アクセス先となる全年齢フロアを指定します。
     */
    const CODE_PREFIXES = Object.freeze([
        Object.freeze({
            prefix: "RJ",
            entryFloor: "home",
            label: "RJ（同人作品）",
            description: "同人音声・ゲーム・イラスト・マンガなど"
        }),
        Object.freeze({
            prefix: "BJ",
            entryFloor: "comic",
            label: "BJ（電子書籍・コミック）",
            description: "商業・インディーマンガ・小説・雑誌など"
        }),
        Object.freeze({
            prefix: "VJ",
            entryFloor: "soft",
            label: "VJ（PCソフト）",
            description: "商業PCゲーム・ツール・デジタル素材など"
        })
    ]);

    const PREFIX_MAP = new Map(CODE_PREFIXES.map((item) => [item.prefix, item]));
    const ALL_PREFIX_IDS = Object.freeze(CODE_PREFIXES.map((item) => item.prefix));

    /**
     * DLsiteの全フロア定義です。
     * スマホ向けURL（-touch）は正規化時に同一フロアとして扱います。
     */
    const FLOORS = Object.freeze([
        // 成人向け（R18）フロア
        Object.freeze({
            id: "maniax",
            label: "MANIAX（男性向け同人）",
            shortLabel: "MANIAX",
            isR18: true
        }),
        Object.freeze({
            id: "girls",
            label: "がるまに（乙女・TL同人）",
            shortLabel: "がるまに R18",
            isR18: true
        }),
        Object.freeze({
            id: "girls-pro",
            label: "がるまに Pro（商業TLコミック）",
            shortLabel: "がるまに Pro",
            isR18: true
        }),
        Object.freeze({
            id: "bl",
            label: "BL（ボーイズラブ同人）",
            shortLabel: "BL同人",
            isR18: true
        }),
        Object.freeze({
            id: "bl-pro",
            label: "BL Pro（商業BLコミック）",
            shortLabel: "BL Pro",
            isR18: true
        }),
        Object.freeze({
            id: "books",
            label: "BOOKS（成年コミック・商業書籍）",
            shortLabel: "BOOKS",
            isR18: true
        }),
        Object.freeze({
            id: "pro",
            label: "PRO（美少女ゲーム・商業PCソフト）",
            shortLabel: "PRO",
            isR18: true
        }),
        Object.freeze({
            id: "ai",
            label: "AI（AI生成作品 R18）",
            shortLabel: "AI R18",
            isR18: true
        }),
        Object.freeze({
            id: "appx",
            label: "スマホアダルト（R18アプリ）",
            shortLabel: "スマホR18",
            isR18: true
        }),
        Object.freeze({
            id: "ecchi-eng",
            label: "English Adult（海外向け R18）",
            shortLabel: "海外向け R18",
            isR18: true
        }),

        // 全年齢フロア
        Object.freeze({
            id: "home",
            label: "HOME（一般向け同人）",
            shortLabel: "HOME",
            isR18: false
        }),
        Object.freeze({
            id: "girls-drama",
            label: "がるまに（全年齢ドラマCD・乙女）",
            shortLabel: "がるまに全年齢",
            isR18: false
        }),
        Object.freeze({
            id: "comic",
            label: "comipo / コミック（全年齢書籍）",
            shortLabel: "コミック全年齢",
            isR18: false
        }),
        Object.freeze({
            id: "soft",
            label: "SOFT（一般PCソフト）",
            shortLabel: "SOFT",
            isR18: false
        }),
        Object.freeze({
            id: "app",
            label: "スマホアプリ（全年齢）",
            shortLabel: "スマホ全年齢",
            isR18: false
        }),
        Object.freeze({
            id: "eng",
            label: "English（海外向け全年齢）",
            shortLabel: "海外向け全年齢",
            isR18: false
        })
    ]);

    const FLOOR_MAP = new Map(FLOORS.map((floor) => [floor.id, floor]));
    const ALL_FLOOR_IDS = Object.freeze(FLOORS.map((floor) => floor.id));
    const R18_FLOOR_IDS = Object.freeze(FLOORS.filter((floor) => floor.isR18).map((floor) => floor.id));
    const ALL_AGES_FLOOR_IDS = Object.freeze(FLOORS.filter((floor) => !floor.isR18).map((floor) => floor.id));

    const VALID_DISPLAY_MODES = new Set(["code", "url"]);
    const VALID_ACTIONS = new Set(["confirm", "block", "allow"]);

    /**
     * 判定キャッシュの保持期間（日数）の選択肢です。
     * 0 はキャッシュを使用しない（オフ）を表します。
     */
    const CACHE_TTL_OPTIONS = Object.freeze([
        Object.freeze({ days: 0, label: "オフ（キャッシュしない）" }),
        Object.freeze({ days: 1, label: "1日間" }),
        Object.freeze({ days: 3, label: "3日間" }),
        Object.freeze({ days: 7, label: "7日間" })
    ]);
    const VALID_CACHE_TTL_DAYS = new Set(CACHE_TTL_OPTIONS.map((option) => option.days));

    const WORK_CODE_PATTERN = `(?:${ALL_PREFIX_IDS.join("|")})\\d{6,8}`;
    const WORK_CODE_VALIDATION_REGEX = new RegExp(`^${WORK_CODE_PATTERN}$`);

    /**
     * 設定の初期値です。
     * 初期状態ではRJ/BJ/VJすべてをリンク化し、R18フロアのみ確認ダイアログの対象とします。
     * r18Action はv1系との互換性を維持するためキー名を据え置いています。
     */
    const DEFAULT_SETTINGS = Object.freeze({
        enabled: true,
        displayMode: "code",
        r18Action: "confirm",
        enabledPrefixes: ALL_PREFIX_IDS,
        targetFloors: R18_FLOOR_IDS,
        cacheTtlDays: 7
    });

    /**
     * ストレージから読み込んだ設定値を検証・正規化して返します。
     *
     * @param {object} raw - chrome.storage.sync から取得したオブジェクトです。
     * @returns {{ enabled: boolean, displayMode: string, r18Action: string, enabledPrefixes: string[], targetFloors: string[], cacheTtlDays: number }} 正規化済みの設定です。
     */
    function normalizeSettings(raw = {}) {
        const source = (raw && typeof raw === "object") ? raw : {};

        const enabled = typeof source.enabled === "boolean"
            ? source.enabled
            : DEFAULT_SETTINGS.enabled;

        const displayMode = VALID_DISPLAY_MODES.has(source.displayMode)
            ? source.displayMode
            : DEFAULT_SETTINGS.displayMode;

        const r18Action = VALID_ACTIONS.has(source.r18Action)
            ? source.r18Action
            : DEFAULT_SETTINGS.r18Action;

        const enabledPrefixes = Array.isArray(source.enabledPrefixes)
            ? source.enabledPrefixes.filter((prefix) => PREFIX_MAP.has(prefix))
            : [...DEFAULT_SETTINGS.enabledPrefixes];

        const targetFloors = Array.isArray(source.targetFloors)
            ? source.targetFloors.filter((floorId) => FLOOR_MAP.has(floorId))
            : [...DEFAULT_SETTINGS.targetFloors];

        const parsedCacheTtlDays = Number(source.cacheTtlDays);
        const cacheTtlDays = Number.isInteger(parsedCacheTtlDays) && VALID_CACHE_TTL_DAYS.has(parsedCacheTtlDays)
            ? parsedCacheTtlDays
            : DEFAULT_SETTINGS.cacheTtlDays;

        return {
            enabled,
            displayMode,
            r18Action,
            enabledPrefixes: [...new Set(enabledPrefixes)],
            targetFloors: [...new Set(targetFloors)],
            cacheTtlDays
        };
    }

    /**
     * キャッシュ保持日数からミリ秒単位の有効期間を算出します。
     *
     * @param {number} days - キャッシュ保持日数です（0の場合はオフ）。
     * @returns {number} 有効期間（ミリ秒）です。
     */
    function getCacheTtlMs(days) {
        const normalizedDays = Number(days);
        if (!Number.isInteger(normalizedDays) || !VALID_CACHE_TTL_DAYS.has(normalizedDays) || normalizedDays <= 0) {
            return 0;
        }
        return normalizedDays * 24 * 60 * 60 * 1000;
    }

    /**
     * 本文中から作品コードを検出するための正規表現を生成します。
     *
     * @returns {RegExp} 作品コード検出用の正規表現です。
     */
    function createWorkCodeRegex() {
        return new RegExp(`(?<![A-Za-z0-9])(${WORK_CODE_PATTERN})(?![A-Za-z0-9])`, "gi");
    }

    /**
     * 正規化済みの作品コードかどうかを判定します。
     *
     * @param {string} code - 検証対象の文字列です。
     * @returns {boolean} 有効な作品コードであれば true です。
     */
    function isValidWorkCode(code) {
        return typeof code === "string" && WORK_CODE_VALIDATION_REGEX.test(code);
    }

    /**
     * 許可されたDLsiteのHTTPS URLかどうかを検証します。
     *
     * @param {string} url - 検証対象のURL文字列です。
     * @returns {boolean} https://www.dlsite.com 配下のURLであれば true です。
     */
    function isAllowedDlsiteUrl(url) {
        if (typeof url !== "string" || !url) {
            return false;
        }
        try {
            const parsed = new URL(url);
            return parsed.protocol === "https:" && parsed.hostname.toLowerCase() === "www.dlsite.com";
        } catch (_error) {
            return false;
        }
    }

    /**
     * 作品コードのプレフィックスに応じたDLsite作品ページURLを生成します。
     *
     * @param {string} code - 正規化済みの作品コード（例: RJ12345678）です。
     * @param {string} [overrideFloor] - 明示的に指定するフロア名です。
     * @returns {string} DLsiteの作品URLです。
     */
    function buildWorkUrl(code, overrideFloor) {
        const normalized = String(code || "").toUpperCase();
        const prefix = normalized.slice(0, 2);
        const prefixInfo = PREFIX_MAP.get(prefix);
        const floor = overrideFloor || (prefixInfo ? prefixInfo.entryFloor : "home");
        return `https://www.dlsite.com/${floor}/work/=/product_id/${normalized}.html`;
    }

    /**
     * 判定されたフロアが現在の設定で確認・ブロックの対象になるかを返します。
     *
     * @param {string} floorId - 判定されたフロア識別子です。
     * @param {string[]} targetFloors - 対象フロアIDの配列です。
     * @returns {boolean} 確認またはブロックの対象であれば true です。
     */
    function isFloorTargeted(floorId, targetFloors) {
        const targetSet = new Set(targetFloors);
        if (floorId === "age_confirmation") {
            // 年齢確認ページで個別フロアが特定できなかった場合は、R18フロアが1つでも選択されていれば対象とします。
            return R18_FLOOR_IDS.some((r18Id) => targetSet.has(r18Id));
        }
        return targetSet.has(floorId);
    }

    globalThis.DLsiteLinkerShared = Object.freeze({
        CACHE_STORAGE_KEY,
        CODE_PREFIXES,
        PREFIX_MAP,
        ALL_PREFIX_IDS,
        FLOORS,
        FLOOR_MAP,
        ALL_FLOOR_IDS,
        R18_FLOOR_IDS,
        ALL_AGES_FLOOR_IDS,
        CACHE_TTL_OPTIONS,
        DEFAULT_SETTINGS,
        normalizeSettings,
        getCacheTtlMs,
        createWorkCodeRegex,
        isValidWorkCode,
        isAllowedDlsiteUrl,
        buildWorkUrl,
        isFloorTargeted
    });
})();

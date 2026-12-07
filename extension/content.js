(() => {
    "use strict";

    const {
        FLOOR_MAP,
        DEFAULT_SETTINGS,
        normalizeSettings,
        createWorkCodeRegex,
        isAllowedDlsiteUrl,
        buildWorkUrl,
        isFloorTargeted
    } = globalThis.DLsiteLinkerShared;

    const WORK_CODE_REGEX = createWorkCodeRegex();
    const TARGET_TEXT_SELECTOR = '[data-testid="tweetText"], [data-testid="UserDescription"]';
    const URL_CHAR_REGEX = /[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]/;
    const URL_PREFIX_REGEX = /(?:https?:\/\/|www\.|dlsite\.com\/|product_id\/)/i;

    let currentSettings = normalizeSettings(DEFAULT_SETTINGS);
    let toastTimerId = null;
    let activeModalCloser = null;
    const pendingContainers = new Set();
    let flushScheduled = false;

    /**
     * 指定されたDLsite作品URLを新しいタブで開きます。
     * Service Worker との通信に失敗した場合はブラウザ標準の window.open へフォールバックします。
     *
     * @param {string} targetUrl - 開くURLです。
     */
    async function openDestinationTab(targetUrl) {
        try {
            const response = await chrome.runtime.sendMessage({
                type: "OPEN_TAB",
                url: targetUrl
            });
            if (response?.ok) {
                return;
            }
        } catch (_error) {
            // 拡張機能の再読み込み直後などはフォールバックで開きます。
        }

        if (isAllowedDlsiteUrl(targetUrl)) {
            window.open(targetUrl, "_blank", "noopener,noreferrer");
        } else {
            showToast("作品ページを開けませんでした。");
        }
    }

    /**
     * 画面右下に一時的な通知メッセージを表示します。
     *
     * @param {string} message - 表示するテキストです。
     */
    function showToast(message) {
        const existing = document.querySelector(".x-rj-linker-toast");
        if (existing) {
            existing.remove();
        }
        if (toastTimerId !== null) {
            clearTimeout(toastTimerId);
        }

        const toast = document.createElement("div");
        toast.className = "x-rj-linker-toast";
        toast.textContent = message;
        document.body.appendChild(toast);

        toastTimerId = setTimeout(() => {
            toast.remove();
            toastTimerId = null;
        }, 3500);
    }

    /**
     * 対象フロア作品または判定不能作品を開く前の確認モーダルを表示します。
     *
     * @param {{
     *     code: string,
     *     targetUrl: string,
     *     variant: "r18" | "all-ages" | "unknown",
     *     floorLabel?: string,
     *     openerElement?: HTMLElement | null
     * }} options - モーダル表示オプションです。
     */
    function showConfirmModal({ code, targetUrl, variant, floorLabel = "", openerElement = null }) {
        if (activeModalCloser) {
            activeModalCloser(false);
        } else {
            const existing = document.querySelector(".x-rj-linker-modal-overlay");
            if (existing) {
                existing.remove();
            }
        }

        const overlay = document.createElement("div");
        overlay.className = "x-rj-linker-modal-overlay";

        const modal = document.createElement("div");
        modal.className = `x-rj-linker-modal x-rj-linker-modal--${variant}`;
        modal.setAttribute("role", "dialog");
        modal.setAttribute("aria-modal", "true");
        modal.setAttribute("aria-labelledby", "x-rj-linker-modal-title");
        modal.setAttribute("aria-describedby", "x-rj-linker-modal-body");

        const title = document.createElement("h2");
        title.id = "x-rj-linker-modal-title";
        title.className = "x-rj-linker-modal-title";

        const body = document.createElement("p");
        body.id = "x-rj-linker-modal-body";
        body.className = "x-rj-linker-modal-body";

        if (variant === "unknown") {
            title.textContent = "フロアを確認できませんでした";
            body.textContent = `${code} の対象フロアを取得できませんでした。このまま新しいタブで開きますか？`;
        } else if (variant === "r18") {
            title.textContent = "R18フロア作品の確認";
            body.textContent = `${code} は「${floorLabel}」の作品です。新しいタブで開きますか？`;
        } else {
            title.textContent = "対象フロア作品の確認";
            body.textContent = `${code} は「${floorLabel}」の作品です。新しいタブで開きますか？`;
        }

        const actions = document.createElement("div");
        actions.className = "x-rj-linker-modal-actions";

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "x-rj-linker-btn x-rj-linker-btn-cancel";
        cancelBtn.textContent = "キャンセル";

        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "x-rj-linker-btn x-rj-linker-btn-open";
        openBtn.textContent = "開く";

        const closeModal = (restoreFocus = true) => {
            overlay.remove();
            document.removeEventListener("keydown", handleKeyDown);
            if (activeModalCloser === closeModal) {
                activeModalCloser = null;
            }
            if (restoreFocus && openerElement && openerElement.isConnected) {
                openerElement.focus();
            }
        };

        const focusables = [cancelBtn, openBtn];
        const handleKeyDown = (event) => {
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeModal(true);
                return;
            }
            if (event.key === "Tab") {
                if (!focusables.includes(document.activeElement)) {
                    event.preventDefault();
                    (event.shiftKey ? openBtn : cancelBtn).focus();
                } else if (event.shiftKey && document.activeElement === cancelBtn) {
                    event.preventDefault();
                    openBtn.focus();
                } else if (!event.shiftKey && document.activeElement === openBtn) {
                    event.preventDefault();
                    cancelBtn.focus();
                }
            }
        };

        cancelBtn.addEventListener("click", () => closeModal(true));

        openBtn.addEventListener("click", () => {
            closeModal(false);
            openDestinationTab(targetUrl);
        });

        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) {
                closeModal(true);
            }
        });

        actions.appendChild(cancelBtn);
        actions.appendChild(openBtn);
        modal.appendChild(title);
        modal.appendChild(body);
        modal.appendChild(actions);
        overlay.appendChild(modal);
        document.body.appendChild(overlay);
        activeModalCloser = closeModal;
        document.addEventListener("keydown", handleKeyDown);
        cancelBtn.focus();
    }

    /**
     * フロアを判定できなかった場合の処理を行います。
     *
     * @param {string} code - 作品コードです。
     * @param {string} url - フォールバック用の作品URLです。
     * @param {HTMLElement} anchor - クリックされたリンク要素です。
     */
    function handleUnknownFloor(code, url, anchor) {
        if (currentSettings.r18Action === "block") {
            showToast(`${code} のフロアを確認できなかったため、作品を開きませんでした。`);
        } else {
            showConfirmModal({
                code,
                targetUrl: url,
                variant: "unknown",
                openerElement: anchor
            });
        }
    }

    /**
     * フロア識別子から表示用の名称を取得します。
     *
     * @param {string} floorId - フロア識別子です。
     * @returns {{ label: string, shortLabel: string }} 表示用ラベルです。
     */
    function getFloorLabels(floorId) {
        const floorInfo = FLOOR_MAP.get(floorId);
        if (floorInfo) {
            return {
                label: floorInfo.label,
                shortLabel: floorInfo.shortLabel
            };
        }
        if (floorId === "age_confirmation") {
            return {
                label: "成人向け（年齢確認対象）",
                shortLabel: "成人向け"
            };
        }
        return {
            label: floorId || "不明",
            shortLabel: floorId || "不明"
        };
    }

    /**
     * リンククリック時の動作を処理します。
     * 判定オプションが有効な場合のみ、クリックされた作品1件だけ問い合わせます。
     *
     * @param {MouseEvent} event - クリックイベントです。
     * @param {HTMLAnchorElement} anchor - クリックされたリンク要素です。
     */
    async function handleLinkClick(event, anchor) {
        // ポスト詳細画面への遷移を防ぎます。
        event.stopPropagation();

        // 判定無効時、または修飾キー付きクリック時はブラウザ標準の遷移に任せます。
        if (
            currentSettings.r18Action === "allow" ||
            event.button !== 0 ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.altKey
        ) {
            return;
        }

        event.preventDefault();

        if (anchor.dataset.rjChecking === "true") {
            return;
        }

        const code = anchor.dataset.rjCode;
        const fallbackUrl = anchor.href;

        anchor.dataset.rjChecking = "true";
        anchor.classList.add("x-rj-linker-checking");

        try {
            const result = await chrome.runtime.sendMessage({
                type: "CHECK_WORK_FLOOR",
                code
            });

            if (!result || result.status === "error" || result.status === "unknown") {
                handleUnknownFloor(code, fallbackUrl, anchor);
                return;
            }

            if (result.status === "not_found") {
                showToast(`${code} はDLsite上で見つかりませんでした。`);
                return;
            }

            const destinationUrl = result.finalUrl || fallbackUrl;
            const { label, shortLabel } = getFloorLabels(result.floor);
            anchor.title = `${code}（${label}）`;

            if (isFloorTargeted(result.floor, currentSettings.targetFloors)) {
                if (currentSettings.r18Action === "block") {
                    showToast(`${code} は対象フロア（${shortLabel}）のため開くのをブロックしました。`);
                } else {
                    showConfirmModal({
                        code,
                        targetUrl: destinationUrl,
                        variant: result.isR18 ? "r18" : "all-ages",
                        floorLabel: label,
                        openerElement: anchor
                    });
                }
                return;
            }

            // 対象外フロアの作品はそのまま新しいタブで開きます。
            await openDestinationTab(destinationUrl);
        } catch (_error) {
            handleUnknownFloor(code, fallbackUrl, anchor);
        } finally {
            delete anchor.dataset.rjChecking;
            anchor.classList.remove("x-rj-linker-checking");
        }
    }

    /**
     * 現在の表示設定に合わせてリンクの表示テキストを更新します。
     *
     * @param {HTMLAnchorElement} anchor - 対象のリンク要素です。
     */
    function applyLinkDisplayText(anchor) {
        const originalText = anchor.dataset.rjOriginal || anchor.dataset.rjCode || "";
        anchor.textContent = currentSettings.displayMode === "url" ? anchor.href : originalText;
    }

    /**
     * 指定された作品コードのプレフィックスが現在有効かどうかを返します。
     *
     * @param {string} code - 大文字正規化済みの作品コードです。
     * @returns {boolean} リンク化対象であれば true です。
     */
    function isPrefixEnabled(code) {
        const prefix = code.slice(0, 2);
        return currentSettings.enabledPrefixes.includes(prefix);
    }

    /**
     * 検出された作品コードがURLの一部として書かれているかどうかを判定します。
     *
     * @param {string} text - 元のテキスト全体です。
     * @param {number} startIndex - 作品コードの開始位置です。
     * @param {number} endIndex - 作品コードの終了位置です。
     * @returns {boolean} URLの一部とみなせる場合は true です。
     */
    function isInsideUrl(text, startIndex, endIndex) {
        const afterText = text.slice(endIndex, endIndex + 5);
        if (/^\.html/i.test(afterText)) {
            return true;
        }

        // 作品コードの直前に連続するURL構成文字だけをさかのぼって確認します。
        let cursor = startIndex;
        while (cursor > 0 && URL_CHAR_REGEX.test(text[cursor - 1])) {
            cursor -= 1;
        }
        const beforeToken = text.slice(cursor, startIndex);
        return URL_PREFIX_REGEX.test(beforeToken);
    }

    /**
     * テキストノード内の作品コードをDLsite作品URLのリンク要素へ置き換えます。
     *
     * @param {Text} textNode - 処理対象のテキストノードです。
     */
    function replaceTextNode(textNode) {
        const text = textNode.nodeValue;
        if (!text || !textNode.isConnected || !currentSettings.enabled || currentSettings.enabledPrefixes.length === 0) {
            return;
        }

        WORK_CODE_REGEX.lastIndex = 0;
        const matches = [...text.matchAll(WORK_CODE_REGEX)];
        if (matches.length === 0) {
            return;
        }

        const fragment = document.createDocumentFragment();
        let lastIndex = 0;
        let replaced = false;

        for (const match of matches) {
            const matchedText = match[1];
            const normalizedCode = matchedText.toUpperCase();
            if (!isPrefixEnabled(normalizedCode)) {
                continue;
            }

            const startIndex = match.index;
            const endIndex = startIndex + matchedText.length;

            // すでにURLの一部として書かれているテキストは除外します。
            if (isInsideUrl(text, startIndex, endIndex)) {
                continue;
            }

            if (startIndex > lastIndex) {
                fragment.appendChild(document.createTextNode(text.slice(lastIndex, startIndex)));
            }

            const workUrl = buildWorkUrl(normalizedCode);

            const anchor = document.createElement("a");
            anchor.href = workUrl;
            anchor.target = "_blank";
            anchor.rel = "noopener noreferrer";
            anchor.className = "x-rj-linker-link";
            anchor.dataset.rjLinker = "true";
            anchor.dataset.rjCode = normalizedCode;
            anchor.dataset.rjOriginal = matchedText;
            anchor.title = `DLsiteで ${normalizedCode} を開く`;
            applyLinkDisplayText(anchor);

            anchor.addEventListener("click", (event) => {
                handleLinkClick(event, anchor);
            });

            fragment.appendChild(anchor);
            lastIndex = endIndex;
            replaced = true;
        }

        if (!replaced) {
            return;
        }

        if (lastIndex < text.length) {
            fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
        }

        if (textNode.isConnected && textNode.parentNode) {
            textNode.parentNode.replaceChild(fragment, textNode);
        }
    }

    /**
     * 指定された本文要素（ポスト本文・プロフィール欄）内のテキストノードを走査して変換します。
     *
     * @param {Element} containerElement - 処理対象のDOM要素です。
     */
    function processTextContainer(containerElement) {
        if (
            !containerElement ||
            !containerElement.isConnected ||
            containerElement.isContentEditable ||
            !currentSettings.enabled ||
            currentSettings.enabledPrefixes.length === 0
        ) {
            return;
        }

        const walker = document.createTreeWalker(
            containerElement,
            NodeFilter.SHOW_TEXT,
            {
                acceptNode(node) {
                    const parent = node.parentElement;
                    if (!parent) {
                        return NodeFilter.FILTER_REJECT;
                    }

                    // 既存リンク・入力欄・処理済み要素の内部は対象外とします。
                    if (parent.closest('a, textarea, input, script, style, [contenteditable="true"], [data-rj-linker="true"]')) {
                        return NodeFilter.FILTER_REJECT;
                    }

                    WORK_CODE_REGEX.lastIndex = 0;
                    return WORK_CODE_REGEX.test(node.nodeValue || "")
                        ? NodeFilter.FILTER_ACCEPT
                        : NodeFilter.FILTER_SKIP;
                }
            }
        );

        const targetNodes = [];
        let currentNode = walker.nextNode();
        while (currentNode) {
            targetNodes.push(currentNode);
            currentNode = walker.nextNode();
        }

        for (const textNode of targetNodes) {
            replaceTextNode(textNode);
        }
    }

    /**
     * 指定されたルート要素配下の対象本文要素を重複なく収集します。
     *
     * @param {Node} rootNode - 探索の起点となるノードです。
     * @param {Set<Element>} targetSet - 収集先のSetです。
     */
    function collectTextContainers(rootNode, targetSet) {
        if (!(rootNode instanceof Element || rootNode instanceof Document)) {
            return;
        }

        if (rootNode instanceof Element && rootNode.matches(TARGET_TEXT_SELECTOR)) {
            targetSet.add(rootNode);
        }

        const containers = rootNode.querySelectorAll(TARGET_TEXT_SELECTOR);
        for (const element of containers) {
            targetSet.add(element);
        }
    }

    /**
     * 指定されたルート要素配下のポスト本文およびプロフィール欄をすべて処理します。
     *
     * @param {Node} rootNode - 探索の起点となるノードです。
     */
    function scanRoot(rootNode) {
        if (!currentSettings.enabled || currentSettings.enabledPrefixes.length === 0) {
            return;
        }
        const targets = new Set();
        collectTextContainers(rootNode, targets);
        for (const element of targets) {
            processTextContainer(element);
        }
    }

    /**
     * キューに溜まった対象本文要素を次の描画フレームでまとめて処理します。
     */
    function scheduleContainerFlush() {
        if (flushScheduled) {
            return;
        }
        flushScheduled = true;
        requestAnimationFrame(() => {
            flushScheduled = false;
            if (!currentSettings.enabled || currentSettings.enabledPrefixes.length === 0) {
                pendingContainers.clear();
                return;
            }
            const batch = [...pendingContainers];
            pendingContainers.clear();
            for (const container of batch) {
                if (container.isConnected) {
                    processTextContainer(container);
                }
            }
        });
    }

    /**
     * 設定変更時に既存のリンク表示および有効状態を同期します。
     * React が管理する隣接テキストノードへ影響させないため、親要素の normalize() は行いません。
     *
     * @param {boolean} shouldRescan - 対象コード種別または全体オン・オフが変更されたかどうかです。
     */
    function syncExistingLinks(shouldRescan = false) {
        if (!currentSettings.enabled || currentSettings.enabledPrefixes.length === 0) {
            pendingContainers.clear();
        }

        const links = document.querySelectorAll('a[data-rj-linker="true"]');
        for (const link of links) {
            const code = link.dataset.rjCode || "";
            if (!currentSettings.enabled || (shouldRescan && !isPrefixEnabled(code))) {
                const originalText = link.dataset.rjOriginal || code;
                if (link.isConnected && link.parentNode) {
                    link.parentNode.replaceChild(document.createTextNode(originalText), link);
                }
            } else {
                applyLinkDisplayText(link);
            }
        }

        if (shouldRescan && currentSettings.enabled && currentSettings.enabledPrefixes.length > 0) {
            scanRoot(document);
        }
    }

    /**
     * 初期設定を読み込んでから監視を開始します。
     */
    async function init() {
        try {
            const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
            currentSettings = normalizeSettings(stored);
        } catch (_error) {
            currentSettings = normalizeSettings(DEFAULT_SETTINGS);
        }

        chrome.storage.onChanged.addListener((changes, areaName) => {
            if (areaName !== "sync") {
                return;
            }

            const nextRaw = {
                enabled: changes.enabled ? changes.enabled.newValue : currentSettings.enabled,
                displayMode: changes.displayMode ? changes.displayMode.newValue : currentSettings.displayMode,
                r18Action: changes.r18Action ? changes.r18Action.newValue : currentSettings.r18Action,
                enabledPrefixes: changes.enabledPrefixes ? changes.enabledPrefixes.newValue : currentSettings.enabledPrefixes,
                targetFloors: changes.targetFloors ? changes.targetFloors.newValue : currentSettings.targetFloors,
                cacheTtlDays: changes.cacheTtlDays ? changes.cacheTtlDays.newValue : currentSettings.cacheTtlDays
            };

            const shouldRescan = Boolean(changes.enabled || changes.enabledPrefixes);
            const displayChanged = Boolean(changes.displayMode);

            currentSettings = normalizeSettings(nextRaw);

            if (shouldRescan || displayChanged) {
                syncExistingLinks(shouldRescan);
            }
        });

        scanRoot(document);

        const observer = new MutationObserver((mutations) => {
            if (!currentSettings.enabled || currentSettings.enabledPrefixes.length === 0) {
                return;
            }
            for (const mutation of mutations) {
                const target = mutation.target;
                const parent = target instanceof Element ? target : target.parentElement;
                const container = parent?.closest(TARGET_TEXT_SELECTOR);
                if (container) {
                    pendingContainers.add(container);
                    continue;
                }
                for (const addedNode of mutation.addedNodes) {
                    if (addedNode.nodeType === Node.ELEMENT_NODE) {
                        collectTextContainers(addedNode, pendingContainers);
                    }
                }
            }
            if (pendingContainers.size > 0) {
                scheduleContainerFlush();
            }
        });

        observer.observe(document.body, {
            childList: true,
            subtree: true
        });
    }

    init();
})();

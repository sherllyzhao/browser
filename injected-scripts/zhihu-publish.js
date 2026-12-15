/**
 * 知乎创作者平台发布脚本
 * 用于处理发布流程和数据传输
 *
 * 依赖: common.js (会在此脚本之前注入)
 */

(async function () {
    "use strict";

    // ===========================
    // 🔑 检查 common.js 依赖并提供降级实现
    // ===========================
    if (typeof window.getRandomDelayMs !== "function") {
        console.warn("[知乎发布] ⚠️ common.js 未正确加载，使用降级实现");
        window.getRandomDelayMs = function (ms, jitterMs) {
            const baseMs = Number.isFinite(Number(ms)) ? Math.max(0, Math.floor(Number(ms))) : 0;
            const hasCustomJitter = jitterMs !== null && typeof jitterMs !== "undefined" && Number.isFinite(Number(jitterMs));
            const resolvedJitterMs = hasCustomJitter
                ? Math.max(0, Math.floor(Number(jitterMs)))
                : Math.max(80, Math.round(baseMs * 0.35));
            return baseMs + Math.floor(Math.random() * (resolvedJitterMs + 1));
        };
    }

    // ===========================
    // 🛡️ 知乎发布节奏配置
    // ===========================
    // 背景：知乎风控对「每篇发布耗时几乎一致」较敏感（原全流程约 10 秒且分布固定）。
    // 这里把知乎的等待整体拉长并改为双向抖动，让耗时分布更自然。
    // 仅作用于知乎发布页（profile 按页面 window 生效，其它平台发布页不受影响）。
    if (typeof window.setDelayProfile === "function") {
        window.setDelayProfile({scale: 1.8, jitterRatio: 0.6, bidirectional: true});
        console.log("[知乎发布] 🛡️ 已启用放缓的发布节奏");
    } else {
        console.warn("[知乎发布] ⚠️ setDelayProfile 不可用（common.js 版本较旧），沿用默认节奏");
    }

    // ===========================
    // 防止脚本重复注入
    // ===========================
    if (window.__ZH_SCRIPT_LOADED__) {
        console.log("[知乎发布] ⚠️ 脚本已经加载过，跳过重复注入");
        return;
    }

    // ===========================
    // 页面状态检查 - 防止异常渲染
    // ===========================
    // 🔴 知乎跳过此检测：富文本编辑器支持写代码，容易误报
    // if (typeof window.checkPageStateAndReload === "function") {
    //     if (!window.checkPageStateAndReload("知乎发布")) {
    //         return;
    //     }
    // }

    window.__ZH_SCRIPT_LOADED__ = true;

    // ===========================
    // 🔑 知乎白屏检测和自动恢复（使用公共函数）
    // ===========================
    if (typeof window.checkBlankPageAndReload === "function") {
        window.checkBlankPageAndReload("知乎发布", [
            ".WriteIndex",
            ".WriteIndex-editorContainer",
            ".PublishPanel-stepTwo"
        ], 3000, 3);
    }

    // 显示操作提示横幅
    if (typeof showOperationBanner === "function") {
        showOperationBanner("正在自动发布中，请勿操作此页面...");
    }

    // 变量声明（放在防重复检查之后）
    let fillFormRunning = false; // 标记 fillFormData 是否正在执行

    // 🔑 FIX_ZHIHU_CONTENT_DUPLICATE：fillFormData 终态标志（一旦真正开跑就永不复位）
    // 背景：fillFormData 自己也被 retryOperation(3次) 包着（消息路径 + 全局存储路径两处），
    // 而它的 catch 分支会先把 fillFormRunning 复位成 false 再 closeWindowWithMessage。
    // 关窗那步一旦抛错，外层 retryOperation 就会把「标题 + 正文 + 封面」整篇重跑一遍。
    // fillFormRunning 是「正在执行」的瞬时锁，拦不住这种复位后的重入，故另设终态标志。
    let fillFormDone = false;

    // 防重复标志：确保数据只处理一次
    let isProcessing = false;
    let hasProcessed = false;

    // 保存收到的父窗口消息（用于备用方案）
    let receivedMessageData = null;

    // 当前窗口 ID（用于构建窗口专属的 localStorage key，避免多窗口冲突）
    let currentWindowId = null;

    // ===========================
    // 🔴 使用公共错误监听器（来自 common.js）
    // ===========================
    let errorListener = null;

    // 初始化错误监听器
    const initErrorListener = () => {
        if (typeof createErrorListener === "function" && ERROR_LISTENER_CONFIGS?.zhihu) {
            errorListener = createErrorListener(ERROR_LISTENER_CONFIGS.zhihu);
            console.log("[知乎发布] ✅ 使用公共错误监听器配置");
        } else {
            // 回退方案：使用本地配置
            errorListener = createErrorListener({
                logPrefix: "[知乎发布]",
                selectors: [
                    {
                        containerClass: "WriteIndexMain",
                        textSelector: ".WriteIndex-LengthStatus-warning",
                        recursiveSelector: ".WriteIndexMain"
                    },
                    {
                        containerClass: "Notification-red",
                        textSelector: ".Notification-textSection",
                        recursiveSelector: ".Notification"
                    }
                ],
            });
            console.log("[知乎发布] ⚠️ 使用本地错误监听器配置");
        }
    };

    // 兼容旧代码的函数别名
    const startErrorListener = () => {
        if (!errorListener) initErrorListener();
        errorListener.start();
    };
    const stopErrorListener = () => errorListener?.stop();
    const getLatestError = () => errorListener?.getLatestError() || null;

    // 获取窗口专属的发布成功数据 key
    const getPublishSuccessKey = () => {
        const key = `PUBLISH_SUCCESS_DATA_${currentWindowId || "default"}`;
        console.log("[知乎发布] 🔑 使用 localStorage key:", key);
        return key;
    };

    const ZHIHU_BODY_IMAGE_UPLOAD_URL = "https://zhuanlan.zhihu.com/api/uploaded_images";

    function nodeHasMeaningfulContent(node) {
        if (!node) {
            return false;
        }

        if (node.nodeType === Node.TEXT_NODE) {
            return !!node.textContent.trim();
        }

        if (node.nodeType !== Node.ELEMENT_NODE) {
            return false;
        }

        const meaningfulTags = new Set(["IMG", "VIDEO", "IFRAME", "CANVAS", "SVG", "HR", "BR"]);
        if (meaningfulTags.has(node.tagName)) {
            return true;
        }

        return Array.from(node.childNodes).some(child => nodeHasMeaningfulContent(child));
    }

    function trimLeadingEmptyNodes(container) {
        if (!container) {
            return false;
        }

        while (container.firstChild) {
            const child = container.firstChild;

            if (child.nodeType === Node.TEXT_NODE) {
                const trimmedText = child.textContent.trim();
                if (!trimmedText) {
                    container.removeChild(child);
                    continue;
                }

                child.textContent = trimmedText;
                return true;
            }

            if (child.nodeType !== Node.ELEMENT_NODE) {
                container.removeChild(child);
                continue;
            }

            if (!nodeHasMeaningfulContent(child)) {
                container.removeChild(child);
                continue;
            }

            const meaningfulTags = new Set(["IMG", "VIDEO", "IFRAME", "CANVAS", "SVG", "HR", "BR"]);
            if (!meaningfulTags.has(child.tagName)) {
                trimLeadingEmptyNodes(child);
            }
            return true;
        }

        return false;
    }

    function normalizeZhihuHtmlContent(htmlContent) {
        const tempCleaner = document.createElement("div");
        tempCleaner.innerHTML = htmlContent || "";
        trimLeadingEmptyNodes(tempCleaner);
        return tempCleaner.innerHTML.trim();
    }

    function extractPlainTextFromHtml(htmlContent) {
        const textWrapper = document.createElement("div");
        textWrapper.innerHTML = htmlContent || "";
        return textWrapper.textContent || "";
    }

    function looksLikeZhihuSerializedPageState(htmlContent) {
        const plainText = extractPlainTextFromHtml(String(htmlContent || "")).trim();
        if (plainText.length < 800) {
            return false;
        }

        const startsLikeJson = /^[{\[]/.test(plainText) || /^"[^"]+"\s*:/.test(plainText);
        if (!startsLikeJson) {
            return false;
        }

        const markers = [
            '"toning_pc_v2"',
            '"appViewConfig"',
            '"userAgent"',
            '"layerId"',
            '"currentTab"',
            '"notificationsComments"',
            '"trafficSource"',
            '"zhuanlan.zhihu.com"',
            '\\u002Fwrite',
            '/write'
        ];
        const markerCount = markers.filter(marker => plainText.includes(marker)).length;
        const punctuationCount = (plainText.match(/[{}":,]/g) || []).length;
        const punctuationDensity = punctuationCount / plainText.length;

        return markerCount >= 3 && punctuationDensity > 0.08;
    }

    async function dumpSuspiciousZhihuContent(htmlContent, reason) {
        try {
            if (!window.browserAPI?.writeDebugFile) {
                return;
            }
            await window.browserAPI.writeDebugFile({
                prefix: "zhihu-suspicious-content",
                content: {
                    reason,
                    href: window.location.href,
                    title: document.title,
                    length: String(htmlContent || "").length,
                    preview: String(htmlContent || "").slice(0, 2000),
                    timestamp: new Date().toISOString()
                }
            });
        } catch (error) {
            console.warn("[知乎发布] ⚠️ 可疑正文调试文件写入失败:", error?.message || error);
        }
    }

    // 每次调用时重新查询编辑器节点，避免 Draft.js 重渲染后引用失效
    function getFreshEditorEle(editorEle) {
        return document.querySelector(".PostEditor .public-DraftEditor-content > div")
            || document.querySelector(".public-DraftEditor-content > div")
            || editorEle;
    }

    // ===========================
    // 🧹 清空知乎编辑器（FIX_ZHIHU_CONTENT_DUPLICATE）
    // ===========================
    // 为什么需要：Draft.js 的 paste 是「在光标处插入」而非「覆盖全文」，
    // 内容填写整块被 retryOperation 包着，任一环节抛错重跑时若不清空，
    // 第二遍会原样追加在第一遍后面 —— 这就是「正文重复」的根因。
    // 为什么用 execCommand 而不是 innerHTML=""：直接改 innerHTML 会让 Draft.js
    // 内部 EditorState 与真实 DOM 脱节，后续操作报 RangeError（腾讯号已踩过同款坑）。
    async function clearZhihuEditor(editorEle) {
        const fresh = getFreshEditorEle(editorEle);
        if (!fresh) return false;

        const getLength = () => {
            const cur = getFreshEditorEle(editorEle);
            return (cur?.innerText || cur?.textContent || "").trim().length;
        };

        const beforeLength = getLength();
        if (beforeLength === 0) {
            return true; // 本来就是空的，不碰它（对空编辑器执行 execCommand 可能触发 Draft.js 异常）
        }

        console.log("[知乎发布] 🧹 清空编辑器残留内容，长度:", beforeLength);

        // 内层重试 2 轮：清空是「重试路径」上的必经关卡，一旦卡死会导致正文彻底写不进去
        // （发出空正文文章比重复更糟），所以这里多给一次机会再抛错。
        for (let attempt = 1; attempt <= 2; attempt++) {
            try {
                const target = getFreshEditorEle(editorEle);
                target.focus();
                await delay(150);

                const selection = window.getSelection();
                const range = document.createRange();
                range.selectNodeContents(target);
                selection.removeAllRanges();
                selection.addRange(range);
                document.execCommand("delete", false, null);
                await delay(300);
            } catch (error) {
                console.warn(`[知乎发布] ⚠️ 编辑器清空异常（第 ${attempt} 次）:`, error?.message || error);
            }

            const afterLength = getLength();
            if (afterLength === 0) {
                console.log("[知乎发布] ✅ 编辑器已清空");
                return true;
            }

            console.warn(`[知乎发布] ⚠️ 第 ${attempt} 次清空后仍残留 ${afterLength} 字符`);
            await delay(300);
        }

        // 两轮都没清干净就抛错，交给外层 retryOperation；绝不带着脏内容继续写入（那就是重复的来源）
        throw new Error(`编辑器清空失败，仍残留 ${getLength()} 字符`);
    }

    async function pasteHtmlIntoEditor(editorEle, htmlContent, plainText = "") {
        if (!htmlContent) return false;

        // 🔑 每次粘贴前重新查询，Draft.js 重渲染后旧引用会失效
        const fresh = getFreshEditorEle(editorEle);
        if (!fresh) return false;

        // 记录粘贴前长度，用增量验证
        const beforeLength = (fresh.innerText || fresh.textContent || "").trim().length;
        console.log("[知乎发布] 📋 粘贴前长度:", beforeLength);

        fresh.focus();
        await delay(200);

        const expectedPlainText = plainText || extractPlainTextFromHtml(htmlContent);
        const expectedLength = expectedPlainText.trim().length;
        console.log("[知乎发布] 📏 预期增加:", expectedLength, "字符");

        // 🔢 修复有序列表序号：被段落打断的多个 <ol> 经 paste 原生渲染时会各自从 1 开始，
        //    这里按文档顺序用 start 属性接续编号，Draft.js 会保留该属性
        (function fixOrderedListNumbering(html) {
            const temp = document.createElement('div');
            temp.innerHTML = html;
            let counter = 1;
            temp.querySelectorAll('ol').forEach((ol) => {
                if (ol.closest('li')) return; // 跳过嵌套列表
                ol.setAttribute('start', String(counter));
                ol.querySelectorAll(':scope > li').forEach((li) => {
                    counter++;
                });
            });
            if (counter > 1) {
                console.log('[知乎发布] 🔢 有序列表序号已接续编号，共', counter - 1, '项');
                htmlContent = temp.innerHTML; // 更新到修复后的 HTML
            }
        })(htmlContent);

        const clipboardData = new DataTransfer();
        clipboardData.setData("text/html", htmlContent);
        clipboardData.setData("text/plain", expectedPlainText);

        fresh.dispatchEvent(new ClipboardEvent("paste", {clipboardData, bubbles: true, cancelable: true}));
        console.log("[知乎发布] ✅ 已触发粘贴事件");

        // 验证增量（每次验证也重新查询）
        for (let i = 0; i < 3; i++) {
            await delay([800, 2000, 3000][i]);
            const cur = getFreshEditorEle(editorEle);
            const afterLength = (cur.innerText || cur.textContent || "").trim().length;
            const increase = afterLength - beforeLength;
            console.log(`[知乎发布] 第${i + 1}次验证: 增加=${increase}, 预期=${expectedLength}, 总长=${afterLength}`);
            if (increase >= expectedLength * 0.8) {
                console.log("[知乎发布] ✅ 验证通过:", (increase / expectedLength * 100).toFixed(1) + "%");
                return true;
            }
        }

        console.error("[知乎发布] ❌ 内容验证失败");

        // 🔑 FIX_ZHIHU_CONTENT_DUPLICATE：验证失败必须抛错
        // 旧行为只 return false，而两处调用点都不接返回值 → 缺段被静默吞掉，
        // 用户看到的就是「正文少了一整段」。抛错后交给外层 retryOperation，
        // 重试前会先 clearZhihuEditor 清空，所以不会造成叠加重复。
        if (window.isFeatureEnabled?.('FIX_ZHIHU_CONTENT_DUPLICATE')) {
            throw new Error(`正文粘贴验证失败：预期增加 ${expectedLength} 字符，实际未达标`);
        }

        return false;
    }

    async function tryUploadImageByUrlToZhihu(img) {
        const originalSrc = img?.getAttribute("src") || img?.src || "";
        if (!originalSrc || originalSrc.startsWith("data:")) {
            return {skipped: true};
        }

        if (originalSrc.includes("zhihu.com")) {
            console.log("[知乎发布] ⏭️ 跳过已有图片:", originalSrc.substring(0, 80));
            return {skipped: true};
        }

        const formData = new FormData();
        formData.append("url", originalSrc);
        formData.append("source", "article");

        const response = await fetch(ZHIHU_BODY_IMAGE_UPLOAD_URL, {
            method: "POST",
            body: formData,
            credentials: "include"
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        const result = await response.json();
        console.log("[知乎发布] 📥 URL 代传结果:", result);

        if (!result?.src) {
            throw new Error("响应中缺少 src");
        }

        img.src = result.src;
        console.log("[知乎发布] ✅ URL 代传成功:", result.src);
        return {success: true, src: result.src};
    }

    async function replaceImagesWithZhihuUrls(tempDiv) {
        const images = Array.from(tempDiv.querySelectorAll("img"));
        let externalImageCount = 0;

        console.log("[知乎发布] 🖼️ 发现", images.length, "张图片需要处理");

        for (const img of images) {
            const originalSrc = img?.getAttribute("src") || img?.src || "";
            if (!originalSrc || originalSrc.startsWith("data:") || originalSrc.includes("zhihu.com")) {
                if (originalSrc.includes("zhihu.com")) {
                    console.log("[知乎发布] ⏭️ 跳过已有图片:", originalSrc.substring(0, 80));
                }
                continue;
            }

            externalImageCount += 1;

            try {
                await tryUploadImageByUrlToZhihu(img);
            } catch (error) {
                console.warn("[知乎发布] ⚠️ URL 代传失败，准备回退编辑器原生上传:", {
                    src: originalSrc,
                    message: error?.message || error
                });
                return {
                    success: false,
                    failedSrc: originalSrc,
                    failedReason: error?.message || String(error),
                    externalImageCount
                };
            }
        }

        return {
            success: true,
            externalImageCount
        };
    }

    function splitNodeByImages(node) {
        if (!node) {
            return [];
        }

        if (node.nodeType === Node.TEXT_NODE) {
            const normalizedText = String(node.textContent || "").replace(/\u00a0/g, " ");
            return normalizedText.trim() ? [{type: "nodes", nodes: [node.cloneNode(true)]}] : [];
        }

        if (node.nodeType !== Node.ELEMENT_NODE) {
            return [];
        }

        if (node.tagName === "IMG") {
            const src = node.getAttribute("src") || node.src || "";
            return src ? [{type: "image", src, alt: node.getAttribute("alt") || ""}] : [];
        }

        if (!node.querySelector("img")) {
            return [{type: "nodes", nodes: [node.cloneNode(true)]}];
        }

        const segments = [];
        let currentWrapper = node.cloneNode(false);
        let hasCurrentChildren = false;

        const flushCurrentWrapper = () => {
            if (!hasCurrentChildren) {
                currentWrapper = node.cloneNode(false);
                return;
            }
            segments.push({type: "nodes", nodes: [currentWrapper]});
            currentWrapper = node.cloneNode(false);
            hasCurrentChildren = false;
        };

        for (const child of Array.from(node.childNodes)) {
            const childSegments = splitNodeByImages(child);
            for (const segment of childSegments) {
                if (segment.type === "image") {
                    flushCurrentWrapper();
                    segments.push(segment);
                    continue;
                }

                segment.nodes.forEach(segNode => {
                    currentWrapper.appendChild(segNode);
                    hasCurrentChildren = true;
                });
            }
        }

        flushCurrentWrapper();
        return segments;
    }

    function buildContentSegmentsFromHtml(htmlContent) {
        const tempContainer = document.createElement("div");
        tempContainer.innerHTML = normalizeZhihuHtmlContent(htmlContent);

        const segments = [];
        let htmlNodesBuffer = [];

        const flushHtmlBuffer = () => {
            if (!htmlNodesBuffer.length) {
                return;
            }

            const htmlWrapper = document.createElement("div");
            htmlNodesBuffer.forEach(node => {
                htmlWrapper.appendChild(node.cloneNode(true));
            });

            const html = htmlWrapper.innerHTML.trim();
            if (html) {
                segments.push({
                    type: "html",
                    html,
                    plainText: htmlWrapper.textContent || ""
                });
            }

            htmlNodesBuffer = [];
        };

        for (const child of Array.from(tempContainer.childNodes)) {
            const childSegments = splitNodeByImages(child);
            for (const segment of childSegments) {
                if (segment.type === "image") {
                    flushHtmlBuffer();
                    segments.push(segment);
                    continue;
                }

                htmlNodesBuffer.push(...segment.nodes);
            }
        }

        flushHtmlBuffer();
        return segments;
    }

    function resolveImageExtension(pathImage, contentType) {
        const normalizedType = String(contentType || "").toLowerCase();
        const contentTypeMap = {
            "image/png": ".png",
            "image/gif": ".gif",
            "image/webp": ".webp",
            "image/bmp": ".bmp",
            "image/svg+xml": ".svg",
            "image/jpeg": ".jpg",
            "image/jpg": ".jpg"
        };

        if (contentTypeMap[normalizedType]) {
            return contentTypeMap[normalizedType];
        }

        if (pathImage && pathImage.includes(".")) {
            const urlExt = pathImage.split(".").pop().split("?")[0].toLowerCase();
            if (/^[a-z0-9]{1,5}$/.test(urlExt)) {
                return `.${urlExt}`;
            }
        }

        return ".jpg";
    }

    async function createFileFromImageUrl(imageUrl, baseName, index) {
        if (typeof downloadFile !== "function") {
            throw new Error("downloadFile 未定义，无法回退编辑器原生上传");
        }

        const {blob, contentType} = await downloadFile(imageUrl, "image/jpeg");
        const extension = resolveImageExtension(imageUrl, contentType);
        const safeBaseName = String(baseName || "zhihu-image")
            .replace(/[\\/:*?"<>|]+/g, " ")
            .trim() || "zhihu-image";
        const fileName = `${safeBaseName}-image-${index}${extension}`;

        return new File([blob], fileName, {type: contentType || "image/jpeg"});
    }

    function getZhihuBodyImageInputs(editorRoot) {
        const postEditor = editorRoot?.closest(".PostEditor");
        const editorContainer = editorRoot?.closest(".WriteIndex-editorContainer, .WriteIndexMain, .WriteIndex");
        return Array.from(document.querySelectorAll("input[type='file']")).filter(input => {
            if (!input || input.disabled || input.closest(".UploadPicture-wrapper")) {
                return false;
            }

            const accept = String(input.getAttribute("accept") || "").toLowerCase();
            const isImageAccept = !accept || accept.includes("image");
            const isInEditor = !!(
                (postEditor && (postEditor.contains(input) || input.closest(".PostEditor")))
                || (editorContainer && (editorContainer.contains(input) || input.closest(".WriteIndex-editorContainer, .WriteIndexMain, .WriteIndex")))
            );
            return isImageAccept && isInEditor;
        });
    }

    async function ensureZhihuBodyImageInput(editorRoot) {
        const findInput = () => getZhihuBodyImageInputs(editorRoot)[0] || null;
        let uploadInput = findInput();
        if (uploadInput) {
            return uploadInput;
        }

        const imageButtons = Array.from(document.querySelectorAll("button, [role='button']")).filter(element => {
            if (!element || element.closest(".UploadPicture-wrapper")) {
                return false;
            }

            const postEditor = editorRoot?.closest(".PostEditor");
            const editorContainer = editorRoot?.closest(".WriteIndex-editorContainer, .WriteIndexMain, .WriteIndex");
            if (postEditor && !postEditor.contains(element) && !(editorContainer && editorContainer.contains(element))) {
                return false;
            }

            const text = [
                element.textContent,
                element.getAttribute("title"),
                element.getAttribute("aria-label")
            ].filter(Boolean).join(" ");

            return /图片|插图|image/i.test(text);
        });

        if (imageButtons.length > 0) {
            try {
                imageButtons[0].click();
                await delay(500);
            } catch (error) {
                console.warn("[知乎发布] ⚠️ 触发正文图片按钮失败:", error?.message || error);
            }
        }

        uploadInput = await retryOperation(async () => {
            const input = findInput();
            if (!input) {
                throw new Error("未找到正文图片上传 input");
            }
            return input;
        }, 5, 500);

        return uploadInput;
    }

    function getArticleImageElements(editorRoot) {
        const postEditor = editorRoot?.closest(".PostEditor");
        if (!postEditor) {
            return [];
        }

        return Array.from(postEditor.querySelectorAll(".public-DraftEditor-content img"))
            .filter(img => !img.closest(".UploadPicture-wrapper"));
    }

    async function waitForArticleImageUpload(editorRoot, beforeCount, timeout = 30000) {
        const startTime = Date.now();

        while (Date.now() - startTime < timeout) {
            const latestError = getLatestError();
            if (latestError) {
                throw new Error(latestError);
            }

            const images = getArticleImageElements(editorRoot);
            if (images.length > beforeCount) {
                const lastImage = images[images.length - 1];
                const src = lastImage?.getAttribute("src") || "";
                if (src && !src.startsWith("blob:") && !src.startsWith("data:")) {
                    await delay(500);
                    return lastImage;
                }
            }

            await delay(500);
        }

        throw new Error("正文图片上传超时");
    }

    async function uploadImageThroughZhihuEditor(imageUrl, editorRoot, baseName, index, total) {
        if (typeof uploadFileToInput !== "function") {
            throw new Error("uploadFileToInput 未定义，无法回退编辑器原生上传");
        }

        const file = await createFileFromImageUrl(imageUrl, baseName, index);
        const beforeCount = getArticleImageElements(editorRoot).length;
        const uploadInput = await ensureZhihuBodyImageInput(editorRoot);

        if (!uploadInput) {
            throw new Error("未找到正文图片上传 input");
        }

        editorRoot.focus();
        await delay(200);

        const uploadTriggered = await uploadFileToInput(uploadInput, file);
        if (!uploadTriggered) {
            throw new Error("正文图片上传触发失败");
        }

        console.log(`[知乎发布] 🖼️ 正在通过编辑器原生上传正文图片 ${index}/${total}:`, imageUrl);
        await waitForArticleImageUpload(editorRoot, beforeCount, 30000);
        await delay(800);
    }

    async function insertContentWithZhihuEditorFallback(editorEle, htmlContent, baseName) {
        const segments = buildContentSegmentsFromHtml(htmlContent);
        const totalImages = segments.filter(segment => segment.type === "image").length;
        let uploadedImages = 0;

        console.log("[知乎发布] 🔄 回退到编辑器原生上传，内容分段数:", segments.length, "图片数:", totalImages);

        for (const segment of segments) {
            if (segment.type === "html") {
                const pasted = await pasteHtmlIntoEditor(editorEle, segment.html, segment.plainText);
                // 🔑 FIX_ZHIHU_CONTENT_DUPLICATE：旧代码丢弃返回值，某段没粘进去也照样往下走
                // → 正文静默缺一段。现在失败就抛错交给外层重试（重试前会清空编辑器，不会叠加）。
                if (!pasted && window.isFeatureEnabled?.('FIX_ZHIHU_CONTENT_DUPLICATE')) {
                    throw new Error("正文分段粘贴失败（编辑器节点丢失或内容为空）");
                }
                continue;
            }

            if (!segment.src) {
                console.warn("[知乎发布] ⚠️ 跳过空图片地址的内容段");
                continue;
            }

            uploadedImages += 1;
            await uploadImageThroughZhihuEditor(segment.src, editorEle, baseName, uploadedImages, totalImages);
        }
    }

    console.log("═══════════════════════════════════════");
    console.log("✅ 知乎发布脚本已注入");
    console.log("📍 当前 URL:", window.location.href);
    console.log("🕐 注入时间:", new Date().toLocaleString());
    console.log("═══════════════════════════════════════");

    // 检查 common.js 是否已加载
    if (typeof waitForElement === "undefined" || typeof retryOperation === "undefined") {
        console.error("[知乎发布] ❌ common.js 未加载！脚本可能无法正常工作");
    } else {
        console.log("[知乎发布] ✅ common.js 已加载，工具函数可用");
    }

    // ===========================
    // 🔴 重要：先注册消息监听器，再执行任何 await 操作！
    // 否则消息可能在 await 期间到达，但回调还没注册
    // ===========================
    console.log("[知乎发布] 注册消息监听器...");

    if (!window.browserAPI) {
        console.error("[知乎发布] ❌ browserAPI 不可用！");
    } else {
        console.log("[知乎发布] ✅ browserAPI 可用");

        if (!window.browserAPI.onMessageFromHome) {
            console.error("[知乎发布] ❌ browserAPI.onMessageFromHome 不可用！");
        } else {
            console.log("[知乎发布] ✅ browserAPI.onMessageFromHome 可用，正在注册...");

            window.browserAPI.onMessageFromHome(async message => {
                console.log("═══════════════════════════════════════");
                console.log("[知乎发布] 🎉 收到来自父窗口的消息!");
                console.log("[知乎发布] 消息类型:", typeof message);
                console.log("[知乎发布] 消息内容:", message);
                console.log("[知乎发布] 消息.type:", message?.type);
                console.log("[知乎发布] 消息.windowId:", message?.windowId);
                console.log("═══════════════════════════════════════");

                // 接收完整的发布数据（直接传递，不使用 IndexedDB）
                // 兼容 publish-data 和 auth-data 两种消息类型
                if (message.type === "publish-data") {
                    // 使用公共方法解析消息数据
                    const messageData = parseMessageData(message.data, "[知乎发布]");
                    if (!messageData) return;

                    // 使用公共方法检查 windowId 是否匹配
                    const isMatch = await checkWindowIdMatch(message, "[知乎发布]");
                    if (!isMatch) return;

                    // 使用公共方法恢复会话数据
                    const needReload = await restoreSessionAndReload(messageData, "[知乎发布]");
                    if (needReload) return; // 已触发刷新，脚本会重新注入

                    // windowId 匹配后才保存消息数据
                    receivedMessageData = messageData;
                    console.log("[知乎发布] 💾 已保存收到的消息数据到 receivedMessageData");

                    console.log("[知乎发布] ✅ 收到发布数据:", messageData);

                    // 防重复检查
                    if (isProcessing) {
                        console.warn("[知乎发布] ⚠️ 正在处理中，忽略重复消息");
                        return;
                    }
                    if (hasProcessed) {
                        console.warn("[知乎发布] ⚠️ 已经处理过，忽略重复消息");
                        return;
                    }

                    // 标记为正在处理
                    isProcessing = true;

                    // 更新全局变量
                    if (messageData) {
                        window.__AUTH_DATA__ = {
                            ...window.__AUTH_DATA__,
                            message: messageData,
                            receivedAt: Date.now(),
                        };
                        console.log("[知乎发布] ✅ 发布数据已更新:", window.__AUTH_DATA__);
                        console.log("🚀 ~  ~ messageData: ", messageData);

                        try {
                            await retryOperation(async () => await fillFormData(messageData), 3, 2000);
                        } catch (e) {
                            console.log("[知乎发布] ❌ 填写表单数据失败:", e);
                        }

                        console.log("[知乎发布] 📤 准备发送数据到接口...");
                        console.log("[知乎发布] ✅ 发布流程已启动，等待 publishApi 完成...");
                    }

                    // 重置处理标志（无论成功或失败）
                    isProcessing = false;
                    console.log("[知乎发布] 处理完成，isProcessing=false, hasProcessed=", hasProcessed);
                }
            });

            console.log("[知乎发布] ✅ 消息监听器注册成功");
        }
    }

    // ===========================
    // 1. 从 URL 获取发布数据（在消息监听器注册之后）
    // ===========================

    const urlParams = new URLSearchParams(window.location.search);
    const companyId = await window.browserAPI.getGlobalData("company_id");
    const transferId = urlParams.get("transfer_id");

    // 获取当前窗口 ID（用于窗口专属的 localStorage key）
    try {
        currentWindowId = await window.browserAPI.getWindowId();
        console.log("[知乎发布] 当前窗口 ID:", currentWindowId);
    } catch (e) {
        console.error("[知乎发布] ❌ 获取窗口 ID 失败:", e);
    }

    console.log("[知乎发布] URL 参数:", {
        companyId,
        transferId,
        windowId: currentWindowId,
    });

    // 存储发布数据到全局
    window.__AUTH_DATA__ = {
        companyId,
        transferId,
        timestamp: Date.now(),
    };

    // ===========================
    // 2. 暴露全局方法供手动调用
    // ===========================

    window.__ZH_AUTH__ = {
        // 发送发布成功消息
        notifySuccess: () => {
            sendMessageToParent("发布成功");
        },
    };

    // ===========================
    // 3. 显示调试信息横幅
    // ===========================

    // ===========================
    // 4. 页面加载完成向父窗口发送消息（必须在监听器注册之后！）
    // ===========================

    // 页面加载完成后向父窗口发送消息
    console.log("[知乎发布] 页面加载完成，发送 页面加载完成 消息");
    sendMessageToParent("页面加载完成");

    console.log("═══════════════════════════════════════");
    console.log("✅ 知乎发布脚本初始化完成");
    console.log("📝 全局方法: window.__ZH_AUTH__");
    console.log("  - notifySuccess()  : 发送发布成功消息");
    console.log("  - sendMessage(msg) : 发送自定义消息");
    console.log("  - getAuthData()    : 获取发布数据");
    console.log("═══════════════════════════════════════");

    // ===========================
    // 🔐 发布前登录态检测：掉登录就停窗等用户重新登录
    // 必须放在消息监听器注册之后再 await，否则父窗口 publish-data 会在等待期间丢掉。
    // 发布页在 zhuanlan.zhihu.com，接口在 www.zhihu.com，跨域但共享 .zhihu.com cookies。
    // ===========================
    const probeZhihuLogin = async () => {
        try {
            const res = await fetch('https://www.zhihu.com/api/v4/me?include=is_realname', {
                method: 'GET',
                credentials: 'include',
                headers: {'Content-Type': 'application/json'}
            });
            if (!res.ok) return 'unknown';
            const me = await res.json();
            if (me && me.id) return 'logged-in';
            // 有结构但取不到 id 才算掉登录
            if (me && typeof me === 'object' && ('error' in me || 'code' in me || 'message' in me)) {
                return 'logged-out';
            }
            return 'unknown';
        } catch (e) {
            return 'unknown';
        }
    };

    const zhLoginState = await probeZhihuLogin();
    console.log('[知乎发布] 🔐 发布前登录态探测:', zhLoginState);
    if (zhLoginState === 'logged-out') {
        if (typeof window.startPublishLoginWatch === 'function') {
            window.startPublishLoginWatch('知乎', {
                probeLoggedIn: async () => (await probeZhihuLogin()) === 'logged-in'
            });
            return;
        }
        console.warn('[知乎发布] ⚠️ startPublishLoginWatch 不可用，跳过停窗等待，继续发布流程');
    }

    // ===========================
    // 7. 检查是否是恢复 cookies 后的刷新（立即执行）
    // ===========================
    await (async () => {
        // 如果已经在处理或已处理完成，跳过
        if (isProcessing || hasProcessed) {
            console.log("[知乎发布] ⏭️ 已在处理中或已完成，跳过全局存储读取");
            return;
        }

        try {
            // 获取当前窗口 ID
            const windowId = await window.browserAPI.getWindowId();
            console.log("[知乎发布] 检查全局存储，窗口 ID:", windowId);

            if (!windowId) {
                console.log("[知乎发布] ❌ 无法获取窗口 ID");
                return;
            }

            // 检查是否有恢复 cookies 后保存的发布数据
            const publishData = await window.browserAPI.getGlobalData(`publish_data_window_${windowId}`);
            console.log("[知乎发布] 📦 从全局存储读取 publish_data_window_" + windowId + ":", publishData ? "有数据" : "无数据");

            if (publishData && !isProcessing && !hasProcessed) {
                console.log("[知乎发布] ✅ 检测到恢复 cookies 后的数据，开始处理...");

                // 清除已使用的数据，避免重复处理
                await window.browserAPI.removeGlobalData(`publish_data_window_${windowId}`);
                console.log("[知乎发布] 🗑️ 已清除 publish_data_window_" + windowId);

                // 标记为正在处理
                isProcessing = true;

                // 更新全局变量
                window.__AUTH_DATA__ = {
                    ...window.__AUTH_DATA__,
                    message: publishData,
                    source: "cookieRestore",
                    windowId: windowId,
                    receivedAt: Date.now(),
                };

                try {
                    await retryOperation(async () => await fillFormData(publishData), 3, 2000);
                } catch (e) {
                    console.log("[知乎发布] ❌ 填写表单数据失败:", e);
                }

                console.log("[知乎发布] 📤 准备发送数据到接口...");
                console.log("[知乎发布] ✅ 发布流程已启动，等待 publishApi 完成...");

                isProcessing = false;
            }
        } catch (error) {
            console.error("[知乎发布] ❌ 从全局存储读取数据失败:", error);
        }
    })();

    // ===========================
    // 7. 从全局存储读取发布数据（备用方案，不依赖消息）
    // ===========================

    // ===========================
    // 8. 检查是否有保存的发布数据（授权跳转恢复）
    // ===========================

    // ===========================
    // 9. 发布视频到知乎（移到 IIFE 内部以访问变量）
    // ===========================

    // 使用 Calendar 的语义类名导航，不依赖打包生成的 css-* 类名。
    async function selectZhihuCalendarDate(sendTime) {
        if (typeof delay !== "function") {
            throw new Error("日期选择缺少 delay 等待函数");
        }
        const dateMatch = String(sendTime).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T]|$)/);
        if (!dateMatch) {
            throw new Error(`定时发布日期格式无效：${sendTime}`);
        }
        const [, yearText, monthText, dayText] = dateMatch;
        const targetYear = Number(yearText);
        const targetMonth = Number(monthText);
        const targetDay = Number(dayText);
        if (targetYear < 1000 || targetMonth < 1 || targetMonth > 12
            || targetDay < 1 || targetDay > new Date(targetYear, targetMonth, 0).getDate()) {
            throw new Error(`定时发布日期不存在：${yearText}-${monthText}-${dayText}`);
        }

        // Popover 可能挂载到 body；每次重新查询，兼容 React 替换日历节点。
        const readCalendar = () => {
            const calendars = Array.from(document.querySelectorAll(".Calendar")).filter(element =>
                element.getClientRects().length > 0 && element.querySelector(".Calendar-topToolDate"));
            if (calendars.length > 1) {
                throw new Error("存在多个可见日历，无法确定定时发布日期选择器");
            }
            const calendar = calendars[0];
            if (!calendar) return null;
            const heading = calendar.querySelector(".Calendar-topToolDate").textContent;
            const match = heading.match(/(\d{4})\s*年\s*(\d{1,2})\s*月/);
            if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) {
                throw new Error(`无法识别日历年月：${heading}`);
            }
            return { calendar, year: Number(match[1]), month: Number(match[2]) };
        };
        let current = readCalendar();
        const calendarDeadline = Date.now() + 5000;
        while (!current && Date.now() < calendarDeadline) {
            await delay(100);
            current = readCalendar();
        }
        if (!current) {
            throw new Error("日期选择器日历未显示");
        }

        const targetIndex = targetYear * 12 + targetMonth - 1;
        const maxSteps = Math.abs(targetYear - current.year) + 12;
        let steps = 0;
        while (current.year !== targetYear || current.month !== targetMonth) {
            if (steps++ >= maxSteps) {
                throw new Error("日历翻页次数超出预期，停止选择日期");
            }
            const currentIndex = current.year * 12 + current.month - 1;
            const difference = targetIndex - currentIndex;
            const useYear = Math.abs(difference) >= 12;
            const direction = difference > 0 ? "next" : "prev";
            const button = current.calendar.querySelector(
                `.Calendar-topToolButton--${direction}${useYear ? "Year" : "Month"}`
            );
            if (!button || typeof button.click !== "function" || button.disabled
                || button.getAttribute("aria-disabled") === "true" || button.classList.contains("is-disabled")) {
                throw new Error(`日历${difference > 0 ? "向后" : "向前"}翻${useYear ? "年" : "月"}按钮不可用`);
            }
            const expectedIndex = currentIndex + (difference > 0 ? 1 : -1) * (useYear ? 12 : 1);
            button.click();
            const pageDeadline = Date.now() + 5000;
            let next = null;
            while (Date.now() < pageDeadline) {
                await delay(100);
                next = readCalendar();
                if (next && next.year * 12 + next.month - 1 === expectedIndex) break;
            }
            if (!next || next.year * 12 + next.month - 1 !== expectedIndex) {
                throw new Error("日历翻页失败，未显示预期年月");
            }
            current = next;
        }

        const days = Array.from(current.calendar.querySelectorAll(".Calendar-day")).filter(element =>
            !element.classList.contains("is-not-this-month") && element.textContent.trim() === String(targetDay));
        const day = days[0];
        if (days.length !== 1 || typeof day?.click !== "function") {
            throw new Error(`日历中找不到唯一的目标日期：${yearText}-${monthText}-${dayText}`);
        }
        if (day.classList.contains("is-disabled") || day.getAttribute("aria-disabled") === "true") {
            throw new Error(`目标日期不可选：${yearText}-${monthText}-${dayText}`);
        }
        day.click();
        await delay(300);
        console.log(`[知乎发布] ✅ 已点击定时发布日期：${yearText}-${monthText}-${dayText}`);
    }

    // 按可见选项文字选择时间，兼容挂载在 body 下的下拉列表。
    async function selectZhihuTimeOption(picker, value, label) {
        if (typeof delay !== "function") {
            throw new Error("时间选择缺少 delay 等待函数");
        }
        const trigger = picker?.querySelector('.Select-button');
        if (!trigger || typeof trigger.click !== "function" || trigger.disabled
            || trigger.getAttribute("aria-disabled") === "true") {
            throw new Error(`${label}选择器触发按钮不可用`);
        }
        const optionSelector = 'button[role="option"]';
        const isVisible = element => element.getClientRects().length > 0;
        // 排除展开前已经可见的其他下拉选项，避免小时和分钟的同名选项互相干扰。
        const previouslyVisible = new Set(
            Array.from(document.querySelectorAll(optionSelector)).filter(isVisible)
        );
        trigger.click();
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
            const localOptions = Array.from(picker.querySelectorAll(optionSelector)).filter(isVisible);
            const options = localOptions.length > 0 ? localOptions
                : Array.from(document.querySelectorAll(optionSelector)).filter(element =>
                    isVisible(element) && !previouslyVisible.has(element));
            const matches = options.filter(element => element.textContent.trim() === value);
            if (matches.length > 1) {
                throw new Error(`${label}选项 ${value} 存在多个可见匹配，无法确定目标`);
            }
            if (matches.length === 1) {
                const option = matches[0];
                if (typeof option.click !== "function" || option.disabled
                    || option.getAttribute("aria-disabled") === "true"
                    || option.classList.contains("is-disabled")) {
                    throw new Error(`${label}选项 ${value} 不可用`);
                }
                option.click();
                await delay(300);
                console.log(`[知乎发布] ✅ 已点击${label}选项：${value}`);
                return;
            }
            await delay(100);
        }
        throw new Error(`未找到可见的${label}选项：${value}`);
    }

    // 填写表单数据
    async function fillFormData(dataObj) {
        console.log("🚀 ~ fillFormData ~ dataObj: ", dataObj);
        // 防止重复执行
        if (fillFormRunning) {
            return;
        }

        // 🔑 FIX_ZHIHU_CONTENT_DUPLICATE：终态拦截，杜绝整篇（标题+正文+封面）被重跑
        if (fillFormDone && window.isFeatureEnabled?.('FIX_ZHIHU_CONTENT_DUPLICATE')) {
            console.warn("[知乎发布] ⚠️ fillFormData 已执行过，拒绝重复执行（防止正文叠加）");
            return;
        }

        fillFormRunning = true;

        const publishTaskToken = typeof window.resolvePublishTaskToken === 'function'
            ? window.resolvePublishTaskToken(dataObj, '发布')
            : (typeof window.buildPublishTaskToken === 'function'
                ? window.buildPublishTaskToken(dataObj, '发布')
                : 'task_default');
        if (typeof window.setCurrentPublishTaskToken === 'function') {
            window.setCurrentPublishTaskToken(publishTaskToken);
        } else {
            window.__CURRENT_PUBLISH_TASK_TOKEN__ = publishTaskToken;
        }


        try {
            const pathImage = dataObj?.video?.video?.cover;
            if (!pathImage) {
                // alert('No cover image found');
                fillFormRunning = false;
                return;
            }

            await delay(window.getRandomDelayMs(10000));

            // 🔑 FIX_ZHIHU_CONTENT_DUPLICATE：越过早退分支、即将真正写入页面，此刻起标记终态。
            // 必须在写入【之前】置位而非结束时：中途抛错才是重跑的高发场景，
            // 结束时才置等于没防护。
            fillFormDone = true;

            // 标题（带重试和验证）
            await retryOperation(async () => {
                const titleEle = await waitForElement(".WriteIndex-titleInput textarea", 10000); // 🔑 增加到 10 秒

                // 先触发focus事件
                if (typeof titleEle.focus === 'function') {
                    titleEle.focus();
                } else {
                    titleEle.dispatchEvent(new Event('focus', {bubbles: true}));
                }

                // 延迟执行，让React状态稳定
                await window.delay(300);

                const targetTitle = dataObj.video.video.title || '';
                setNativeValue(titleEle, targetTitle);

                // 额外触发input事件
                titleEle.dispatchEvent(new Event('input', {bubbles: true}));

                // 等待 React 更新
                await window.delay(200);

                // 🔑 验证是否成功设置
                const currentValue = (titleEle.value || '').trim();
                const expectedValue = targetTitle.trim();
                if (currentValue !== expectedValue) {
                    throw new Error(`标题设置失败: 期望"${expectedValue}", 实际"${currentValue}"`);
                }

                console.log('[百家号发布] ✅ 标题设置成功:', currentValue);
            }, 5, 1000);

            try {
                // 内容（带重试，必须 await 完成后才能继续封面上传）
                await delay(window.getRandomDelayMs(200));
                try {
                    await retryOperation(async () => {
                        const editorIframeEle = await waitForElement(".PostEditor", 20000); // 🔑 增加到 20 秒
                        const editorEle = editorIframeEle.querySelector(".public-DraftEditor-content > div");
                        let htmlContent = dataObj.video.video.content;

                        // 🔑 如果没有文字内容（只有图片没有文字），跳过内容填写
                        // 避免对空内容触发粘贴事件导致 Draft.js handlePastedText 报错:
                        // "Cannot read properties of null (reading 'trim')"
                        if (!htmlContent || !htmlContent.trim()) {
                            console.log('[知乎发布] ℹ️ 无文字内容（content 为空），跳过内容填写');
                            return;
                        }

                        if (looksLikeZhihuSerializedPageState(htmlContent)) {
                            console.warn("[知乎发布] ⚠️ 正文疑似知乎页面状态 JSON，已跳过填充，避免把源码写入编辑器");
                            await dumpSuspiciousZhihuContent(htmlContent, "serialized-page-state");
                            return;
                        }

                        const normalizedOriginalHtml = normalizeZhihuHtmlContent(htmlContent);
                        if (!normalizedOriginalHtml) {
                            console.log("[知乎发布] ℹ️ 清理空白后无正文内容，跳过内容填写");
                            return;
                        }
                        console.log("[知乎发布] 🧹 已清理开头空白内容");

                        // 🔑 检查 editorEle 是否存在
                        if (!editorEle) {
                            console.error('[知乎发布] ❌ 编辑器元素未找到');
                            throw new Error('编辑器元素未找到');
                        }
                        console.log('[知乎发布] ✅ 编辑器元素已找到:', editorEle.tagName, editorEle.className);

                        // 🔑 FIX_ZHIHU_CONTENT_DUPLICATE：写入前清空编辑器，把整块变成幂等操作
                        // 这是「正文重复」的核心修复：本回调被 retryOperation 包着，
                        // 下面任一环节抛错（图片上传超时 / 找不到上传 input / 图片下载失败 /
                        // 粘贴验证失败）都会整块重跑。Draft.js 的 paste 是插入语义，
                        // 不清空的话第二遍就会原样追加在第一遍后面。
                        // 放在此处而非回调开头：前面几个早退分支（无正文 / 疑似页面状态 JSON /
                        // 清理后为空）不写入任何内容，不该动用户编辑器里已有的东西。
                        if (window.isFeatureEnabled?.('FIX_ZHIHU_CONTENT_DUPLICATE')) {
                            await clearZhihuEditor(editorEle);
                        }

                        const tempDiv = document.createElement("div");
                        tempDiv.innerHTML = normalizedOriginalHtml;
                        const replaceResult = await replaceImagesWithZhihuUrls(tempDiv);

                        if (replaceResult.success) {
                            const normalizedConvertedHtml = normalizeZhihuHtmlContent(tempDiv.innerHTML);
                            console.log("[知乎发布] 📋 正文图片 URL 代传成功，准备整体粘贴内容...");
                            await pasteHtmlIntoEditor(
                                editorEle,
                                normalizedConvertedHtml,
                                extractPlainTextFromHtml(normalizedConvertedHtml)
                            );
                        } else {
                            console.log("[知乎发布] 🔄 正文图片 URL 代传失败，切换为编辑器原生上传模式:", replaceResult);
                            await insertContentWithZhihuEditorFallback(
                                editorEle,
                                normalizedOriginalHtml,
                                dataObj?.video?.formData?.title || dataObj?.video?.video?.title || "zhihu"
                            );
                        }

                        console.log('[知乎发布] ✅ 内容填写完成');
                    }, 3, 1000);
                } catch (e) {
                    console.log('[知乎发布] ❌ 内容填写失败:', e.message);
                    // 🔑 内容填写失败时，停止错误监听器，避免影响后续封面上传
                    stopErrorListener();
                }
            } catch (e) {
                console.log('[知乎发布] ❌ 内容填写失败:', e.message);
                stopErrorListener();
            }

            // 🔴 内容填写完成后，重启错误监听器（清除之前的错误状态）
            stopErrorListener();
            await delay(500);
            startErrorListener();
            console.log('[知乎发布] 🔄 已重启错误监听器，开始封面上传');

            // 设置封面（使用主进程下载绕过跨域）
            await (async () => {
                try {
                    const {blob, contentType} = await downloadFile(pathImage, "image/png");
                    var file = new File([blob], dataObj?.video?.formData?.title + ".png", {type: contentType || "image/png"});

                    await delay(window.getRandomDelayMs(1000));
                    // 选中本地上传（点击"选择封面"按钮）
                    await delay(window.getRandomDelayMs(2000));
                    // 等待封面选择区域出现
                    await waitForElement(".UploadPicture-wrapper");
                    await delay(500); // 等待渲染完成

                    // 查找并点击"选择封面"按钮
                    const coverBtn = document.querySelector(".UploadPicture-wrapper");
                    console.log("🚀 ~  ~ coverBtn: ", coverBtn);

                    //检查是否已经有图片
                    const coverWrapperEle = coverBtn.parentElement;
                    console.log("🚀 ~  ~ coverWrapperEle: ", coverWrapperEle);
                    if (coverWrapperEle) {
                        const imgEle = coverWrapperEle.querySelector("img");
                        console.log("🚀 ~  ~ imgEle: ", imgEle);
                        if (imgEle) {
                            const coverBg = imgEle.getAttribute("src");
                            // 检查是否有图片
                            if (coverBg) {
                                console.log("[知乎发布] ✅ 已经有图片");
                                const closeBtns = coverWrapperEle.querySelectorAll(".WriteCoverV2-buttonGroup button");
                                closeBtns.forEach(btn => {
                                    if (btn.textContent.trim() === "删除") {
                                        btn.click();
                                    }
                                });
                            } else {
                                console.log("[知乎发布] ❌ 没有图片");
                            }
                        }
                    }
                    await delay(1000); // 等待渲染完成

                    await delay(window.getRandomDelayMs(1000));
                    const input = document.querySelector(".UploadPicture-wrapper input[type='file']");
                    const dataTransfer = new DataTransfer();
                    // 创建 DataTransfer 对象模拟文件上传
                    dataTransfer.items.add(file);
                    input.files = dataTransfer.files;
                    const event = new Event("change", {bubbles: true});
                    input.dispatchEvent(event);

                    // 封装上传检测与重试逻辑
                    const tryUploadImage = async (retryCount = 0) => {
                        const maxRetries = 3;

                        // 🔴 自定义等待逻辑：同时检查图片元素和错误信息
                        const waitForImageOrError = async (timeout = 30000) => { // 🔑 增加到 30 秒
                            const startTime = Date.now();
                            const checkInterval = 500; // 🔑 增加到 500ms

                            while (Date.now() - startTime < timeout) {
                                // 1. 先检查是否有错误信息（优先级更高）
                                const errorMsg = getLatestError();
                                if (errorMsg) {
                                    return {type: "error", message: errorMsg};
                                }

                                // 2. 再检查图片元素是否出现（知乎的封面区域是 .UploadPicture-wrapper 的父元素）
                                const coverWrapper = document.querySelector(".UploadPicture-wrapper");
                                const coverParent = coverWrapper?.parentElement;
                                console.log("🚀 ~ waitForImageOrError ~ coverParent: ", coverParent);
                                if (coverParent) {
                                    const imgEle = coverParent.querySelector("img");
                                    if (imgEle && imgEle.getAttribute("src")) {
                                        // 🔑 检测到图片元素后，再等待 500ms 确认是否有错误
                                        // 因为 MutationObserver 是异步的，错误信息可能还在路上
                                        console.log("[知乎发布] 🔍 检测到图片元素，等待 500ms 确认是否有错误...");
                                        await delay(500);
                                        const confirmError = getLatestError();
                                        if (confirmError) {
                                            console.log("[知乎发布] ⚠️ 确认期间检测到错误:", confirmError);
                                            return {type: "error", message: confirmError};
                                        }
                                        return {type: "success", element: coverParent};
                                    }

                                    // 等待下一次检查
                                    await delay(checkInterval);
                                }

                                // 等待下一次检查
                                await delay(checkInterval);
                            }

                            // 超时，再检查一次错误信息
                            const finalError = getLatestError();
                            if (finalError) {
                                return {type: "error", message: finalError};
                            }

                            return {type: "timeout"};
                        };

                        const result = await waitForImageOrError(10000);
                        const myWindowId = await window.browserAPI.getWindowId();

                        // 🔴 检测到错误信息，直接上报失败
                        if (result.type === "error") {
                            console.log(`[知乎发布] [窗口${myWindowId}] ❌ 检测到错误信息，直接上报失败: ${result.message}`);
                            stopErrorListener();
                            const publishId = dataObj.video?.dyPlatform?.id;
                            if (publishId) {
                                await sendStatisticsError(publishId, result.message, "知乎发布");
                            }
                            await closeWindowWithMessage("发布失败，刷新数据", 1000);
                            return; // 不再继续
                        }

                        if (result.type === "success") {
                            console.log("[知乎发布] ✅ 图片上传成功");

                            await delay(2000); // 等待渲染完成

                            const publishTime = dataObj.video.formData.send_set; // 1=即时发布, 2=定时发布
                            console.log("🚀 ~ tryUploadImage ~ publishTime: ", publishTime);
                            const sendTime = dataObj.video?.formData?.send_time;
                            console.log("🚀 ~ tryUploadImage ~ sendTime: ", sendTime); // 定时发布的时间
                            if (Number(publishTime) === 2 && sendTime) {
                                const timeMatch = String(sendTime).trim().match(
                                    /^\d{4}-\d{1,2}-\d{1,2}[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/
                                );
                                if (!timeMatch || Number(timeMatch[1]) > 23 || Number(timeMatch[2]) > 59
                                    || (timeMatch[3] !== undefined && Number(timeMatch[3]) > 59)) {
                                    throw new Error(`定时发布时间格式无效：${sendTime}`);
                                }
                                const hour = timeMatch[1].padStart(2, "0");
                                const minute = timeMatch[2];
                                // 通过设置项文字定位开关，避免依赖知乎打包生成的 css-* 类名。
                                const findScheduledPublishSwitch = () => {
                                    const labels = document.querySelectorAll("label");
                                    for (const label of labels) {
                                        if (label.textContent.replace(/\s+/g, "") !== "定时发布") {
                                            continue;
                                        }
                                        const control = label.control;
                                        if (control && control.matches('input[type="checkbox"]')) {
                                            return control;
                                        }
                                        const switches = label.parentElement?.querySelectorAll('input[type="checkbox"]');
                                        if (switches?.length === 1) {
                                            return switches[0];
                                        }
                                    }
                                    return null;
                                };

                                let scheduleSwitch = findScheduledPublishSwitch();
                                const switchDeadline = Date.now() + 5000;
                                while (!scheduleSwitch && Date.now() < switchDeadline) {
                                    await delay(200);
                                    scheduleSwitch = findScheduledPublishSwitch();
                                }
                                if (!scheduleSwitch || typeof scheduleSwitch.click !== "function") {
                                    throw new Error('找不到“定时发布”对应的开关');
                                }
                                if (!scheduleSwitch.checked) {
                                    if (scheduleSwitch.disabled) {
                                        throw new Error("定时发布开关不可用");
                                    }
                                    scheduleSwitch.click();
                                }

                                const timePickerEle = await waitForElement('.DateTimePicker', 30000);
                                if (!timePickerEle) {
                                    throw new Error("找不到时间选择器弹窗");
                                }
                                const pickers = await waitForElements('.Popover', 10000, 200, timePickerEle, 3);
                                if (!pickers || pickers.length < 3) {
                                    throw new Error("找不到时间选择器");
                                }
                                const datePicker = pickers[0];
                                if (!datePicker) {
                                    throw new Error("日期选择器未找到");
                                }
                                const hourPicker = pickers[1];
                                if (!hourPicker) {
                                    throw new Error("小时选择器未找到");
                                }
                                const minutePicker = pickers[2];
                                if (!minutePicker) {
                                    throw new Error("分钟选择器未找到");
                                }

                                const datePickerTriggerBtn = datePicker.querySelector('.DatePicker-Button');
                                if (!datePickerTriggerBtn || typeof datePickerTriggerBtn.click !== "function") {
                                    throw new Error("日期选择器触发按钮未找到");
                                }
                                await delay(1000);
                                datePickerTriggerBtn.click();
                                await delay(1000);
                                await selectZhihuCalendarDate(sendTime);
                                await delay(1000);

                                await selectZhihuTimeOption(hourPicker, hour, "小时");
                                await delay(1000);
                                await selectZhihuTimeOption(minutePicker, minute, "分钟");

                                let timePublishBtn = null;
                                const timeModal = document.querySelector(".Modal");
                                const timePublishBtns = timeModal.querySelectorAll("button");
                                if (timePublishBtns.length > 0) {
                                    timePublishBtns.forEach(btn => {
                                        if (btn.textContent.trim() === "确认" || btn.textContent.trim() === "确定" || btn.textContent.trim() === "定时发布") {
                                            timePublishBtn = btn;
                                        }
                                    });
                                }
                                if (timePublishBtn) {
                                    timePublishBtn.click();
                                }
                            }

                            // 找发布按钮
                            const publishBtns = document.querySelectorAll(".Button--primary");
                            console.log("🚀 ~ tryUploadImage ~ publishBtns: ", publishBtns);
                            let publishBtn = null;
                            if (publishBtns.length > 0) {
                                publishBtns.forEach(btn => {
                                    if (btn.textContent.trim() === "发布" || btn.textContent.trim() === "定时发布") {
                                        publishBtn = btn;
                                    }
                                });
                            }
                            if (publishBtn) {
                                console.log("🚀 ~ tryUploadImage ~ publishBtn: ", publishBtn);
                                console.log(publishBtn.disabled, 'publishBtn.disabled');
                                console.log(publishBtn.classList.contains("is--disabled"), 'publishBtn.classList.contains("is--disabled")');
                                console.log(publishBtn.getAttribute("disabled") !== null, 'publishBtn.getAttribute("disabled") !== null');
                                // 🔑 检查发布按钮是否 disabled
                                if (publishBtn.disabled || publishBtn.getAttribute("disabled") !== null) {
                                    console.error("[知乎发布] ❌ 发布按钮不可用(disabled)");
                                    stopErrorListener();
                                    const publishIdForError = dataObj.video?.dyPlatform?.id;
                                    if (publishIdForError) {
                                        await sendStatisticsError(publishIdForError, "发布按钮不可用，可能不符合发布要求，或者发文次数已用尽", "知乎发布");
                                    }
                                    await closeWindowWithMessage("发布失败，刷新数据", 1000);
                                    return;
                                }

                                // 🔑 在点击发布前保存 publishId，让首页可以调用统计接口
                                const publishId = dataObj.video?.dyPlatform?.id;
                                if (publishId) {
                                    try {
                                        // 同时设置全局变量和 localStorage，确保标志能被检测到
                                        window.__sohuPublishSuccessFlag = true;
                                        localStorage.setItem(getPublishSuccessKey(), JSON.stringify({
                                            publishId: publishId,
                                            taskToken: window.__CURRENT_PUBLISH_TASK_TOKEN__ || "task_default"
                                        }));
                                        console.log("[知乎发布] 💾 已保存 publishId（全局变量 + localStorage）:", publishId);

                                        // 🔑 同时保存到 globalData（更可靠，不受域名隔离限制）
                                        if (window.browserAPI && window.browserAPI.setGlobalData) {
                                            await window.browserAPI.setGlobalData(`PUBLISH_SUCCESS_DATA_${currentWindowId}`, {
                                                publishId: publishId,
                                                taskToken: window.__CURRENT_PUBLISH_TASK_TOKEN__ || "task_default"
                                            });
                                            console.log('[知乎发布] 💾 已保存 publishId 到 globalData');
                                        }
                                    } catch (e) {
                                        console.error("[知乎发布] ❌ 保存 publishId 失败:", e);
                                    }
                                } else {
                                    // 即使没有 publishId，也要设置全局变量允许跳转
                                    window.__sohuPublishSuccessFlag = true;
                                    console.log("[知乎发布] ℹ️ 没有 publishId，但已设置跳转标志");
                                }

                                const clickEvent = new MouseEvent("click", {
                                    view: window,
                                    bubbles: true,
                                    cancelable: true,
                                });
                                publishBtn.dispatchEvent(clickEvent);
                                //return;
                                console.log("[知乎发布] ✅ 已点击发布（模拟鼠标事件）");
                                // 成功统计仅由成功页发送，避免点击成功抢占真实结果的去重锁。

                                // 🔴 等待 2 秒后检查是否有错误消息
                                await delay(2000);
                                const publishErrorMsg = getLatestError();
                                if (publishErrorMsg) {
                                    console.log("[知乎发布] ❌ 点击发布后检测到错误:", publishErrorMsg);
                                    stopErrorListener();
                                    const publishId = dataObj.video?.dyPlatform?.id;
                                    if (publishId) {
                                        await sendStatisticsError(publishId, publishErrorMsg, "知乎发布");
                                    }
                                    await closeWindowWithMessage("发布失败，刷新数据", 1000);
                                    return;
                                } else {
                                    console.log("[知乎发布] ✅ 未检测到错误，等待页面跳转（由 publish-success.js 处理）");
                                    stopErrorListener();
                                }
                            } else {
                                console.error("[知乎发布] ❌ 找不到发布按钮，上报失败");
                                stopErrorListener();
                                const publishId = dataObj.video?.dyPlatform?.id;
                                if (publishId) {
                                    await sendStatisticsError(publishId, "发布按钮不可用", "知乎发布");
                                }
                                await closeWindowWithMessage("发布失败，刷新数据", 1000);
                            }
                        } else {
                            // 图片上传失败（timeout），检查是否有错误信息
                            const myWindowId = await window.browserAPI.getWindowId();
                            console.log(`[知乎发布] [窗口${myWindowId}] ❌ 图片上传失败，重试次数: ${retryCount}/${maxRetries}`);

                            // 优先使用全局错误监听器捕获的错误
                            const errorMessage = getLatestError();
                            console.log(`[知乎发布] [窗口${myWindowId}] 📨 最新错误信息:`, errorMessage);

                            // 🔴 有错误信息就直接走失败接口，不再重试
                            if (errorMessage) {
                                console.log(`[知乎发布] [窗口${myWindowId}] ❌ 检测到错误信息，直接上报失败，不再重试`);
                                stopErrorListener(); // 停止监听
                                const publishId = dataObj.video?.dyPlatform?.id;
                                console.log(`[知乎发布] [窗口${myWindowId}] 📋 publishId:`, publishId);
                                console.log(`[知乎发布] [窗口${myWindowId}] 📋 dataObj:`, dataObj);
                                if (publishId) {
                                    console.log(`[知乎发布] [窗口${myWindowId}] 📤 调用 sendStatisticsError...`);
                                    await sendStatisticsError(publishId, errorMessage, "知乎发布");
                                    console.log(`[知乎发布] [窗口${myWindowId}] ✅ sendStatisticsError 完成`);
                                } else {
                                    console.error(`[知乎发布] [窗口${myWindowId}] ❌ publishId 为空，无法调用失败接口！`);
                                }
                                await closeWindowWithMessage("发布失败，刷新数据", 1000);
                                return; // 不再继续
                            }

                            // 没有错误信息才重试
                            if (retryCount < maxRetries) {
                                console.log(`[知乎发布] 🔄 ${2}秒后重新上传图片...`);
                                await delay(2000);

                                // 重新触发文件上传
                                const input = document.querySelector(".UploadPicture-wrapper input[type='file']");
                                if (input) {
                                    input.files = dataTransfer.files;
                                    const event = new Event("change", {bubbles: true});
                                    input.dispatchEvent(event);
                                    console.log("[知乎发布] 🔄 已重新触发上传");

                                    // 递归重试
                                    await delay(2000);
                                    await tryUploadImage(retryCount + 1);
                                } else {
                                    console.error("[知乎发布] ❌ 无法找到上传输入框，无法重试");
                                    stopErrorListener();
                                    const publishId = dataObj.video?.dyPlatform?.id;
                                    if (publishId) {
                                        await sendStatisticsError(publishId, "图片上传失败，无法找到上传输入框", "知乎发布");
                                    }
                                    await closeWindowWithMessage("图片上传失败，刷新数据", 1000);
                                }
                            } else {
                                // 超过最大重试次数
                                console.error("[知乎发布] ❌ 图片上传重试次数已用尽");
                                stopErrorListener();
                                const publishId = dataObj.video?.dyPlatform?.id;
                                if (publishId) {
                                    await sendStatisticsError(publishId, "图片上传失败，重试次数已用尽", "知乎发布");
                                }
                                await closeWindowWithMessage("图片上传失败，刷新数据", 1000);
                            }
                        }
                    };

                    // 启动上传检测（延迟2秒等待上传开始）
                    await delay(window.getRandomDelayMs(2000));
                    await tryUploadImage(0);
                } catch (error) {
                    console.log("[知乎发布] ❌ 封面下载失败:", error);
                    stopErrorListener();
                    const publishId = dataObj?.video?.dyPlatform?.id;
                    if (publishId) {
                        await sendStatisticsError(publishId, error.message || "封面下载失败", "知乎发布");
                    }
                    await closeWindowWithMessage("封面下载失败，刷新数据", 1000);
                }
            })();

            fillFormRunning = false;
            // alert('Automation process completed');
        } catch (error) {
            // 捕获填写表单过程中的任何错误
            console.error("[知乎发布] fillFormData 错误:", error);
            // 发送错误上报
            const publishId = dataObj?.video?.dyPlatform?.id;
            if (publishId) {
                await sendStatisticsError(publishId, error.message || "填写表单失败", "知乎发布");
            }
            // 同步错误时重置标记
            fillFormRunning = false;
            // 填写表单失败也要关闭窗口，不阻塞下一个任务
            await closeWindowWithMessage("填写表单失败，刷新数据", 1000);
        }
        // 注意：不在 finally 中重置 fillFormRunning
        // 因为 setTimeout 是异步的，finally 会立即执行
        // fillFormRunning 的重置在 setTimeout 回调内部完成（line 974）
    }
})(); // IIFE 结束

/**
 * 选择虚拟列表中的选项
 * @param {HTMLElement} selectElement - select 组件的容器
 * @param {string|number} targetValue - 要选择的值（显示文本）
 * @param targetIndex - 要选择的索引（默认0）
 * @param {number} timeout - 超时时间（毫秒）
 */
async function selectFromVirtualList(selectElement, targetValue, targetIndex = 0, timeout = 10000) {
    try {
        console.log("[知乎发布] 🔍 准备选择:", targetValue);

        // 1. 找到触发器并点击打开下拉
        // 尝试多种可能的触发器选择器
        let selectTrigger = selectElement.querySelector(".ne-select-selector") || selectElement.querySelector(".ne-select") || selectElement;
        console.log("🚀 ~ selectFromVirtualList ~ selectTrigger: ", selectTrigger);
        if (!selectTrigger) {
            console.error("[知乎发布] ❌ 找不到 select 触发器");
            return false;
        }

        console.log("[知乎发布] ✅ 找到触发器，点击打开下拉列表");
        selectTrigger.dispatchEvent(new Event("mousedown", {bubbles: true}));

        // 等待下拉出现 - 增加等待时间到 1000ms
        await window.delay(1000);

        // 2. 查找虚拟列表容器（可能有多个位置）
        const startTime = Date.now();
        let virtualList = null;
        let options = [];

        while (Date.now() - startTime < timeout) {
            // 尝试多种选择器找虚拟列表
            virtualList = document.querySelectorAll(".rc-virtual-list-holder") || document.querySelectorAll(".ne-select-dropdown .rc-virtual-list") || document.querySelectorAll('[role="listbox"]') || document.querySelectorAll(".ne-select-dropdown");

            if (virtualList && virtualList.length > 0) {
                console.log("[知乎发布] 📍 找到虚拟列表容器:", virtualList[targetIndex].className);

                // 查找所有可见的选项 - 尝试多种选择器
                let allOptions = Array.from(virtualList[targetIndex].querySelectorAll('[role="option"], .ne-select-item-option, .rc-virtual-list-holder-inner [class*="option"]'));

                // 如果还是没找到，尝试所有 div
                if (allOptions.length === 0) {
                    allOptions = Array.from(virtualList[targetIndex].querySelectorAll("div")).filter(el => {
                        const text = el.textContent.trim();
                        // 过滤掉空的和太长的（可能是容器）
                        return text && text.length < 20 && el.children.length === 0;
                    });
                }

                // 滚动到最顶部
                virtualList[targetIndex].scrollTo(0, 0);
                await window.delay(300);

                options = allOptions.filter(el => el.offsetParent !== null);

                if (options.length > 0) {
                    console.log("[知乎发布] ✅ 找到虚拟列表，有", options.length, "个选项");
                    break;
                } else {
                    console.log("[知乎发布] ⏳ 虚拟列表已打开但选项还未渲染，等待中...");
                }
            } else {
                console.log("[知乎发布] ⏳ 虚拟列表还未出现，等待中...");
            }

            await window.delay(200);
        }

        if (options.length === 0) {
            console.error("[知乎发布] ❌ 未找到任何选项");
            return false;
        }

        // 3. 滚动搜索匹配项
        const targetStr = String(targetValue).trim();
        let foundOption = null;
        const seenTexts = new Set();
        const scrollStep = 100;
        let currentScroll = 0;

        while (true) {
            // 获取当前可见选项
            const currentOptions = Array.from(virtualList[targetIndex].querySelectorAll('[role="option"], .ne-select-item-option, .rc-virtual-list-holder-inner [class*="option"]')).filter(el => el.offsetParent !== null);

            // 检查当前可见选项
            for (const option of currentOptions) {
                const optionText = option.textContent.trim();
                seenTexts.add(optionText);

                if (optionText === targetStr) {
                    foundOption = option;
                    console.log("[知乎发布] ✅ 找到匹配的选项:", optionText);
                    break;
                }
            }

            if (foundOption) break;

            // 检查是否到底
            const scrollHeight = virtualList[targetIndex].scrollHeight;
            const clientHeight = virtualList[targetIndex].clientHeight;
            currentScroll += scrollStep;

            if (currentScroll >= scrollHeight - clientHeight) {
                console.log("[知乎发布] 📍 已滚动到底部");
                break;
            }

            // 向下滚动
            virtualList[targetIndex].scrollTo(0, currentScroll);
            await window.delay(200);
        }

        if (!foundOption) {
            console.error("[知乎发布] ❌ 未找到目标选项:", targetStr);
            console.log("[知乎发布] 📋 已扫描选项数:", seenTexts.size);
            return false;
        }

        // 4. 滚动到视图并点击
        foundOption.scrollIntoView({behavior: "auto", block: "nearest"});
        await window.delay(300);

        console.log("[知乎发布] 🖱️ 点击选项:", foundOption.textContent.trim());
        console.log("🚀 ~ selectFromVirtualList ~ foundOption: ", foundOption);
        foundOption.querySelector(".ne-select-item-option-content").dispatchEvent(new Event("click", {bubbles: true}));

        // 等待下拉关闭
        await window.delay(500);

        console.log("[知乎发布] ✅ 选项选择完成");
        return true;
    } catch (error) {
        console.error("[知乎发布] ❌ selectFromVirtualList 错误:", error);
        return false;
    }
}

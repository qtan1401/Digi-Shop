// ===== CHAT WIDGET =====
// Floating shopping assistant on storefront pages. Talks to POST /api/chat through DigiAuth.api (CSRF included).
// The conversation lives in sessionStorage for this tab only; every model-written string is rendered with textContent.
(() => {
    if (window.__digiChatWidget) return;
    window.__digiChatWidget = true;

    const STORAGE_KEY = "digi_chat_v1";
    const MAX_STORED = 30;
    const HISTORY_TURNS = 6;
    const SUGGESTIONS = [
        "Laptop nhẹ, yên tĩnh, pin lâu dưới 35 triệu",
        "Bàn phím cơ dưới 3 triệu",
        "Chuột không dây có màu trắng",
        "Màn hình cho lập trình khoảng 7 triệu"
    ];
    const ICONS = {
        chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
        close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>',
        reset: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
        send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/></svg>'
    };

    const readStore = () => {
        try {
            const parsed = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) || "[]");
            return Array.isArray(parsed) ? parsed : [];
        } catch (_) { return []; }
    };
    const writeStore = (messages) => {
        try { window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(-MAX_STORED))); } catch (_) { /* storage may be off */ }
    };

    let messages = readStore();
    let busy = false;

    const el = (tag, className, text) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    };
    const formatVnd = (value) => `${Number(value || 0).toLocaleString("vi-VN")}₫`;
    const priceText = (card) => card.minPrice === card.maxPrice ? formatVnd(card.minPrice) : `Từ ${formatVnd(card.minPrice)}`;
    const safeUrl = (value, fallback) => {
        try {
            const url = new URL(String(value || ""), window.location.origin);
            return url.origin === window.location.origin || url.protocol === "https:" ? url.href : fallback;
        } catch (_) { return fallback; }
    };

    const launcher = el("button", "cw-launcher");
    launcher.type = "button";
    launcher.setAttribute("aria-haspopup", "dialog");
    launcher.setAttribute("aria-controls", "cw-panel");
    launcher.innerHTML = `${ICONS.chat}<span>Trợ lý mua sắm</span>`;

    const panel = el("section", "cw-panel");
    panel.id = "cw-panel";
    panel.hidden = true;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-labelledby", "cw-title");
    panel.innerHTML = `
        <header class="cw-header">
            <div class="cw-header__text">
                <h2 class="cw-title" id="cw-title">Trợ lý mua sắm</h2>
                <p class="cw-subtitle">Tư vấn bằng AI dựa trên mô tả và thông số sản phẩm của shop</p>
            </div>
            <button type="button" class="cw-icon-btn" data-cw="reset" aria-label="Bắt đầu cuộc trò chuyện mới" title="Cuộc trò chuyện mới">${ICONS.reset}</button>
            <button type="button" class="cw-icon-btn" data-cw="close" aria-label="Đóng trợ lý" title="Đóng">${ICONS.close}</button>
        </header>
        <div class="cw-log" role="log" aria-live="polite" aria-relevant="additions"></div>
        <form class="cw-form" novalidate>
            <label class="sr-only" for="cw-input">Câu hỏi cho trợ lý</label>
            <textarea id="cw-input" class="cw-input" rows="1" maxlength="500" placeholder="Bạn cần tìm sản phẩm như thế nào?"></textarea>
            <button type="submit" class="cw-send" aria-label="Gửi câu hỏi">${ICONS.send}</button>
        </form>
        <p class="cw-footnote">AI có thể sai. Hãy kiểm tra thông tin trên trang sản phẩm trước khi mua.</p>`;

    const log = panel.querySelector(".cw-log");
    const form = panel.querySelector(".cw-form");
    const input = panel.querySelector(".cw-input");
    const sendButton = panel.querySelector(".cw-send");

    const scrollToEnd = () => { log.scrollTop = log.scrollHeight; };

    const renderCards = (cards) => {
        const list = el("div", "cw-cards");
        for (const card of cards) {
            const article = el("article", "cw-card");
            const href = safeUrl(card.url, "/catalog.html");
            const img = el("img", "cw-card__img");
            img.src = safeUrl(card.image, "");
            img.alt = "";
            img.loading = "lazy";
            const body = el("div", "cw-card__body");
            const name = el("a", "cw-card__name", card.name);
            name.href = href;
            body.append(name, el("p", "cw-card__price", priceText(card)));
            if (Array.isArray(card.reasons) && card.reasons.length) {
                const reasons = el("ul", "cw-reasons");
                for (const reason of card.reasons) {
                    const item = el("li", "", reason.text);
                    item.append(el("span", "cw-source", reason.source));
                    reasons.append(item);
                }
                body.append(reasons);
            }
            article.append(img, body);
            list.append(article);
        }
        return list;
    };

    const renderSuggestions = () => {
        const wrap = el("div", "cw-suggestions");
        for (const text of SUGGESTIONS) {
            const chip = el("button", "cw-chip", text);
            chip.type = "button";
            chip.addEventListener("click", () => ask(text));
            wrap.append(chip);
        }
        return wrap;
    };

    const appendMessage = (message) => {
        if (message.role === "user") {
            log.append(el("div", "cw-msg cw-msg--user", message.text));
        } else if (message.role === "error") {
            log.append(el("div", "cw-msg cw-msg--error", message.text));
        } else {
            log.append(el("div", "cw-msg cw-msg--bot", message.text));
            if (Array.isArray(message.products) && message.products.length) log.append(renderCards(message.products));
            if (message.mode === "fallback") log.append(el("p", "cw-note", "Gợi ý theo bộ lọc, chưa qua AI."));
        }
    };

    const renderAll = () => {
        log.replaceChildren();
        log.append(el("div", "cw-msg cw-msg--bot", "Xin chào! Hãy mô tả nhu cầu của bạn: loại sản phẩm, ngân sách, điều bạn quan tâm (nhẹ, yên tĩnh, pin lâu, RAM...). Mình sẽ gợi ý sản phẩm phù hợp trong shop."));
        if (messages.length === 0) log.append(renderSuggestions());
        messages.forEach(appendMessage);
        scrollToEnd();
    };

    const setBusy = (value) => {
        busy = value;
        sendButton.disabled = value;
        input.setAttribute("aria-busy", String(value));
    };

    const historyForApi = () => messages
        .filter((message) => message.role === "user" || message.role === "assistant")
        .slice(-HISTORY_TURNS)
        .map((message) => message.role === "assistant"
            ? { role: message.role, text: message.text, productIds: (message.products || []).map((product) => product.id) }
            : { role: message.role, text: message.text });

    async function ask(rawText) {
        const text = String(rawText || "").trim();
        if (!text || busy) return;
        const history = historyForApi();
        if (messages.length === 0) log.querySelector(".cw-suggestions")?.remove();
        const userMessage = { role: "user", text };
        messages.push(userMessage);
        appendMessage(userMessage);
        input.value = "";
        autosize();
        setBusy(true);
        const typing = el("div", "cw-msg cw-msg--bot");
        typing.setAttribute("aria-label", "Trợ lý đang trả lời");
        typing.innerHTML = '<span class="cw-typing"><span></span><span></span><span></span></span>';
        log.append(typing);
        scrollToEnd();
        try {
            if (!window.DigiAuth?.api) throw new Error("Không kết nối được trợ lý. Hãy tải lại trang.");
            const payload = await window.DigiAuth.api("/api/chat", { method: "POST", body: { message: text, history } });
            const data = payload.data || {};
            const reply = { role: "assistant", text: String(data.reply || ""), mode: data.mode, products: Array.isArray(data.products) ? data.products : [] };
            messages.push(reply);
            typing.remove();
            appendMessage(reply);
        } catch (error) {
            typing.remove();
            const message = error?.status === 429
                ? "Bạn hỏi hơi nhanh, đợi khoảng một phút rồi thử lại nhé."
                : (error?.status === 400 && error.payload?.error?.message) || error?.message || "Có lỗi khi gửi câu hỏi. Hãy thử lại.";
            const errorMessage = { role: "error", text: message };
            messages.push(errorMessage);
            appendMessage(errorMessage);
        } finally {
            writeStore(messages);
            setBusy(false);
            scrollToEnd();
            input.focus();
        }
    }

    function autosize() {
        input.style.height = "auto";
        input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
    }

    const open = () => {
        panel.hidden = false;
        launcher.hidden = true;
        launcher.setAttribute("aria-expanded", "true");
        renderAll();
        input.focus();
    };
    const close = () => {
        panel.hidden = true;
        launcher.hidden = false;
        launcher.setAttribute("aria-expanded", "false");
        launcher.focus();
    };

    launcher.addEventListener("click", open);
    panel.querySelector('[data-cw="close"]').addEventListener("click", close);
    panel.querySelector('[data-cw="reset"]').addEventListener("click", () => {
        messages = [];
        writeStore(messages);
        renderAll();
        input.focus();
    });
    panel.addEventListener("keydown", (event) => { if (event.key === "Escape") close(); });
    form.addEventListener("submit", (event) => { event.preventDefault(); ask(input.value); });
    input.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            ask(input.value);
        }
    });
    input.addEventListener("input", autosize);

    const mount = () => {
        // Administrators are redirected away from the storefront; nothing to show if the page is an admin one.
        document.body.append(launcher, panel);
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
    else mount();
})();

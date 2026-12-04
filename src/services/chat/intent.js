// Rule-based reading of a shopper's question: budget, product categories and keywords. No AI is involved, so the database
// can narrow the catalog before a single model call reads the remaining products.

const fold = (value) => String(value || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();

// Category slugs from the seed, with the words shoppers use for them (accents folded). Categories an administrator adds
// later still match by their own name and slug.
const CATEGORY_WORDS = Object.freeze({
    laptop: ["laptop", "may tinh xach tay", "macbook", "notebook", "ultrabook"],
    keyboard: ["ban phim", "keyboard", "phim co"],
    mouse: ["chuot", "mouse"],
    headphone: ["tai nghe", "headphone", "headset", "earphone", "earbud"],
    monitor: ["man hinh roi", "monitor", "man hinh"],
    storage: ["ssd", "o cung", "o luu tru", "nvme"]
});

const UNIT_MULTIPLIERS = [
    [/^(trieu|tr|cu|m)$/, 1_000_000],
    [/^(nghin|ngan|k)$/, 1_000],
    [/^(d|vnd|dong)$/, 1]
];

const MONEY_PATTERN = /(\d+(?:[.,]\d+)*)\s*(trieu|tr|cu|nghin|ngan|k|m|vnd|dong|d)?(?![a-z0-9])/g;

const toAmount = (digits, unit) => {
    if (unit) {
        const multiplier = UNIT_MULTIPLIERS.find(([pattern]) => pattern.test(unit))?.[1] ?? 1;
        // "1,5 triệu" or "1.5tr": one decimal separator before a unit is a decimal point.
        const decimal = multiplier > 1 && /^\d+[.,]\d{1,2}$/.test(digits);
        const value = decimal ? Number(digits.replace(",", ".")) : Number(digits.replace(/[.,]/g, ""));
        return Number.isFinite(value) ? Math.round(value * multiplier) : null;
    }
    // Without a unit only a full VND figure counts ("2.000.000"); "16GB" or "13 inch" never reach here as money.
    const value = Number(digits.replace(/[.,]/g, ""));
    return Number.isFinite(value) && value >= 100_000 ? value : null;
};

const parseBudget = (text) => {
    const folded = fold(text);
    const matches = [];
    for (const match of folded.matchAll(MONEY_PATTERN)) {
        const [whole, digits, unit] = match;
        // A number glued to a non-money word ("16gb", "27inch") is a spec, not a price.
        const after = folded.slice(match.index + whole.length, match.index + whole.length + 1);
        if (!unit && /[a-z]/.test(after)) continue;
        matches.push({ digits, unit, start: match.index, end: match.index + whole.length });
    }
    // "từ 1,5 đến 3 triệu": the first figure borrows the unit of the second.
    for (let index = 0; index < matches.length - 1; index += 1) {
        const [current, next] = [matches[index], matches[index + 1]];
        if (!current.unit && next.unit && /^\s*(den|toi|-|~)\s*$/.test(folded.slice(current.end, next.start))) current.unit = next.unit;
    }
    const amounts = [];
    for (const { digits, unit, start } of matches) {
        const amount = toAmount(digits, unit);
        if (amount === null || amount < 1_000) continue;
        amounts.push({ amount, before: folded.slice(Math.max(0, start - 16), start) });
    }
    if (amounts.length === 0) return { minPrice: null, maxPrice: null };
    if (amounts.length >= 2 && /(tu|khoang|tam)\s*$/.test(amounts[0].before)) {
        const [low, high] = [amounts[0].amount, amounts[1].amount].sort((a, b) => a - b);
        return { minPrice: low, maxPrice: high };
    }
    const [{ amount, before }] = amounts;
    if (/(duoi|khong qua|toi da|it hon|re hon|<|<=|max)\s*$/.test(before)) return { minPrice: null, maxPrice: amount };
    if (/(tren|hon|it nhat|toi thieu|>|>=|min)\s*$/.test(before)) return { minPrice: amount, maxPrice: null };
    if (/(khoang|tam|co|gia|budget|ngan sach)\s*$/.test(before)) {
        return { minPrice: Math.round(amount * 0.8), maxPrice: Math.round(amount * 1.2) };
    }
    // A bare figure ("laptop 20 triệu") reads as a ceiling.
    return { minPrice: null, maxPrice: amount };
};

const containsWord = (folded, word) => new RegExp(`(^|[^a-z0-9])${word.replace(/\s+/g, "\\s+")}($|[^a-z0-9])`).test(folded);
const SUBSTRING_CATEGORY_WORDS = new Set(["laptop", "macbook", "notebook", "ultrabook", "keyboard", "headphone", "headset", "earphone", "earbud", "monitor"]);
const matchesCategoryWord = (folded, word) => containsWord(folded, word) || (SUBSTRING_CATEGORY_WORDS.has(word) && folded.includes(word));

const detectCategories = (text, categories = []) => {
    const folded = fold(text);
    const found = new Set();
    for (const category of categories) {
        const words = [...(CATEGORY_WORDS[category.slug] || []), fold(category.name), fold(category.slug).replace(/-/g, " ")];
        if (words.some((word) => word && matchesCategoryWord(folded, word))) found.add(category.slug);
    }
    // "laptop màn hình đẹp": the screen is an attribute of the laptop, not a separate monitor.
    if (found.has("laptop") && found.has("monitor") && !containsWord(folded, "monitor") && !containsWord(folded, "man hinh roi")) {
        found.delete("monitor");
    }
    return [...found];
};

const STOPWORDS = new Set([
    "toi", "minh", "em", "anh", "chi", "ban", "can", "muon", "tim", "mua", "cho", "voi", "va", "hoac", "la", "co", "khong",
    "nao", "gi", "cai", "chiec", "loai", "san", "pham", "nhe", "a", "oi", "de", "dung", "duoc", "thi", "ma", "nhung", "nhu",
    "the", "nay", "do", "mot", "hai", "ba", "cac", "nhieu", "it", "rat", "qua", "hon", "duoi", "tren", "tu", "den", "khoang",
    "tam", "gia", "trieu", "tr", "nghin", "k", "vnd", "dong", "giup", "goi", "y", "tu van", "shop", "hay", "tot", "nhat"
]);

const extractKeywords = (text) => [...new Set(fold(text)
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length >= 2 && !STOPWORDS.has(word) && !/^\d+([.,]\d+)?(trieu|tr|cu|k|m)?$/.test(word)))];

const readIntent = (text, categories) => ({
    ...parseBudget(text),
    categories: detectCategories(text, categories),
    keywords: extractKeywords(text)
});

module.exports = { fold, parseBudget, detectCategories, extractKeywords, readIntent };

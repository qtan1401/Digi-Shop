// The products the assistant may recommend: every sellable product, condensed to what the model needs to read
// (description, the "Thông số kỹ thuật" lines, variant options and price range), then narrowed by the shopper's intent.
const { getPrismaClient } = require("../../db/prisma");
const { fold } = require("./intent");

const CACHE_MS = 60 * 1000;
const MAX_INTRO_CHARS = 600;
const MAX_SPEC_LINES = 15;
const SPEC_HEADING = "thong so ky thuat";

let cache = null;

// The description is free text; a line reading "Thông số kỹ thuật" starts the specification block, whose
// "Nhãn: Giá trị" lines the product page renders as a table (lines without a colon are group headings).
const splitDescription = (description) => {
    const lines = String(description || "").split(/\r?\n/).map((line) => line.trim());
    const headingIndex = lines.findIndex((line) => fold(line) === SPEC_HEADING);
    const introLines = (headingIndex === -1 ? lines : lines.slice(0, headingIndex)).filter(Boolean);
    const specs = headingIndex === -1 ? [] : lines.slice(headingIndex + 1).filter((line) => /^[^:]{1,60}:\s*\S/.test(line));
    let intro = introLines.join(" ");
    if (intro.length > MAX_INTRO_CHARS) intro = `${intro.slice(0, MAX_INTRO_CHARS).replace(/\s+\S*$/, "")}…`;
    return { intro, specs: specs.slice(0, MAX_SPEC_LINES) };
};

const condense = (product) => {
    const variants = product.variants.filter((variant) => variant.isActive);
    const prices = variants.map((variant) => Number(variant.price)).filter(Number.isFinite);
    const { intro, specs } = splitDescription(product.description);
    return {
        id: product.id,
        name: product.name,
        brand: product.brand,
        categorySlug: product.category?.slug || product.deviceType,
        categoryName: product.category?.name || product.deviceType,
        image: product.image,
        minPrice: prices.length ? Math.min(...prices) : null,
        maxPrice: prices.length ? Math.max(...prices) : null,
        inStock: variants.some((variant) => variant.stock > 0),
        intro,
        specs,
        options: product.options
            .filter((option) => option.isActive)
            .map((option) => ({ name: option.name, values: option.values.filter((value) => value.isActive).map((value) => value.value) }))
            .filter((option) => option.values.length > 0)
    };
};

const loadCatalog = async ({ client = getPrismaClient(), now = Date.now() } = {}) => {
    if (cache && cache.expiresAt > now) return cache.value;
    const [products, categories] = await Promise.all([
        client.product.findMany({
            where: { isDeleted: false },
            orderBy: { id: "asc" },
            include: {
                category: { select: { slug: true, name: true } },
                variants: { select: { price: true, stock: true, isActive: true } },
                options: {
                    orderBy: { position: "asc" },
                    include: { values: { orderBy: { position: "asc" }, select: { value: true, isActive: true } } }
                }
            }
        }),
        client.category.findMany({ where: { isDeleted: false }, select: { slug: true, name: true } })
    ]);
    const value = { products: products.map(condense).filter((product) => product.minPrice !== null), categories };
    cache = { value, expiresAt: now + CACHE_MS };
    return value;
};

const clearCatalogCache = () => { cache = null; };

const searchableText = (product) => fold([product.name, product.brand, product.categoryName, product.intro, ...product.specs,
    ...product.options.flatMap((option) => [option.name, ...option.values])].join(" "));

const inBudget = (product, { minPrice, maxPrice }) =>
    (maxPrice === null || product.minPrice <= maxPrice) && (minPrice === null || product.maxPrice >= minPrice);

/**
 * Narrows the catalog to at most `limit` in-stock products for the model. Category and budget filter; keywords only rank.
 * When the budget leaves nothing in the asked categories, the budget is dropped and `relaxed` says so.
 */
const selectCandidates = (products, intent, limit = 25) => {
    const sellable = products.filter((product) => product.inStock);
    const inCategory = intent.categories.length
        ? sellable.filter((product) => intent.categories.includes(product.categorySlug))
        : sellable;
    let pool = inCategory.filter((product) => inBudget(product, intent));
    let relaxed = null;
    if (pool.length === 0 && inCategory.length > 0 && (intent.minPrice !== null || intent.maxPrice !== null)) {
        pool = inCategory;
        relaxed = "budget";
    }
    const scored = pool.map((product) => {
        const text = searchableText(product);
        return { product, score: intent.keywords.filter((word) => text.includes(word)).length };
    });
    scored.sort((a, b) => b.score - a.score || a.product.minPrice - b.product.minPrice);
    let ranked = scored.map(({ product }) => product);
    // No category named: take turns across categories so a vague question never sees only the cheapest accessories.
    if (intent.categories.length === 0 && ranked.length > limit) {
        const byCategory = new Map();
        for (const product of ranked) {
            if (!byCategory.has(product.categorySlug)) byCategory.set(product.categorySlug, []);
            byCategory.get(product.categorySlug).push(product);
        }
        const queues = [...byCategory.values()];
        ranked = [];
        while (ranked.length < limit && queues.some((queue) => queue.length)) {
            for (const queue of queues) if (queue.length && ranked.length < limit) ranked.push(queue.shift());
        }
    }
    return { candidates: ranked.slice(0, limit), relaxed };
};

module.exports = { splitDescription, condense, loadCatalog, clearCatalogCache, selectCandidates };

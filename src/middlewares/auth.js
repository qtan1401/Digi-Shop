const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { readAuthConfig, AuthConfigError } = require("../auth/config");
const { findUserById } = require("../repositories/auth.repository");
const { tokenFromRequest } = require("../services/guest-access");

const parseCookies = (req, _res, next) => {
    const cookies = {};
    const header = req.headers.cookie;
    if (typeof header === "string") {
        for (const part of header.split(";")) {
            const separator = part.indexOf("=");
            if (separator <= 0) continue;
            const key = part.slice(0, separator).trim();
            const value = part.slice(separator + 1).trim();
            try {
                cookies[key] = decodeURIComponent(value);
            } catch {
                cookies[key] = value;
            }
        }
    }
    req.cookies = cookies;
    next();
};

const serializeCookie = (name, value, options) => {
    const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path}`, `SameSite=${options.sameSite}`];
    if (options.httpOnly) parts.push("HttpOnly");
    if (options.secure) parts.push("Secure");
    if (options.maxAge !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`);
    return parts.join("; ");
};
const { createRateLimitStore } = require("../infra/rate-limit-store");
const rateLimitStore = createRateLimitStore();
const RATE_LIMITS = Object.freeze({
    login: Object.freeze({ windowMs: 15 * 60 * 1000, ipMax: 30, identifierMax: 10 }),
    resend: Object.freeze({ windowMs: 15 * 60 * 1000, ipMax: 10, identifierMax: 5 }),
    recover: Object.freeze({ windowMs: 15 * 60 * 1000, ipMax: 10, identifierMax: 5 }),
    // The reset body carries no email, so only the per-IP bucket applies.
    reset: Object.freeze({ windowMs: 15 * 60 * 1000, ipMax: 20, identifierMax: 20 }),
    // Registration sends mail now, like recover.
    register: Object.freeze({ windowMs: 15 * 60 * 1000, ipMax: 20, identifierMax: 5 }),
    refresh: Object.freeze({ windowMs: 60 * 1000, ipMax: 60, identifierMax: 60 }),
    // Guest checkout creates accounts and sends mail; the quote only prices a cart, so it may be asked far more often.
    guestCheckout: Object.freeze({ windowMs: 15 * 60 * 1000, ipMax: 30, identifierMax: 10 }),
    guestQuote: Object.freeze({ windowMs: 15 * 60 * 1000, ipMax: 300, identifierMax: 120 }),
    // Comments without an account (Guest comment): 5 per IP per 15 minutes. Signed-in reviewers are not counted.
    guestReview: Object.freeze({ windowMs: 15 * 60 * 1000, ipMax: 5, identifierMax: 5 }),
    // Shopping assistant: every question costs one call to the free AI quota.
    chat: Object.freeze({ windowMs: 60 * 1000, ipMax: 8, identifierMax: 8 }),
    chatHourly: Object.freeze({ windowMs: 60 * 60 * 1000, ipMax: 60, identifierMax: 60 })
});

const normalizeRateIdentifier = (value) =>
    typeof value === "string" ? value.normalize("NFKC").trim().toLowerCase() : "";

const rateKey = (kind, value) =>
    crypto.createHash("sha256").update(`${kind}\u0000${value}`, "utf8").digest("hex");

const rateLimitAuth = (kind) => async (req, res, next) => {
    const policy = RATE_LIMITS[kind] || RATE_LIMITS.login;
    const ip = req.ip || req.socket?.remoteAddress || "unknown";
    const identifier = normalizeRateIdentifier(req.body?.identifier || req.body?.email);
    const descriptors = [
        { key: rateKey(`${kind}:ip`, ip), limit: policy.ipMax },
        ...(identifier ? [{ key: rateKey(`${kind}:identifier`, identifier), limit: policy.identifierMax }] : [])
    ];
    const hits = await Promise.all(descriptors.map(({ key }) => rateLimitStore.hit(key, policy.windowMs)));
    const blocked = hits.some((bucket, index) => bucket && bucket.count > descriptors[index].limit);
    if (blocked) {
        res.set("Retry-After", String(Math.ceil(policy.windowMs / 1000)));
        return res.status(429).json({
            success: false,
            error: { code: "RATE_LIMITED", message: "Too many requests" }
        });
    }
    return next();
};

const ensureCsrfCookie = (req, res, next) => {
    try {
        const config = readAuthConfig();
        if (!req.cookies[config.cookieNames.csrf]) {
            const value = crypto.randomBytes(32).toString("base64url");
            res.append("Set-Cookie", serializeCookie(config.cookieNames.csrf, value, {
                path: "/", httpOnly: false, sameSite: "Strict", secure: config.secure
            }));
            req.cookies[config.cookieNames.csrf] = value;
        }
    } catch (error) {
        if (!(error instanceof AuthConfigError) && error?.code !== "AUTH_CONFIGURATION") return next(error);
        req.authError = error;
    }
    return next();
};

const attachUser = async (req, _res, next) => {
    req.user = null;
    try {
        const config = readAuthConfig();
        const token = req.cookies?.[config.cookieNames.access];
        if (!token) return next();
        let claims;
        try {
            claims = jwt.verify(token, config.jwtAccessSecret);
        } catch {
            return next();
        }
        if (!claims || claims.type !== "access" || typeof claims.sub !== "string" || !Number.isInteger(claims.ver)) return next();
        const user = await findUserById(claims.sub);
        if (!user || user.status !== "ACTIVE" || user.authVersion !== claims.ver || user.role !== claims.role) return next();
        req.user = {
            id: user.id,
            email: user.email || undefined,
            username: user.username || undefined,
            role: user.role,
            status: user.status,
            authVersion: user.authVersion,
            forcePasswordChange: Boolean(user.forcePasswordChange)
        };
        return next();
    } catch (error) {
        if (error instanceof AuthConfigError || error?.code === "AUTH_CONFIGURATION") {
            req.authError = error;
            return next();
        }
        return next(error);
    }
};

const sendMiddlewareError = (res, status, code, message) =>
    res.status(status).json({ success: false, error: { code, message } });

const requireAuth = (req, res, next) => {
    if (req.authError) return sendMiddlewareError(res, 500, "AUTH_CONFIGURATION", "Authentication is temporarily unavailable");
    if (!req.user) return sendMiddlewareError(res, 401, "AUTH_REQUIRED", "Authentication is required");
    return next();
};

const requireRole = (...roles) => (req, res, next) => {
    if (req.authError) return sendMiddlewareError(res, 500, "AUTH_CONFIGURATION", "Authentication is temporarily unavailable");
    if (!req.user) return sendMiddlewareError(res, 401, "AUTH_REQUIRED", "Authentication is required");
    if (!roles.includes(req.user.role)) return sendMiddlewareError(res, 403, "FORBIDDEN", "You do not have permission for this resource");
    if (req.user.role === "admin" && req.user.forcePasswordChange) {
        return sendMiddlewareError(res, 403, "PASSWORD_CHANGE_REQUIRED", "Change your password before continuing");
    }
    return next();
};

// A guest has no session; a request carrying a guest order token in its header may pass, and the service then checks
// the token against the Order. Without a token the route behaves exactly like requireRole.
const requireRoleOrGuestToken = (...roles) => {
    const roleGate = requireRole(...roles);
    return (req, res, next) => {
        if (tokenFromRequest(req)) return next();
        return roleGate(req, res, next);
    };
};

const originAllowed = (origin, origins) => typeof origin === "string" && origins.includes(origin);

const requireCsrf = (req, res, next) => {
    if (req.authError) return sendMiddlewareError(res, 500, "AUTH_CONFIGURATION", "Authentication is temporarily unavailable");
    let config;
    try {
        config = readAuthConfig();
    } catch {
        return sendMiddlewareError(res, 500, "AUTH_CONFIGURATION", "Authentication is temporarily unavailable");
    }
    if (!originAllowed(req.headers.origin, config.appOrigins)) {
        return sendMiddlewareError(res, 403, "ORIGIN_NOT_ALLOWED", "Request origin is not allowed");
    }
    const cookieToken = req.cookies?.[config.cookieNames.csrf];
    const headerToken = req.headers["x-csrf-token"];
    if (typeof cookieToken !== "string" || typeof headerToken !== "string") {
        return sendMiddlewareError(res, 403, "CSRF_FAILED", "CSRF validation failed");
    }
    const cookieBuffer = Buffer.from(cookieToken);
    const headerBuffer = Buffer.from(headerToken);
    if (cookieBuffer.length !== headerBuffer.length || !crypto.timingSafeEqual(cookieBuffer, headerBuffer)) {
        return sendMiddlewareError(res, 403, "CSRF_FAILED", "CSRF validation failed");
    }
    return next();
};

const requireGoogleCsrf = (req, res, next) => {
    let config;
    try {
        config = readAuthConfig();
    } catch {
        return sendMiddlewareError(res, 500, "AUTH_CONFIGURATION", "Authentication is temporarily unavailable");
    }
    if (!originAllowed(req.headers.origin, config.appOrigins)) {
        return sendMiddlewareError(res, 403, "ORIGIN_NOT_ALLOWED", "Request origin is not allowed");
    }
    const cookieToken = req.cookies?.g_csrf_token;
    const bodyToken = req.body?.g_csrf_token;
    if (typeof cookieToken !== "string" || typeof bodyToken !== "string") {
        return sendMiddlewareError(res, 403, "CSRF_FAILED", "CSRF validation failed");
    }
    const cookieBuffer = Buffer.from(cookieToken);
    const bodyBuffer = Buffer.from(bodyToken);
    if (cookieBuffer.length !== bodyBuffer.length || !crypto.timingSafeEqual(cookieBuffer, bodyBuffer)) {
        return sendMiddlewareError(res, 403, "CSRF_FAILED", "CSRF validation failed");
    }
    return next();
};

const STOREFRONT_HTML_PATHS = new Set([
    "/",
    "/index.html",
    "/catalog.html",
    "/product_info.html",
    "/cart.html",
    "/checkouts.html",
    "/orders.html",
    "/profile.html",
    "/auth.html",
    "/recover.html",
    "/reset-password.html",
    "/verify-email.html",
    "/403.html"
]);

const STOREFRONT_HTML_PREFIXES = ["/danh-muc/", "/hang/", "/the/"];

const STOREFRONT_API_PREFIXES = [
    "/api/products",
    "/api/landing",
    "/api/catalog",
    "/api/cart",
    "/api/checkout",
    "/api/vouchers",
    "/api/guest",
    "/api/addresses",
    "/api/profile",
    "/api/chat"
];

const matchesPrefix = (pathname, prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`);

const blockAdminFromStorefront = (req, res, next) => {
    if (req.user?.role !== "admin") return next();
    const pathname = req.path || "/";
    if (STOREFRONT_API_PREFIXES.some((prefix) => matchesPrefix(pathname, prefix))) {
        return sendMiddlewareError(res, 403, "ADMIN_STOREFRONT_BLOCKED", "Tài khoản quản trị chỉ được phép hoạt động trong cổng quản trị.");
    }
    if ((req.method === "GET" || req.method === "HEAD")
        && (STOREFRONT_HTML_PATHS.has(pathname) || STOREFRONT_HTML_PREFIXES.some((prefix) => pathname.startsWith(prefix)))) {
        return res.redirect(302, "/admin/app");
    }
    return next();
};

module.exports = {
    parseCookies,
    ensureCsrfCookie,
    attachUser,
    requireAuth,
    requireRole,
    requireRoleOrGuestToken,
    requireCsrf,
    requireGoogleCsrf,
    rateLimitAuth,
    blockAdminFromStorefront
};
// ===== ADMIN PORTAL PAGE ROUTES =====
// Dedicated entry point at /admin (sign-in) and /admin/app (isolated workspace).
// Mounted before express.static so unauthenticated users never receive admin HTML directly.

const express = require("express");
const path = require("path");

const router = express.Router();
const PUBLIC_DIR = path.join(__dirname, "../../public");
const ADMIN_LOGIN_FILE = path.join(PUBLIC_DIR, "admin-login.html");
const ADMIN_APP_FILE = path.join(PUBLIC_DIR, "admin.html");

const noStore = (res) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
    res.set("Pragma", "no-cache");
};

// [GET] /admin → Dedicated Admin Login (or redirect to workspace if already signed in as admin)
router.get(["/admin", "/admin/"], (req, res) => {
    noStore(res);
    if (req.user?.role === "admin") return res.redirect(302, "/admin/app");
    if (req.user?.role === "user") return res.redirect(302, "/403.html?context=admin");
    return res.sendFile(ADMIN_LOGIN_FILE);
});

// Keep /admin-login.html canonical at /admin
router.get("/admin-login.html", (_req, res) => res.redirect(302, "/admin"));

// [GET] /admin/app (and legacy /admin.html) → Protected Admin Workspace
router.get(["/admin/app", "/admin/app/", "/admin.html"], (req, res) => {
    noStore(res);
    if (!req.user) return res.redirect(302, "/admin");
    if (req.user.role !== "admin") return res.redirect(302, "/403.html?context=admin");
    if (req.path === "/admin.html") return res.redirect(302, "/admin/app");
    return res.sendFile(ADMIN_APP_FILE);
});

module.exports = router;

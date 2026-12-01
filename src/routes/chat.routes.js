// ===== CHAT ROUTES =====
// Mounted at /api/chat. Public like the catalog: guests and customers may ask; administrators are kept out by
// blockAdminFromStorefront. Each IP gets a few questions a minute and a cap per hour, so the free AI quota survives.

const express = require("express");
const controller = require("../controllers/chat.controller");
const { requireCsrf, rateLimitAuth } = require("../middlewares/auth");

const router = express.Router();

router.post("/", requireCsrf, rateLimitAuth("chat"), rateLimitAuth("chatHourly"), controller.ask);

module.exports = router;

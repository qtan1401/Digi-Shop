// ===== CHAT CONTROLLER =====

const chatService = require("../services/chat.service");

/** [POST] /api/chat: one shopper question (with the last few turns) in, a short answer and up to three products out. */
const ask = async (req, res) => {
    try {
        const data = await chatService.answer({ message: req.body?.message, history: req.body?.history });
        res.json({ success: true, data });
    } catch (error) {
        if (error?.code === "CHAT_INVALID") {
            return res.status(400).json({ success: false, error: { code: error.code, message: error.message } });
        }
        throw error;
    }
};

module.exports = { ask };

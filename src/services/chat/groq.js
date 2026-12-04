// Minimal Groq REST client (OpenAI-compatible chat completions in JSON mode). Uses Node's fetch: no SDK dependency.
const API_URL = "https://api.groq.com/openai/v1/chat/completions";
const DEFAULT_MODEL = "llama-3.3-70b-versatile";
const DEFAULT_TIMEOUT_MS = 12_000;

const JSON_FORMAT_INSTRUCTION =
    'Trả lời duy nhất bằng một đối tượng JSON hợp lệ theo đúng cấu trúc: '
    + '{"reply":"<câu trả lời>","picks":[{"productId":<số nguyên id>,"reasons":[{"text":"<lý do>","source":"mô tả"|"thông số"|"phiên bản"}]}]}.';

class GroqError extends Error {
    constructor(message, { status = null, code = "GROQ_FAILED" } = {}) {
        super(message);
        this.name = "GroqError";
        this.status = status;
        this.code = code;
    }
}

const readConfig = (env = process.env) => ({
    apiKey: typeof env.GROQ_API_KEY === "string" ? env.GROQ_API_KEY.trim() : "",
    model: /^[a-z0-9._/-]{1,100}$/i.test(env.GROQ_MODEL || "") ? env.GROQ_MODEL : DEFAULT_MODEL
});

const toMessages = (system, contents) => [
    { role: "system", content: `${system}\n\n${JSON_FORMAT_INSTRUCTION}` },
    ...(Array.isArray(contents) ? contents : []).map((turn) => ({
        role: turn.role === "model" ? "assistant" : "user",
        content: (Array.isArray(turn.parts) ? turn.parts : []).map((part) => part.text || "").join("\n")
    }))
];

const generateJson = async ({ system, contents, temperature = 0.3, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch, env = process.env }) => {
    const { apiKey, model } = readConfig(env);
    if (!apiKey) throw new GroqError("GROQ_API_KEY is not set", { code: "GROQ_NOT_CONFIGURED" });
    let response;
    try {
        response = await fetchImpl(API_URL, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
            body: JSON.stringify({
                model,
                messages: toMessages(system, contents),
                temperature,
                max_tokens: 1024,
                response_format: { type: "json_object" }
            }),
            signal: AbortSignal.timeout(timeoutMs)
        });
    } catch (error) {
        const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
        const detail = error?.cause?.code || error?.code || error?.name || "NETWORK";
        throw new GroqError(timedOut ? "Groq timed out" : `Groq request failed (${detail})`, { code: timedOut ? "GROQ_TIMEOUT" : "GROQ_FAILED" });
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
        const apiType = typeof payload?.error?.type === "string" ? payload.error.type : "";
        const apiMessage = typeof payload?.error?.message === "string"
            ? payload.error.message.replaceAll(apiKey, "[redacted]").replace(/gsk_[0-9A-Za-z_-]+/g, "[redacted]").slice(0, 200)
            : "";
        const detail = [apiType, apiMessage].filter(Boolean).join(": ");
        throw new GroqError(`Groq HTTP ${response.status}${detail ? ` (${detail})` : ""}`, {
            status: response.status,
            code: response.status === 429 ? "GROQ_QUOTA" : "GROQ_FAILED"
        });
    }
    const text = payload?.choices?.[0]?.message?.content || "";
    if (!text.trim()) throw new GroqError("Groq returned no text", { code: "GROQ_EMPTY" });
    try {
        return JSON.parse(text);
    } catch {
        throw new GroqError("Groq returned invalid JSON", { code: "GROQ_INVALID_JSON" });
    }
};

module.exports = { GroqError, readConfig, generateJson, DEFAULT_MODEL };

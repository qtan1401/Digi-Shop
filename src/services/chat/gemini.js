// Minimal Gemini REST client (generateContent with a JSON response schema). Uses Node's fetch: no SDK dependency.
const API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const DEFAULT_MODEL = "gemini-flash-lite-latest";
const DEFAULT_TIMEOUT_MS = 12_000;

class GeminiError extends Error {
    constructor(message, { status = null, code = "GEMINI_FAILED" } = {}) {
        super(message);
        this.name = "GeminiError";
        this.status = status;
        this.code = code;
    }
}

const readConfig = (env = process.env) => ({
    apiKey: typeof env.GEMINI_API_KEY === "string" ? env.GEMINI_API_KEY.trim() : "",
    model: /^[a-z0-9.-]{1,80}$/i.test(env.GEMINI_MODEL || "") ? env.GEMINI_MODEL : DEFAULT_MODEL
});

/**
 * Sends one request and returns the parsed JSON object the model produced. Throws GeminiError on a missing key, an HTTP
 * error (429 = quota), a timeout, a blocked answer or text that is not JSON. Never puts the key in an error message.
 */
const generateJson = async ({ system, contents, schema, temperature = 0.3, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch, env = process.env }) => {
    const { apiKey, model } = readConfig(env);
    if (!apiKey) throw new GeminiError("GEMINI_API_KEY is not set", { code: "GEMINI_NOT_CONFIGURED" });
    let response;
    try {
        response = await fetchImpl(`${API_BASE}/${model}:generateContent`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
            body: JSON.stringify({
                systemInstruction: { parts: [{ text: system }] },
                contents,
                generationConfig: {
                    temperature,
                    maxOutputTokens: 1024,
                    responseMimeType: "application/json",
                    responseSchema: schema
                }
            }),
            signal: AbortSignal.timeout(timeoutMs)
        });
    } catch (error) {
        const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
        const detail = error?.cause?.code || error?.code || error?.name || "NETWORK";
        throw new GeminiError(timedOut ? "Gemini timed out" : `Gemini request failed (${detail})`, { code: timedOut ? "GEMINI_TIMEOUT" : "GEMINI_FAILED" });
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
        const apiStatus = typeof payload?.error?.status === "string" ? payload.error.status : "";
        const apiMessage = typeof payload?.error?.message === "string"
            ? payload.error.message.replaceAll(apiKey, "[redacted]").replace(/AIza[0-9A-Za-z_-]+/g, "[redacted]").slice(0, 200)
            : "";
        const detail = [apiStatus, apiMessage].filter(Boolean).join(": ");
        throw new GeminiError(`Gemini HTTP ${response.status}${detail ? ` (${detail})` : ""}`, {
            status: response.status,
            code: response.status === 429 ? "GEMINI_QUOTA" : "GEMINI_FAILED"
        });
    }
    const text = payload?.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("") || "";
    if (!text) throw new GeminiError("Gemini returned no text", { code: "GEMINI_EMPTY" });
    try {
        return JSON.parse(text);
    } catch {
        throw new GeminiError("Gemini returned invalid JSON", { code: "GEMINI_INVALID_JSON" });
    }
};

module.exports = { GeminiError, readConfig, generateJson, DEFAULT_MODEL };

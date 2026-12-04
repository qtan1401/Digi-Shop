// Minimal OpenAI-compatible REST client for Groq, GitHub Models, and OpenRouter (JSON mode). Uses Node's fetch: no SDK dependency.
const DEFAULT_TIMEOUT_MS = 12_000;

const PROVIDERS = Object.freeze({
    groq: {
        name: "Groq",
        codePrefix: "GROQ",
        url: "https://api.groq.com/openai/v1/chat/completions",
        defaultModel: "llama-3.3-70b-versatile",
        keyVar: "GROQ_API_KEY",
        modelVar: "GROQ_MODEL"
    },
    github: {
        name: "GitHub Models",
        codePrefix: "GITHUB_MODELS",
        url: "https://models.github.ai/inference/chat/completions",
        defaultModel: "openai/gpt-4o-mini",
        keyVar: "GITHUB_MODELS_TOKEN",
        modelVar: "GITHUB_MODELS_MODEL"
    },
    openrouter: {
        name: "OpenRouter",
        codePrefix: "OPENROUTER",
        url: "https://openrouter.ai/api/v1/chat/completions",
        defaultModel: "openrouter/free",
        keyVar: "OPENROUTER_API_KEY",
        modelVar: "OPENROUTER_MODEL"
    }
});

const DEFAULT_MODEL = PROVIDERS.groq.defaultModel;

const JSON_FORMAT_INSTRUCTION =
    'Trả lời duy nhất bằng một đối tượng JSON hợp lệ theo đúng cấu trúc: '
    + '{"reply":"<câu trả lời>","picks":[{"productId":<số nguyên id>,"reasons":[{"text":"<lý do>","source":"mô tả"|"thông số"|"phiên bản"}]}]}.';

const KEY_REDACT_PATTERN = /(?:gsk_|github_pat_|ghp_|sk-or-v1-|sk-)[0-9A-Za-z_-]+/g;

const extractJsonText = (raw) => {
    const trimmed = String(raw || "").trim();
    const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    return fenced ? fenced[1].trim() : trimmed;
};

class GroqError extends Error {
    constructor(message, { status = null, code = "GROQ_FAILED" } = {}) {
        super(message);
        this.name = "GroqError";
        this.status = status;
        this.code = code;
    }
}

const readProviderConfig = (providerId, env = process.env) => {
    const spec = PROVIDERS[providerId];
    const apiKey = typeof env[spec.keyVar] === "string" ? env[spec.keyVar].trim() : "";
    const rawModel = env[spec.modelVar] || "";
    const model = /^[a-z0-9._:/-]{1,120}$/i.test(rawModel) ? rawModel : spec.defaultModel;
    return { ...spec, id: providerId, apiKey, model };
};

const readConfig = (env = process.env) => {
    for (const id of ["groq", "github", "openrouter"]) {
        const config = readProviderConfig(id, env);
        if (config.apiKey) return config;
    }
    return readProviderConfig("groq", env);
};

const toMessages = (system, contents) => [
    { role: "system", content: `${system}\n\n${JSON_FORMAT_INSTRUCTION}` },
    ...(Array.isArray(contents) ? contents : []).map((turn) => ({
        role: turn.role === "model" ? "assistant" : "user",
        content: (Array.isArray(turn.parts) ? turn.parts : []).map((part) => part.text || "").join("\n")
    }))
];

const generateJson = async ({ system, contents, temperature = 0.3, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch, env = process.env }) => {
    const { id, name, codePrefix, url, apiKey, model } = readConfig(env);
    if (!apiKey) throw new GroqError(`${name} API key is not set`, { code: `${codePrefix}_NOT_CONFIGURED` });
    const body = {
        model,
        messages: toMessages(system, contents),
        temperature,
        max_tokens: id === "openrouter" ? 2048 : 1024,
        response_format: { type: "json_object" }
    };
    if (id === "openrouter") body.reasoning = { effort: "low", exclude: true };
    let response;
    try {
        response = await fetchImpl(url, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(id === "openrouter" ? Math.max(timeoutMs, 25_000) : timeoutMs)
        });
    } catch (error) {
        const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
        const detail = error?.cause?.code || error?.code || error?.name || "NETWORK";
        throw new GroqError(timedOut ? `${name} timed out` : `${name} request failed (${detail})`, { code: timedOut ? `${codePrefix}_TIMEOUT` : `${codePrefix}_FAILED` });
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
        const apiType = typeof payload?.error?.type === "string" ? payload.error.type : "";
        const apiMessage = typeof payload?.error?.message === "string"
            ? payload.error.message.replaceAll(apiKey, "[redacted]").replace(KEY_REDACT_PATTERN, "[redacted]").slice(0, 200)
            : "";
        const detail = [apiType, apiMessage].filter(Boolean).join(": ");
        throw new GroqError(`${name} HTTP ${response.status}${detail ? ` (${detail})` : ""}`, {
            status: response.status,
            code: response.status === 429 ? `${codePrefix}_QUOTA` : `${codePrefix}_FAILED`
        });
    }
    const text = extractJsonText(payload?.choices?.[0]?.message?.content);
    if (!text) throw new GroqError(`${name} returned no text`, { code: `${codePrefix}_EMPTY` });
    try {
        return JSON.parse(text);
    } catch {
        throw new GroqError(`${name} returned invalid JSON`, { code: `${codePrefix}_INVALID_JSON` });
    }
};

module.exports = { GroqError, readConfig, generateJson, DEFAULT_MODEL, PROVIDERS };

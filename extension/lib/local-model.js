// 同一浏览器可能切换账号或服务端，配置只在当前后台进程内短暂复用。
const LOCAL_CONFIG_TTL_MS = 5 * 60_000;
const LOCAL_CHAT_TIMEOUT_MS = 20_000;
const LOCAL_LIST_TIMEOUT_MS = 5_000;
let localModelCache = null;

function invalidateLocalModelConfig() {
  localModelCache = null;
}

async function readLocalModelConfig(apiBaseUrl, headers) {
  const cached = localModelCache;
  if (
    cached?.apiBaseUrl === apiBaseUrl &&
    cached.authorization === headers.Authorization &&
    cached.expiresAt > Date.now()
  ) {
    return cached.config;
  }
  // 并发划词共用一次读取，保存设置或退出登录后丢弃未完成的旧请求。
  const entry = {
    apiBaseUrl,
    authorization: headers.Authorization,
    expiresAt: Date.now() + LOCAL_CONFIG_TTL_MS,
    config: fetchWithTimeout(
      `${apiBaseUrl}/translate/local-config`,
      { headers, cache: "no-store" },
      3_000,
      (response) => response.ok ? response.json() : null,
    ).catch(() => null).then((config) => {
      if (localModelCache !== entry) return null;
      if (!config) invalidateLocalModelConfig();
      return config;
    }),
  };
  localModelCache = entry;
  return entry.config;
}

// 配置和未保存的测试地址都在扩展中复核，避免页面借用扩展权限访问公网。
function localModelBase(value) {
  if (
    typeof value !== "string" || value.length > 2048 ||
    !/^https?:\/\//i.test(value) || /[\s\\?#\x00-\x1f]/.test(value)
  ) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password || url.port === "0") return null;
  const host = url.hostname;
  const [first, second] = host.split(".").map(Number);
  const privateV4 = /^\d+\.\d+\.\d+\.\d+$/.test(host) && (
    first === 127 || first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
  );
  const privateV6 = host === "[::1]" || /^\[f[cd][0-9a-f]{2}:/.test(host);
  if (host !== "localhost" && !privateV4 && !privateV6) return null;
  return url.href.replace(/\/+$/, "").replace(/\/(?:chat\/completions|models)$/, "");
}

function localChatEndpoint(value) {
  const base = localModelBase(value);
  return base && `${base}/chat/completions`;
}

class LocalModelError extends Error {}

async function callLocalChat(baseUrl, model, messages, word = false) {
  const endpoint = localChatEndpoint(baseUrl);
  if (!endpoint || typeof model !== "string" || !model.trim() || model.length > 200) {
    throw new LocalModelError("请检查本机或私网地址和模型名称");
  }
  // 独立构造请求，禁止携带账号身份、Cookie 或跟随重定向。
  const content = await fetchWithTimeout(
    endpoint,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "omit",
      redirect: "error",
      body: JSON.stringify({
        model: model.trim(),
        messages,
        stream: false,
        ...(word ? { response_format: { type: "json_object" } } : {}),
      }),
    },
    LOCAL_CHAT_TIMEOUT_MS,
    async (response) => {
      if (response.status === 403) {
        throw new LocalModelError("本机服务拒绝访问（403），使用 Ollama 时请检查 OLLAMA_ORIGINS 设置");
      }
      if (!response.ok) throw new LocalModelError("本机模型请求失败，请检查地址和模型名称");
      const data = await response.json();
      return data?.choices?.[0]?.message?.content;
    },
  );
  if (typeof content !== "string" || !content.trim()) {
    throw new LocalModelError("本机模型未返回有效内容");
  }
  return content.trim();
}

function parseLocalModelNames(data) {
  const items = Array.isArray(data?.data) ? data.data.map((item) => item?.id)
    : Array.isArray(data?.models) ? data.models.map((item) => item?.name ?? item?.model)
      : [];
  const names = [];
  for (const name of items) {
    if (typeof name !== "string" || !name.trim() || name.length > 200) continue;
    if (!names.includes(name)) names.push(name);
    if (names.length === 200) break;
  }
  return names;
}

async function listLocalModels(baseUrl) {
  const base = localModelBase(baseUrl);
  if (!base) throw new LocalModelError("请检查本机或私网地址");
  return fetchWithTimeout(
    `${base}/models`,
    { method: "GET", credentials: "omit", redirect: "error" },
    LOCAL_LIST_TIMEOUT_MS,
    async (response) => {
      if (response.status === 403) {
        throw new LocalModelError("本机服务拒绝访问（403），使用 Ollama 时请检查 OLLAMA_ORIGINS 设置");
      }
      if (!response.ok) throw new LocalModelError("获取本机模型列表失败，请检查地址");
      return parseLocalModelNames(await response.json());
    },
  );
}

function unfenceLocalContent(content) {
  return (content.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)?.[1] ?? content).trim();
}

function cleanLocalTranslation(content) {
  return unfenceLocalContent(content).replace(/^["'`“”「」]+|["'`“”「」]+$/g, "").trim();
}

// 跳过词典 JSON 前后的解释文字，字符串内的花括号不影响嵌套层数。
function localWordObject(content) {
  const text = unfenceLocalContent(content);
  let start = -1;
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    if (quoted && text[i] === "\\") {
      i += 1;
    } else if (depth && text[i] === '"') {
      quoted = !quoted;
    } else if (!quoted && text[i] === "{") {
      if (!depth) start = i;
      depth += 1;
    } else if (!quoted && depth && text[i] === "}") {
      depth -= 1;
      if (!depth) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          // 尝试下一个完整对象。
        }
      }
    }
  }
  return null;
}

function localField(value, limit = 5000) {
  return typeof value === "string" ? value.trim().slice(0, limit) || null : null;
}

function parseLocalWordOutput(source, content) {
  const data = localWordObject(content);
  const senses = [];
  if (Array.isArray(data?.senses)) {
    for (const item of data.senses) {
      const definition = localField(item?.definition || item?.meaning);
      if (!definition) continue;
      senses.push({
        part_of_speech: localField(item.part_of_speech),
        definition,
        example: localField(item.example),
      });
      if (senses.length === 8) break;
    }
  }
  return {
    mode: "word",
    source_text: source,
    translation: localField(data?.translation || data?.meaning)
      || cleanLocalTranslation(content).slice(0, 5000),
    phonetic: localField(data?.phonetic, 120),
    senses,
    provider: "deepseek-local",
  };
}

async function translateLocally(config, source) {
  if (config?.enabled !== true) return null;
  // 与后端的选区归一化、单词判定和翻译方向保持一致。
  const text = source.replace(/\s+/g, " ");
  const word = /^[A-Za-z][A-Za-z'-]*(?: [A-Za-z][A-Za-z'-]*){0,2}$/.test(text);
  if ((word ? config.word_provider : config.text_provider) !== "deepseek") return null;
  const prompt = word ? config.word_system_prompt : config.text_system_prompt;
  if (!prompt) return null;
  const target = /[\u3400-\u9fff\uf900-\ufaff]/.test(text) ? "英文" : "简体中文";
  const content = await callLocalChat(config.base_url, config.model, [
    { role: "system", content: prompt },
    { role: "user", content: word ? text : `请将下列文本译成${target}：\n${text}` },
  ], word);
  return word ? parseLocalWordOutput(text, content) : {
    mode: "text",
    source_text: text,
    translation: cleanLocalTranslation(content).slice(0, 5000),
    phonetic: null,
    senses: [],
    provider: "deepseek-local",
  };
}

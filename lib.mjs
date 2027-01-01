import { createHash, randomBytes, randomUUID } from "node:crypto"

export const PROVIDER_ID = "qwenwork-intl-pro"
export const PROVIDER_NAME = "QwenWork 国际版"
export const GATEWAY = "https://gateway.qwenwork.ai"
export const WEB = "https://qwenwork.ai"
export const DEVICE_CLIENT_ID = "cc65e5fc-05bd-4f5d-a4e8-0df19aa3d75a"
export const DEVICE_REDIRECT = "qwenwork://"
export const APP_VERSION = "1.2.1"
export const APP_RELEASE = "1.2.1-26092107"
export const REFRESH_LEAD_MS = 10 * 60 * 1000
export const ACCOUNT_CONTEXT_PATH = "/api/v1/adapter/user/account-context?include=user,plan,quota"
export const ACCOUNT_CONTEXT_USER_PATH = "/api/v1/adapter/user/account-context?include=user,plan,quota,page,data_sharing"
export const CHAT_NPM = "@ai-sdk/openai-compatible"
export const ANTHROPIC_NPM = "@ai-sdk/anthropic"

export const ICON = "data:image/svg+xml;utf8," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4F46EF"/><stop offset="1" stop-color="#7C52EC"/></linearGradient></defs><rect x="3" y="3" width="58" height="58" rx="16" fill="url(#g)"/><circle cx="28" cy="31" r="14" fill="none" stroke="#fff" stroke-width="7"/><path d="M32 32h12l8 12h-10L32 32z" fill="#fff"/><path d="M48 12l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="#E0E7FF"/></svg>`,
)

const SUPPORTED_FORMATS = new Map([
  ["openai/chat-completions", CHAT_NPM],
  ["anthropic/messages", ANTHROPIC_NPM],
])

export const b64url = (buf) => Buffer.from(buf).toString("base64url")

export function createPkce() {
  const verifier = b64url(randomBytes(64))
  const challenge = b64url(createHash("sha256").update(verifier).digest())
  return { verifier, challenge }
}

export function clientHeaders() {
  return {
    Accept: "application/json",
    "User-Agent": `qoderwork/${APP_VERSION}`,
    "X-Request-Id": randomUUID(),
    "X-QwenWork-Version": APP_VERSION,
    "X-QwenWork-Release-Version": APP_RELEASE,
    "X-QwenWork-Build": APP_RELEASE.split("-")[1],
    "X-QwenWork-Platform": process.platform,
    "X-QwenWork-Arch": process.arch,
    "X-QwenWork-Channel": "stable",
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function toUuid(value) {
  const s = String(value ?? "").trim()
  if (UUID_RE.test(s)) return s
  if (!s) return randomUUID()
  const h = createHash("sha256").update(s).digest("hex")
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${(8 + (parseInt(h.slice(16, 17), 16) % 4)).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`
}

export function isValidMaasBase(baseUrl) {
  let u
  try {
    u = new URL(String(baseUrl ?? ""))
  } catch {
    return null
  }
  if (u.protocol !== "https:" || u.username || u.password) return null
  const host = u.hostname.toLowerCase()
  if (host !== "qwenwork.ai" && !host.endsWith(".qwenwork.ai")) return null
  return u.origin + u.pathname.replace(/\/+$/, "")
}

export function deviceRefreshBody(refresh, a = {}) {
  const biz = a?.identity === "biz" && a?.teamId
  const body = biz
    ? { refresh_token: refresh, target: "biz", team_id: a.teamId }
    : { refresh_token: refresh, target: "c" }
  return { ...body, client_id: DEVICE_CLIENT_ID, redirect_uri: DEVICE_REDIRECT }
}

function jwtExp(token) {
  try {
    const part = String(token).split(".")[1]
    if (!part) return 0
    const claims = JSON.parse(Buffer.from(part, "base64url").toString("utf8"))
    return typeof claims?.exp === "number" ? claims.exp * 1000 : 0
  } catch {
    return 0
  }
}

export function deviceExpiry(dt) {
  const now = Date.now()
  const raw = dt?.expires_at ?? dt?.expiresAt
  if (typeof raw === "number" && raw > 0) return raw < 1e12 ? raw * 1000 : raw
  const parsed = Date.parse(String(raw ?? "").trim())
  if (!Number.isNaN(parsed) && parsed > now) return parsed
  if (Number(dt?.expires_in) > 0) return now + Number(dt.expires_in) * 1000
  const fromJwt = jwtExp(dt?.token)
  if (fromJwt > now) return fromJwt
  return now + 24 * 3600 * 1000
}

export function unwrap(v) {
  return v?.data && typeof v.data === "object" && !Array.isArray(v.data) ? v.data : v
}

export function accountIdentity(v) {
  const e = unwrap(v)
  if (!e || typeof e !== "object") return {}
  const u = e.user && typeof e.user === "object" && !Array.isArray(e.user) ? { ...e, ...e.user } : e
  const str = (o, keys) => {
    for (const k of keys) if (typeof o?.[k] === "string" && o[k].length > 0) return o[k]
    return null
  }
  const org = u.organization && typeof u.organization === "object" ? u.organization : null
  const isBiz = typeof u.is_biz === "boolean" ? u.is_biz : u.isBiz === true
  const orgId = str(u, ["orgId", "organization_id", "organizationId"]) ?? str(org, ["org_id", "orgId", "id"])
  const teamId = str(u, ["team_id", "teamId"]) ?? str(org, ["team_id", "teamId"])
  return isBiz && orgId && teamId ? { identity: "biz", teamId } : {}
}

export function normalizeUser(v) {
  const e = unwrap(v)
  const u = e?.user && typeof e.user === "object" ? e.user : e
  return u && typeof u === "object" ? u : {}
}

const num = (v) => String(Math.round(Number(v) * 100) / 100)
const finite = (v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined)
const POOLS = [["daily_credits", "daily"], ["monthly_credits", "monthly"], ["longterm_credits", "long-term"]]

function walletPools(w) {
  const d = unwrap(w)
  const out = []
  for (const [key, name] of POOLS) {
    const p = d?.[key]
    const b = p && typeof p === "object" ? finite(p.total_balance ?? p.totalBalance) : undefined
    if (b !== undefined && b > 0) out.push(`${name} ${num(b)}`)
  }
  return out
}

function nextLapse(w, now) {
  const list = (unwrap(w)?.active_wallets ?? unwrap(w)?.activeWallets)?.wallets
  if (!Array.isArray(list)) return null
  let at = 0
  let left = 0
  for (const x of list) {
    const b = finite(x?.balance)
    if (b === undefined || b <= 0) continue
    const to = x.valid_to ?? x.validTo
    const t = typeof to === "string" && to.trim() ? Date.parse(to) : NaN
    if (!Number.isFinite(t)) return null
    if (t <= now) continue
    if (!at || t < at) [at, left] = [t, b]
    else if (t === at) left += b
  }
  return at ? { at, left } : null
}

export function parseAccountContext(ctx, wallets) {
  const data = unwrap(ctx)
  const q = data?.quota && typeof data.quota === "object" ? data.quota : null
  const out = {}
  if (data?.plan?.name) out.plan = String(data.plan.name)
  const refresh = data?.plan?.next_refresh_date ?? data?.plan?.next_due_date
  if (refresh) {
    const d = new Date(refresh)
    if (!Number.isNaN(d.getTime())) out.until = d.toISOString()
  }
  if (q) {
    const total = finite(q.total)
    const remaining = finite(q.remaining)
    const used = finite(q.used) ?? (total !== undefined && remaining !== undefined ? total - remaining : undefined)
    if (total !== undefined && total > 0 && used !== undefined && used >= 0) {
      out.windows = [{ name: "Credits", used: Math.min(100, (100 * used) / total), display: `${num(used)} / ${num(total)} credits` }]
    }
    if (remaining !== undefined) {
      const pools = wallets ? walletPools(wallets) : []
      out.balance = `${num(remaining)} credits${pools.length ? ` (${pools.join(" · ")})` : ""}`
      const exceeded = q.exceeded === true || q.is_quota_exceeded === true || q.isQuotaExceeded === true || remaining <= 0
      if (!out.windows && exceeded) out.windows = [{ name: "Credits", used: 100, display: "no credits left" }]
      if (!out.windows) {
        const next = wallets ? nextLapse(wallets, Date.now()) : null
        out.windows = [{
          name: "Credits",
          balance: remaining,
          unit: "credits",
          display: `${num(remaining)} credits`,
          ...(next ? { runsOutAt: new Date(next.at).toISOString(), runsOut: Math.min(remaining, next.left) } : {}),
        }]
      }
    }
  }
  if (!out.windows && out.balance === undefined) out.error = "QwenWork: the account reports no credits"
  return out
}

function windowsOf(raw) {
  const n = (v) => (Number.isInteger(v) && v > 0 ? v : 0)
  const windows = []
  let def = 0
  const cc = raw?.context_config ?? raw?.contextConfig
  if (cc && typeof cc === "object" && !Array.isArray(cc)) {
    for (const e of Object.values(cc)) {
      const t = n(e?.token_count ?? e?.tokenCount)
      if (!t) continue
      if (!windows.includes(t)) windows.push(t)
      if (e.is_default === true || e.is_default === 1) def = t
    }
  }
  if (!windows.length) {
    const list = raw?.available_context_windows ?? raw?.availableContextWindows
    for (const v of Array.isArray(list) ? list : []) if (n(v) && !windows.includes(v)) windows.push(v)
  }
  windows.sort((a, b) => a - b)
  return { windows, defaultWindow: def }
}

function rateOf(raw) {
  const n = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0)
  const p = raw.promotion ?? raw.prommotion
  const before = p?.before_promotion_price_factor ?? p?.beforePromotionPriceFactor
  const discount = n(p?.discount_factor ?? p?.discountFactor)
  const discounted = p?.active === true && typeof before === "number" && before > 0
  let price = raw.price_factor ?? raw.priceFactor
  if (!Number.isFinite(price)) return { rate: 0, rateWas: 0 }
  let rate = Math.max(price, 0)
  let rateWas = Math.max(n(raw.original_price_factor ?? raw.originalPriceFactor))
  if (discounted) {
    rateWas = before
    if (rate === 0) rate = before * discount
  }
  if (rateWas <= rate) rateWas = 0
  return { rate, rateWas }
}

function pickLocalized(v) {
  if (!v) return undefined
  if (typeof v === "string") return v.trim() || undefined
  if (typeof v === "object") return v.en || v.zh || Object.values(v).find((x) => typeof x === "string" && x.trim())
  return undefined
}

export function modelDisplayName(raw) {
  return (
    (typeof raw.display_name === "string" && raw.display_name.trim()) ||
    pickLocalized(raw.i18n?.display_name) ||
    raw.name ||
    raw.key
  )
}

export function catalogToModels(catalog, providerId = PROVIDER_ID) {
  const out = {}
  for (const raw of Array.isArray(catalog) ? catalog : []) {
    if (!raw || typeof raw.key !== "string" || !raw.key.trim()) continue
    if (raw.enable === false || raw.enabled === false) continue
    const format = raw.format ?? raw.protocol ?? raw.default_protocol
    const npm = SUPPORTED_FORMATS.get(format)
    if (!npm) continue
    const key = raw.key.trim()
    const images = !!raw.is_vl
    const { windows } = windowsOf(raw)
    const context = windows.length ? windows[windows.length - 1] : (raw.max_input_tokens || 200_000)
    const output = raw.max_output_tokens || raw.maxOutputTokens || 32_768
    const efforts = Array.isArray(raw.reasoning_efforts)
      ? [...raw.reasoning_efforts]
      : raw.thinking_config?.levels && typeof raw.thinking_config.levels === "object"
        ? Object.keys(raw.thinking_config.levels)
        : []
    const free = (raw.is_free ?? raw.isFree) === true
    const { rate, rateWas } = rateOf(raw)
    const promo = raw.promotion ?? raw.prommotion
    const badge = promo?.active === true ? pickLocalized(promo.badge) : undefined
    const tag = badge || (raw.is_new === true || raw.isNew === true ? "NEW" : undefined)
    const prevContext = out[key]?.limit?.context ?? 0
    out[key] = {
      id: key,
      providerID: providerId,
      name: String(modelDisplayName(raw)),
      api: { id: key, url: GATEWAY, npm },
      status: "active",
      headers: {},
      options: {},
      cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
      limit: { context: Math.max(prevContext, context), output },
      capabilities: {
        temperature: true,
        reasoning: !!(raw.is_reasoning || raw.isReasoning),
        attachment: images,
        toolcall: true,
        input: { text: true, image: images, audio: false, video: false, pdf: false },
        output: { text: true, image: false, audio: false, video: false, pdf: false },
        interleaved: false,
      },
      release_date: "",
      variants: Object.fromEntries(efforts.map((e) => [e, { reasoningEffort: e }])),
      free,
      rate,
      rateWas,
      ...(tag ? { tag: String(tag).slice(0, 16) } : {}),
    }
  }
  return out
}

export async function readBodyText(input, init) {
  const b = init?.body ?? (typeof Request !== "undefined" && input instanceof Request ? await input.clone().text() : undefined)
  if (b === undefined || b === null) return "{}"
  if (typeof b === "string") return b
  if (b instanceof Uint8Array || b instanceof ArrayBuffer) return new TextDecoder().decode(b)
  if (typeof URLSearchParams !== "undefined" && b instanceof URLSearchParams) return b.toString()
  if (typeof Blob !== "undefined" && b instanceof Blob) return await b.text()
  return String(b)
}

export function mergeHeaders(input, init) {
  const h = new Headers(typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined)
  new Headers(init?.headers ?? {}).forEach((v, k) => h.set(k, v))
  return h
}

export function errorResponse({ status, message, signIn = status === 401 ? "kept" : undefined, retryAfter, type = "qwenwork_error", code = status }) {
  return new Response(JSON.stringify({ error: { message, type, code } }), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...(signIn ? { "X-Magpie-Sign-In": signIn } : {}),
      ...(retryAfter > 0 ? { "Retry-After": String(retryAfter) } : {}),
    },
  })
}

export function withSignInHeader(res, said) {
  if (!said) return res
  const headers = new Headers(res.headers)
  headers.set("X-Magpie-Sign-In", said)
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

export function timeoutSignal(ms, external) {
  const t = AbortSignal.timeout(ms)
  if (!external) return t
  if (typeof AbortSignal.any === "function") return AbortSignal.any([t, external])
  return external.aborted ? external : t
}

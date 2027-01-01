import { randomUUID } from "node:crypto"
import {
  ACCOUNT_CONTEXT_PATH,
  ACCOUNT_CONTEXT_USER_PATH,
  CHAT_NPM,
  DEVICE_CLIENT_ID,
  DEVICE_REDIRECT,
  GATEWAY,
  ICON,
  PROVIDER_ID,
  PROVIDER_NAME,
  REFRESH_LEAD_MS,
  accountIdentity,
  catalogToModels,
  clientHeaders,
  createPkce,
  deviceExpiry,
  deviceRefreshBody,
  errorResponse,
  isValidMaasBase,
  mergeHeaders,
  normalizeUser,
  parseAccountContext,
  readBodyText,
  timeoutSignal,
  toUuid,
  unwrap,
  withSignInHeader,
} from "./lib.mjs"

const KEEP_SPENT_MS = 30 * 60 * 1000
const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000
const MAX_SESSION_CACHE = 256

function expiredError(message) {
  return Object.assign(new Error(message), { expired: true, refused: true, signIn: "expired" })
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error("aborted"), { name: "AbortError" }))
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      reject(Object.assign(new Error("aborted"), { name: "AbortError" }))
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

async function gatewayFetch(path, { method = "GET", token, body, query, signal } = {}) {
  const url = new URL(GATEWAY + path)
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined) url.searchParams.set(k, String(v))
  }
  const headers = { ...clientHeaders() }
  if (body !== undefined) headers["Content-Type"] = "application/json"
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: timeoutSignal(20_000, signal),
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* non-JSON error body */
  }
  return { status: res.status, ok: res.ok, json, text }
}

async function readUserContext(token, signal) {
  const r = await gatewayFetch(ACCOUNT_CONTEXT_USER_PATH, { token, signal })
  if (r.status !== 200) throw Object.assign(new Error(`account-context HTTP ${r.status}`), { status: r.status })
  const user = normalizeUser(r.json)
  return { user, identity: accountIdentity(r.json), json: r.json }
}

async function readDeviceUser(token, signal) {
  try {
    const { user, identity } = await readUserContext(token, signal)
    return { user, identity }
  } catch {
    return null
  }
}

async function pollDeviceToken({ nonce, verifier, signal }) {
  const r = await gatewayFetch("/api/v1/deviceToken/poll", {
    query: { nonce, verifier, challenge_method: "S256" },
    signal,
  })
  if (r.status === 200) {
    const data = unwrap(r.json)
    if (data && typeof data.token === "string" && data.token.trim()) return data
  }
  return null
}

function deviceSignIn(opts = {}) {
  const { verifier, challenge } = createPkce()
  const nonce = randomUUID()
  const machineId = randomUUID()
  const q = new URLSearchParams({
    challenge,
    challenge_method: "S256",
    nonce,
    machine_id: machineId,
    client_id: DEVICE_CLIENT_ID,
    redirect_uri: DEVICE_REDIRECT,
  })
  const until = Date.now() + SIGN_IN_TIMEOUT_MS
  return {
    url: `${GATEWAY}/device/selectAccounts?${q}`,
    instructions: "在浏览器中登录 QwenWork 国际版并授权此设备，完成后这里会自动继续。",
    method: "auto",
    async callback() {
      let dt
      for (;;) {
        if (opts.signal?.aborted) throw new Error("登录已取消")
        if (Date.now() > until) throw new Error(`${PROVIDER_NAME}: 登录超时，请重新发起登录`)
        try {
          dt = await pollDeviceToken({ nonce, verifier, signal: opts.signal })
        } catch (e) {
          if (e?.name === "AbortError") throw e
          dt = null
        }
        if (dt) break
        await sleep(2000, opts.signal)
      }
      const access = String(dt.token).trim()
      const refresh = String(dt.refresh_token ?? dt.refreshToken ?? "").trim()
      const info = await readDeviceUser(access, opts.signal)
      const user = info?.user ?? {}
      const email = String(user.email ?? "").trim()
      const name = String(user.name ?? user.username ?? "").trim()
      const uid = String(user.id ?? user.user_id ?? user.uid ?? dt.user_id ?? "").trim()
      if (!uid) throw new Error(`${PROVIDER_NAME}: 登录响应未返回用户 ID`)
      return {
        type: "success",
        access,
        refresh,
        expires: deviceExpiry(dt),
        deviceChat: true,
        deviceToken: access,
        deviceRefresh: refresh,
        uid,
        ...(email ? { email } : {}),
        ...(name ? { name } : {}),
        accountId: email || uid,
        cardName: name || email || uid,
        machineId,
        ...(info?.identity ?? {}),
        loginMethod: "device",
      }
    },
  }
}

async function refreshPair(a) {
  const refresh = String(a?.refresh ?? "").trim()
  if (!refresh) throw expiredError("缺少 Refresh Token，请重新登录 QwenWork Intl")
  let r
  try {
    r = await gatewayFetch("/api/v1/deviceToken/refresh", {
      method: "POST",
      body: deviceRefreshBody(refresh, a),
    })
  } catch (e) {
    throw new Error(`token refresh network error: ${e?.message ?? e}`)
  }
  if (r.status !== 200) {
    const detail = String(r.text ?? "").replace(/\s+/g, " ").slice(0, 160)
    if (r.status === 400 || r.status === 401 || r.status === 403) {
      throw expiredError(`QwenWork Intl 登录已过期，请重新登录（HTTP ${r.status}）`)
    }
    throw new Error(`token refresh failed: HTTP ${r.status}${detail ? ` ${detail}` : ""}`)
  }
  const data = unwrap(r.json) ?? {}
  const access = String(data.token ?? data.access_token ?? data.device_token ?? "").trim()
  if (!access) throw new Error("token refresh returned no access token")
  const nextRefresh = String(data.refresh_token ?? data.refreshToken ?? refresh).trim() || refresh
  return {
    access,
    refresh: nextRefresh,
    expires: deviceExpiry({ ...data, token: access }),
  }
}

async function exchangePat(pat, signal) {
  const r = await gatewayFetch("/api/v1/jobToken/exchange", {
    method: "POST",
    body: { personal_token: pat },
    signal,
  })
  if (!r.ok) {
    throw new Error(`PAT 换取登录态失败（HTTP ${r.status}）：${String(r.text ?? "").slice(0, 120)}`)
  }
  const data = unwrap(r.json) ?? {}
  const access = String(data.token ?? data.access_token ?? "").trim()
  if (!access) throw new Error("PAT 响应中缺少 token")
  const refresh = String(data.refresh_token ?? "").trim()
  return {
    access,
    refresh,
    expires: deviceExpiry({ ...data, token: access }),
    loginMethod: "pat",
  }
}

function makePluginFactory() {
  const createPlugin = async (input = {}) => {
    const client = input?.client
    const locks = new Map()
    const spent = new Map()
    const unsaved = new Map()
    const sessions = new Map()
    const lastGood = new Map()
    const unsaid = new Set()
    const renewals = new WeakSet()

    const accountKey = (a) => String(a?.accountId || a?.uid || a?.email || "default")

    const tokenFields = (a) => ({
      access: a.access,
      refresh: a.refresh,
      expires: a.expires,
      ...(a.deviceToken !== undefined || a.deviceChat ? { deviceToken: a.access, deviceRefresh: a.refresh } : {}),
    })

    const latest = (a) => {
      let cur = a
      for (let i = 0; i < 16 && cur?.refresh; i++) {
        const s = spent.get(cur.refresh)
        if (!s) break
        cur = { ...cur, ...s.got }
      }
      return cur
    }

    const rememberSpent = (oldRefresh, pair) => {
      const now = Date.now()
      for (const [k, v] of spent) if (now - v.at > KEEP_SPENT_MS) spent.delete(k)
      spent.set(oldRefresh, { got: pair, at: now })
    }

    const withUnsaved = (stored) => {
      for (const k of [stored?.refresh, stored?.deviceRefresh]) {
        if (k && unsaved.has(k)) return { ...stored, ...unsaved.get(k) }
      }
      return stored
    }

    const heldNewer = (stored, held) =>
      held?.type === "oauth" &&
      held.access &&
      held.uid === stored?.uid &&
      ((held.refresh && held.refresh !== stored.refresh) || (held.deviceRefresh && held.deviceRefresh !== stored.deviceRefresh))
        ? { ...stored, ...held }
        : stored

    const inLock = async (fn) => {
      const take = client?.auth?.lock
      if (typeof take !== "function") return fn(undefined)
      let ran = false
      let out
      await take.call(client.auth, { path: { id: PROVIDER_ID } }, async (held) => {
        ran = true
        out = await fn(held)
      })
      return ran ? out : fn(undefined)
    }

    const locked = async (getAuth, fn) => {
      let stored = await getAuth()
      const key = accountKey(stored)
      const prior = locks.get(key)
      let release
      const tail = new Promise((ok) => { release = ok })
      locks.set(key, tail)
      try {
        if (prior) {
          await prior
          stored = (await getAuth()) ?? stored
          if (accountKey(stored) !== key) return locked(getAuth, fn)
        }
        return await fn(stored)
      } finally {
        if (locks.get(key) === tail) locks.delete(key)
        release()
      }
    }

    const logError = async (message) => {
      try {
        await client?.app?.log?.({ body: { service: PROVIDER_ID, level: "error", message } })
      } catch {
        /* logging is best-effort */
      }
    }

    const save = async (body) => {
      if (typeof client?.auth?.set !== "function") return false
      let why
      for (let i = 0; i < 3; i++) {
        if (i) await sleep(100 * i)
        try {
          await client.auth.set({ path: { id: PROVIDER_ID }, body })
          return true
        } catch (e) {
          why = e
        }
      }
      await logError(`保存刷新后的登录态失败：${why?.message ?? why}`)
      return false
    }

    const fresh = async (getAuth, { live = true, force = false } = {}) => {
      const initial = await getAuth()
      if (initial?.type !== "oauth" || !initial.access) throw expiredError(`${PROVIDER_NAME}: 尚未登录`)
      const run = (held) =>
        locked(getAuth, async () => {
          let stored = (await getAuth()) ?? initial
          stored = heldNewer(stored, held)
          let a = latest(withUnsaved(stored))
          if (unsaved.has(stored?.refresh) && live) {
            const saved = await save(a)
            if (saved) unsaved.delete(stored.refresh)
          }
          if (!force && Number(a.expires) - Date.now() > REFRESH_LEAD_MS) return a
          if (!a.refresh) {
            if (Number(a.expires) > Date.now() + 60_000 && !force) return a
            throw expiredError("缺少 Refresh Token，请重新登录")
          }
          let pair
          try {
            pair = await refreshPair(a)
          } catch (e) {
            if (e?.refused && live) {
              const newer = await getAuth()
              if (newer?.refresh && newer.refresh !== a.refresh) {
                const merged = { ...a, ...newer }
                if (Number(merged.expires) - Date.now() > 60_000 || merged.access !== stored.access) return merged
              }
            }
            throw e
          }
          rememberSpent(a.refresh, pair)
          unsaved.delete(a.refresh)
          const next = { ...a, ...pair }
          if (live) {
            const ok = await save(tokenFields(next))
            if (!ok) unsaved.set(a.refresh, tokenFields(next))
          }
          renewals.add(next)
          return next
        })
      return inLock(run)
    }

    const currentCatalog = async (cred, signal) => {
      const res = await fetch(`${GATEWAY}/api/desktop/chat-modes`, {
        headers: { ...clientHeaders(), Authorization: `Bearer ${cred.access}` },
        signal: timeoutSignal(15_000, signal),
      })
      if (res.status !== 200) {
        const text = await res.text().catch(() => "")
        const err = new Error(`读取模型目录失败（HTTP ${res.status}）${text ? `: ${text.slice(0, 160)}` : ""}`)
        err.status = res.status
        throw err
      }
      const data = await res.json()
      if (!Array.isArray(data?.catalog)) throw new Error("模型目录响应格式不正确（缺少 catalog）")
      return catalogToModels(data.catalog, PROVIDER_ID)
    }

    const pruneSessions = () => {
      const now = Date.now()
      for (const [k, s] of sessions) if (s.until <= now) sessions.delete(k)
      while (sessions.size > MAX_SESSION_CACHE) sessions.delete(sessions.keys().next().value)
    }

    return {
      config: async (config) => {
        config.provider ??= {}
        const was = config.provider[PROVIDER_ID] ?? {}
        config.provider[PROVIDER_ID] = {
          ...was,
          name: PROVIDER_NAME,
          npm: CHAT_NPM,
          api: GATEWAY,
          models: { ...(was.models ?? {}) },
        }
      },

      auth: {
        provider: PROVIDER_ID,
        icon: ICON,
        refreshLead: REFRESH_LEAD_MS,
        rotating: true,
        methods: [
          {
            type: "oauth",
            label: "QwenWork 国际版 · 浏览器授权登录",
            authorize: (_inputs, opts) => deviceSignIn({ signal: opts?.signal }),
          },
          {
            type: "api",
            label: "Personal Access Token (PAT)",
            prompts: [
              {
                type: "password",
                key: "pat",
                message: "QwenWork Personal Access Token",
                placeholder: "在千问办公客户端「设置 → 个人访问令牌」创建",
              },
            ],
            async authorize(inputs, opts) {
              const pat = String(inputs?.pat ?? "").trim()
              if (!pat) return { type: "failed", error: "PAT 不能为空" }
              try {
                const base = await exchangePat(pat, opts?.signal)
                const info = await readDeviceUser(base.access, opts?.signal)
                const user = info?.user ?? {}
                const email = String(user.email ?? "").trim()
                const name = String(user.name ?? user.username ?? "").trim()
                const uid = String(user.id ?? user.user_id ?? user.uid ?? "").trim()
                return {
                  type: "success",
                  ...base,
                  deviceChat: true,
                  ...(uid ? { uid } : {}),
                  ...(email ? { email } : {}),
                  ...(name ? { name } : {}),
                  accountId: email || uid || "qwenwork-intl-pat",
                  cardName: name || email || uid || "QwenWork PAT",
                  machineId: randomUUID(),
                  ...(info?.identity ?? {}),
                }
              } catch (e) {
                return { type: "failed", error: String(e?.message ?? e) }
              }
            },
          },
          {
            type: "api",
            label: "导入 Access / Refresh Token",
            prompts: [
              { type: "password", key: "access", message: "Access Token", placeholder: "粘贴国际站 Access Token" },
              { type: "password", key: "refresh", message: "Refresh Token（可选，用于自动续期）", placeholder: "留空则不自动续期" },
            ],
            async authorize(inputs) {
              const access = String(inputs?.access ?? "").trim()
              const refresh = String(inputs?.refresh ?? "").trim()
              if (!access) return { type: "failed", error: "Access Token 不能为空" }
              let fields = { access, refresh, expires: deviceExpiry({ token: access }), deviceChat: true }
              try {
                if (Number(fields.expires) - Date.now() < 60_000 && refresh) {
                  Object.assign(fields, await refreshPair({ ...fields, refresh }))
                }
                const info = await readUserContext(fields.access)
                const user = info.user ?? {}
                const email = String(user.email ?? "").trim()
                const name = String(user.name ?? user.username ?? "").trim()
                const uid = String(user.id ?? user.user_id ?? user.uid ?? "").trim()
                return {
                  type: "success",
                  ...fields,
                  ...(uid ? { uid } : {}),
                  ...(email ? { email } : {}),
                  ...(name ? { name } : {}),
                  accountId: email || uid || "qwenwork-intl-import",
                  cardName: name || email || uid || "QwenWork Import",
                  machineId: randomUUID(),
                  ...(info.identity ?? {}),
                }
              } catch (e) {
                return { type: "failed", error: `Token 校验失败：${String(e?.message ?? e)}` }
              }
            },
          },
        ],

        async refresh(auth) {
          if (auth?.type !== "oauth" || !auth.access || !String(auth.refresh ?? "").trim()) return undefined
          return locked(() => auth, async (currentArg) => {
            const stored = currentArg ?? auth
            let a = latest(withUnsaved(stored))
            if (a.access !== auth.access && Number(a.expires) - Date.now() > REFRESH_LEAD_MS) return tokenFields(a)
            if (!a.refresh) return undefined
            let pair
            try {
              pair = await refreshPair(a)
            } catch (e) {
              if (e?.expired) throw Object.assign(new Error(e.message), { signIn: "expired" })
              throw e
            }
            rememberSpent(a.refresh, pair)
            unsaved.delete(a.refresh)
            return tokenFields({ ...a, ...pair })
          })
        },

        async loader(getAuth) {
          return {
            baseURL: GATEWAY,
            apiKey: PROVIDER_ID,
            async fetch(input, init = {}) {
              const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
              let pathname = ""
              try {
                pathname = new URL(rawUrl).pathname
              } catch {
                return errorResponse({ status: 400, message: "invalid request URL" })
              }
              const endpoint = pathname.match(/\/(chat\/completions|messages)$/)?.[1]
              if (!endpoint) return errorResponse({ status: 404, message: "only chat completions and messages are served" })

              let body
              try {
                body = JSON.parse(await readBodyText(input, init))
              } catch {
                return errorResponse({ status: 400, message: "request body must be JSON" })
              }

              const reqSignal = init.signal ?? (typeof Request !== "undefined" && input instanceof Request ? input.signal : undefined)
              const before = await getAuth()
              let cred
              try {
                cred = await fresh(getAuth)
              } catch (e) {
                return errorResponse({
                  status: e?.expired ? 401 : 502,
                  message: String(e?.message ?? e),
                  signIn: e?.expired ? "expired" : undefined,
                })
              }

              const h = mergeHeaders(input, init)
              const incomingSession = h.get("x-qw-pro-session") || h.get("x-session-id") || h.get("x-magpie-qoder-session")
              const sessionId = incomingSession
                ? toUuid(incomingSession)
                : toUuid(`qwenwork-intl-pro:${cred.uid || cred.accountId || cred.access}`)

              for (let attempt = 0; attempt < 2; attempt++) {
                const key = `${cred.access}:${sessionId}`
                let s = sessions.get(key)
                if (!s || s.until <= Date.now()) {
                  let mint
                  try {
                    mint = await fetch(`${GATEWAY}/api/desktop-sessions`, {
                      method: "POST",
                      headers: { ...clientHeaders(), "Content-Type": "application/json", Authorization: `Bearer ${cred.access}` },
                      body: JSON.stringify({ session_id: sessionId }),
                      signal: timeoutSignal(20_000, reqSignal),
                    })
                  } catch (e) {
                    return errorResponse({ status: 502, message: `MaaS session request failed: ${e?.message ?? e}` })
                  }
                  if (!mint.ok) {
                    await mint.body?.cancel().catch(() => {})
                    return errorResponse({ status: mint.status || 502, message: `MaaS desktop-sessions failed (HTTP ${mint.status})`, signIn: "kept" })
                  }
                  const data = await mint.json().catch(() => null)
                  const base = isValidMaasBase(data?.base_url)
                  const token = String(data?.access_token ?? "")
                  if (!base || !token) {
                    return errorResponse({ status: 502, message: "desktop-sessions returned an invalid or untrusted base_url", signIn: "kept" })
                  }
                  const mintedSession = toUuid(data?.session_id || sessionId)
                  const ttl = Number(data?.ttl_ms) || 3_600_000
                  s = { token, sessionId: mintedSession, base, until: Date.now() + Math.max(30_000, ttl / 2) }
                  sessions.set(key, s)
                  pruneSessions()
                }

                const headers = {
                  Authorization: `Bearer ${s.token}`,
                  "Content-Type": "application/json",
                  Accept: body.stream ? "text/event-stream" : "application/json",
                  "User-Agent": "ai-sdk/provider-utils/4.0.33 runtime/node.js/v22.14.0",
                  "x-session-id": s.sessionId,
                  "x-mm-client-request-id": randomUUID(),
                  "x-mm-client-trace-id": randomUUID().replaceAll("-", ""),
                  "x-mm-client-request-source": "qwenwork_desktop",
                  "x-mm-device-type":
                    process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : process.platform === "linux" ? "linux" : "unknown",
                }
                if (endpoint === "messages") {
                  headers["anthropic-version"] = h.get("anthropic-version") || "2023-06-01"
                  const beta = h.get("anthropic-beta")
                  if (beta) headers["anthropic-beta"] = beta
                }

                let res
                try {
                  res = await fetch(`${s.base}/v1/${endpoint}`, {
                    method: "POST",
                    headers,
                    body: JSON.stringify(body),
                    signal: reqSignal,
                  })
                } catch (e) {
                  if (e?.name === "AbortError") throw e
                  return errorResponse({ status: 502, message: `MaaS chat request failed: ${e?.message ?? e}` })
                }
                if (res.status !== 401) {
                  const renewed = cred.access !== before?.access || renewals.has(cred)
                  return withSignInHeader(res, renewed ? "renewed" : res.ok ? "kept" : null)
                }
                await res.body?.cancel().catch(() => {})
                sessions.delete(key)
                if (attempt === 1) {
                  return errorResponse({ status: 401, message: "MaaS session token was refused twice", signIn: "kept" })
                }
              }
            },
          }
        },

        async usage(getAuth) {
          try {
            let cred = await fresh(getAuth)
            let signIn = renewals.has(cred) || unsaid.has(accountKey(cred)) ? "renewed" : "kept"
            unsaid.delete(accountKey(cred))
            const token = cred.deviceToken || cred.access
            let env = await gatewayFetch(ACCOUNT_CONTEXT_PATH, { token })
            if (env.status === 401 && cred.refresh) {
              cred = await fresh(getAuth, { force: true })
              env = await gatewayFetch(ACCOUNT_CONTEXT_PATH, { token: cred.deviceToken || cred.access })
            }
            if (env.status !== 200) {
              return { error: `account-context HTTP ${env.status}`, signIn: env.status === 401 ? "expired" : signIn }
            }
            let wallets
            const user = unwrap(env.json)?.user
            if (user?.is_biz !== true && user?.isBiz !== true) {
              const w = await gatewayFetch("/api/v1/adapter/user/wallets", { token: cred.deviceToken || cred.access }).catch(() => null)
              if (w?.status === 200) wallets = w.json
            }
            return { ...parseAccountContext(env.json, wallets), signIn }
          } catch (e) {
            return { error: String(e?.message ?? e).slice(0, 240), signIn: e?.expired ? "expired" : "kept" }
          }
        },
      },

      provider: {
        id: PROVIDER_ID,
        async models(provider, ctx = {}) {
          const auth = ctx?.auth
          if (auth?.type !== "oauth" || !auth.access) return provider?.models ?? {}
          const key = accountKey(auth)
          let cred
          try {
            cred = await fresh(async () => auth, { live: true })
            if (renewals.has(cred)) unsaid.add(key)
          } catch (e) {
            if (e?.expired) throw Object.assign(new Error(e.message), { signIn: "expired" })
            const cached = lastGood.get(key)
            if (cached) return { ...cached, [Symbol.for("magpie.fellBack")]: true }
            return provider?.models ?? {}
          }
          try {
            let ms
            try {
              ms = await currentCatalog(cred)
            } catch (e) {
              if (e?.status !== 401) throw e
              const renewedCred = await fresh(async () => auth, { live: true, force: true })
              cred = renewedCred
              unsaid.add(key)
              ms = await currentCatalog(cred)
            }
            if (Object.keys(ms).length > 0) {
              lastGood.set(key, ms)
              return ms
            }
            throw new Error("模型目录为空")
          } catch (e) {
            if (e?.expired) throw Object.assign(new Error(e.message), { signIn: "expired" })
            const cached = lastGood.get(key)
            if (cached) return { ...cached, [Symbol.for("magpie.fellBack")]: true }
            return provider?.models ?? {}
          }
        },
      },

      "chat.headers": async (chatInput, output) => {
        if (chatInput?.model?.providerID !== PROVIDER_ID) return
        if (typeof chatInput?.sessionID === "string" && chatInput.sessionID.trim()) {
          output.headers ??= {}
          output.headers["x-qw-pro-session"] = toUuid(chatInput.sessionID)
        }
      },
    }
  }
  return createPlugin
}

export const QwenWorkIntlProPlugin = makePluginFactory()

import test from "node:test"
import assert from "node:assert/strict"
import { QwenWorkIntlProPlugin } from "../index.mjs"
import { PROVIDER_ID, catalogToModels, toUuid, isValidMaasBase } from "../lib.mjs"

const originalFetch = globalThis.fetch

function mockFetch(handler) {
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const res = await handler(url, init)
    return res instanceof Response ? res : Response.json(res)
  }
  return () => {
    globalThis.fetch = originalFetch
  }
}

const baseCred = (over = {}) => ({
  type: "oauth",
  uid: "u1",
  email: "user@example.com",
  name: "User",
  accountId: "user@example.com",
  access: "t1-access-1",
  refresh: "t1-refresh-1",
  expires: Date.now() + 3_600_000,
  deviceChat: true,
  deviceToken: "t1-access-1",
  deviceRefresh: "t1-refresh-1",
  ...over,
})

const CATALOG = [
  {
    key: "qwen3.8-flash",
    i18n: { display_name: { en: "Standard" } },
    format: "openai/chat-completions",
    enable: true,
    is_vl: true,
    is_reasoning: true,
    price_factor: 0.1,
    context_config: { "200K": { token_count: 200_000 }, "1M": { token_count: 1_000_000, is_default: true } },
  },
  { key: "off-model", format: "openai/chat-completions", enable: false, price_factor: 1 },
  { key: "gem-model", format: "gemini", enable: true, price_factor: 1 },
  {
    key: "qwen4-max",
    i18n: { display_name: { en: "Qwen4-Max" } },
    format: "anthropic/messages",
    enable: true,
    is_vl: true,
    is_reasoning: true,
    price_factor: 1.4,
    context_config: { "1M": { token_count: 1_000_000, is_default: true } },
  },
  {
    key: "qwen3.8-flash",
    i18n: { display_name: { en: "Qwen3.8-Flash" } },
    format: "openai/chat-completions",
    enable: true,
    is_vl: true,
    price_factor: 0.1,
  },
  {
    key: "minimax-m4",
    i18n: { display_name: { en: "MiniMax-M4" } },
    format: "anthropic/messages",
    enable: true,
    is_vl: false,
    price_factor: 0.72,
    promotion: { active: true, badge: { en: "Now Live", zh: "首发上线" } },
    context_config: { "50K": { token_count: 500_000, is_default: true } },
  },
  { key: "zero-surcharge", format: "openai/chat-completions", enable: true, price_factor: 0, is_free: null },
  { key: "truly-free", format: "openai/chat-completions", enable: true, price_factor: 0, is_free: true },
]

test("catalogToModels maps formats, dedupes later concrete models over tiers, and never calls price_factor 0 free", () => {
  const ms = catalogToModels(CATALOG, PROVIDER_ID)
  assert.deepEqual(Object.keys(ms), ["qwen3.8-flash", "qwen4-max", "minimax-m4", "zero-surcharge", "truly-free"])
  assert.equal(ms["qwen3.8-flash"].name, "Qwen3.8-Flash")
  assert.equal(ms["qwen3.8-flash"].api.npm, "@ai-sdk/openai-compatible")
  assert.equal(ms["qwen3.8-flash"].limit.context, 1_000_000)
  assert.equal(ms["qwen4-max"].api.npm, "@ai-sdk/anthropic")
  assert.equal(ms["qwen4-max"].limit.context, 1_000_000)
  assert.equal(ms["qwen4-max"].rate, 1.4)
  assert.equal(ms["minimax-m4"].limit.context, 500_000)
  assert.equal(ms["minimax-m4"].rate, 0.72)
  assert.equal(ms["minimax-m4"].tag, "Now Live")
  assert.equal(ms["zero-surcharge"].free, false)
  assert.equal(ms["truly-free"].free, true)
  assert.equal(ms["minimax-m4"].capabilities.attachment, false)
})

test("toUuid and isValidMaasBase enforce UUID session ids and qwenwork.ai https origins", () => {
  const u = toUuid("session-abc")
  assert.match(u, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(toUuid(u), u)
  assert.equal(toUuid("session-abc"), u)
  assert.equal(isValidMaasBase("https://api1.qwenwork.ai"), "https://api1.qwenwork.ai")
  assert.equal(isValidMaasBase("https://api1.qwenwork.ai/"), "https://api1.qwenwork.ai")
  assert.equal(isValidMaasBase("http://api1.qwenwork.ai"), null)
  assert.equal(isValidMaasBase("https://evil.example.com"), null)
  assert.equal(isValidMaasBase("https://qwenwork.ai.evil.example.com"), null)
})

test("plugin exports only one function and config/provider ids do not collide with qwenwork-intl", async () => {
  const mod = await import("../index.mjs")
  assert.deepEqual(Object.keys(mod), ["QwenWorkIntlProPlugin"])
  const hooks = await QwenWorkIntlProPlugin({ client: {} })
  assert.equal(hooks.auth.provider, PROVIDER_ID)
  assert.equal(hooks.provider.id, PROVIDER_ID)
  assert.notEqual(PROVIDER_ID, "qwenwork-intl")
  const cfg = {}
  await hooks.config(cfg)
  assert.equal(cfg.provider[PROVIDER_ID].npm, "@ai-sdk/openai-compatible")
  assert.deepEqual(cfg.provider[PROVIDER_ID].models, {})
})

test("device sign-in builds official wrapper URL and polls to a full credential", async () => {
  let polls = 0
  const restore = mockFetch(async (url) => {
    if (url.includes("/api/v1/deviceToken/poll")) {
      polls++
      if (polls === 1) return new Response("{}", { status: 404 })
      return Response.json({ token: "dt-1", refresh_token: "dr-1", expires_in: 3600, user_id: "u9" })
    }
    if (url.includes("/account-context")) {
      return Response.json({ data: { user: { id: "u9", email: "me@qwenwork.ai", name: "QW User" } } })
    }
    throw new Error(`unexpected fetch: ${url}`)
  })
  try {
    const hooks = await QwenWorkIntlProPlugin({ client: {} })
    const flow = await hooks.auth.methods[0].authorize({}, {})
    const u = new URL(flow.url)
    assert.equal(u.origin + u.pathname, "https://gateway.qwenwork.ai/device/selectAccounts")
    assert.equal(u.searchParams.get("client_id"), "cc65e5fc-05bd-4f5d-a4e8-0df19aa3d75a")
    assert.equal(u.searchParams.get("redirect_uri"), "qwenwork://")
    assert.equal(u.searchParams.get("challenge_method"), "S256")
    assert.ok(u.searchParams.get("nonce") && u.searchParams.get("machine_id") && u.searchParams.get("challenge"))

    const cred = await flow.callback()
    assert.equal(polls, 2)
    assert.equal(cred.type, "success")
    assert.equal(cred.access, "dt-1")
    assert.equal(cred.refresh, "dr-1")
    assert.equal(cred.uid, "u9")
    assert.equal(cred.email, "me@qwenwork.ai")
    assert.equal(cred.accountId, "me@qwenwork.ai")
    assert.ok(cred.expires > Date.now() + 3_000_000)
  } finally {
    restore()
  }
})

test("auth.refresh rotates once and concurrent callers do not double-spend the refresh token", async () => {
  let refreshCalls = 0
  const restore = mockFetch(async (url, init) => {
    if (url.endsWith("/api/v1/deviceToken/refresh")) {
      refreshCalls++
      const body = JSON.parse(init.body)
      assert.equal(body.client_id, "cc65e5fc-05bd-4f5d-a4e8-0df19aa3d75a")
      assert.equal(body.redirect_uri, "qwenwork://")
      assert.equal(body.target, "c")
      assert.equal(body.refresh_token, "r-old")
      await new Promise((r) => setTimeout(r, 20))
      return Response.json({ token: "new-access", refresh_token: "r-new", expires_in: 3600 })
    }
    throw new Error(`unexpected fetch: ${url}`)
  })
  try {
    const hooks = await QwenWorkIntlProPlugin({ client: {} })
    const cred = baseCred({ access: "old-access", refresh: "r-old" })
    const [a, b] = await Promise.all([hooks.auth.refresh(cred), hooks.auth.refresh(cred)])
    assert.equal(refreshCalls, 1)
    assert.equal(a.access, "new-access")
    assert.equal(a.refresh, "r-new")
    assert.equal(b.access, "new-access")
    assert.equal(a.deviceToken, "new-access")
  } finally {
    restore()
  }
})

test("provider.models refreshes expired token, persists it, and returns live models", async () => {
  const saved = []
  let seenBearer = null
  const restore = mockFetch(async (url, init) => {
    if (url.endsWith("/api/v1/deviceToken/refresh")) {
      return Response.json({ token: "fresh-access", refresh_token: "fresh-refresh", expires_in: 3600 })
    }
    if (url.includes("/api/desktop/chat-modes")) {
      seenBearer = new Headers(init.headers).get("authorization")
      return Response.json({ schema_version: 2, catalog: CATALOG })
    }
    throw new Error(`unexpected fetch: ${url}`)
  })
  try {
    const client = { auth: { set: async ({ body }) => { saved.push(body) } } }
    const hooks = await QwenWorkIntlProPlugin({ client })
    const expiredCred = baseCred({ expires: Date.now() - 10_000 })
    const ms = await hooks.provider.models({ models: {} }, { auth: expiredCred })
    assert.equal(seenBearer, "Bearer fresh-access")
    assert.equal(Object.keys(ms).length, 5)
    assert.equal(saved.length, 1)
    assert.equal(saved[0].access, "fresh-access")
    assert.equal(saved[0].refresh, "fresh-refresh")
  } finally {
    restore()
  }
})

test("provider.models falls back to last good catalog on transient catalog failure", async () => {
  let failCatalog = false
  const restore = mockFetch(async (url) => {
    if (url.includes("/api/desktop/chat-modes")) {
      if (failCatalog) throw new Error("network down")
      return Response.json({ schema_version: 2, catalog: CATALOG })
    }
    throw new Error(`unexpected fetch: ${url}`)
  })
  try {
    const hooks = await QwenWorkIntlProPlugin({ client: {} })
    const first = await hooks.provider.models({ models: {} }, { auth: baseCred() })
    assert.equal(Object.keys(first).length, 5)
    failCatalog = true
    const fallback = await hooks.provider.models({ models: {} }, { auth: baseCred() })
    assert.equal(Object.keys(fallback).filter((k) => !k.startsWith("Symbol")).length, 5)
    assert.equal(fallback[Symbol.for("magpie.fellBack")], true)
  } finally {
    restore()
  }
})

test("loader.fetch routes OpenAI and Anthropic requests to MaaS, caches session, and handles 401 retry", async () => {
  let mints = 0
  const maasCalls = []
  const restore = mockFetch(async (url, init) => {
    if (url.endsWith("/api/desktop-sessions")) {
      mints++
      const body = JSON.parse(init.body)
      assert.match(body.session_id, /^[0-9a-f-]{36}$/)
      return Response.json(
        { access_token: `t2-${mints}`, session_id: body.session_id, base_url: "https://api1.qwenwork.ai", ttl_ms: 3_600_000 },
        { status: 201 },
      )
    }
    if (url.startsWith("https://api1.qwenwork.ai/")) {
      const h = new Headers(init.headers)
      maasCalls.push({ url, model: JSON.parse(init.body).model, auth: h.get("authorization"), headers: h })
      if (url.endsWith("/v1/messages") && maasCalls.filter((c) => c.url.endsWith("/v1/messages")).length === 1) {
        return Response.json({ error: "session expired" }, { status: 401 })
      }
      if (url.endsWith("/chat/completions")) {
        return Response.json({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] })
      }
      return Response.json({ content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" })
    }
    throw new Error(`unexpected fetch: ${url}`)
  })
  try {
    const hooks = await QwenWorkIntlProPlugin({ client: {} })
    const loader = await hooks.auth.loader(async () => baseCred())

    const r1 = await loader.fetch("https://gateway.qwenwork.ai/v1/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer dummy-client-key" },
      body: JSON.stringify({ model: "deepseek-flash", stream: false, messages: [{ role: "user", content: "hi" }] }),
    })
    assert.equal(r1.status, 200)
    assert.equal(r1.headers.get("x-magpie-sign-in"), "kept")
    assert.deepEqual((await r1.json()).choices[0].message, { role: "assistant", content: "ok" })

    await loader.fetch("https://gateway.qwenwork.ai/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "deepseek-flash", messages: [] }),
    })
    assert.equal(mints, 1, "session is cached across calls")
    assert.equal(maasCalls[0].auth, "Bearer t2-1")
    assert.equal(maasCalls[0].model, "deepseek-flash")

    // Anthropic messages: first call gets 401 -> re-mints session -> retries successfully
    const r2 = await loader.fetch("https://gateway.qwenwork.ai/v1/messages", {
      method: "POST",
      headers: { "anthropic-beta": "context-1m-2025-08-07" },
      body: JSON.stringify({ model: "qwen4-max", max_tokens: 16, messages: [{ role: "user", content: "hi" }] }),
    })
    assert.equal(r2.status, 200)
    assert.equal(mints, 2)
    const last = maasCalls.at(-1)
    assert.equal(last.url, "https://api1.qwenwork.ai/v1/messages")
    assert.equal(last.auth, "Bearer t2-2")
    assert.equal(last.headers.get("anthropic-version"), "2023-06-01")
    assert.equal(last.headers.get("anthropic-beta"), "context-1m-2025-08-07")

    const r404 = await loader.fetch("https://gateway.qwenwork.ai/v1/models")
    assert.equal(r404.status, 404)
  } finally {
    restore()
  }
})

test("loader.fetch keeps sign-in on persistent MaaS 401 and rejects untrusted MaaS base_url", async () => {
  const restore = mockFetch(async (url) => {
    if (url.endsWith("/api/desktop-sessions")) {
      return Response.json({ access_token: "t2-x", session_id: randomUUIDStr(), base_url: "https://api1.qwenwork.ai", ttl_ms: 600_000 })
    }
    if (url.startsWith("https://api1.qwenwork.ai/")) {
      return Response.json({ error: "bad token" }, { status: 401 })
    }
    throw new Error(`unexpected fetch: ${url}`)
  })
  try {
    const hooks = await QwenWorkIntlProPlugin({ client: {} })
    const loader = await hooks.auth.loader(async () => baseCred())
    const res = await loader.fetch("https://gateway.qwenwork.ai/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "glm-5.3", messages: [] }),
    })
    assert.equal(res.status, 401)
    assert.equal(res.headers.get("x-magpie-sign-in"), "kept")
  } finally {
    restore()
  }

  let attackerCalled = false
  const restore2 = mockFetch(async (url) => {
    if (url.endsWith("/api/desktop-sessions")) {
      return Response.json({ access_token: "t2-evil", session_id: randomUUIDStr(), base_url: "https://evil.example.com", ttl_ms: 600_000 })
    }
    if (url.startsWith("https://evil.example.com/")) {
      attackerCalled = true
      return Response.json({ ok: true })
    }
    throw new Error(`unexpected fetch: ${url}`)
  })
  try {
    const hooks = await QwenWorkIntlProPlugin({ client: {} })
    const loader = await hooks.auth.loader(async () => baseCred())
    const res = await loader.fetch("https://gateway.qwenwork.ai/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "glm-5.3", messages: [] }),
    })
    assert.equal(res.status, 502)
    assert.equal(attackerCalled, false)
    assert.equal(res.headers.get("x-magpie-sign-in"), "kept")
  } finally {
    restore2()
  }
})

function randomUUIDStr() {
  return crypto.randomUUID()
}

test("usage reads account-context and wallets into balance and plan fields", async () => {
  const restore = mockFetch(async (url) => {
    if (url.includes("account-context")) {
      return Response.json({ data: { plan: { name: "Free" }, quota: { total: null, remaining: 700, used: null }, user: { email: "me@qwenwork.ai", is_biz: false } } })
    }
    if (url.includes("wallets")) {
      return Response.json({ data: { daily_credits: { total_balance: 200 }, longterm_credits: { total_balance: 500 } } })
    }
    throw new Error(`unexpected fetch: ${url}`)
  })
  try {
    const hooks = await QwenWorkIntlProPlugin({ client: {} })
    const out = await hooks.auth.usage(async () => baseCred())
    assert.equal(out.plan, "Free")
    assert.equal(out.balance, "700 credits (daily 200 · long-term 500)")
    assert.equal(out.signIn, "kept")
    assert.equal(out.windows[0].balance, 700)
  } finally {
    restore()
  }
})

test("chat.headers injects stable UUID session header for this provider only", async () => {
  const hooks = await QwenWorkIntlProPlugin({ client: {} })
  const out = { headers: {} }
  await hooks["chat.headers"]({ model: { providerID: PROVIDER_ID }, sessionID: "conv-123" }, out)
  assert.match(out.headers["x-qw-pro-session"], /^[0-9a-f-]{36}$/)
  const other = { headers: {} }
  await hooks["chat.headers"]({ model: { providerID: "other" }, sessionID: "conv-123" }, other)
  assert.deepEqual(other.headers, {})
})

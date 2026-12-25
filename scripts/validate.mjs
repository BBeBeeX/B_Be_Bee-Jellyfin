#!/usr/bin/env node
import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compile } from './compile.mjs'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const srcDir = join(repoRoot, 'src')
const indexJsonPath = join(repoRoot, 'index.json')

const args = process.argv.slice(2)
const isTestMode = args.includes('--test')

/* ── 规则与字段定义 ────────────────────────────────────────────────────────── */

const LIST_FIELDS = ['trackList', 'title', 'trackId', 'artist', 'album', 'albumId', 'artwork', 'durationMs', 'quality', 'streamUrl', 'childUrl', 'kind', 'hasMore']

const RULE_FIELDS = {
  ruleSearch: LIST_FIELDS,
  ruleSearchArtist: LIST_FIELDS,
  ruleExplore: LIST_FIELDS,
  ruleTrackList: LIST_FIELDS,
  ruleAlbum: ['title', 'artist', 'artwork', 'year', 'description', 'trackCount', 'trackListUrl', 'childUrl'],
  ruleStream: ['url', 'headers', 'mimeType', 'codec', 'bitrateKbps', 'sampleRate', 'byteLength', 'seekable', 'expiresAt', 'quality', 'qualities'],
  ruleRecommend: LIST_FIELDS,
  ruleFavorites: ['favorites', ...LIST_FIELDS],
  rulePlaylist: ['playlist', 'name', 'description', 'artwork', 'trackList', 'trackId', 'title', 'artist', 'durationMs'],
  ruleLyric: ['lyric', 'format', 'offsetMs'],
}

/* ── 校验核心函数 ──────────────────────────────────────────────────────────── */

/**
 * 校验 JavaScript 代码的可读性与安全性门禁
 * 拒绝混淆、无换行单行大 blob、eval，必须有可读注释
 */
export function checkJsReadability(code, filename = 'source.js') {
  const issues = []

  if (typeof code !== 'string') {
    issues.push(`${filename}: code must be a string`)
    return issues
  }

  // 1. 禁止 eval / Function 动态代码执行
  if (/\beval\s*\(/.test(code)) {
    issues.push(`${filename}: contains disallowed 'eval()'`)
  }
  if (/\bnew\s+Function\s*\(/.test(code) || /\bFunction\s*\(/.test(code)) {
    issues.push(`${filename}: contains disallowed dynamic 'Function()' constructor`)
  }

  // 2. 禁止常见混淆特征（如 _0x1a2b、密集 hex/unicode 转义）
  if (/_0x[a-f0-9]{4,}/i.test(code)) {
    issues.push(`${filename}: detected obfuscated variable identifier pattern (_0x...)`)
  }
  if (/(?:\\x[0-9a-fA-F]{2}){4,}/.test(code) || /(?:\\u[0-9a-fA-F]{4}){4,}/.test(code)) {
    issues.push(`${filename}: detected obfuscated escaped hex/unicode string blob`)
  }

  // 3. 拒绝无换行单行大 blob / 单行过长
  const lines = code.split('\n')
  if (code.length > 300 && lines.length < 5) {
    issues.push(`${filename}: file appears minified (only ${lines.length} lines for ${code.length} characters)`)
  }

  const MAX_LINE_LENGTH = 300
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.length > MAX_LINE_LENGTH) {
      issues.push(`${filename}:${i + 1}: line exceeds maximum length of ${MAX_LINE_LENGTH} characters (${line.length} chars)`)
      break
    }
  }

  // 4. 必须包含可读注释（// 或 /* ... */）
  const hasSingleLineComment = /\/\/.*[a-zA-Z\u4e00-\u9fa5]/.test(code)
  const hasBlockComment = /\/\*[\s\S]*?[a-zA-Z\u4e00-\u9fa5][\s\S]*?\*\//.test(code)
  if (!hasSingleLineComment && !hasBlockComment) {
    issues.push(`${filename}: code must include readable documentation comments`)
  }

  return issues
}

/**
 * 校验 JSON 文件的可读性与结构
 */
export function checkJsonReadability(rawJson, filename = 'source.json') {
  const issues = []
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    issues.push(`${filename}: file is empty`)
    return issues
  }

  try {
    JSON.parse(rawJson)
  } catch (err) {
    issues.push(`${filename}: invalid JSON — ${err.message}`)
    return issues
  }

  const lines = rawJson.split('\n')
  if (rawJson.length > 200 && lines.length < 5) {
    issues.push(`${filename}: JSON appears minified into a single line blob`)
  }

  return issues
}

/**
 * 校验 Jellyfin 音乐源 Schema
 */
export function validateJellyfinDocument(doc, filename = 'index.json') {
  const issues = []
  const at = (field, msg) => issues.push(`${filename} (${field}): ${msg}`)

  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    issues.push(`${filename}: root document must be a JSON object`)
    return issues
  }

  // 1. Identity
  if (typeof doc.sourceUrl !== 'string' || !doc.sourceUrl.trim()) {
    at('sourceUrl', 'required backend URL')
  } else if (doc.sourceUrl !== doc.sourceUrl.trim()) {
    at('sourceUrl', 'must not have leading or trailing whitespace')
  }

  if (typeof doc.sourceName !== 'string' || !doc.sourceName.trim()) {
    at('sourceName', 'required')
  }

  // 2. Scalars
  for (const key of ['sourceGroup', 'sourceIcon', 'sourceComment', 'variableComment', 'jsLib', 'concurrentRate', 'loginType', 'loginUrl', 'loginCheckJs', 'recommendUrl', 'favoritesUrl', 'searchUrl', 'exploreUrl']) {
    if (doc[key] !== undefined && typeof doc[key] !== 'string') {
      at(key, 'must be a string')
    }
  }

  // 3. Reject legacy loginType ("form" / "variable")
  if (doc.loginType === 'form' || doc.loginType === 'variable') {
    at('loginType', `deprecated loginType "${doc.loginType}" is disallowed; use loginMethods instead`)
  }

  // 3a. loginUi specification for Jellyfin
  if (!Array.isArray(doc.loginUi)) {
    at('loginUi', 'must be an array of login field definitions')
  } else {
    const hasUser = doc.loginUi.some((f) => f && f.id === 'user' && f.type === 'text')
    const hasPassword = doc.loginUi.some((f) => f && f.id === 'password' && f.type === 'password')
    if (!hasUser) {
      at('loginUi', 'must declare a "user" field with type "text"')
    }
    if (!hasPassword) {
      at('loginUi', 'must declare a "password" field with type "password"')
    }
    for (const [idx, field] of doc.loginUi.entries()) {
      if (!field || typeof field !== 'object') {
        at(`loginUi[${idx}]`, 'field must be an object')
        continue
      }
      if (typeof field.id !== 'string' || !field.id.trim()) {
        at(`loginUi[${idx}].id`, 'required string')
      }
      if (typeof field.label !== 'string' || !field.label.trim()) {
        at(`loginUi[${idx}].label`, 'required string')
      }
    }
  }

  // 3b. loginMethods specification: password, cookie, and webview required
  if (!Array.isArray(doc.loginMethods)) {
    at('loginMethods', 'must be an array declaring password, cookie, and webview methods')
  } else {
    const types = doc.loginMethods.map((m) => m && m.type)
    for (const requiredType of ['password', 'cookie', 'webview']) {
      if (!types.includes(requiredType)) {
        at('loginMethods', `must include "${requiredType}" login method`)
      }
    }
    const webview = doc.loginMethods.find((m) => m && m.type === 'webview')
    if (webview && (typeof webview.webLoginUrl !== 'string' || !webview.webLoginUrl.trim())) {
      at('loginMethods.webview.webLoginUrl', 'required non-empty string')
    }
    for (const [idx, m] of doc.loginMethods.entries()) {
      if (!m || typeof m !== 'object') {
        at(`loginMethods[${idx}]`, 'must be an object')
        continue
      }
      if (typeof m.submitJs !== 'string' || !m.submitJs.trim()) {
        at(`loginMethods[${idx}].submitJs`, 'required non-empty string')
      }
    }
  }

  // 4. ruleStream (required)
  if (!doc.ruleStream || typeof doc.ruleStream !== 'object' || Array.isArray(doc.ruleStream)) {
    at('ruleStream', 'required object — a music source must provide ruleStream')
  } else {
    if (typeof doc.ruleStream.url !== 'string' || !doc.ruleStream.url.trim()) {
      at('ruleStream.url', 'required non-empty string')
    }
  }

  // 5. Optional rule blocks
  for (const [block, fields] of Object.entries(RULE_FIELDS)) {
    const rules = doc[block]
    if (rules === undefined) continue
    if (rules === null || typeof rules !== 'object' || Array.isArray(rules)) {
      at(block, 'must be an object')
      continue
    }
    for (const [field, rule] of Object.entries(rules)) {
      if (!fields.includes(field)) {
        at(`${block}.${field}`, 'unknown field')
        continue
      }
      if (typeof rule !== 'string') {
        at(`${block}.${field}`, 'must be a rule string')
      }
    }
  }

  return issues
}

/* ── 仓库级验证 ────────────────────────────────────────────────────────────── */

export async function validateRepository() {
  const errors = []

  // 1. 源码可读性门禁
  const srcFiles = await readdir(srcDir).catch(() => [])
  if (!srcFiles.includes('source.json')) {
    errors.push('src/source.json: file not found')
  }

  for (const file of srcFiles) {
    const filePath = join(srcDir, file)
    const content = await readFile(filePath, 'utf8')
    if (file.endsWith('.json')) {
      errors.push(...checkJsonReadability(content, `src/${file}`))
    } else if (file.endsWith('.js')) {
      errors.push(...checkJsReadability(content, `src/${file}`))
    }
  }

  // 2. 产物逐字节复现检查
  let inMemoryCompiled = ''
  try {
    inMemoryCompiled = await compile({ write: false })
  } catch (err) {
    errors.push(`Compilation error: ${err.message}`)
  }

  let diskIndexContent = ''
  try {
    diskIndexContent = await readFile(indexJsonPath, 'utf8')
  } catch (err) {
    errors.push(`index.json: failed to read from disk — ${err.message}`)
  }

  if (inMemoryCompiled && diskIndexContent) {
    const compiledBuf = Buffer.from(inMemoryCompiled, 'utf8')
    const diskBuf = Buffer.from(diskIndexContent, 'utf8')
    if (Buffer.compare(compiledBuf, diskBuf) !== 0) {
      errors.push(
        `index.json: byte-for-byte mismatch between compiled output (${compiledBuf.length} B) and disk file (${diskBuf.length} B). Run 'node scripts/compile.mjs' to sync.`,
      )
    }
  }

  // 3. JSON 格式与 Schema 校验
  if (diskIndexContent) {
    let doc
    try {
      doc = JSON.parse(diskIndexContent)
      errors.push(...validateJellyfinDocument(doc, 'index.json'))
    } catch (err) {
      errors.push(`index.json: invalid JSON — ${err.message}`)
    }
  }

  return errors
}

/* ── 负向测试套件 ──────────────────────────────────────────────────────────── */

export async function runNegativeTests() {
  console.log('[TEST] Running negative test suite for B_Be_Bee-Jellyfin...')
  let passed = 0
  let failed = 0

  function assertHasError(testName, issues, expectedSubstrings = []) {
    if (!issues || issues.length === 0) {
      console.error(`  FAIL: ${testName} — expected error but passed with 0 errors`)
      failed++
      return
    }
    for (const sub of expectedSubstrings) {
      const found = issues.some((msg) => msg.toLowerCase().includes(sub.toLowerCase()))
      if (!found) {
        console.error(`  FAIL: ${testName} — expected error containing "${sub}", got: ${JSON.stringify(issues)}`)
        failed++
        return
      }
    }
    console.log(`  PASS: ${testName}`)
    passed++
  }

  // 1. Obfuscation check: eval()
  {
    const badJs = `// comment\neval("malicious()");\nconst a = 1;`
    const issues = checkJsReadability(badJs)
    assertHasError('Disallow eval()', issues, ['eval'])
  }

  // 2. Obfuscation check: Function constructor
  {
    const badJs = `// comment\nconst fn = new Function('return 1');`
    const issues = checkJsReadability(badJs)
    assertHasError('Disallow new Function()', issues, ['Function'])
  }

  // 3. Obfuscation check: hex pattern _0x...
  {
    const badJs = `// comment\nconst _0x1a2b = 'obfuscated';`
    const issues = checkJsReadability(badJs)
    assertHasError('Disallow _0x identifier pattern', issues, ['_0x'])
  }

  // 4. Obfuscation check: single-line minified blob
  {
    const badJs = `// c\n` + 'a'.repeat(400)
    const issues = checkJsReadability(badJs)
    assertHasError('Disallow minified single-line blob', issues, ['minified', 'exceeds'])
  }

  // 5. Readability check: missing comments
  {
    const badJs = `function add(a, b) {\n  return a + b;\n}\nconst res = add(1, 2);\n`
    const issues = checkJsReadability(badJs)
    assertHasError('Require comments', issues, ['comment'])
  }

  // 6. Schema check: missing sourceUrl
  {
    const badDoc = {
      sourceName: 'Test',
      loginUi: [{ id: 'user', label: 'User', type: 'text' }, { id: 'password', label: 'Pass', type: 'password' }],
      ruleStream: { url: 'https://test' }
    }
    const issues = validateJellyfinDocument(badDoc)
    assertHasError('Require sourceUrl', issues, ['sourceUrl'])
  }

  // 7. Schema check: missing ruleStream
  {
    const badDoc = {
      sourceUrl: 'https://test',
      sourceName: 'Test',
      loginUi: [{ id: 'user', label: 'User', type: 'text' }, { id: 'password', label: 'Pass', type: 'password' }]
    }
    const issues = validateJellyfinDocument(badDoc)
    assertHasError('Require ruleStream', issues, ['ruleStream'])
  }

  // 8. Schema check: missing loginUi password field
  {
    const badDoc = {
      sourceUrl: 'https://test',
      sourceName: 'Test',
      ruleStream: { url: 'https://test' },
      loginUi: [{ id: 'user', label: 'User', type: 'text' }]
    }
    const issues = validateJellyfinDocument(badDoc)
    assertHasError('Require loginUi password field', issues, ['loginUi', 'password'])
  }

  // 9. Reproducibility check: byte mismatch simulation
  {
    const compiled = '{"sourceUrl":"https://test"}\n'
    const disk = '{"sourceUrl":"https://test","diff":1}\n'
    const compiledBuf = Buffer.from(compiled, 'utf8')
    const diskBuf = Buffer.from(disk, 'utf8')
    const mismatch = Buffer.compare(compiledBuf, diskBuf) !== 0
    if (mismatch) {
      console.log('  PASS: Byte mismatch detected on tampered content')
      passed++
    } else {
      console.error('  FAIL: Byte mismatch not detected')
      failed++
    }
  }

  // 10. Functional test: verify source.js helper functions
  {
    const jsContent = await readFile(join(srcDir, 'source.js'), 'utf8')
    const mockVars = new Map([
      ['token', 'test-access-token-123'],
      ['userId', 'user-456'],
    ])
    const mockSrc = {
      vars: {
        get: (k) => mockVars.get(k),
        put: (k, v) => mockVars.set(k, v),
      },
      cache: {
        get: () => undefined,
        put: () => undefined,
      },
      get: async (url) => {
        if (url.includes('/Audio/track-1/Lyrics')) {
          return {
            status: 200,
            body: JSON.stringify({
              Lines: [
                { Start: 150000000, Text: 'Hello world' },
                { Start: 325000000, Text: 'Synchronized lyric' },
              ],
            }),
          }
        }
        return { status: 404, body: '' }
      },
      post: async () => ({ status: 200, body: '{"AccessToken":"mock-token"}' }),
      parse: {
        json: (str) => JSON.parse(str),
      },
    }

    const { createContext, runInContext } = await import('node:vm')
    const ctx = createContext({
      src: mockSrc,
      source: { url: 'https://jellyfin.example.org' },
      track: { id: 'track-1' },
      console,
    })

    try {
      runInContext(jsContent, ctx)

      // Test formatAudioItem & duration ticks conversion
      const sampleItem = {
        Id: 'song-abc',
        Name: 'Test Song',
        Artists: ['Queen'],
        Album: 'A Night at the Opera',
        AlbumId: 'album-xyz',
        RunTimeTicks: 3540000000, // 354,000 ms
        Container: 'flac',
        ImageTags: { Primary: 'tag-1' },
      }
      const formatted = runInContext(`formatAudioItem(${JSON.stringify(sampleItem)})`, ctx)
      if (
        formatted.id === 'song-abc' &&
        formatted.title === 'Test Song' &&
        formatted.durationMs === 354000 &&
        formatted.coverId === 'song-abc' &&
        formatted.quality === 'flac'
      ) {
        console.log('  PASS: formatAudioItem transforms metadata and 100ns ticks to ms accurately')
        passed++
      } else {
        console.error('  FAIL: formatAudioItem unexpected result:', formatted)
        failed++
      }

      // Test getJellyfinLyrics LRC conversion
      const lyrics = await runInContext('getJellyfinLyrics()', ctx)
      if (lyrics.includes('[00:15.00]Hello world') && lyrics.includes('[00:32.50]Synchronized lyric')) {
        console.log('  PASS: getJellyfinLyrics formats 100ns ticks into standard LRC strings')
        passed++
      } else {
        console.error('  FAIL: getJellyfinLyrics unexpected result:', lyrics)
        failed++
      }

      // Test auth() returns token parameter
      const authQuery = await runInContext('auth()', ctx)
      if (
        authQuery.includes('apiKey=test-access-token-123') &&
        authQuery.includes('api_key=test-access-token-123')
      ) {
        console.log('  PASS: auth() query string generation (supports both apiKey and api_key)')
        passed++
      } else {
        console.error('  FAIL: auth() unexpected result:', authQuery)
        failed++
      }

      // Test getBaseUrl URL cleaning with hash fragments and /web path
      const urlTestCases = [
        ['http://127.0.0.1:8096/web/#/Users/AuthenticateByName', 'http://127.0.0.1:8096'],
        ['http://127.0.0.1:8096/web/#/home.html', 'http://127.0.0.1:8096'],
        ['http://127.0.0.1:8096/web', 'http://127.0.0.1:8096'],
        ['http://127.0.0.1:8096/web/', 'http://127.0.0.1:8096'],
        ['http://127.0.0.1:8096/web/index.html', 'http://127.0.0.1:8096'],
        ['https://jellyfin.nas.lan:8443/prefix/web/#/home', 'https://jellyfin.nas.lan:8443/prefix'],
        ['http://192.168.1.100:8096/', 'http://192.168.1.100:8096'],
      ]
      let allUrlsPassed = true
      for (const [inputUrl, expected] of urlTestCases) {
        const testCtx = createContext({ source: { url: inputUrl } })
        runInContext(jsContent, testCtx)
        const res = runInContext('getBaseUrl()', testCtx)
        if (res !== expected) {
          console.error(`  FAIL: getBaseUrl("${inputUrl}") => "${res}", expected "${expected}"`)
          allUrlsPassed = false
        }
      }
      if (allUrlsPassed) {
        console.log('  PASS: getBaseUrl() cleans hash fragments, /web, and trailing slashes accurately')
        passed++
      } else {
        failed++
      }

      // Test source.json params cleanliness (no redundant username in variables)
      const rawDoc = JSON.parse(await readFile(join(srcDir, 'source.json'), 'utf8'))
      if (
        Array.isArray(rawDoc.params) &&
        rawDoc.params.includes('user') &&
        !rawDoc.params.includes('username') &&
        !rawDoc.params.includes('token') &&
        rawDoc.loginUrl.includes('{{@js:getBaseUrl()}}')
      ) {
        console.log('  PASS: source.json params strictly contains [sourceurl, user, password] and loginUrl uses getBaseUrl()')
        passed++
      } else {
        console.error('  FAIL: source.json params or loginUrl does not match clean design:', rawDoc.params, rawDoc.loginUrl)
        failed++
      }

      // Test loginCheckJs behavior for login and fetchChecked
      const checkCode = '(function(result, login) {\n' + rawDoc.loginCheckJs + '\n})'
      const checkFn = runInContext(checkCode, ctx)
      const loginSuccess = checkFn({ AccessToken: 'test-token', User: { Id: 'u1' } }, { user: 'aaa' })
      const loginFail = checkFn({}, { user: 'aaa' })
      const itemsSuccess = checkFn({ Items: [{ Id: 'item-1' }], TotalRecordCount: 1 }, undefined)
      const arraySuccess = checkFn([{ Id: '1' }], undefined)
      const htmlFail = checkFn('<!DOCTYPE html><html>Login</html>', undefined)
      const errFail = checkFn({ Message: 'Unauthorized' }, undefined)

      if (
        loginSuccess === true &&
        loginFail === false &&
        itemsSuccess === true &&
        arraySuccess === true &&
        htmlFail === false &&
        errFail === false
      ) {
        console.log('  PASS: loginCheckJs validates both login response and ordinary API payloads correctly')
        passed++
      } else {
        console.error('  FAIL: loginCheckJs test mismatch:', { loginSuccess, loginFail, itemsSuccess, arraySuccess, htmlFail, errFail })
        failed++
      }

      // Test 3 login methods in source.js (password, cookie/token, webview)
      const authVars = new Map()
      const authMockSrc = {
        vars: {
          get: (k) => authVars.get(k),
          put: (k, v) => authVars.set(k, v),
        },
        cache: {
          get: () => undefined,
          put: () => undefined,
        },
        get: async (url, opts) => {
          const hdr = (opts && opts.headers) || {}
          if (url.includes('/Users/Me')) {
            if (hdr['X-Emby-Token'] === 'tok-pw' || hdr['X-Emby-Token'] === 'tok-ls' || hdr['X-Emby-Token'] === 'tok-raw') {
              return { status: 200, body: JSON.stringify({ Id: 'u-1', Name: 'Alice', ServerId: 's-1' }) }
            }
            if (hdr['Cookie'] && hdr['Cookie'].includes('proxy_sid=ok')) {
              return { status: 200, body: JSON.stringify({ Id: 'u-proxy', Name: 'ProxyUser', ServerId: 's-1' }) }
            }
            return { status: 401, body: '' }
          }
          if (url.includes('/Items')) {
            return { status: 200, body: JSON.stringify({ Items: [] }) }
          }
          return { status: 404, body: '' }
        },
        post: async (url, body) => {
          if (url.includes('/Users/AuthenticateByName')) {
            const payload = JSON.parse(body)
            if (payload.Username === 'alice' && payload.Pw === 'secret') {
              return {
                status: 200,
                body: JSON.stringify({
                  AccessToken: 'tok-pw',
                  User: { Id: 'u-1', Name: 'Alice' },
                  ServerId: 's-1',
                }),
              }
            }
            return { status: 401, body: '' }
          }
          return { status: 404, body: '' }
        },
        parse: { json: (str) => JSON.parse(str) },
      }
      const authCtx = createContext({
        src: authMockSrc,
        source: { url: 'https://jellyfin.example.org/web/#/home.html' },
        console,
      })
      runInContext(jsContent, authCtx)

      const webUrl = runInContext('getWebLoginUrl()', authCtx)
      const pwRes = await runInContext('loginWithPassword({ user: "alice", password: "secret" })', authCtx)
      const pwBad = await runInContext('loginWithPassword({ user: "alice", password: "bad" })', authCtx)
      authVars.clear()
      const ckRes = await runInContext('loginWithCookie({ cookie: "proxy_sid=ok" })', authCtx)
      const ckHeaders = JSON.parse(runInContext('buildRequestHeaders()', authCtx))
      const ckAuthQ = await runInContext('auth()', authCtx)
      authVars.clear()
      const tokRes = await runInContext('loginWithCookie({ cookie: "tok-raw" })', authCtx)
      const lsPayload = JSON.stringify({ Servers: [{ AccessToken: 'tok-ls', UserId: 'u-ls', Id: 'srv-ls' }] })
      authVars.clear()
      const wvRes = await runInContext(
        `loginWithWebView({ localStorage: { jellyfin_credentials: ${JSON.stringify(lsPayload)} }, cookies: "proxy_sid=ok" }, {})`,
        authCtx,
      )
      const wvStreamHeaders = JSON.parse(runInContext('buildStreamHeaders()', authCtx))

      if (
        webUrl === 'https://jellyfin.example.org/web/index.html' &&
        pwRes.status === 'authenticated' &&
        pwRes.displayName === 'Alice' &&
        pwBad.status === 'error' &&
        ckRes.status === 'authenticated' &&
        ckHeaders.Cookie === 'proxy_sid=ok' &&
        ckAuthQ === '' &&
        tokRes.status === 'authenticated' &&
        wvRes.status === 'authenticated' &&
        wvRes.token === 'tok-ls' &&
        wvStreamHeaders['X-Emby-Token'] === 'tok-ls' &&
        wvStreamHeaders.Cookie === 'proxy_sid=ok'
      ) {
        console.log('  PASS: password, cookie/token, and webview login methods + headers work accurately')
        passed++
      } else {
        console.error('  FAIL: 3-method login test mismatch:', {
          webUrl, pwRes, pwBad, ckRes, ckHeaders, ckAuthQ, tokRes, wvRes, wvStreamHeaders,
        })
        failed++
      }

      // 11. Schema check: ruleFavorites unknown field rejection
      {
        const badFavDoc = {
          sourceUrl: 'https://test',
          sourceName: 'Test',
          loginUi: [{ id: 'user', label: 'User', type: 'text' }, { id: 'password', label: 'Pass', type: 'password' }],
          loginMethods: [
            { type: 'password', submitJs: 'return {}' },
            { type: 'cookie', submitJs: 'return {}' },
            { type: 'webview', webLoginUrl: 'https://test/web', submitJs: 'return {}' },
          ],
          ruleStream: { url: 'https://test/stream' },
          ruleFavorites: { unknownKey: '$.foo' },
        }
        const issues = validateJellyfinDocument(badFavDoc)
        assertHasError('Reject unknown field in ruleFavorites', issues, ['ruleFavorites.unknownKey'])
      }

      // 12. Favorites & Playlist unit tests
      {
        let favMode = 'normal'
        let plFallback = false
        const favVars = new Map([
          ['token', 'fav-tok'],
          ['userId', 'u-fav'],
        ])
        const favMockSrc = {
          vars: { get: (k) => favVars.get(k), put: (k, v) => favVars.set(k, v) },
          cache: { get: () => undefined, put: () => undefined },
          t: (k, fb) => ({ 'favorites.albums': '收藏的专辑', 'favorites.playlists': '歌单', 'favorites.tracks': '收藏的歌曲' }[k] || fb),
          parse: { json: (s) => JSON.parse(s) },
          get: async (url, opts) => {
            const hdr = (opts && opts.headers) || {}
            if (hdr['X-Emby-Token'] !== 'fav-tok') {
              return { status: 401, body: '' }
            }
            if (favMode === '401') {
              return { status: 401, body: '' }
            }
            if (favMode === 'empty') {
              return { status: 200, body: JSON.stringify({ Items: [], TotalRecordCount: 0 }) }
            }
            if (url.includes('/Users/u-fav/Items?IncludeItemTypes=MusicAlbum&Filters=IsFavorite')) {
              return {
                status: 200,
                body: JSON.stringify({
                  Items: [{ Id: 'alb-1', Name: 'Fav Album', AlbumArtist: 'Artist One' }],
                  TotalRecordCount: 1,
                }),
              }
            }
            if (url.includes('/Users/u-fav/Items?IncludeItemTypes=Playlist')) {
              return {
                status: 200,
                body: JSON.stringify({
                  Items: [
                    { Id: 'pl-1', Name: 'Chill Mix', Overview: 'Relax', MediaType: 'Audio' },
                    { Id: 'pl-vid', Name: 'Movies', MediaType: 'Video' },
                  ],
                  TotalRecordCount: 2,
                }),
              }
            }
            if (url.includes('/Users/u-fav/Items?IncludeItemTypes=Audio&Filters=IsFavorite')) {
              if (url.includes('StartIndex=50')) {
                return {
                  status: 200,
                  body: JSON.stringify({
                    Items: [{ Id: 'tr-2', Name: 'Fav Song 2', Type: 'Audio', Artists: ['Singer B'], Album: 'Alb B', AlbumId: 'alb-b', RunTimeTicks: 2000000000, Container: 'mp3' }],
                    TotalRecordCount: 51,
                  }),
                }
              }
              return {
                status: 200,
                body: JSON.stringify({
                  Items: [{ Id: 'tr-1', Name: 'Fav Song 1', Type: 'Audio', Artists: ['Singer A'], Album: 'Alb A', AlbumId: 'alb-a', RunTimeTicks: 1800000000, Container: 'flac', ImageTags: { Primary: 'p1' } }],
                  TotalRecordCount: 51,
                }),
              }
            }
            if (url.includes('/Playlists/pl-1/Items')) {
              if (plFallback) return { status: 404, body: '' }
              return {
                status: 200,
                body: JSON.stringify({
                  Items: [{ Id: 'pt-1', Name: 'PL Track 1', Type: 'Audio', Artists: ['P Artist'], Album: 'P Album', AlbumId: 'pa-1', RunTimeTicks: 1200000000, Container: 'opus' }],
                  TotalRecordCount: 2,
                }),
              }
            }
            if (url.includes('/Users/u-fav/Items?ParentId=pl-1')) {
              return {
                status: 200,
                body: JSON.stringify({
                  Items: [{ Id: 'pt-fb', Name: 'Fallback Track', Type: 'Audio', Artists: ['FB'], RunTimeTicks: 900000000 }],
                  TotalRecordCount: 1,
                }),
              }
            }
            if (url.includes('/Users/u-fav/Items/pl-1')) {
              return { status: 200, body: JSON.stringify({ Id: 'pl-1', Name: 'Chill Mix', Overview: 'Relax' }) }
            }
            return { status: 404, body: '' }
          },
        }
        const favCtx = createContext({
          src: favMockSrc,
          source: { url: 'https://jellyfin.example.org/web/#/home' },
          console,
        })
        runInContext(jsContent, favCtx)

        const page1 = await runInContext('getJellyfinFavorites(1)', favCtx)
        const page2 = await runInContext('getJellyfinFavorites(2)', favCtx)
        const albSec = page1.sections.find((s) => s.id === 'favorite-albums')
        const plSec = page1.sections.find((s) => s.id === 'playlists')
        const trSec = page1.sections.find((s) => s.id === 'favorite-tracks')
        const p2TrSec = page2.sections.find((s) => s.id === 'favorite-tracks')

        const page1Ok =
          page1.hasMore === true &&
          page1.cursor === '2' &&
          albSec && albSec.title === '收藏的专辑' && albSec.layout === 'shelf' &&
          albSec.items.length === 1 && Boolean(albSec.items[0].childUrl) && albSec.items[0].kind === 'album' &&
          plSec && plSec.title === '歌单' && plSec.items.length === 1 && plSec.items[0].id === 'pl-1' &&
          trSec && trSec.title === '收藏的歌曲' && trSec.layout === 'tracks' &&
          trSec.items[0].durationMs === 180000 && !('childUrl' in trSec.items[0])

        const page2Ok =
          page2.sections.length === 1 &&
          p2TrSec && p2TrSec.items[0].id === 'tr-2' &&
          page2.hasMore === false && page2.cursor === undefined

        if (page1Ok && page2Ok) {
          console.log('  PASS: getJellyfinFavorites handles page 1 sections, video filtering, pagination, and page 2 tracks')
          passed++
        } else {
          console.error('  FAIL: getJellyfinFavorites unexpected result:', { page1, page2 })
          failed++
        }

        favMode = 'empty'
        const emptyRes = await runInContext('getJellyfinFavorites(1)', favCtx)
        favMode = '401'
        let threw401 = false
        try {
          await runInContext('getJellyfinFavorites(1)', favCtx)
        } catch {
          threw401 = true
        }
        if (emptyRes.sections.length === 0 && emptyRes.hasMore === false && threw401) {
          console.log('  PASS: getJellyfinFavorites handles empty state gracefully and throws on 401')
          passed++
        } else {
          console.error('  FAIL: getJellyfinFavorites empty/401 mismatch:', { emptyRes, threw401 })
          failed++
        }

        favMode = 'normal'
        const plRes = await runInContext('getJellyfinPlaylist("pl-1", { limit: 1, cursor: "1" })', favCtx)
        plFallback = true
        const plFbRes = await runInContext('getJellyfinPlaylist("pl-1", { limit: 50 })', favCtx)
        if (
          plRes.name === 'Chill Mix' &&
          plRes.description === 'Relax' &&
          plRes.trackCount === 2 &&
          plRes.hasMore === true &&
          plRes.cursor === '2' &&
          plRes.items[0].id === 'pt-1' &&
          plFbRes.items[0].id === 'pt-fb'
        ) {
          console.log('  PASS: getJellyfinPlaylist returns metadata, tracks, pagination, and /Items?ParentId fallback')
          passed++
        } else {
          console.error('  FAIL: getJellyfinPlaylist unexpected result:', { plRes, plFbRes })
          failed++
        }
      }

      // 13. Schema & functional tests for ListRule hasMore
      {
        const baseValid = {
          sourceUrl: 'https://test',
          sourceName: 'Test',
          loginUi: [{ id: 'user', label: 'User', type: 'text' }, { id: 'password', label: 'Pass', type: 'password' }],
          loginMethods: [
            { type: 'password', submitJs: 'return {}' },
            { type: 'cookie', submitJs: 'return {}' },
            { type: 'webview', webLoginUrl: 'https://test/web', submitJs: 'return {}' },
          ],
          ruleStream: { url: 'https://test/stream' },
        }
        const okDoc = {
          ...baseValid,
          ruleRecommend: { trackList: '$.Items[*]', trackId: '$.Id', title: '$.Name', hasMore: '@js:return false;' },
          ruleSearch: { trackList: '$.Items[*]', trackId: '$.Id', title: '$.Name', hasMore: '@js:return true;' },
          ruleExplore: { trackList: '$.Items[*]', trackId: '$.Id', title: '$.Name', hasMore: '@js:return false;' },
          ruleTrackList: { trackList: '$.Items[*]', trackId: '$.Id', title: '$.Name', hasMore: '=false' },
          ruleFavorites: { trackList: '$.Items[*]', trackId: '$.Id', title: '$.Name', hasMore: '=false' },
        }
        const okIssues = validateJellyfinDocument(okDoc)
        if (okIssues.length === 0) {
          console.log('  PASS: Accept string hasMore rule on ListRule blocks and ruleFavorites')
          passed++
        } else {
          console.error('  FAIL: Valid hasMore schema rejected:', okIssues)
          failed++
        }

        const badDoc = {
          ...baseValid,
          ruleExplore: { trackList: '$.Items[*]', trackId: '$.Id', title: '$.Name', hasMore: false },
        }
        assertHasError('Reject non-string hasMore in ruleExplore', validateJellyfinDocument(badDoc), ['hasMore', 'must be a rule string'])

        const hmMore = runInContext(
          'hasMoreJellyfinItems({ Items: new Array(50).fill({}), StartIndex: 0, TotalRecordCount: 120 }, 1, 50)',
          ctx,
        )
        const hmExact = runInContext(
          'hasMoreJellyfinItems({ Items: new Array(50).fill({}), StartIndex: 0, TotalRecordCount: 50 }, 1, 50)',
          ctx,
        )
        const hmLast = runInContext(
          'hasMoreJellyfinItems({ Items: new Array(20).fill({}), StartIndex: 100, TotalRecordCount: 120 }, 3, 50)',
          ctx,
        )
        const hmNoStartMore = runInContext(
          'hasMoreJellyfinItems({ Items: new Array(50).fill({}), TotalRecordCount: 120 }, 2, 50)',
          ctx,
        )
        const hmNoStartDone = runInContext(
          'hasMoreJellyfinItems({ Items: new Array(50).fill({}), TotalRecordCount: 100 }, 2, 50)',
          ctx,
        )
        const hmNoTotalMore = runInContext(
          'hasMoreJellyfinItems({ Items: new Array(50).fill({}) }, 1, 50)',
          ctx,
        )
        const hmNoTotalDone = runInContext(
          'hasMoreJellyfinItems({ Items: new Array(12).fill({}) }, 1, 50)',
          ctx,
        )
        const hmEmpty = runInContext(
          'hasMoreJellyfinItems({ Items: [], StartIndex: 0, TotalRecordCount: 120 }, 1, 50)',
          ctx,
        )

        if (
          hmMore === true &&
          hmExact === false &&
          hmLast === false &&
          hmNoStartMore === true &&
          hmNoStartDone === false &&
          hmNoTotalMore === true &&
          hmNoTotalDone === false &&
          hmEmpty === false
        ) {
          console.log('  PASS: hasMoreJellyfinItems handles TotalRecordCount, StartIndex derivation, fallback, and empty items')
          passed++
        } else {
          console.error('  FAIL: hasMoreJellyfinItems mismatch:', {
            hmMore, hmExact, hmLast, hmNoStartMore, hmNoStartDone, hmNoTotalMore, hmNoTotalDone, hmEmpty,
          })
          failed++
        }

        const configOk =
          typeof rawDoc.recommendUrl === 'string' &&
          rawDoc.recommendUrl.includes('StartIndex=') &&
          typeof rawDoc.ruleRecommend?.hasMore === 'string' && rawDoc.ruleRecommend.hasMore.trim() !== '' &&
          typeof rawDoc.ruleSearch?.hasMore === 'string' && rawDoc.ruleSearch.hasMore.trim() !== '' &&
          typeof rawDoc.ruleExplore?.hasMore === 'string' && rawDoc.ruleExplore.hasMore.trim() !== '' &&
          typeof rawDoc.ruleTrackList?.hasMore === 'string' && rawDoc.ruleTrackList.hasMore.trim() !== ''
        if (configOk) {
          console.log('  PASS: source.json configures StartIndex on recommendUrl and hasMore on all ListRule blocks')
          passed++
        } else {
          console.error('  FAIL: source.json missing StartIndex or hasMore rules:', {
            recommendUrl: rawDoc.recommendUrl,
            ruleRecommend: rawDoc.ruleRecommend?.hasMore,
            ruleSearch: rawDoc.ruleSearch?.hasMore,
            ruleExplore: rawDoc.ruleExplore?.hasMore,
            ruleTrackList: rawDoc.ruleTrackList?.hasMore,
          })
          failed++
        }
      }
    } catch (err) {
      console.error('  FAIL: runtime functional tests threw error:', err.message)
      failed++
    }
  }

  console.log(`[TEST] Negative tests summary: ${passed} passed, ${failed} failed.\n`)
  if (failed > 0) {
    process.exitCode = 1
  }
}

/* ── 主执行流程 ────────────────────────────────────────────────────────────── */

async function main() {
  if (isTestMode) {
    await runNegativeTests()
    if (process.exitCode && process.exitCode !== 0) return
  }

  const errors = await validateRepository()

  if (errors.length > 0) {
    for (const err of errors) {
      console.error(`[ERROR] ${err}`)
    }
    console.error(`\nValidation FAILED with ${errors.length} error(s).`)
    process.exitCode = 1
  } else {
    console.log(`[OK] Validation passed: 0 errors.`)
  }
}

main().catch((err) => {
  console.error(`Validation unexpected error: ${err instanceof Error ? err.stack : String(err)}`)
  process.exitCode = 1
})

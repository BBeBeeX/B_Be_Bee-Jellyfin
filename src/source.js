/**
 * Jellyfin 媒体服务器辅助运行时函数库
 * 提供 REST API 认证、URL 规范化、歌曲元数据转换、推荐歌单构建与歌词同步解析功能
 */

/**
 * 获取清洗后的 Jellyfin 服务器基础地址
 * 移除末尾斜杠、URL Hash 片段以及常见 Web 客户端路径后缀（如 /web, /web/index.html）
 */
function getBaseUrl() {
  const raw =
    (typeof source !== 'undefined' && source && source.url) ||
    (typeof baseUrl !== 'undefined' && baseUrl) ||
    '';
  if (!raw) return '';
  let clean = String(raw).trim();
  // 移除 Hash 片段（如 #/home.html, #/Users/AuthenticateByName 等）
  clean = clean.replace(/#.*$/, '');
  // 移除 Query 参数（如 ?param=val）
  clean = clean.replace(/\?.*$/, '');
  // 移除 Jellyfin Web 控制台路径后缀（如 /web, /web/, /web/index.html）
  clean = clean.replace(/\/web(?:\/index\.html)?\/?$/i, '');
  // 移除多余的末尾斜杠
  clean = clean.replace(/\/+$/, '');
  // 确保 http:// 或 https:// 协议头完整
  if (clean && !/^https?:\/\//i.test(clean)) {
    clean = 'http://' + clean;
  }
  return clean;
}

/**
 * 读取当前存储的 Jellyfin 访问令牌或 API 密钥
 */
function getStoredToken() {
  return (
    src.vars.get('token') ||
    src.vars.get('api_key') ||
    src.vars.get('apiKey') ||
    src.cache.get('token') ||
    ''
  );
}

/**
 * 读取当前存储的 Jellyfin Cookie 字符串
 */
function getStoredCookie() {
  return src.vars.get('cookie') || src.cache.get('cookie') || '';
}

/**
 * 读取当前存储的 Jellyfin 用户标识
 */
function getUserId() {
  return (
    src.vars.get('userId') ||
    src.vars.get('userid') ||
    src.cache.get('userId') ||
    ''
  );
}

/**
 * 获取 Jellyfin Web 登录页地址
 */
function getWebLoginUrl() {
  const baseUrl = getBaseUrl();
  return baseUrl ? baseUrl + '/web/index.html' : '';
}

/**
 * 生成 Jellyfin 通用 Authorization / X-Emby-Authorization 请求头值
 */
function buildMediaBrowserAuthHeader() {
  return (
    'MediaBrowser Client="BBeBee", Device="BBeBee", ' +
    'DeviceId="bbebee-music-source", Version="1.2.0"'
  );
}

/**
 * 构建全局请求头对象
 * 仅在存在 Cookie 或 Token 时附加对应头部
 */
function buildRequestHeadersObject() {
  const headers = {};
  const cookie = getStoredCookie();
  const token = getStoredToken();
  if (cookie) {
    headers['Cookie'] = cookie;
  }
  if (token) {
    headers['X-Emby-Token'] = token;
  }
  return headers;
}

/**
 * 构建全局请求头 JSON 字符串（用于 doc.header）
 * 仅在存在 Cookie 或 Token 时附加对应头部，无数据时返回 "{}"
 */
function buildRequestHeaders() {
  return JSON.stringify(buildRequestHeadersObject());
}

/**
 * 构建音频流请求头 JSON 字符串（用于 ruleStream.headers）
 */
function buildStreamHeaders() {
  return buildRequestHeaders();
}

/**
 * 从 jellyfin_credentials JSON 字符串中提取访问令牌、用户 ID 与服务器 ID
 * @param {string} rawJson - localStorage.jellyfin_credentials 原文
 */
function parseJellyfinCredentialsJson(rawJson) {
  const empty = { token: '', userId: '', serverId: '' };
  if (!rawJson || typeof rawJson !== 'string') return empty;
  try {
    const parsed = src.parse.json(rawJson);
    if (!parsed || typeof parsed !== 'object') return empty;
    const servers = Array.isArray(parsed.Servers) ? parsed.Servers : [];
    for (let i = 0; i < servers.length; i++) {
      const s = servers[i];
      if (s && s.AccessToken) {
        return {
          token: String(s.AccessToken),
          userId: s.UserId ? String(s.UserId) : '',
          serverId: s.Id ? String(s.Id) : '',
        };
      }
    }
    if (parsed.AccessToken) {
      return {
        token: String(parsed.AccessToken),
        userId: parsed.UserId ? String(parsed.UserId) : '',
        serverId: parsed.ServerId || parsed.Id ? String(parsed.ServerId || parsed.Id) : '',
      };
    }
  } catch (e) {
    // 非合法 JSON 时忽略
  }
  return empty;
}

/**
 * 解析用户输入的 Cookie、API Key 或 jellyfin_credentials JSON
 * @param {string} raw - 用户输入的凭据字符串
 */
function parseCookieAndToken(raw) {
  const result = { cookieHeader: '', token: '', userId: '', serverId: '' };
  if (!raw || typeof raw !== 'string') return result;

  let text = raw.trim();
  if (!text) return result;
  text = text.replace(/^cookie:\s*/i, '').trim();

  // 1. 支持直接粘贴 Jellyfin Web 的 jellyfin_credentials JSON
  if (text.charAt(0) === '{') {
    const creds = parseJellyfinCredentialsJson(text);
    result.token = creds.token;
    result.userId = creds.userId;
    result.serverId = creds.serverId;
    return result;
  }

  // 2. 支持 key=value; ... 形式的 Cookie 字符串，并从中提取可能的令牌键值
  if (text.indexOf('=') !== -1) {
    result.cookieHeader = text;
    const parts = text.split(';');
    for (let i = 0; i < parts.length; i++) {
      const pair = parts[i].trim();
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const k = pair.slice(0, eq).trim().toLowerCase();
      const v = pair.slice(eq + 1).trim();
      if (!v) continue;
      if (
        k === 'api_key' ||
        k === 'apikey' ||
        k === 'x-emby-token' ||
        k === 'accesstoken' ||
        k === 'token'
      ) {
        result.token = result.token || v;
      } else if (k === 'userid' || k === 'user_id') {
        result.userId = result.userId || v;
      } else if (k === 'serverid' || k === 'server_id') {
        result.serverId = result.serverId || v;
      }
    }
    return result;
  }

  // 3. 纯令牌字符串（无 '=' 且无 ';'），视为 API Key / AccessToken
  result.token = text;
  return result;
}

/**
 * 校验 Jellyfin 会话是否有效
 * 优先请求 /Users/Me；若为无用户上下文的服务端 API Key（400/404），回退探测 /Items
 * @param {string} token - AccessToken 或 API Key
 * @param {string} cookieHeader - 可选 Cookie 请求头
 */
async function verifyJellyfinSession(token, cookieHeader) {
  const baseUrl = getBaseUrl();
  if (!baseUrl) {
    return { ok: false, message: 'Missing Jellyfin server URL' };
  }
  const authHeader = buildMediaBrowserAuthHeader();
  const headers = {
    'Authorization': authHeader,
    'X-Emby-Authorization': authHeader,
  };
  if (token) {
    headers['X-Emby-Token'] = token;
  }
  if (cookieHeader) {
    headers['Cookie'] = cookieHeader;
  }

  const query = token
    ? '?apiKey=' + encodeURIComponent(token) + '&api_key=' + encodeURIComponent(token)
    : '';

  try {
    const meRes = await src.get(baseUrl + '/Users/Me' + query, { headers: headers });
    if (meRes && meRes.status === 200 && meRes.body) {
      const bodyText = String(meRes.body);
      if (bodyText.indexOf('<!DOCTYPE') === -1 && bodyText.indexOf('<html') === -1) {
        const data = src.parse.json(bodyText);
        if (data && typeof data === 'object' && !data.error && !data.ErrorMessage) {
          return {
            ok: true,
            displayName: data.Name || 'Jellyfin',
            userId: data.Id ? String(data.Id) : '',
            serverId: data.ServerId ? String(data.ServerId) : '',
          };
        }
      }
    }

    if (meRes && (meRes.status === 401 || meRes.status === 403)) {
      return { ok: false, message: 'Unauthorized (HTTP ' + meRes.status + ')' };
    }

    // 回退探测 /Items，兼容仅授予服务端 API Key（无用户上下文）场景
    const sep = query ? '&' : '?';
    const itemsUrl =
      baseUrl + '/Items' + query + sep + 'IncludeItemTypes=Audio&Recursive=true&Limit=1';
    const itemsRes = await src.get(itemsUrl, { headers: headers });
    if (itemsRes && itemsRes.status === 200 && itemsRes.body) {
      const itemsText = String(itemsRes.body);
      if (itemsText.indexOf('<!DOCTYPE') === -1 && itemsText.indexOf('<html') === -1) {
        const itemsData = src.parse.json(itemsText);
        if (itemsData && typeof itemsData === 'object' && Array.isArray(itemsData.Items)) {
          return { ok: true, displayName: 'Jellyfin', userId: '', serverId: '' };
        }
      }
    }

    const statusCode = itemsRes && itemsRes.status ? itemsRes.status : (meRes && meRes.status ? meRes.status : 0);
    return { ok: false, message: 'Session verification failed (HTTP ' + statusCode + ')' };
  } catch (e) {
    return { ok: false, message: 'Network error while verifying Jellyfin session' };
  }
}

/**
 * 方式 1：用户名密码登录
 * @param {object} params - 映射后的登录参数 ({ user, password })
 */
async function loginWithPassword(params) {
  const pObj = params || {};
  const u = String(pObj.user || pObj.username || '').trim();
  const p = String(pObj.password || '');
  if (!u) {
    return { status: 'error', message: 'Username is required' };
  }

  const baseUrl = getBaseUrl();
  if (!baseUrl) {
    return { status: 'error', message: 'Missing Jellyfin server URL' };
  }

  try {
    const authHeader = buildMediaBrowserAuthHeader();
    const authRes = await src.post(
      baseUrl + '/Users/AuthenticateByName',
      JSON.stringify({ Username: u, Pw: p }),
      {
        headers: {
          'Content-Type': 'application/json',
          'Authorization': authHeader,
          'X-Emby-Authorization': authHeader,
        },
      }
    );
    if (!authRes || authRes.status !== 200 || !authRes.body) {
      const code = authRes && authRes.status ? authRes.status : 0;
      return { status: 'error', message: 'Authentication failed (HTTP ' + code + ')' };
    }
    const data = src.parse.json(authRes.body);
    if (!data || !data.AccessToken) {
      return { status: 'error', message: 'Invalid username or password' };
    }

    const token = String(data.AccessToken);
    const userId = data.User && data.User.Id ? String(data.User.Id) : '';
    const serverId = data.ServerId ? String(data.ServerId) : '';
    const displayName = (data.User && data.User.Name) || u;

    src.vars.put('token', token);
    src.cache.put('token', token);
    if (userId) {
      src.vars.put('userId', userId);
      src.cache.put('userId', userId);
    }
    if (serverId) {
      src.vars.put('serverId', serverId);
    }

    const extraVars = {};
    if (userId) extraVars.userId = userId;
    if (serverId) extraVars.serverId = serverId;
    return {
      status: 'authenticated',
      displayName: displayName,
      token: token,
      vars: extraVars,
    };
  } catch (e) {
    return { status: 'error', message: 'Failed to reach Jellyfin server' };
  }
}

/**
 * 方式 2：Cookie / API Key / jellyfin_credentials 登录
 * @param {object} params - 映射后的登录参数 ({ cookie })
 */
async function loginWithCookie(params) {
  const pObj = params || {};
  const raw = String(pObj.cookie || '').trim();
  if (!raw) {
    return { status: 'error', message: 'Cookie or AccessToken is required' };
  }

  const parsed = parseCookieAndToken(raw);
  if (!parsed.token && !parsed.cookieHeader) {
    return { status: 'error', message: 'Could not parse Cookie or AccessToken' };
  }

  const check = await verifyJellyfinSession(parsed.token, parsed.cookieHeader);
  if (!check.ok) {
    return { status: 'error', message: check.message || 'Cookie or token rejected by server' };
  }

  const userId = check.userId || parsed.userId || '';
  const serverId = check.serverId || parsed.serverId || '';
  const extraVars = {};
  if (parsed.token) {
    src.vars.put('token', parsed.token);
    src.cache.put('token', parsed.token);
  }
  if (parsed.cookieHeader) {
    src.vars.put('cookie', parsed.cookieHeader);
    src.cache.put('cookie', parsed.cookieHeader);
  }
  if (userId) {
    src.vars.put('userId', userId);
    src.cache.put('userId', userId);
    extraVars.userId = userId;
  }
  if (serverId) {
    src.vars.put('serverId', serverId);
    extraVars.serverId = serverId;
  }

  const out = {
    status: 'authenticated',
    displayName: check.displayName || 'Jellyfin',
    vars: extraVars,
  };
  if (parsed.token) out.token = parsed.token;
  if (parsed.cookieHeader) out.cookies = parsed.cookieHeader;
  return out;
}

/**
 * 方式 3：通过对应登录页 (WebView) 登录并自动捕获会话凭据
 * 桌面端自动提取 localStorage.jellyfin_credentials 与 Cookie；
 * 移动端回退至用户在外部浏览器登录后手动粘贴的内容
 * @param {object} webLogin - 宿主捕获的 WebView 快照 ({ url, cookies, localStorage, sessionStorage })
 * @param {object} params - 手动回填参数 ({ cookie })
 */
async function loginWithWebView(webLogin, params) {
  const wl = webLogin || {};
  const ls = wl.localStorage || {};
  let token = '';
  let userId = '';
  let serverId = '';
  let cookieHeader = typeof wl.cookies === 'string' ? wl.cookies.trim() : '';

  if (ls.jellyfin_credentials) {
    const creds = parseJellyfinCredentialsJson(String(ls.jellyfin_credentials));
    token = creds.token;
    userId = creds.userId;
    serverId = creds.serverId;
  }

  // 若未从 WebView 快照获取到令牌或 Cookie，回退到手动粘贴字段（移动端兜底）
  if (!token && !cookieHeader && params && params.cookie) {
    const fallback = parseCookieAndToken(String(params.cookie));
    token = fallback.token;
    userId = userId || fallback.userId;
    serverId = serverId || fallback.serverId;
    cookieHeader = cookieHeader || fallback.cookieHeader;
  } else if (cookieHeader && !token) {
    const parsedCk = parseCookieAndToken(cookieHeader);
    token = parsedCk.token;
    userId = userId || parsedCk.userId;
    serverId = serverId || parsedCk.serverId;
  }

  if (!token && !cookieHeader) {
    return { status: 'error', message: 'No Jellyfin AccessToken or Cookie captured from login page' };
  }

  const check = await verifyJellyfinSession(token, cookieHeader);
  if (!check.ok) {
    return { status: 'error', message: check.message || 'Captured session could not be verified' };
  }

  const finalUserId = check.userId || userId || '';
  const finalServerId = check.serverId || serverId || '';
  const extraVars = {};
  if (token) {
    src.vars.put('token', token);
    src.cache.put('token', token);
  }
  if (cookieHeader) {
    src.vars.put('cookie', cookieHeader);
    src.cache.put('cookie', cookieHeader);
  }
  if (finalUserId) {
    src.vars.put('userId', finalUserId);
    src.cache.put('userId', finalUserId);
    extraVars.userId = finalUserId;
  }
  if (finalServerId) {
    src.vars.put('serverId', finalServerId);
    extraVars.serverId = finalServerId;
  }

  const out = {
    status: 'authenticated',
    displayName: check.displayName || 'Jellyfin',
    vars: extraVars,
  };
  if (token) out.token = token;
  if (cookieHeader) out.cookies = cookieHeader;
  return out;
}

let _authPromise = null;

/**
 * 生成 Jellyfin REST API 鉴权查询字符串
 * 优先使用已缓存或显式配置的 token / api_key；
 * 若未生成 token 但配置了用户名和密码，则自动调用 /Users/AuthenticateByName 获取并持久化 token（支持并发去重）
 */
async function auth() {
  let token = getStoredToken();
  if (token) {
    return 'apiKey=' + encodeURIComponent(token) + '&api_key=' + encodeURIComponent(token);
  }

  // 若已通过反向代理 Cookie 登录，则不强制使用用户名密码换取 Token
  if (getStoredCookie()) {
    return '';
  }

  // 尝试读取独立凭据 user 与 password，或兼容单个 var (user:password)
  let u = src.vars.get('user') || src.vars.get('username') || '';
  let p = src.vars.get('password') || '';
  if (!u && !p) {
    const v = String(src.vars.get('var') || '');
    if (v.includes(':')) {
      const idx = v.indexOf(':');
      u = v.slice(0, idx);
      p = v.slice(idx + 1);
    } else if (v) {
      // 若 var 仅包含纯字符串，可能是直接输入的 API Key
      token = v;
      src.vars.put('token', token);
      src.cache.put('token', token);
      return 'apiKey=' + encodeURIComponent(token) + '&api_key=' + encodeURIComponent(token);
    }
  }

  // 若存在用户名，通过 Jellyfin 认证接口获取 AccessToken（支持并发请求去重）
  if (u) {
    if (!_authPromise) {
      _authPromise = (async function () {
        try {
          const baseUrl = getBaseUrl();
          const loginPayload = JSON.stringify({ Username: u, Pw: p });
          const authRes = await src.post(
            baseUrl + '/Users/AuthenticateByName',
            loginPayload,
            {
              headers: {
                'Content-Type': 'application/json',
                'Authorization':
                  'MediaBrowser Client="BBeBee", Device="BBeBee", DeviceId="bbebee-music-source", Version="1.0.0"',
                'X-Emby-Authorization':
                  'MediaBrowser Client="BBeBee", Device="BBeBee", DeviceId="bbebee-music-source", Version="1.0.0"',
              },
            }
          );
          if (authRes && authRes.status === 200 && authRes.body) {
            const data = src.parse.json(authRes.body);
            if (data && data.AccessToken) {
              const newToken = data.AccessToken;
              src.vars.put('token', newToken);
              src.cache.put('token', newToken);
              if (data.User && data.User.Id) {
                src.vars.put('userId', data.User.Id);
                src.cache.put('userId', data.User.Id);
              }
              if (data.ServerId) {
                src.vars.put('serverId', data.ServerId);
              }
              return 'apiKey=' + encodeURIComponent(newToken) + '&api_key=' + encodeURIComponent(newToken);
            }
          }
        } catch (e) {
          // 认证失败或网络异常时忽略，返回空字符串让上层处理
        } finally {
          _authPromise = null;
        }
        return '';
      })();
    }
    const res = await _authPromise;
    if (res) return res;
  }

  token = getStoredToken();
  return token ? 'apiKey=' + encodeURIComponent(token) + '&api_key=' + encodeURIComponent(token) : '';
}

/**
 * 格式化单个音频项，提取统一字段与封面标识
 * @param {object} item - Jellyfin BaseItemDto 对象
 * @param {string} [dirCoverId] - 父级目录或专辑封面标识回退
 */
function formatAudioItem(item, dirCoverId) {
  if (!item || typeof item !== 'object') return {};

  const id = String(item.Id || item.id || '');
  const title = item.Name || item.title || 'Unknown Track';

  // 艺术家字段提取
  let artist = 'Unknown Artist';
  if (Array.isArray(item.Artists) && item.Artists.length > 0) {
    artist = item.Artists.join(', ');
  } else if (item.AlbumArtist) {
    artist = item.AlbumArtist;
  } else if (item.artist) {
    artist = item.artist;
  }

  const album = item.Album || item.album || '';
  const albumId = String(item.AlbumId || item.ParentId || '');

  // 时长换算：Jellyfin RunTimeTicks 为 100 纳秒单位（10,000 ticks = 1 毫秒）
  let durationMs = 0;
  if (typeof item.RunTimeTicks === 'number') {
    durationMs = Math.round(item.RunTimeTicks / 10000);
  } else if (typeof item.durationMs === 'number') {
    durationMs = item.durationMs;
  } else if (typeof item.duration === 'number') {
    durationMs = Math.round(item.duration * 1000);
  }

  // 封面标识：优先歌曲自身 Primary 封面，次选专辑封面，最后回退父级或歌曲自身
  let coverId = id;
  if (item.ImageTags && item.ImageTags.Primary) {
    coverId = id;
  } else if (item.AlbumPrimaryImageTag && albumId) {
    coverId = albumId;
  } else if (albumId) {
    coverId = albumId;
  } else if (dirCoverId) {
    coverId = dirCoverId;
  }

  // 音频容器/格式标识（如 mp3, flac, opus）
  const quality =
    item.Container ||
    (item.MediaSources && item.MediaSources[0] && item.MediaSources[0].Container) ||
    '';

  return {
    id: id,
    title: title,
    artist: artist,
    album: album,
    albumId: albumId,
    durationMs: durationMs,
    coverId: coverId,
    quality: quality,
  };
}

/**
 * 提取搜索结果中的歌曲列表
 * 当关键词匹配到歌手而非直接歌曲名时，自动补充按歌手检索的音频结果
 * @param {object} res - /Items 搜索结果响应
 * @param {string} [searchKeyword] - 搜索关键词
 */
async function getSearchSongs(res, searchKeyword) {
  const root = res || {};
  let list = Array.isArray(root.Items) ? root.Items.slice() : (Array.isArray(root) ? root.slice() : []);

  // 获取当前查询词（若参数未显式提供，尝试从沙盒全局 key 变量获取）
  const q = searchKeyword || (typeof key !== 'undefined' ? key : '');

  // 若按歌曲名称搜索结果较少且存在查询词，尝试按 Artists 补充检索以覆盖歌手名搜索场景
  if (list.length < 20 && q && typeof src !== 'undefined' && src.get) {
    try {
      const baseUrl = getBaseUrl();
      const authQ = await auth();
      const artistUrl =
        baseUrl +
        '/Items?Artists=' +
        encodeURIComponent(q) +
        '&IncludeItemTypes=Audio&Recursive=true&Limit=50&' +
        authQ;
      const artistRes = await src.get(artistUrl);
      if (artistRes && artistRes.status === 200 && artistRes.body) {
        const artistData = src.parse.json(artistRes.body);
        const artistItems = Array.isArray(artistData && artistData.Items) ? artistData.Items : [];
        const seen = new Set(list.map(function (s) { return String(s.Id || s.id); }));
        for (let i = 0; i < artistItems.length; i++) {
          const item = artistItems[i];
          const sid = String(item.Id || item.id);
          if (!seen.has(sid)) {
            seen.add(sid);
            list.push(item);
          }
        }
      }
    } catch (e) {
      // 补充搜索降级，仅返回原有结果
    }
  }

  return list
    .filter(function (item) {
      return item && (item.Type === 'Audio' || item.RunTimeTicks !== undefined);
    })
    .map(function (item) {
      return formatAudioItem(item);
    });
}

/**
 * 提取专辑、歌单或目录下的曲目列表
 * @param {object} res - /Items?ParentId=... 响应
 */
function getTrackListSongs(res) {
  const root = res || {};
  const list = Array.isArray(root.Items) ? root.Items : (Array.isArray(root) ? root : []);

  // 提取当前专辑可能存在的公共封面 ID
  let dirCoverId = '';
  if (list.length > 0 && list[0].AlbumId) {
    dirCoverId = String(list[0].AlbumId);
  }

  return list
    .filter(function (item) {
      return item && (item.Type === 'Audio' || item.RunTimeTicks !== undefined);
    })
    .map(function (item) {
      return formatAudioItem(item, dirCoverId);
    });
}

/**
 * 构建个性化推荐列表
 * 包含首位默认探索歌单及随机推荐的专辑卡片
 * @param {object} res - 推荐专辑列表响应
 * @param {string} [sourceUrl] - 服务器地址
 */
async function buildRecommendList(res, sourceUrl) {
  const root = res || {};
  const list = Array.isArray(root.Items) ? root.Items : (Array.isArray(root) ? root : []);
  const baseUrl = getBaseUrl() || (sourceUrl ? String(sourceUrl).replace(/\/+$/, '') : '');
  const authQ = await auth();

  const albums = list.map(function (item) {
    const id = String(item.Id || item.id || '');
    let artist = 'Jellyfin';
    if (item.AlbumArtist) {
      artist = item.AlbumArtist;
    } else if (Array.isArray(item.Artists) && item.Artists.length > 0) {
      artist = item.Artists.join(', ');
    }
    return {
      id: 'album-' + id,
      name: item.Name || 'Unknown Album',
      title: item.Name || 'Unknown Album',
      artist: artist,
      kind: 'album',
      coverId: id,
      childUrl:
        baseUrl +
        '/Items?ParentId=' +
        encodeURIComponent(id) +
        '&IncludeItemTypes=Audio&SortBy=IndexNumber,SortName&SortOrder=Ascending&' +
        authQ,
    };
  });

  // 对专辑进行 Fisher-Yates 随机打乱以保持推荐新鲜感
  for (let i = albums.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const temp = albums[i];
    albums[i] = albums[j];
    albums[j] = temp;
  }

  return albums;
}

/**
 * 获取 Jellyfin 音频同步歌词
 * 调用 /Audio/{id}/Lyrics，解析 100ns ticks 时间戳并格式化为标准 LRC 格式；
 * 若服务端未配置歌词或返回 404，返回空字符串回退至应用默认歌词源（如 LRCLIB）
 */
async function getJellyfinLyrics() {
  const baseUrl = getBaseUrl();
  if (!baseUrl) return '';

  const trackObj = (typeof track !== 'undefined' && track) ? track : {};
  const trackId = trackObj.id || '';
  if (!trackId) return '';

  const authQ = await auth();
  const lyricUrl =
    baseUrl +
    '/Audio/' +
    encodeURIComponent(trackId) +
    '/Lyrics' +
    (authQ ? '?' + authQ : '');

  try {
    const res = await src.get(lyricUrl);
    if (!res || res.status !== 200 || !res.body) return '';

    const data = src.parse.json(res.body);
    if (!data) return '';

    // 解析 Jellyfin LyricDto 结构中的 Lines
    if (Array.isArray(data.Lines) && data.Lines.length > 0) {
      const pad = function (n, len) {
        return (new Array(len + 1).join('0') + n).slice(-len);
      };
      const lrcLines = data.Lines.map(function (line) {
        const ticks = typeof line.Start === 'number' ? line.Start : 0;
        const ms = Math.floor(ticks / 10000);
        const m = Math.floor(ms / 60000);
        const s = Math.floor((ms % 60000) / 1000);
        const c = Math.floor((ms % 1000) / 10);
        return '[' + pad(m, 2) + ':' + pad(s, 2) + '.' + pad(c, 2) + ']' + (line.Text || '');
      });
      return lrcLines.join('\n');
    }

    // 纯文本歌词兼容
    if (typeof data === 'string') return data.trim();
    if (typeof data.Lyrics === 'string') return data.Lyrics.trim();

    return '';
  } catch (e) {
    return '';
  }
}

/**
 * 读取本地化文案，宿主未提供 src.t 时回退至默认文本
 * @param {string} key - 本地化键名
 * @param {string} fallback - 默认文案
 */
function translateText(key, fallback) {
  if (typeof src !== 'undefined' && src && typeof src.t === 'function') {
    try {
      const text = src.t(key, fallback);
      if (typeof text === 'string' && text.trim()) {
        return text;
      }
    } catch (e) {
      // 忽略异常并使用回退文案
    }
  }
  return fallback;
}

/**
 * 安全拼接鉴权查询参数，避免 Cookie-only 模式下出现多余的 '?' 或 '&'
 * @param {string} url - 基础 URL
 * @param {string} authQ - auth() 返回的查询参数字符串
 */
function appendAuthQuery(url, authQ) {
  if (!authQ) return url;
  return url + (url.indexOf('?') === -1 ? '?' : '&') + authQ;
}

/**
 * 构建 Jellyfin 条目主封面图 URL
 * @param {string} itemId - 专辑、歌单或音频项 ID
 * @param {string} authQ - 鉴权查询参数
 */
function buildJellyfinImageUrl(itemId, authQ) {
  const baseUrl = getBaseUrl();
  if (!baseUrl || !itemId) return '';
  const url =
    baseUrl +
    '/Items/' +
    encodeURIComponent(String(itemId)) +
    '/Images/Primary?fillWidth=300&fillHeight=300&quality=90';
  return appendAuthQuery(url, authQ);
}

/**
 * 请求 Jellyfin JSON 接口并统一处理鉴权失效与 HTML 登录页重定向
 * @param {string} url - 目标完整 URL
 * @param {object} headers - 请求头对象
 */
async function fetchJellyfinJson(url, headers) {
  try {
    const res = await src.get(url, { headers: headers || {} });
    const status = res && typeof res.status === 'number' ? res.status : 0;
    if (status === 401 || status === 403) {
      return { ok: false, status: status, unauthorized: true, data: null };
    }
    if (!res || status !== 200 || !res.body) {
      return { ok: false, status: status, unauthorized: false, data: null };
    }
    const bodyText = String(res.body);
    if (bodyText.indexOf('<!DOCTYPE') !== -1 || bodyText.indexOf('<html') !== -1) {
      return { ok: false, status: status, unauthorized: true, data: null };
    }
    const data = src.parse.json(bodyText);
    if (!data || typeof data !== 'object') {
      return { ok: false, status: status, unauthorized: false, data: null };
    }
    return { ok: true, status: status, unauthorized: false, data: data };
  } catch (e) {
    return { ok: false, status: 0, unauthorized: false, data: null };
  }
}

/**
 * 解析当前登录用户的 Jellyfin UserId
 * 优先读取缓存变量；缺失时调用 /Users/Me 补全（兼容无用户上下文的服务端 API Key）
 * @param {string} authQ - 鉴权查询参数
 * @param {object} headers - 请求头对象
 */
async function ensureUserId(authQ, headers) {
  const existing = getUserId();
  if (existing) {
    return { userId: String(existing), unauthorized: false };
  }
  const baseUrl = getBaseUrl();
  if (!baseUrl) {
    return { userId: '', unauthorized: false };
  }
  const meUrl = appendAuthQuery(baseUrl + '/Users/Me', authQ);
  const res = await fetchJellyfinJson(meUrl, headers);
  if (res.unauthorized) {
    return { userId: '', unauthorized: true };
  }
  if (res.ok && res.data && res.data.Id) {
    const uid = String(res.data.Id);
    src.vars.put('userId', uid);
    src.cache.put('userId', uid);
    return { userId: uid, unauthorized: false };
  }
  return { userId: '', unauthorized: false };
}

/**
 * 解析分页参数为从 1 开始的页码
 * @param {number|object} page - 宿主传入的页码数字或 PageRequest 对象
 */
function parsePageNumber(page) {
  if (typeof page === 'number' && Number.isFinite(page)) {
    return Math.max(1, Math.floor(page));
  }
  if (page && typeof page === 'object' && page.cursor !== undefined) {
    const n = Number(page.cursor);
    if (Number.isFinite(n) && n >= 1) {
      return Math.floor(n);
    }
  }
  return 1;
}

/**
 * 判断 Jellyfin /Items 分页响应是否还有下一页
 * 优先使用服务端返回的 TotalRecordCount 与 StartIndex（缺失时按 page 与 pageSize 推导）；
 * 若服务端未返回 TotalRecordCount，则回退按本页返回条数是否达到 pageSize 推断
 * @param {object} res - Jellyfin /Items 接口响应对象
 * @param {number|object} [page] - 当前页码（从 1 开始）或 PageRequest 对象
 * @param {number} [pageSize] - 单页请求条数上限
 */
function hasMoreJellyfinItems(res, page, pageSize) {
  const root = res || {};
  const items = Array.isArray(root.Items) ? root.Items : (Array.isArray(root) ? root : []);
  if (items.length === 0) return false;
  const limit = typeof pageSize === 'number' && pageSize > 0 ? pageSize : 50;
  const pageNum = parsePageNumber(page);
  const startIndex =
    typeof root.StartIndex === 'number' && Number.isFinite(root.StartIndex) && root.StartIndex >= 0
      ? root.StartIndex
      : (pageNum - 1) * limit;
  if (
    typeof root.TotalRecordCount === 'number' &&
    Number.isFinite(root.TotalRecordCount) &&
    root.TotalRecordCount >= 0
  ) {
    return startIndex + items.length < root.TotalRecordCount;
  }
  return items.length >= limit;
}

/**
 * 获取 Jellyfin 登录用户的收藏页数据（收藏的专辑、歌单、收藏的歌曲）
 * 第 1 页并发拉取三类内容；第 2 页起仅分页拉取收藏的歌曲
 * @param {number|object} page - 页码（ruleFavorites.favorites 传入从 1 开始的数字）
 */
async function getJellyfinFavorites(page) {
  const PAGE_SIZE = 50;
  const pageNum = parsePageNumber(page);
  const startIndex = (pageNum - 1) * PAGE_SIZE;

  const baseUrl = getBaseUrl();
  if (!baseUrl) {
    return { sections: [], hasMore: false };
  }

  const authQ = await auth();
  const headers = buildRequestHeadersObject();
  const userInfo = await ensureUserId(authQ, headers);
  if (userInfo.unauthorized) {
    throw new Error('Unauthorized (HTTP 401)');
  }

  const userId = userInfo.userId;
  const itemsEndpoint = userId
    ? baseUrl + '/Users/' + encodeURIComponent(userId) + '/Items'
    : baseUrl + '/Items';

  const tracksUrl = appendAuthQuery(
    itemsEndpoint +
      '?IncludeItemTypes=Audio&Filters=IsFavorite&Recursive=true' +
      '&SortBy=DateCreated&SortOrder=Descending' +
      '&Limit=' + PAGE_SIZE + '&StartIndex=' + startIndex,
    authQ
  );

  let albumsRes = null;
  let playlistsRes = null;
  let tracksRes = null;

  if (pageNum === 1) {
    const albumsUrl = appendAuthQuery(
      itemsEndpoint +
        '?IncludeItemTypes=MusicAlbum&Filters=IsFavorite&Recursive=true' +
        '&SortBy=DateCreated&SortOrder=Descending&Limit=50',
      authQ
    );
    const playlistsUrl = appendAuthQuery(
      itemsEndpoint +
        '?IncludeItemTypes=Playlist&Recursive=true' +
        '&SortBy=SortName&SortOrder=Ascending&Limit=50',
      authQ
    );
    const results = await Promise.all([
      fetchJellyfinJson(albumsUrl, headers),
      fetchJellyfinJson(playlistsUrl, headers),
      fetchJellyfinJson(tracksUrl, headers),
    ]);
    albumsRes = results[0];
    playlistsRes = results[1];
    tracksRes = results[2];

    if (albumsRes.unauthorized || playlistsRes.unauthorized || tracksRes.unauthorized) {
      throw new Error('Jellyfin session expired or unauthorized');
    }
    if (!albumsRes.ok && !playlistsRes.ok && !tracksRes.ok) {
      const code = tracksRes.status || albumsRes.status || playlistsRes.status || 0;
      throw new Error('Failed to load Jellyfin favorites (HTTP ' + code + ')');
    }
  } else {
    tracksRes = await fetchJellyfinJson(tracksUrl, headers);
    if (tracksRes.unauthorized) {
      throw new Error('Jellyfin session expired or unauthorized');
    }
    if (!tracksRes.ok) {
      throw new Error('Failed to load Jellyfin favorites (HTTP ' + (tracksRes.status || 0) + ')');
    }
  }

  const sections = [];

  if (pageNum === 1 && albumsRes && albumsRes.ok && albumsRes.data) {
    const rawAlbums = Array.isArray(albumsRes.data.Items) ? albumsRes.data.Items : [];
    const albumItems = rawAlbums
      .filter(function (item) {
        return item && item.Id;
      })
      .map(function (item) {
        const albumId = String(item.Id);
        let artist = 'Jellyfin';
        if (item.AlbumArtist) {
          artist = item.AlbumArtist;
        } else if (Array.isArray(item.Artists) && item.Artists.length > 0) {
          artist = item.Artists.join(', ');
        }
        return {
          id: albumId,
          title: item.Name || 'Unknown Album',
          artist: artist,
          kind: 'album',
          artwork: buildJellyfinImageUrl(albumId, authQ),
          childUrl: appendAuthQuery(
            baseUrl +
              '/Items?ParentId=' + encodeURIComponent(albumId) +
              '&IncludeItemTypes=Audio&SortBy=IndexNumber,SortName&SortOrder=Ascending',
            authQ
          ),
        };
      });

    if (albumItems.length > 0) {
      sections.push({
        id: 'favorite-albums',
        title: translateText('favorites.albums', 'Favorite Albums'),
        layout: 'shelf',
        items: albumItems,
      });
    }
  }

  if (pageNum === 1 && playlistsRes && playlistsRes.ok && playlistsRes.data) {
    const rawPlaylists = Array.isArray(playlistsRes.data.Items) ? playlistsRes.data.Items : [];
    const playlistItems = rawPlaylists
      .filter(function (item) {
        return item && item.Id && item.MediaType !== 'Video';
      })
      .map(function (item) {
        const plId = String(item.Id);
        return {
          id: plId,
          title: item.Name || 'Playlist',
          subtitle: item.Overview || 'Jellyfin',
          kind: 'playlist',
          artwork: buildJellyfinImageUrl(plId, authQ),
          childUrl: appendAuthQuery(
            baseUrl +
              '/Items?ParentId=' + encodeURIComponent(plId) +
              '&IncludeItemTypes=Audio&SortBy=IndexNumber,SortName&SortOrder=Ascending',
            authQ
          ),
        };
      });

    if (playlistItems.length > 0) {
      sections.push({
        id: 'playlists',
        title: translateText('favorites.playlists', 'Playlists'),
        layout: 'shelf',
        items: playlistItems,
      });
    }
  }

  const tracksData = tracksRes && tracksRes.ok && tracksRes.data ? tracksRes.data : {};
  const rawTracks = Array.isArray(tracksData.Items) ? tracksData.Items : [];
  const trackItems = rawTracks
    .filter(function (item) {
      return item && (item.Type === 'Audio' || (!item.Type && item.RunTimeTicks !== undefined));
    })
    .map(function (item) {
      const t = formatAudioItem(item);
      return {
        id: t.id,
        title: t.title,
        artist: t.artist,
        album: t.album,
        albumId: t.albumId,
        durationMs: t.durationMs,
        artwork: buildJellyfinImageUrl(t.coverId, authQ),
        quality: t.quality,
        kind: 'track',
      };
    });

  if (trackItems.length > 0) {
    sections.push({
      id: 'favorite-tracks',
      title: translateText('favorites.tracks', 'Favorite Songs'),
      layout: 'tracks',
      items: trackItems,
    });
  }

  const rawCount = rawTracks.length;
  const totalCount =
    typeof tracksData.TotalRecordCount === 'number' ? tracksData.TotalRecordCount : 0;
  const hasMore =
    totalCount > 0 ? startIndex + rawCount < totalCount : rawCount >= PAGE_SIZE;

  const result = {
    sections: sections,
    hasMore: hasMore,
  };
  if (hasMore) {
    result.cursor = String(pageNum + 1);
  }
  return result;
}

/**
 * 获取 Jellyfin 歌单详情与曲目列表
 * 优先调用 /Playlists/{id}/Items，失败时回退至 /Items?ParentId={id}
 * @param {string} playlistId - 歌单 ID
 * @param {object|number} page - 分页参数 ({ limit, cursor } 或页码数字)
 */
async function getJellyfinPlaylist(playlistId, page) {
  const id = String(playlistId || '').trim();
  const baseUrl = getBaseUrl();
  if (!id || !baseUrl) {
    return { id: id, name: id, items: [], hasMore: false };
  }

  const rawLimit = page && typeof page === 'object' ? Number(page.limit) : NaN;
  const limit = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(200, Math.floor(rawLimit)))
    : 50;
  const pageNum = parsePageNumber(page);
  const startIndex = (pageNum - 1) * limit;

  const authQ = await auth();
  const headers = buildRequestHeadersObject();
  const userInfo = await ensureUserId(authQ, headers);
  if (userInfo.unauthorized) {
    throw new Error('Unauthorized (HTTP 401)');
  }

  const userId = userInfo.userId;
  const itemsEndpoint = userId
    ? baseUrl + '/Users/' + encodeURIComponent(userId) + '/Items'
    : baseUrl + '/Items';

  const playlistItemsUrl = appendAuthQuery(
    baseUrl +
      '/Playlists/' + encodeURIComponent(id) +
      '/Items?Limit=' + limit + '&StartIndex=' + startIndex +
      (userId ? '&UserId=' + encodeURIComponent(userId) : ''),
    authQ
  );

  let tracksRes = null;
  let metaRes = null;

  if (pageNum === 1) {
    const metaUrl = appendAuthQuery(
      userId
        ? itemsEndpoint + '/' + encodeURIComponent(id)
        : baseUrl + '/Items?Ids=' + encodeURIComponent(id),
      authQ
    );
    const results = await Promise.all([
      fetchJellyfinJson(playlistItemsUrl, headers),
      fetchJellyfinJson(metaUrl, headers),
    ]);
    tracksRes = results[0];
    metaRes = results[1];
  } else {
    tracksRes = await fetchJellyfinJson(playlistItemsUrl, headers);
  }

  if (tracksRes && tracksRes.unauthorized) {
    throw new Error('Jellyfin session expired or unauthorized');
  }

  // /Playlists/{id}/Items 失败时回退至通用父目录查询 /Items?ParentId={id}
  if (!tracksRes || !tracksRes.ok) {
    const fallbackUrl = appendAuthQuery(
      itemsEndpoint +
        '?ParentId=' + encodeURIComponent(id) +
        '&IncludeItemTypes=Audio&Limit=' + limit + '&StartIndex=' + startIndex,
      authQ
    );
    tracksRes = await fetchJellyfinJson(fallbackUrl, headers);
    if (tracksRes && tracksRes.unauthorized) {
      throw new Error('Jellyfin session expired or unauthorized');
    }
  }

  if (!tracksRes || !tracksRes.ok || !tracksRes.data) {
    const code = tracksRes && tracksRes.status ? tracksRes.status : 0;
    throw new Error('Failed to load Jellyfin playlist (HTTP ' + code + ')');
  }

  const rawTracks = Array.isArray(tracksRes.data.Items) ? tracksRes.data.Items : [];
  const items = rawTracks
    .filter(function (item) {
      return item && (item.Type === 'Audio' || (!item.Type && item.RunTimeTicks !== undefined));
    })
    .map(function (item) {
      const t = formatAudioItem(item);
      return {
        id: t.id,
        title: t.title,
        artist: t.artist,
        album: t.album,
        albumId: t.albumId,
        durationMs: t.durationMs,
        artwork: buildJellyfinImageUrl(t.coverId, authQ),
        quality: t.quality,
      };
    });

  let metaName = '';
  let metaOverview = '';
  if (metaRes && metaRes.ok && metaRes.data) {
    const metaObj = Array.isArray(metaRes.data.Items)
      ? (metaRes.data.Items[0] || {})
      : metaRes.data;
    metaName = metaObj.Name || '';
    metaOverview = metaObj.Overview || '';
  }

  const totalCount =
    typeof tracksRes.data.TotalRecordCount === 'number'
      ? tracksRes.data.TotalRecordCount
      : 0;
  const hasMore =
    totalCount > 0 ? startIndex + rawTracks.length < totalCount : rawTracks.length >= limit;

  const out = {
    id: id,
    name: metaName || id,
    description: metaOverview || '',
    owner: 'Jellyfin',
    artwork: buildJellyfinImageUrl(id, authQ),
    trackCount: totalCount || items.length,
    hasMore: hasMore,
    items: items,
  };
  if (hasMore) {
    out.cursor = String(pageNum + 1);
  }
  return out;
}

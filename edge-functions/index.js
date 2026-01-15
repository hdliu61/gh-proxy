// 参考 https://github.com/hunshcn/gh-proxy
//  https://edgeone.cloud.tencent.com/pages/document/165485994849755136
'use strict'


const ASSET_URL = ''
const PREFIX = '/gh/'
const Config = { jsdelivr: 0 }

const whiteList = [] // 仅当包含这些片段才放行，例如 ['/username/']

/** @type {ResponseInit} */
const PREFLIGHT_INIT = {
  status: 204,
  headers: new Headers({
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,PUT,PATCH,TRACE,DELETE,HEAD,OPTIONS',
    'access-control-max-age': '1728000',
  }),
}

const exp1 = /^(?:https?:\/\/)?github\.com\/.+?\/.+?\/(?:releases|archive)\/.*$/i
const exp2 = /^(?:https?:\/\/)?github\.com\/.+?\/.+?\/(?:blob|raw)\/.*$/i
const exp3 = /^(?:https?:\/\/)?github\.com\/.+?\/.+?\/(?:info|git-).*$/i
const exp4 = /^(?:https?:\/\/)?raw\.(?:githubusercontent|github)\.com\/.+?\/.+?\/.+?\/.+$/i
const exp5 = /^(?:https?:\/\/)?gist\.(?:githubusercontent|github)\.com\/.+?\/.+?\/.+$/i
const exp6 = /^(?:https?:\/\/)?github\.com\/.+?\/.+?\/tags.*$/i

function makeRes(body, status = 200, headers = {}) {
  headers['access-control-allow-origin'] = '*'
  return new Response(body, { status, headers })
}

function newUrl(urlStr) {
  try { return new URL(urlStr) } catch { return null }
}

addEventListener('fetch', (event) => {
  const p = fetchHandler(event).catch(err =>
    makeRes('edgeone function error:\n' + (err?.stack || String(err)), 502)
  )
  event.respondWith(p) // EdgeOne 要求必须 respondWith 接管响应
})

function checkUrl(u) {
  for (let i of [exp1, exp2, exp3, exp4, exp5, exp6]) {
    if (u.search(i) === 0) return true
  }
  return false
}

/** @param {FetchEvent} e */
async function fetchHandler(e) {
  const req = e.request
  const urlObj = new URL(req.url)

  // 支持 ?q=https://... 快捷跳转
  let path = urlObj.searchParams.get('q')
  if (path) return Response.redirect('https://' + urlObj.host + PREFIX + path, 301)

  // 注意：某些边缘运行时会规范化多余的斜杠，这里手动还原
  path = urlObj.href.substr(urlObj.origin.length + PREFIX.length).replace(/^https?:\/+/, 'https://')

  if (path.search(exp1) === 0 || path.search(exp5) === 0 || path.search(exp6) === 0 || path.search(exp3) === 0 || path.search(exp4) === 0) {
    return httpHandler(req, path)
  } else if (path.search(exp2) === 0) {
    if (Config.jsdelivr) {
      const newUrl = path.replace('/blob/', '@').replace(/^(?:https?:\/\/)?github\.com/, 'https://cdn.jsdelivr.net/gh')
      return Response.redirect(newUrl, 302)
    } else {
      path = path.replace('/blob/', '/raw/')
      return httpHandler(req, path)
    }
  } else if (path.search(exp4) === 0) {
    const newUrl = path
      .replace(/(?<=com\/.+?\/.+?)\/(.+?\/)/, '@$1')
      .replace(/^(?:https?:\/\/)?raw\.(?:githubusercontent|github)\.com/, 'https://cdn.jsdelivr.net/gh')
    return Response.redirect(newUrl, 302)
  } else {
    return fetch(ASSET_URL + path)
  }
}

/** @param {Request} req @param {string} pathname */
function httpHandler(req, pathname) {
  const reqHdrRaw = req.headers

  // CORS 预检
  if (req.method === 'OPTIONS' && reqHdrRaw.has('access-control-request-headers')) {
    return new Response(null, PREFLIGHT_INIT)
  }

  const reqHdrNew = new Headers(reqHdrRaw)

  let urlStr = pathname
  // 白名单过滤（空数组=全放行）
  let pass = !Boolean(whiteList.length)
  for (let i of whiteList) {
    if (urlStr.includes(i)) { pass = true; break }
  }
  if (!pass) return new Response('blocked', { status: 403 })

  if (urlStr.search(/^https?:\/\//) !== 0) urlStr = 'https://' + urlStr
  const urlObj = newUrl(urlStr)

  /** @type {RequestInit} */
  const reqInit = { method: req.method, headers: reqHdrNew, redirect: 'manual', body: req.body }
  return proxy(urlObj, reqInit)
}

/** @param {URL} urlObj @param {RequestInit} reqInit */
async function proxy(urlObj, reqInit) {
  const res = await fetch(urlObj.href, reqInit)
  const resHdrNew = new Headers(res.headers)
  const status = res.status

  if (resHdrNew.has('location')) {
    const loc = resHdrNew.get('location')
    if (checkUrl(loc)) {
      resHdrNew.set('location', PREFIX + loc)
    } else {
      // 对外部重定向跟随一次，以保持兼容
      reqInit.redirect = 'follow'
      return proxy(newUrl(loc), reqInit)
    }
  }

  resHdrNew.set('access-control-expose-headers', '*')
  resHdrNew.set('access-control-allow-origin', '*')
  // 兼容多站点 CSP
  resHdrNew.delete('content-security-policy')
  resHdrNew.delete('content-security-policy-report-only')
  resHdrNew.delete('clear-site-data')

  return new Response(res.body, { status, headers: resHdrNew })
}

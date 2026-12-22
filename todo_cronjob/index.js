// Creates one todo "Read <URL>" with a random Wikipedia article and exits.
// Run by the Kubernetes CronJob todo-cronjob once per hour.

// All deployment settings come from environment variables (the CronJob manifest).
const requireEnv = (name) => {
  const value = process.env[name]
  if (!value) {
    throw new Error(`Environment variable ${name} is not set`)
  }
  return value
}

// The same limit as in todo-backend
const MAX_LENGTH = 140
// If the article URL is too long for a todo, ask for another random article
const MAX_ATTEMPTS = 5
const REQUEST_TIMEOUT_MS = 10000
const USER_AGENT = 'todo-cronjob/2.9 (DevOps with Kubernetes course exercise)'

// fetch only says "fetch failed" when a server cannot be reached.
// The error message tells which address failed and why.
const request = async (url, options) => {
  try {
    return await fetch(url, { ...options, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
  } catch (error) {
    const reason = error.cause ? error.cause.code || error.cause.message : error.message
    throw new Error(`Could not reach ${url}: ${reason}`)
  }
}

// Asks for a random article. The answer is a redirect, and the Location header
// has the article address. The redirect is not followed.
const getRandomArticleUrl = async (randomUrl) => {
  const response = await request(randomUrl, {
    redirect: 'manual',
    headers: { 'User-Agent': USER_AGENT },
  })

  const location = response.headers.get('location')
  if (response.status < 300 || response.status >= 400 || !location) {
    throw new Error(`Expected a redirect from ${randomUrl}, got status ${response.status}`)
  }

  // Location can be relative, for example //en.wikipedia.org/wiki/Example,
  // so it is resolved against the address that was requested.
  const articleUrl = new URL(location, randomUrl)
  const expectedHost = new URL(randomUrl).hostname

  if (
    articleUrl.protocol !== 'https:' ||
    articleUrl.hostname !== expectedHost ||
    !articleUrl.pathname.startsWith('/wiki/') ||
    articleUrl.pathname.startsWith('/wiki/Special:')
  ) {
    throw new Error(`Redirect does not point to a Wikipedia article: ${articleUrl.href}`)
  }

  return articleUrl.href
}

const createTodo = async (backendUrl, text) => {
  const response = await request(backendUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  })
  const body = await response.text()
  if (!response.ok) {
    throw new Error(`todo-backend answered ${response.status}: ${body}`)
  }
  return JSON.parse(body)
}

const main = async () => {
  const randomUrl = requireEnv('RANDOM_ARTICLE_URL')
  const backendUrl = requireEnv('TODO_BACKEND_URL')

  // The URL is never cut, because a cut URL would not work.
  // A too long URL is skipped and another random article is asked instead.
  let text = null
  for (let attempt = 1; attempt <= MAX_ATTEMPTS && !text; attempt += 1) {
    const articleUrl = await getRandomArticleUrl(randomUrl)
    console.log(`Random article: ${articleUrl}`)
    const candidate = `Read ${articleUrl}`
    if (candidate.length <= MAX_LENGTH) {
      text = candidate
    } else {
      console.log(`The todo would be ${candidate.length} characters, more than ${MAX_LENGTH}. Trying another article.`)
    }
  }
  if (!text) {
    throw new Error(`Did not get a short enough article URL in ${MAX_ATTEMPTS} attempts`)
  }

  const todo = await createTodo(backendUrl, text)
  console.log(`Created todo ${todo.id}: ${todo.text}`)
}

main().catch((error) => {
  console.error(`Failed: ${error.message}`)
  process.exitCode = 1
})

export type SeenRequest = { url: string; method: string; headers: Record<string, string>; body: string }
export type FakeAnswer = { status?: number; body?: unknown; text?: string; headers?: Record<string, string> }

export function fakeFetch(answer: (request: SeenRequest) => FakeAnswer | Promise<FakeAnswer>) {
  const requests: SeenRequest[] = []
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const request: SeenRequest = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: init?.body === undefined || init.body === null ? '' : String(init.body),
    }
    requests.push(request)
    const reply = await answer(request)
    const text = reply.text ?? JSON.stringify(reply.body ?? {})
    return new Response(text, { status: reply.status ?? 200, headers: { 'content-type': reply.text === undefined ? 'application/json' : 'text/plain', ...reply.headers } })
  }) as typeof globalThis.fetch
  return { fetch: impl, requests }
}

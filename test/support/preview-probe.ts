export const CDN_SCRIPT = 'https://cdn.jsdelivr.net/npm/chart.js'

export const probe = (origin: string): string => `<!doctype html><title>probe</title>
<script>
const results = {}
const violations = []
document.addEventListener('securitypolicyviolation', event => violations.push(event.violatedDirective + ' ' + event.blockedURI))
const settle = (name, work) => Promise.race([work, new Promise(done => setTimeout(() => done('timeout'), 1500))]).then(value => { results[name] = value })
const loads = (tag, src) => new Promise(done => { const node = document.createElement(tag); node.onload = () => done('loaded'); node.onerror = () => done('blocked'); node.src = src; document.head.append(node) })
const attempt = (run) => { try { run(); return 'ran' } catch { return 'threw' } }
Promise.all([
  settle('fetch', fetch('${origin}/api/health').then(() => 'loaded', () => 'blocked')),
  settle('image', loads('img', '${origin}/x')),
  settle('chart', loads('script', '${CDN_SCRIPT}')),
  settle('otherCdn', loads('script', 'https://evil.example/x.js')),
]).then(() => {
  results.parent = attempt(() => parent.document.body)
  results.storage = attempt(() => localStorage.length)
  results.origin = self.origin
  results.violations = violations.sort()
  results.top = attempt(() => { top.location = '${origin}/navigated' })
  parent.postMessage(results, '*')
})
</script>`

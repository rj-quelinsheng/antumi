import { build } from 'esbuild'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'

const desktop = fileURLToPath(new URL('..', import.meta.url))
const output = path.join(desktop, process.argv.includes('--activity') ? '.discussion-activity-benchmark' : '.discussion-benchmark')
await fs.mkdir(output, {recursive:true})
const source = process.argv.slice(2).find((argument) => !argument.startsWith('--'))
const fixture = source ? JSON.parse(await fs.readFile(source, 'utf8')) : sampleFixture()

function sampleFixture() {
  const id = randomUUID()
  const members = ['Ann', 'Bob', 'Cid'].map((name, position) => ({
    id: randomUUID(), conversationId: randomUUID(), agent: 'codex', model: null,
    effort: null, name, role: '', position, status: 'idle'
  }))
  const discussion = {
    id, title: 'Long discussion benchmark', topic: 'Review the cache design', format: 'roundtable',
    projectPaths: [], members, formerMembers: [], chairId: members[0].id, maxRounds: 3,
    anonymous: false, state: 'done', step: null, round: 1, lastRound: 1, topicStart: 0,
    pinnedAt: null, archivedAt: null, createdAt: 0, updatedAt: 0
  }
  const startedAt = Date.now() - 660_000
  const markdown = '## Findings\n\n' + '- Read the current state before starting work.\n'.repeat(15) + '\n```ts\nconst cache = new Map<string, number>()\n```'
  const posts = Array.from({ length: 658 }, (_, index) => ({
    id: randomUUID(), discussionId: id, sequence: index + 1, round: 1,
    memberId: members[index % members.length].id, kind: 'reply', text: `${index + 1}\n${markdown}`,
    mentions: [], topic: false, state: 'done', error: null, stage: null, version: null,
    verdict: null, createdAt: startedAt + index * 1000, updatedAt: startedAt + index * 1000
  }))
  return { discussion, posts }
}
await build({
  entryPoints:[path.join(desktop, 'scripts/discussion-input-fixture.tsx')], outdir:output,
  bundle:true, format:'esm', platform:'browser', jsx:'automatic', minify:true,
  define:{'process.env.NODE_ENV':'"production"','import.meta.glob':'__viteGlob'}, banner:{js:'function __viteGlob(){return {}}'}, loader:{'.woff2':'file','.woff':'file','.ttf':'file','.svg':'dataurl','.jpg':'dataurl','.png':'dataurl'},
  plugins:[{name:'count-markdown-work', setup(build) {
    build.onLoad({filter:/[\\/]ChatMarkdown\.tsx$/}, async ({path:file}) => {
      const source = await fs.readFile(file, 'utf8')
      return {contents:source.replace(/(export function ChatMarkdown\([^\n]+\{\r?\n)/, '$1globalThis.__markdownRenders = (globalThis.__markdownRenders ?? 0) + 1;\n'),loader:'tsx'}
    })
  }}]
})
const requests = []
const server = createServer(async (request,response) => {
  const name = request.url === '/' ? 'index.html' : request.url?.slice(1)
  if (name === 'fixture') {response.setHeader('content-type','application/json'); response.end(JSON.stringify({ discussion: fixture.discussion })); return}
  if (name === 'rpc') {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const frame = JSON.parse(Buffer.concat(chunks).toString())
    if (frame.method === 'conversations.get') { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: null })); return }
    if (frame.method !== 'discussions.postPage') throw new Error(`Unexpected full-history request: ${frame.method}`)
    const { before, after, query = '', limit = 40 } = frame.params
    const matches = fixture.posts.filter(p => p.text.toLowerCase().includes(query.toLowerCase()))
    const eligible = matches.filter(p => (before === undefined || p.sequence < before) && (after === undefined || p.sequence > after))
    const posts = after !== undefined ? eligible.slice(0, limit) : eligible.slice(-limit)
    requests.push({ ...frame.params, returned: posts.length })
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { posts, context: [], hasEarlier: matches.some(p => p.sequence < posts[0]?.sequence), hasNewer: matches.some(p => p.sequence > posts.at(-1)?.sequence) } }))
    return
  }
  if (name === 'index.html') {response.setHeader('content-type','text/html');response.end('<link rel="stylesheet" href="/discussion-input-fixture.css"><style>html,body,#root{height:100%;margin:0}#root{display:flex}</style><div id="root"></div><script type="module" src="/discussion-input-fixture.js"></script>');return}
  try {response.setHeader('content-type',name?.endsWith('.js')?'text/javascript':name?.endsWith('.css')?'text/css':'application/octet-stream');response.end(await fs.readFile(path.join(output,path.basename(name??''))))}catch{response.statusCode=404;response.end()}
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
if (process.argv.includes('--serve')) {
  console.log(`Discussion preview: http://127.0.0.1:${server.address().port}`)
} else {
const browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'})
try {
  const page = await browser.newPage({viewport:{width:1280,height:900}})
  page.on('pageerror',error=>console.error(error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}`, {timeout:120000})
  const input=page.locator('textarea.chat-input')
  await input.waitFor({timeout:30000})
  await page.waitForFunction(() => Reflect.get(globalThis, '__historyState')()?.loading === false)
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  const before=await page.evaluate(()=>({renders:globalThis.__markdownRenders??0,nodes:document.querySelectorAll('*').length,posts:document.querySelectorAll('.discussion-msg').length}))
  await page.evaluate(()=>{globalThis.__inputPaint=[];document.addEventListener('input',()=>{const start=performance.now();requestAnimationFrame(()=>globalThis.__inputPaint.push(performance.now()-start))},true)})
  const start=performance.now()
  await input.pressSequentially('antumi input latency 1234567890',{timeout:120000})
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  const after=await page.evaluate(()=>({renders:globalThis.__markdownRenders??0,latencies:globalThis.__inputPaint,value:document.querySelector('textarea.chat-input').value}))
  const sorted=after.latencies.toSorted((a,b)=>a-b)
  const result={fixturePosts:fixture.posts.length,before,after:{...after,latencies:undefined},markdownRendersWhileTyping:after.renders-before.renders,totalTypingMs:performance.now()-start,p95InputPaintMs:sorted[Math.floor(sorted.length*.95)]??null,maxInputPaintMs:sorted.at(-1)??null}
  await page.screenshot({path:path.join(output,'discussion.png')})
  if (process.argv.includes('--activity')) {
    const latest = [...new Map(fixture.posts.map(post => [post.memberId, post])).values()]
    const pending = latest.map(post => ({ ...post, state: 'pending', text: '', error: null, updatedAt: Date.now() }))
    const members = fixture.discussion.members.map((member, index) => ({ ...member, status: index === 0 ? 'working' : index === 1 ? 'awaiting' : 'idle' }))
    await page.evaluate(({ members, pending }) => {
      Reflect.get(globalThis, '__setGroupState')({ members, state: 'running' })
      Reflect.get(globalThis, '__receiveGroupPosts')(pending)
    }, { members, pending })
    const graph = page.getByRole('region', { name: '群聊协作进度' })
    await graph.scrollIntoViewIfNeeded()
    for (const state of ['running', 'awaiting', 'queued']) {
      await graph.locator(`[data-state="${state}"]`).waitFor()
    }
    await page.screenshot({path:path.join(output,'activity-running.png')})
    const canvasBefore = await graph.locator('canvas').evaluate(canvas => canvas.toDataURL())
    await page.waitForTimeout(250)
    const canvasAfter = await graph.locator('canvas').evaluate(canvas => canvas.toDataURL())
    if (canvasBefore === canvasAfter) throw new Error('Live branch particles did not animate')
    const done = pending.map((post, index) => ({ ...post, state: index === 2 ? 'failed' : 'done', text: index === 2 ? '' : `Result from ${index}`, error: index === 2 ? 'turn-failed\nTest failure' : null, updatedAt: Date.now() + 1 }))
    await page.evaluate(({posts, members}) => { Reflect.get(globalThis, '__receiveGroupPosts')(posts); Reflect.get(globalThis, '__setGroupState')({members: members.map(member => ({...member,status:'idle'})), state:'paused'}) }, {posts:done,members})
    await graph.locator('[data-state="failed"]').waitFor()
    if (await graph.locator('[data-state="running"]').count()) throw new Error('Completed turns still show work')
    const animations = await graph.locator('.chat-delegation-orb').evaluate(orb => orb.getAnimations().length)
    if (animations) throw new Error('Finished orb did not settle')
    await graph.getByRole('button', { name: '详情', exact: true }).first().click()
    const focused = await page.evaluate(() => document.activeElement?.getAttribute('data-discussion-post'))
    if (!done.some(post => post.sequence === Number(focused))) throw new Error('Details did not focus the original message')
    await graph.scrollIntoViewIfNeeded()
    await page.screenshot({path:path.join(output,'activity-completed.png')})
    await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'})
    await page.evaluate(({members,pending}) => {
      Reflect.get(globalThis,'__setGroupState')({members})
      Reflect.get(globalThis,'__receiveGroupPosts')(pending.map(post => ({...post,updatedAt:Date.now()+100})))
    }, {members,pending})
    await graph.locator('[data-state="running"]').waitFor()
    await graph.scrollIntoViewIfNeeded()
    const reduced = await graph.locator('.chat-delegation-orb').evaluate(orb => orb.getAnimations().length)
    if (reduced) throw new Error('Reduced motion still animates the orb')
    await page.screenshot({path:path.join(output,'activity-dark-reduced.png')})
    await page.setViewportSize({width:460,height:900})
    await graph.scrollIntoViewIfNeeded()
    if (await graph.locator('.chat-delegation-caller').isVisible()) throw new Error('Narrow graph did not switch to cards')
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
    if (overflow) throw new Error('Narrow view overflows horizontally')
    await page.screenshot({path:path.join(output,'activity-narrow.png')})
    result.activity = { states: ['running','awaiting','queued','completed','failed'], particlesMove:true, completedOrbStatic:true, detailsFocusPost:true, reducedMotion:true, narrowCards:true, horizontalOverflow:false }
  }

  if (process.argv.includes('--history')) {
    const seen = new Set()
    for (let step=0;step<Math.ceil(fixture.posts.length/40)+2;step++) {
      const sequences = await page.locator('[data-discussion-post]').evaluateAll(elements=>elements.map(element=>Number(element.dataset.discussionPost)))
      for (const sequence of sequences) seen.add(sequence)
      if (sequences.length>160) throw new Error('History window grew past 160 posts')
      const earlier = page.getByRole('button', {name:/查看更早的消息/})
      if (await earlier.count()===0) break
      // Scrolling the history button into view also loads a page. Drive that same path once,
      // rather than racing a pointer click against the scroll handler replacing its target.
      const firstSequence = sequences[0]
      await page.locator('.discussion-list').evaluate(element => { element.scrollTop = 400 })
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await page.locator('.discussion-list').evaluate(element => { element.scrollTop = 0 })
      await page.waitForFunction(sequence => Number(document.querySelector('[data-discussion-post]')?.getAttribute('data-discussion-post')) !== sequence && !Reflect.get(globalThis, '__historyState')()?.loading, firstSequence)
    }
    const missing=fixture.posts.filter(post=>!seen.has(post.sequence))
    if (missing.length) throw new Error(`${missing.length} history posts became unreachable`)
    await page.getByRole('button',{name:'回到最新',exact:true}).click()
    await page.waitForFunction(() => !Reflect.get(globalThis, '__historyState')()?.loading)
    const latest=await page.locator('[data-discussion-post]').last().getAttribute('data-discussion-post')
    if (Number(latest)!==fixture.posts.at(-1).sequence) throw new Error('Back to latest lost the latest post')
    if (await input.inputValue()!==after.value) throw new Error('Paging changed the unsent draft')
    result.history={reachablePosts:seen.size,latestSequence:Number(latest),draftPreserved:true,requests:requests.length,maxFetchedPosts:Math.max(...requests.map(r=>r.returned))}
    if (requests.some(r=>r.returned>40)) throw new Error('Fetched more than one page')
    // Moving upwards uses the same page path as the explicit history button.
    await page.locator('.discussion-list').evaluate(element => { element.scrollTop = 400 })
    await page.waitForTimeout(50)
    const first = await page.locator('[data-discussion-post]').first().getAttribute('data-discussion-post')
    await page.locator('.discussion-list').evaluate(element => { element.scrollTop = 0 })
    await page.waitForFunction(sequence => document.querySelector('[data-discussion-post]')?.getAttribute('data-discussion-post') !== sequence && !Reflect.get(globalThis, '__historyState')()?.loading, first)
    result.history.scrollLoadsOlder = true
    // A query for an old post goes to storage, with bounded results and a bounded DOM.
    await input.click()
    await page.keyboard.press('Control+f')
    const find = page.locator('.chat-find input')
    await find.fill(fixture.posts[0].text.split('\n')[0].slice(0, 80))
    await page.waitForFunction(() => {
      const history = Reflect.get(globalThis, '__historyState')()
      return Boolean(history?.query) && !history.loading
    })
    if (await page.locator('[data-discussion-post]').count()>160) throw new Error('Search expanded the DOM past its bound')
    result.history.searchPaged = true
  }
  console.log(JSON.stringify(result,null,2))
  if (process.argv.includes('--check') && (result.markdownRendersWhileTyping!==0 || result.p95InputPaintMs>100 || before.posts>160)) process.exitCode=1
} finally {await browser.close();await new Promise(resolve=>server.close(resolve))}
}

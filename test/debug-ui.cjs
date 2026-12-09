const PORT = '9240'
;(async () => {
  const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
  const page = targets.find((t) => t.type === 'page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r) => ws.addEventListener('open', r, { once: true }))
  let id = 0
  const pending = new Map()
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails
      if (!String(d.url || '').includes('chrome-extension')) {
        console.log('EXC', d.text, d.exception?.description?.slice(0, 400))
      }
    }
  })
  const send = (method, params = {}) => new Promise((r) => {
    const i = ++id
    pending.set(i, r)
    ws.send(JSON.stringify({ id: i, method, params }))
  })
  const evalJs = async (exp) => {
    const r = await send('Runtime.evaluate', { expression: exp, returnByValue: true, awaitPromise: true })
    if (r.result?.exceptionDetails) console.log('EVAL ERR', r.result.exceptionDetails.exception?.description?.slice(0, 300))
    return r.result?.result?.value
  }
  await send('Runtime.enable')
  await send('Page.enable')
  await send('Page.navigate', { url: 'http://127.0.0.1:18600/' })
  await new Promise((r) => setTimeout(r, 1000))
  await evalJs(`(async()=>{
    await fetch('/web/login',{method:'POST',headers:{'content-type':'application/json',origin:location.origin},
      body:JSON.stringify({username:'admin',password:'f9'})});
    location.reload();
  })()`)
  await new Promise((r) => setTimeout(r, 2200))
  console.log('APP HIDDEN:', await evalJs(`document.getElementById('app').classList.contains('hidden')`))
  await evalJs(`document.querySelector('[data-tab=chats]').click()`)
  await new Promise((r) => setTimeout(r, 2200))
  const out = await evalJs(`JSON.stringify({
    count: document.getElementById('chatCount')?.textContent,
    items: document.querySelectorAll('#chatItems .chat-item').length,
    html: document.getElementById('chatItems')?.innerHTML.slice(0, 200)
  })`)
  console.log('RESULT', out)
  ws.close()
})()

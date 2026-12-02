import { writeFileSync, readFileSync } from 'node:fs'
const PORT='9263', BASE='http://127.0.0.1:8443'
const token=readFileSync('C:/Users/a4830/AppData/Local/Temp/v4token.txt','utf8').trim()
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms))
const targets=await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page=targets.find(t=>t.type==='page')
const ws=new WebSocket(page.webSocketDebuggerUrl)
await new Promise(r=>ws.addEventListener('open',r,{once:true}))
let seq=0;const pending=new Map()
ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id)}})
const send=(method,params={},ms=20000)=>new Promise((res,rej)=>{const i=++seq;pending.set(i,res);ws.send(JSON.stringify({id:i,method,params}));setTimeout(()=>{if(pending.has(i)){pending.delete(i);rej(new Error(method+' timeout'))}},ms)})
const ev=async(exp,ms)=>{const r=await send('Runtime.evaluate',{expression:exp,returnByValue:true,awaitPromise:true},ms);if(r.result?.exceptionDetails)return 'EXC:'+String(r.result.exceptionDetails.exception?.description).slice(0,150);return r.result?.result?.value}
const shot=async n=>{const r=await send('Page.captureScreenshot',{format:'png'},20000);writeFileSync(`test/${n}.png`,Buffer.from(r.result.data,'base64'));console.log('shot',n)}
try{
  await send('Page.enable');await send('Runtime.enable');await send('Network.enable')
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:960,deviceScaleFactor:1,mobile:false})
  // 先用 URL 形式设 cookie（需先访问同源）
  await send('Page.navigate',{url:BASE+'/'})
  await sleep(1500)
  const set=await send('Network.setCookie',{name:'dshr',value:token,url:BASE+'/',path:'/',httpOnly:true})
  console.log('setCookie:',JSON.stringify(set.result))
  await send('Page.navigate',{url:BASE+'/?v='+Date.now()})
  await sleep(3000)
  console.log('cookie存在:',await ev('document.cookie.includes("dshr")||"httpOnly(不可见)"'))
  console.log('已登录:',await ev('!document.getElementById("app").classList.contains("hidden")'))
  await ev('document.querySelector("[data-tab=upstream]").click()')
  await sleep(1800)
  await shot('v4-upstream-configured')
  console.log('列表行数:',await ev('document.querySelectorAll(".up-row").length'))
  for(const t of ['dsh','api']){ await ev(`document.querySelector('[data-utab=${t}]').click()`); await sleep(800); await shot('v4-upstream-'+t) }
  console.log('JS错误:',await ev('window.__errs?window.__errs.join("|"):"none"'))
}catch(e){console.log('ERR',e.message)}finally{ws.close()}

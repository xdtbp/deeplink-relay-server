import { writeFileSync, readFileSync } from 'node:fs'
const PORT='9263', BASE='http://127.0.0.1:8443'
const token=readFileSync('C:/Users/a4830/AppData/Local/Temp/v5token.txt','utf8').trim()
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
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false})
  await send('Page.navigate',{url:BASE+'/'});await sleep(1400)
  await send('Network.setCookie',{name:'dshr',value:token,url:BASE+'/',path:'/',httpOnly:true})
  await send('Page.navigate',{url:BASE+'/?v='+Date.now()});await sleep(2800)
  console.log('已登录:',await ev('!document.getElementById("app").classList.contains("hidden")'))
  await ev('document.querySelector("[data-tab=settings]").click()');await sleep(1400)
  await shot('v5-settings')
  console.log('能力开关卡:',await ev('!!document.getElementById("capList")'))
  console.log('对外地址:',await ev('!!document.getElementById("opOrigin")'))
  console.log('更多设置项:',await ev('[...document.querySelectorAll("#moreSettings .set-item label")].map(x=>x.textContent.trim().split(" ")[0]).join(",")'))
  await ev('document.querySelector("[data-tab=sync]").click()');await sleep(1500)
  await shot('v5-storage')
  console.log('导入按钮:',await ev('[...document.querySelectorAll("[data-spanel=storage] button")].map(b=>b.textContent.trim()).join("|")'))
  await ev('document.querySelector("[data-stab=maint]").click()');await sleep(900)
  await shot('v5-maint')
  console.log('危险操作:',await ev('[...document.querySelectorAll("#maintDanger .mi-name")].map(x=>x.textContent).join(",")'))
}catch(e){console.log('ERR',e.message)}finally{ws.close()}

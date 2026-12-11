/**
 * 自带 WebUI：单文件、零外部依赖，脚本使用 nonce CSP。
 *
 * 结构：顶栏（品牌 / 搜索 / 状态 / 用户）+ 左侧可折叠导航 + 内容区。
 * 会话管理是三栏：导航 | 会话列表 | 会话详情。
 * 图表全部手绘 SVG，不引入第三方库。
 */
export const renderWebUi = ({ nonce }) => `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="color-scheme" content="light dark" />
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme:light)" />
<meta name="theme-color" content="#0b0c0f" media="(prefers-color-scheme:dark)" />
<title>中继控制台</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='15' fill='%234d6bfe'/%3E%3Cpath d='M18 40c6-14 22-14 28 0' stroke='white' stroke-width='5' fill='none' stroke-linecap='round'/%3E%3Ccircle cx='32' cy='22' r='5' fill='white'/%3E%3C/svg%3E" />
<link rel="stylesheet" href="/vendor/katex/katex.min.css" />
<script nonce="${nonce}" src="/vendor/katex/katex.min.js" defer></script>
<script nonce="${nonce}">
/* 主题先于首帧落地，避免深浅色闪烁 */
(function () {
  try {
    var t = localStorage.getItem('relay-theme')
    if (t === 'dark' || t === 'light') document.documentElement.setAttribute('data-theme', t)
  } catch (e) { /* 隐私模式下读不到就跟随系统 */ }
})()
</script>
<style>
  /* ============================================================
     设计系统 v3 —— 单层样式表（此前四层覆盖式写法已合并）
     原则：单强调色 / 表面阶梯分层 / hairline 描边 / 数字等宽
     深浅色通过 :root[data-theme] 切换，未设置时跟随系统
     ============================================================ */

  /* ---------- 1. 设计令牌 ---------- */
  :root{
    color-scheme:light;
    /* 表面阶梯 */
    --bg:#f5f6f8;             /* canvas */
    --card:#ffffff;           /* surface-1 */
    --card-2:#f1f3f6;         /* surface-2：hover / 次级面板 */
    --card-3:#e8ebf0;         /* surface-3：按下 / 选中 */
    --border:#e2e5ea;         /* hairline */
    --border-strong:#cbd0d8;  /* hairline-strong */
    /* 文字 */
    --text:#14161a;
    --muted:#5d6470;
    --muted-2:#8a909b;
    /* 强调色：填充用 --brand，文字/图标用 --brand-text */
    --brand:#2563eb;
    --brand-hover:#1d4ed8;
    --brand-text:#2563eb;
    --brand-soft:rgba(37,99,235,.09);
    --brand-line:rgba(37,99,235,.28);
    --on-brand:#ffffff;
    /* 语义色 */
    --danger:#dc2626; --danger-soft:rgba(220,38,38,.10);
    --ok:#15803d;     --ok-soft:rgba(21,128,61,.11);
    --warn:#b45309;   --warn-soft:rgba(180,83,9,.12);
    /* 圆角阶梯 */
    --r-lg:12px;   /* 卡片 */
    --r-md:10px;   /* 内嵌面板 */
    --r-sm:8px;    /* 按钮 / 输入 */
    --r-xs:6px;    /* 胶囊 / 小按钮 */
    /* 阴影：浅色才用，深色靠表面阶梯 */
    --shadow-sm:0 1px 2px rgba(16,24,40,.04);
    --shadow:0 1px 2px rgba(16,24,40,.05),0 8px 24px -10px rgba(16,24,40,.10);
    --shadow-pop:0 18px 44px -12px rgba(16,24,40,.22),0 2px 8px rgba(16,24,40,.08);
    --ring:0 0 0 3px rgba(37,99,235,.18);
    /* 字体 */
    --sans:system-ui,-apple-system,"Segoe UI Variable Text","Segoe UI","PingFang SC","HarmonyOS Sans SC","Microsoft YaHei UI","Microsoft YaHei",sans-serif;
    --mono:ui-monospace,"SF Mono","Cascadia Mono",Menlo,Consolas,"Liberation Mono",monospace;
    /* 字号阶梯 */
    --fs-xs:11px; --fs-sm:12px; --fs-base:13px; --fs-md:13.5px; --fs-lg:15px;
    --fs-xl:18px; --fs-2xl:22px; --fs-3xl:26px;
    /* 布局 */
    --side-w:232px; --side-w-collapsed:60px; --topbar-h:56px; --content-max:1360px;
    --ease:cubic-bezier(.2,.8,.3,1);
    /* 代码高亮（浅色） */
    --tok-kw:#7c3aed; --tok-str:#15803d; --tok-num:#b45309; --tok-com:#8a909b; --tok-fn:#1d4ed8;
  }
  @media (prefers-color-scheme:dark){
    :root:not([data-theme="light"]){
      color-scheme:dark;
      --bg:#0b0c0f;
      --card:#121419;
      --card-2:#191c23;
      --card-3:#232733;
      --border:#262a33;
      --border-strong:#3b414d;
      --text:#f1f3f6;
      --muted:#9aa1ad;
      --muted-2:#6d7481;
      --brand:#3b82f6;
      --brand-hover:#60a5fa;
      --brand-text:#7db4ff;
      --brand-soft:rgba(59,130,246,.15);
      --brand-line:rgba(96,165,250,.36);
      --on-brand:#ffffff;
      --danger:#f87171; --danger-soft:rgba(248,113,113,.14);
      --ok:#4ade80;     --ok-soft:rgba(74,222,128,.13);
      --warn:#fbbf24;   --warn-soft:rgba(251,191,36,.14);
      --shadow-sm:none;
      --shadow:none;
      --shadow-pop:0 20px 48px -12px rgba(0,0,0,.6),0 2px 10px rgba(0,0,0,.45);
      --ring:0 0 0 3px rgba(96,165,250,.26);
      --tok-kw:#c084fc; --tok-str:#86efac; --tok-num:#fbbf24; --tok-com:#6d7481; --tok-fn:#93c5fd;
    }
  }
  :root[data-theme="dark"]{
    color-scheme:dark;
    --bg:#0b0c0f;
    --card:#121419;
    --card-2:#191c23;
    --card-3:#232733;
    --border:#262a33;
    --border-strong:#3b414d;
    --text:#f1f3f6;
    --muted:#9aa1ad;
    --muted-2:#6d7481;
    --brand:#3b82f6;
    --brand-hover:#60a5fa;
    --brand-text:#7db4ff;
    --brand-soft:rgba(59,130,246,.15);
    --brand-line:rgba(96,165,250,.36);
    --on-brand:#ffffff;
    --danger:#f87171; --danger-soft:rgba(248,113,113,.14);
    --ok:#4ade80;     --ok-soft:rgba(74,222,128,.13);
    --warn:#fbbf24;   --warn-soft:rgba(251,191,36,.14);
    --shadow-sm:none;
    --shadow:none;
    --shadow-pop:0 20px 48px -12px rgba(0,0,0,.6),0 2px 10px rgba(0,0,0,.45);
    --ring:0 0 0 3px rgba(96,165,250,.26);
    --tok-kw:#c084fc; --tok-str:#86efac; --tok-num:#fbbf24; --tok-com:#6d7481; --tok-fn:#93c5fd;
  }

  /* ---------- 2. 基础 ---------- */
  *{box-sizing:border-box}
  html,body{height:100%;overflow:hidden}
  body{margin:0;background:var(--bg);color:var(--text);
    font:400 var(--fs-md)/1.6 var(--sans);
    -webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;
    text-rendering:optimizeLegibility}
  a{color:var(--brand-text);text-decoration:none}
  a:hover{text-decoration:underline}
  h1,h2,h3,h4,p{margin:0}
  .hidden{display:none!important}
  .grow{flex:1;min-width:0}
  .spacer{flex:1}
  .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  .split{display:grid;grid-template-columns:1fr 1fr;gap:12px}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
  .line{display:flex;align-items:center;gap:8px}
  .meta{color:var(--muted);font-size:var(--fs-sm)}
  .hint{color:var(--muted);font-size:var(--fs-sm);line-height:1.65}
  .empty{color:var(--muted);font-size:var(--fs-base);padding:20px 0;text-align:center}
  .code{font:12px/1.6 var(--mono);background:var(--card-2);border:1px solid var(--border);
    border-radius:var(--r-sm);padding:8px 10px;word-break:break-all;color:var(--text)}

  /* ---------- 3. 外壳 ---------- */
  .shell{display:flex;flex-direction:column;height:100dvh}
  .body{flex:1;display:flex;min-height:0}
  .main{flex:1;min-width:0;display:flex;flex-direction:column;overflow:hidden}
  /* section 必须是受限高度的 flex 容器，否则 .page 的 flex:1 不生效 */
  .main>section{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden;
    animation:pageIn .26s var(--ease)}
  .main>section.hidden{display:none!important}

  /* ---------- 4. 顶栏 ---------- */
  .topbar{height:var(--topbar-h);flex:none;display:flex;align-items:center;gap:14px;padding:0 22px;
    border-bottom:1px solid var(--border);background:var(--card);position:relative;z-index:20}
  .logo{display:flex;align-items:center;gap:10px;white-space:nowrap;flex:none}
  .logo .mark{width:28px;height:28px;border-radius:8px;flex:none;color:#fff;
    background:linear-gradient(140deg,#4d7cfe,#2563eb 60%,#1d4ed8);
    display:flex;align-items:center;justify-content:center;
    box-shadow:0 2px 6px rgba(37,99,235,.28),inset 0 1px 0 rgba(255,255,255,.25)}
  .logo .mark svg{width:17px;height:17px;stroke:currentColor;fill:none;stroke-width:2;
    stroke-linecap:round;stroke-linejoin:round}
  .logo .brand{display:flex;flex-direction:column;line-height:1.2;min-width:0}
  .logo .brand b{font-size:14px;font-weight:650;letter-spacing:-.01em}
  .logo .brand i{font-style:normal;font-size:10.5px;color:var(--muted-2);font-weight:500;
    font-variant-numeric:tabular-nums}
  .topbar .spacer{flex:1}
  .topbar-right{display:flex;align-items:center;gap:10px;flex:none}
  .who{display:flex;align-items:center;gap:8px;font-size:var(--fs-base);color:var(--muted);
    white-space:nowrap;max-width:220px}
  .who #whoText{overflow:hidden;text-overflow:ellipsis}
  .avatar{width:28px;height:28px;border-radius:50%;background:var(--brand-soft);color:var(--brand-text);
    display:flex;align-items:center;justify-content:center;font-weight:650;font-size:12px;flex:none;
    object-fit:cover;border:1px solid var(--brand-line)}

  /* ---------- 5. 侧边导航 ---------- */
  .side{width:var(--side-w);flex:none;border-right:1px solid var(--border);background:var(--card);
    display:flex;flex-direction:column;transition:width .18s var(--ease);overflow:hidden}
  .side.collapsed{width:var(--side-w-collapsed)}
  .nav{flex:1;padding:12px 10px 10px;display:flex;flex-direction:column;gap:2px;overflow-y:auto;
    overflow-x:hidden}
  .nav-group{margin:16px 0 6px;padding:0 11px;font-size:10.5px;font-weight:650;letter-spacing:.07em;
    color:var(--muted-2);text-transform:uppercase;white-space:nowrap;overflow:hidden;
    transition:opacity .14s ease,height .18s ease,margin .18s ease}
  .nav-group:first-child{margin-top:2px}
  .side.collapsed .nav-group{opacity:0;height:8px;margin:8px 0 0;padding:0}
  .nav button{display:flex;align-items:center;gap:10px;height:36px;padding:0 11px;border:0;background:transparent;
    color:var(--muted);border-radius:var(--r-sm);font:inherit;font-size:var(--fs-base);font-weight:500;
    cursor:pointer;width:100%;text-align:left;white-space:nowrap;flex:none;justify-content:flex-start;
    transition:background .15s ease,color .15s ease}
  .nav button:hover{background:var(--card-2);color:var(--text)}
  .nav button.on{background:var(--brand-soft);color:var(--brand-text);font-weight:650;
    box-shadow:inset 2px 0 0 var(--brand)}
  .nav svg{width:17px;height:17px;flex:none;stroke:currentColor;fill:none;stroke-width:1.75;
    stroke-linecap:round;stroke-linejoin:round;transition:transform .16s var(--ease)}
  .nav button.on svg{transform:scale(1.05)}
  .nav .label{overflow:hidden;text-overflow:ellipsis;opacity:1;transition:opacity .14s ease}
  .side.collapsed .label{display:none}
  .side.collapsed .nav button{justify-content:center;padding:0}
  .collapser{height:42px;flex:none;border:0;border-top:1px solid var(--border);background:transparent;
    color:var(--muted);cursor:pointer;font-size:var(--fs-base);display:flex;align-items:center;gap:9px;
    padding:0 20px;border-radius:0;justify-content:flex-start;
    transition:color .15s ease,background .15s ease}
  .collapser svg{width:16px;height:16px;stroke:currentColor;fill:none;stroke-width:1.8;
    stroke-linecap:round;stroke-linejoin:round;transition:transform .2s var(--ease);flex:none}
  .collapser .t{font-size:var(--fs-base)}
  .collapser:hover{color:var(--text);background:var(--card-2)}
  .side.collapsed .collapser{padding:0;justify-content:center}
  .side.collapsed .collapser .t{display:none}
  .side.collapsed .collapser svg{transform:rotate(180deg)}

  /* ---------- 6. 页面与卡片 ---------- */
  .page{flex:1;min-height:0;overflow-y:auto;padding:26px 32px 64px;overscroll-behavior:contain}
  .page>*{max-width:var(--content-max);margin-left:auto;margin-right:auto}
  /* 表单型页面收窄阅读宽度，避免控件被拉成一条 */
  [data-view="settings"] .page>*,[data-view="profile"] .page>*,[data-view="devices"] .page>*{max-width:1120px}
  .page-head{display:flex;align-items:center;gap:14px;flex-wrap:wrap;padding-bottom:16px;margin-bottom:20px;
    border-bottom:1px solid var(--border)}
  .page-head h1{font-size:var(--fs-2xl);font-weight:680;letter-spacing:-.025em;line-height:1.25}
  .page-head .sub{color:var(--muted);font-size:var(--fs-base);margin-top:3px}
  .page-head .spacer{flex:1}

  .card{background:var(--card);border:1px solid var(--border);border-radius:var(--r-lg);
    padding:18px 20px;margin-bottom:16px;box-shadow:var(--shadow-sm)}
  .card:last-child{margin-bottom:0}
  .card-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px}
  .card-head h2{margin:0;font-size:var(--fs-base);font-weight:650;color:var(--text);letter-spacing:.01em}
  .card-head .spacer{flex:1}
  .card-head .meta{font-size:var(--fs-sm)}
  h2{font-size:var(--fs-base);margin:0 0 10px;color:var(--text);font-weight:650}
  .danger-zone{border-color:color-mix(in srgb,var(--danger) 32%,var(--border))}
  .danger-zone .card-head h2{color:var(--danger)}

  /* ---------- 7. 按钮 ---------- */
  button{height:34px;padding:0 14px;border-radius:var(--r-sm);border:1px solid transparent;
    background:var(--brand);color:var(--on-brand);font:inherit;font-size:var(--fs-base);font-weight:600;
    cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;gap:6px;
    transition:background .15s ease,border-color .15s ease,color .15s ease,box-shadow .15s ease,transform .1s ease}
  button:hover{background:var(--brand-hover)}
  button:active{transform:translateY(.5px)}
  button:focus-visible{outline:none;box-shadow:var(--ring)}
  button:disabled{opacity:.45;cursor:not-allowed;transform:none}
  button svg{width:14px;height:14px;flex:none;stroke:currentColor;fill:none;stroke-width:1.9;
    stroke-linecap:round;stroke-linejoin:round}
  button.ghost{background:var(--card);border-color:var(--border);color:var(--text)}
  button.ghost:hover{background:var(--card-2);border-color:var(--border-strong)}
  button.subtle{background:transparent;border-color:transparent;color:var(--muted)}
  button.subtle:hover{background:var(--card-2);color:var(--text)}
  button.danger{background:var(--card);border-color:color-mix(in srgb,var(--danger) 30%,var(--border));
    color:var(--danger)}
  button.danger:hover{background:var(--danger-soft);border-color:var(--danger)}
  button.small{height:28px;padding:0 10px;border-radius:var(--r-xs);font-size:var(--fs-sm)}
  button.icon{width:34px;padding:0}
  button.icon.small{width:28px}
  button.block{width:100%}

  /* ---------- 8. 表单 ---------- */
  label{display:block;font-size:var(--fs-sm);color:var(--muted);margin:10px 0 5px;font-weight:500}
  input,select,textarea{width:100%;height:36px;padding:0 12px;border-radius:var(--r-sm);
    border:1px solid var(--border);background:var(--card);color:var(--text);font:inherit;font-size:var(--fs-base);
    transition:border-color .15s ease,box-shadow .15s ease,background .15s ease}
  textarea{height:auto;min-height:76px;padding:10px 12px;line-height:1.6;resize:vertical}
  input::placeholder,textarea::placeholder{color:var(--muted-2)}
  input:hover,select:hover,textarea:hover{border-color:var(--border-strong)}
  input:focus,select:focus,textarea:focus{outline:none;border-color:var(--brand);box-shadow:var(--ring)}
  input:disabled,select:disabled,textarea:disabled{background:var(--card-2);color:var(--muted);cursor:not-allowed}
  select{-webkit-appearance:none;appearance:none;padding-right:32px;
    background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%238a909b' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E");
    background-repeat:no-repeat;background-position:right 10px center;background-size:14px 14px}
  input[type="checkbox"],input[type="radio"]{width:16px;height:16px;padding:0;margin:0;flex:0 0 auto;
    accent-color:var(--brand);vertical-align:-3px;cursor:pointer}
  input[type="range"]{height:auto;padding:0;border:0;background:transparent;accent-color:var(--brand)}
  input[type="file"]{height:auto;padding:8px 12px}
  /* 开关：隐藏原生 input，用 i 画轨道 */
  .switch{position:relative;display:inline-flex;flex:0 0 auto;cursor:pointer}
  .switch input[type="checkbox"]{position:absolute;opacity:0;width:0;height:0;margin:0}
  .switch i{width:38px;height:22px;border-radius:999px;background:var(--card-3);display:inline-block;
    position:relative;transition:background .2s ease}
  .switch i::after{content:'';position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;
    background:#fff;box-shadow:0 1px 3px rgba(15,23,42,.28);transition:transform .22s var(--ease)}
  .switch input:checked + i{background:var(--brand)}
  .switch input:checked + i::after{transform:translateX(16px)}
  .switch input:focus-visible + i{box-shadow:var(--ring)}

  /* ---------- 9. 页内 tab / 分段控件 ---------- */
  .tabs{display:flex;gap:4px;border-bottom:1px solid var(--border);margin-bottom:18px;overflow-x:auto;
    scrollbar-width:none}
  .tabs::-webkit-scrollbar{display:none}
  .tabs button{height:36px;padding:0 13px;border:0;border-bottom:2px solid transparent;background:transparent;
    color:var(--muted);font:inherit;font-size:var(--fs-base);font-weight:500;cursor:pointer;
    white-space:nowrap;border-radius:0;margin-bottom:-1px;
    transition:color .16s ease,border-color .16s ease}
  .tabs button:hover{color:var(--text);background:transparent}
  .tabs button.on{color:var(--brand-text);border-bottom-color:var(--brand);font-weight:650}
  .tab-panel{animation:tabIn .22s var(--ease)}
  .seg,.svc-metrics{display:inline-flex;background:var(--card-2);border:1px solid var(--border);
    border-radius:var(--r-sm);padding:2px;gap:2px}
  .seg button,.svc-metrics button{height:26px;padding:0 10px;border:0;background:transparent;color:var(--muted);
    font-size:var(--fs-sm);font-weight:500;border-radius:var(--r-xs);cursor:pointer;
    transition:color .18s ease,background .22s var(--ease),box-shadow .22s ease}
  .seg button:hover,.svc-metrics button:hover{color:var(--text);background:transparent}
  .seg button.on,.svc-metrics button.on{background:var(--card);color:var(--text);font-weight:650;
    box-shadow:0 1px 2px rgba(15,23,42,.10)}
  .tabs-sub{display:inline-flex;gap:4px;padding:3px;background:var(--card-2);
    border:1px solid var(--border);border-radius:var(--r-sm);margin-top:14px}
  .tabs-sub button{border:0;background:transparent;height:28px;padding:0 12px;border-radius:var(--r-xs);
    font-size:var(--fs-sm);color:var(--muted);cursor:pointer;font-weight:500}
  .tabs-sub button:hover{color:var(--text)}
  .tabs-sub button.on{background:var(--card);color:var(--text);font-weight:650;
    box-shadow:0 1px 2px rgba(15,23,42,.10)}

  /* ---------- 10. 徽标与胶囊 ---------- */
  .chip{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border-radius:999px;
    font-size:var(--fs-xs);font-weight:650;background:var(--card-2);color:var(--muted);white-space:nowrap;
    border:1px solid var(--border)}
  .chip.ok{background:var(--ok-soft);color:var(--ok);border-color:transparent}
  .chip.warn{background:var(--warn-soft);color:var(--warn);border-color:transparent}
  .pill{display:inline-flex;align-items:center;font-size:10.5px;padding:1px 7px;border-radius:var(--r-xs);
    background:var(--card-2);color:var(--muted);font-weight:650;white-space:nowrap}
  .pill.ok{background:var(--ok-soft);color:var(--ok)}
  .pill.bad{background:var(--danger-soft);color:var(--danger)}
  .pill.warn{background:var(--warn-soft);color:var(--warn)}

  /* ---------- 11. 列表与条目 ---------- */
  .list{display:flex;flex-direction:column;gap:7px}
  .item{display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--border);
    border-radius:var(--r-sm);min-width:0;background:var(--card);
    transition:border-color .15s ease,background .15s ease}
  .item:hover{background:var(--card-2);border-color:var(--border-strong)}
  .item .name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
    font-weight:550;font-size:var(--fs-base)}
  /* 行内说明可能很长（邮箱 / 余额），必须可收缩，否则窄屏会把右侧按钮挤出卡片 */
  .item .meta{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

  /* ---------- 12. 指标卡 ---------- */
  .stat-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:14px;margin-bottom:16px}
  .stat-card{background:var(--card);border:1px solid var(--border);border-radius:var(--r-lg);
    padding:16px 18px;box-shadow:var(--shadow-sm);display:flex;gap:12px;align-items:flex-start;
    transition:border-color .16s ease}
  .stat-card:hover{border-color:var(--border-strong)}
  .stat-ico{width:34px;height:34px;flex:none;border-radius:var(--r-sm);display:flex;align-items:center;
    justify-content:center;background:var(--brand-soft);color:var(--brand-text)}
  .stat-ico svg{width:17px;height:17px;stroke:currentColor;fill:none;stroke-width:1.8;
    stroke-linecap:round;stroke-linejoin:round}
  .stat-card .k{color:var(--muted);font-size:var(--fs-sm);font-weight:500}
  .stat-card .v{font-size:var(--fs-3xl);font-weight:680;font-variant-numeric:tabular-nums;
    letter-spacing:-.035em;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .stat-card .d{color:var(--muted-2);font-size:var(--fs-xs);margin-top:1px}
  .stat-label{font-size:var(--fs-xs);color:var(--muted);margin-bottom:2px}
  .stat{font-size:var(--fs-2xl);font-weight:680;font-variant-numeric:tabular-nums;letter-spacing:-.03em}

  /* ---------- 13. 设置行（开关 / 数值） ---------- */
  .settings-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px}
  .set-group{grid-column:1/-1;display:flex;align-items:center;gap:10px;font-size:10.5px;font-weight:650;
    letter-spacing:.07em;color:var(--muted-2);text-transform:uppercase;margin-top:6px}
  .set-group::after{content:'';flex:1;height:1px;background:var(--border)}
  .set-group:first-child{margin-top:0}
  .set-item{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:3px 16px;align-items:center;
    padding:12px 14px;border:1px solid var(--border);border-radius:var(--r-md);background:var(--card);
    transition:border-color .15s ease,background .15s ease}
  .set-item:hover{border-color:var(--border-strong)}
  .set-item label{grid-column:1;grid-row:1;margin:0;font-size:var(--fs-base);font-weight:600;color:var(--text);
    display:flex;align-items:center;gap:8px}
  .set-item .control{grid-column:2;grid-row:1 / span 2;display:flex;align-items:center;justify-content:flex-end;gap:6px}
  .set-item .control input,.set-item .control select{width:132px;height:32px;text-align:right}
  .set-item .control input[type="checkbox"]{width:16px;height:16px}
  .set-item .hint{grid-column:1;grid-row:2;margin:0;font-size:var(--fs-xs);color:var(--muted-2);line-height:1.55}
  .set-item .unit{font-size:var(--fs-xs);color:var(--muted);flex:none}
  /* 设置卡片（开关行） */
  .set-card{margin-top:14px;border:1px solid var(--border);border-radius:var(--r-md);overflow:hidden;
    background:var(--card)}
  .set-title{padding:10px 14px;font-size:var(--fs-sm);font-weight:650;background:var(--card-2);
    border-bottom:1px solid var(--border);color:var(--text)}
  .set-row{display:flex;align-items:center;gap:16px;padding:12px 14px;border-bottom:1px solid var(--border)}
  .set-row:last-of-type{border-bottom:0}
  .set-text{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
  .set-text b{font-size:var(--fs-base);font-weight:600}
  .set-text span{font-size:var(--fs-xs);color:var(--muted);line-height:1.5}
  .set-input{display:flex;align-items:center;gap:6px;flex:0 0 auto}
  .set-input input{width:96px;height:32px;text-align:right}
  .set-input em{font-style:normal;font-size:var(--fs-xs);color:var(--muted)}
  .set-foot{display:flex;align-items:center;gap:10px;padding:10px 14px;background:var(--card-2)}

  /* ---------- 14. 令牌表单 ---------- */
  .token-form{padding:8px 0 2px}
  .token-caps{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px}
  .token-caps .pill{font-size:10px;padding:1px 6px}
  #runtimeInfo{grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px}
  #runtimeInfo>div{min-width:0}
  #runtimeInfo>div>div:last-child{word-break:break-all;font-size:var(--fs-sm);line-height:1.55;
    font-family:var(--mono);color:var(--text)}
  /* 卡片里直接铺满的控件收窄，避免一条输入框横跨整屏 */
  .card>select,.card>input:not([type=checkbox]):not([type=range]){max-width:440px}
  .id-local{margin-top:10px}
  .upd-progress{margin-top:12px}


  /* ---------- 15. 图表与悬浮提示 ---------- */
  .chart-box{width:100%;position:relative}
  .chart-box svg{display:block;width:100%;overflow:visible}
  .chart-box svg text{font-size:10px;font-family:var(--sans)}
  .legend{display:flex;gap:12px;flex-wrap:wrap}
  .legend span{display:inline-flex;align-items:center;gap:5px;font-size:var(--fs-xs);color:var(--muted)}
  .legend i{width:8px;height:8px;border-radius:2px;display:inline-block}
  .tip{position:absolute;pointer-events:none;background:var(--card);border:1px solid var(--border-strong);
    border-radius:var(--r-sm);padding:6px 9px;font-size:var(--fs-xs);box-shadow:var(--shadow-pop);
    white-space:nowrap;transform:translate(-50%,-125%);opacity:0;transition:opacity .12s;z-index:5;
    line-height:1.55;color:var(--text)}
  .tip.show{opacity:1}
  .tip b{font-weight:650}
  .tip-bar{transform:translate(-50%,8px)}
  .tip .tip-rows{display:flex;flex-direction:column;gap:2px;margin-top:3px}
  .tip .tip-rows i{display:inline-block;width:7px;height:7px;border-radius:2px;margin-right:5px}
  .tip .tip-sum{margin-top:4px;padding-top:3px;border-top:1px solid var(--border);color:var(--muted);
    font-size:10.5px}
  .svc-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}
  .svc-card{background:var(--card);border:1px solid var(--border);border-radius:var(--r-lg);padding:15px 16px;
    box-shadow:var(--shadow-sm);display:flex;flex-direction:column;gap:8px}
  .svc-top{display:flex;align-items:center;gap:8px;min-width:0}
  .svc-dot{width:8px;height:8px;border-radius:3px;flex:none}
  .svc-name{font-weight:650;font-size:var(--fs-base);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .svc-total{margin-left:auto;font-variant-numeric:tabular-nums;font-weight:680;font-size:var(--fs-lg)}
  .svc-sub{display:flex;align-items:center;gap:8px;flex-wrap:wrap}

  /* ---------- 16. 存储环形图 ---------- */
  .storage-flex{display:flex;gap:24px;align-items:center;flex-wrap:wrap;margin:6px 0 4px}
  .donut-wrap{position:relative;width:136px;height:136px;flex:none}
  .donut{width:136px;height:136px;transform:rotate(-90deg)}
  .donut circle{transition:stroke-dasharray .5s var(--ease),stroke-width .15s ease}
  .donut circle.seg:hover{stroke-width:15}
  .donut-center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;
    justify-content:center;pointer-events:none;gap:1px}
  .donut-center .dc-v{font-size:var(--fs-lg);font-weight:680;letter-spacing:-.02em;
    font-variant-numeric:tabular-nums}
  .donut-center .dc-k{font-size:10px;color:var(--muted)}
  .storage-legend{display:flex;flex-direction:column;gap:9px;flex:1;min-width:180px}
  .storage-legend .lg{display:flex;align-items:center;gap:9px;font-size:var(--fs-base)}
  .storage-legend .lg i{width:9px;height:9px;border-radius:3px;flex:none}
  .storage-legend .lg .lg-k{color:var(--muted)}
  .storage-legend .lg .lg-v{margin-left:auto;font-variant-numeric:tabular-nums;font-weight:650}
  .storage-legend .lg .lg-p{color:var(--muted-2);font-size:var(--fs-xs);width:46px;text-align:right;flex:none}

  /* ---------- 17. 图片压缩 ---------- */
  .cz-card{padding-bottom:18px}
  .cz-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
  @media (max-width:620px){.cz-stats{grid-template-columns:1fr}}
  .cz-stat{display:flex;flex-direction:column;gap:5px;padding:14px 16px;border:1px solid var(--border);
    border-radius:var(--r-md);background:var(--card-2)}
  .cz-stat i{font-style:normal;font-size:var(--fs-xs);color:var(--muted);letter-spacing:.02em}
  .cz-stat b{font-size:var(--fs-xl);font-weight:650;font-family:var(--mono);letter-spacing:-.02em}
  .cz-options{margin-top:14px;padding:14px;border:1px solid var(--border);border-radius:var(--r-md);
    background:var(--card-2)}
  .cz-options-head{display:flex;align-items:center;gap:10px;margin-bottom:12px}
  .cz-options-head b{font-size:var(--fs-base)}
  .cz-options-head .meta{margin-left:auto;font-size:var(--fs-xs)}
  .cz-presets{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
  @media (max-width:900px){.cz-presets{grid-template-columns:1fr}}
  .cz-preset{display:flex;flex-direction:column;gap:6px;padding:14px 16px;border:1px solid var(--border);
    border-radius:var(--r-md);cursor:pointer;background:var(--card);
    transition:border-color .15s ease,box-shadow .15s ease,transform .15s ease}
  .cz-preset:hover{border-color:var(--border-strong);transform:translateY(-1px)}
  .cz-preset.on{border-color:var(--brand);box-shadow:0 0 0 3px var(--brand-soft)}
  .cz-preset .t{display:flex;align-items:center;gap:8px;font-size:var(--fs-md);font-weight:650}
  .cz-preset .t em{font-style:normal;font-size:10.5px;font-weight:650;color:var(--brand-text);
    background:var(--brand-soft);border-radius:999px;padding:1px 8px}
  .cz-preset .d{font-size:var(--fs-sm);color:var(--muted);line-height:1.65}
  .cz-preset .f{display:flex;gap:12px;flex-wrap:wrap;font-size:10.5px;color:var(--muted-2);
    font-variant-numeric:tabular-nums}
  .cz-custom{display:flex;flex-direction:column;gap:12px;padding:14px 16px;border:1px dashed var(--border-strong);
    border-radius:var(--r-md);background:var(--card);margin-top:10px}
  .cz-field{display:flex;align-items:center;gap:10px;font-size:var(--fs-sm);color:var(--muted)}
  .cz-field span{width:82px;flex:0 0 auto}
  .cz-field input[type=range]{flex:1;min-width:0}
  .cz-field b{width:46px;text-align:right;font-family:var(--mono);font-size:var(--fs-sm);color:var(--text)}
  .cz-field em{font-style:normal;font-size:10.5px;color:var(--muted-2)}
  .cz-field select,.cz-field input[type=number]{flex:1;min-width:0}
  .cz-runbar{display:flex;flex-wrap:wrap;align-items:center;gap:14px;margin-top:14px;
    padding:14px 16px;border:1px solid var(--border);border-radius:var(--r-md);background:var(--card-2)}
  .cz-runbar .cz-progress{flex:1 1 100%;margin:0}
  .cz-runbar .cz-result{flex:1 1 100%;min-height:0;padding:0;border:0;background:transparent;
    font-size:var(--fs-sm);color:var(--muted);line-height:1.6}
  .cz-speed{display:flex;align-items:center;gap:12px;font-size:var(--fs-sm);color:var(--muted)}
  .cz-speed .lb{width:82px;flex:0 0 auto}
  .cz-seg{display:inline-flex;border:1px solid var(--border);border-radius:var(--r-sm);overflow:hidden;
    background:var(--card)}
  .cz-seg button{height:30px;border:0;background:transparent;color:var(--muted);font-size:var(--fs-sm);
    padding:0 14px;cursor:pointer;border-right:1px solid var(--border);font-weight:500;border-radius:0}
  .cz-seg button:last-child{border-right:0}
  .cz-seg button:hover{background:var(--card-2);color:var(--text)}
  .cz-seg button.on{background:var(--brand);color:var(--on-brand);font-weight:650}
  .cz-actions{display:flex;gap:10px;flex-wrap:wrap;margin-left:auto}
  .cz-actions button{min-width:108px}

  /* ---------- 18. 维护操作 ---------- */
  .maint-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:10px}
  .maint-item{display:flex;flex-direction:column;gap:7px;padding:14px 15px;border:1px solid var(--border);
    border-radius:var(--r-md);background:var(--card);transition:border-color .15s ease,background .15s ease}
  .maint-item:hover{border-color:var(--border-strong);background:var(--card-2)}
  .maint-item .mi-head{display:flex;align-items:center;gap:8px}
  .maint-item .mi-name{font-size:var(--fs-base);font-weight:650}
  .maint-item .mi-desc{font-size:var(--fs-sm);color:var(--muted);line-height:1.6;flex:1}
  .maint-item .mi-foot{display:flex;align-items:center;gap:8px;margin-top:2px}
  .maint-item .mi-result{font-size:var(--fs-xs);color:var(--ok);flex:1;min-width:0;overflow:hidden;
    text-overflow:ellipsis;white-space:nowrap}
  .maint-item.danger{border-color:color-mix(in srgb,var(--danger) 26%,var(--border))}
  .maint-item.danger .mi-name{color:var(--danger)}

  /* ---------- 19. 上游编排画布 ---------- */
  .board-card{padding-bottom:0;overflow:hidden}
  .board-tools{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
  .board-body{display:grid;grid-template-columns:minmax(0,1fr) 236px;border-top:1px solid var(--border)}
  .board-main{padding:16px 18px 20px;min-width:0;min-height:0;overflow-x:auto}
  .board-root{display:flex;align-items:baseline;gap:8px;margin-bottom:10px}
  .board-root b{font-size:var(--fs-base);font-weight:650}
  .board-root span{font-size:var(--fs-xs);color:var(--muted-2)}
  .board-rails{display:grid;grid-template-columns:repeat(4,minmax(190px,1fr));gap:10px;margin-bottom:2px}
  .rail{text-align:center;padding:6px 0 9px;border-bottom:1px solid var(--border);position:relative}
  .rail b{display:block;font-size:var(--fs-sm);font-weight:650;color:var(--text)}
  .rail i{display:block;font-style:normal;font-size:10px;color:var(--muted-2);margin-top:1px}
  .rail::after{content:'';position:absolute;left:50%;bottom:-7px;width:1px;height:6px;background:var(--border)}
  .board-lanes{display:grid;grid-template-columns:repeat(4,minmax(190px,1fr));gap:8px 10px;
    align-items:stretch;padding-top:10px}
  .cell[data-cap="files"],.cell[data-cap="search"],.cell[data-cap="speech"]{
    border-left:1px dashed color-mix(in srgb,var(--border) 75%,transparent);padding-left:10px}
  /* 每个格子固定高度，空槽也画虚线框——像表格一样确定落点 */
  .cell{position:relative;display:flex;flex-direction:column;justify-content:center;
    min-height:58px;border-radius:var(--r-sm);min-width:0}
  .cell-slot{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
    border:1px dashed color-mix(in srgb,var(--border-strong) 70%,transparent);border-radius:var(--r-sm);
    font-size:var(--fs-xs);color:var(--muted-2);
    transition:border-color .14s ease,background .14s ease,color .14s ease}
  .cell:hover .cell-slot{border-color:var(--border-strong);color:var(--muted)}
  .cell.over-top .cell-slot,.cell.over-bottom .cell-slot{
    border-color:var(--brand);background:var(--brand-soft);color:var(--brand-text)}
  .cell.over-top::before,.cell.over-bottom::after{content:'';position:absolute;left:2px;right:2px;height:2px;
    background:var(--brand);border-radius:2px;box-shadow:0 0 0 3px var(--brand-soft);z-index:3}
  .cell.over-top::before{top:-5px}
  .cell.over-bottom::after{bottom:-5px}
  .blk{min-height:52px;justify-content:center}
  .blk{position:relative;display:flex;flex-direction:column;gap:2px;padding:8px 24px 8px 12px;
    border-radius:var(--r-sm);border:1px solid var(--border);background:var(--card);cursor:grab;
    box-shadow:var(--shadow-sm);
    transition:transform .12s ease,box-shadow .12s ease,border-color .12s ease}
  .blk::before{content:'';position:absolute;left:0;top:7px;bottom:7px;width:3px;
    border-radius:0 3px 3px 0;background:var(--accent,#c7d2fe)}
  .blk:hover{transform:translateY(-1px);box-shadow:var(--shadow);border-color:var(--border-strong)}
  .blk.dragging{opacity:.35}
  .blk.off{opacity:.6}
  .blk .bt{font-size:var(--fs-sm);font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
    display:flex;align-items:center;gap:6px}
  .blk .bs{font-size:10.5px;color:var(--muted);display:flex;gap:6px;align-items:center;
    white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .blk .dots{position:absolute;top:4px;right:4px;border:0;background:transparent;height:auto;width:auto;
    color:var(--muted-2);cursor:pointer;padding:4px 6px;border-radius:var(--r-xs);font-size:12px;
    line-height:1;letter-spacing:1px;opacity:.5;transition:opacity .12s,background .12s}
  .blk:hover .dots{opacity:1}
  .blk .dots:hover{background:var(--card-2);color:var(--text)}
  .board-pool{border-left:1px solid var(--border);background:var(--card-2);padding:16px 12px;
    display:flex;flex-direction:column;gap:8px;min-width:0}
  .pool-head{display:flex;align-items:baseline;justify-content:space-between;gap:6px;
    font-size:var(--fs-sm);font-weight:650}
  .pool-items{display:flex;flex-direction:column;gap:6px;min-height:60px;padding:0;border-radius:var(--r-sm)}
  .pool-items.over{outline:1px dashed var(--brand-line);outline-offset:3px}
  .pool-chip{position:relative;display:flex;flex-direction:column;gap:1px;padding:7px 9px 7px 14px;
    border-radius:var(--r-sm);border:1px solid var(--border);background:var(--card);cursor:grab;
    transition:transform .12s,box-shadow .12s,border-color .12s}
  .pool-chip::before{content:'';position:absolute;left:0;top:6px;bottom:6px;width:3px;border-radius:0 3px 3px 0;
    background:var(--accent,#c7d2fe)}
  .pool-chip:hover{transform:translateY(-1px);box-shadow:var(--shadow);border-color:var(--border-strong)}
  .pool-chip .n{font-size:var(--fs-sm);font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .pool-chip .s{font-size:10px;color:var(--muted)}
  .pool-tip{font-size:10px;color:var(--muted-2);line-height:1.6;margin-top:auto}
  .pool-empty{font-size:var(--fs-xs);color:var(--muted-2);text-align:center;padding:20px 6px;line-height:1.6}
  /* 空槽右上角的 + */
  .slot-add{position:absolute;top:4px;right:4px;width:20px;height:20px;border-radius:var(--r-xs);
    border:1px solid var(--border);background:var(--card);color:var(--muted);font-size:13px;
    line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;
    opacity:.5;padding:0;transition:opacity .12s ease,background .12s ease,color .12s ease,border-color .12s ease}
  .cell:hover .slot-add,.lane-slot:hover .slot-add{opacity:1}
  .slot-add:hover{background:var(--brand);border-color:var(--brand);color:var(--on-brand)}
  @media (max-width:1080px){
    .board-body{grid-template-columns:minmax(0,1fr)}
    .board-pool{border-left:0;border-top:1px solid var(--border)}
    .pool-items{flex-direction:row;flex-wrap:wrap}
    .pool-chip{min-width:140px;flex:1}
  }
  @media (max-width:820px){.board-rails,.board-lanes{grid-template-columns:repeat(2,1fr)}}
  @media (max-width:1100px){
    .board-rails,.board-lanes{min-width:820px}
    .slot-add{opacity:.7}
  }
  /* 详情 / 选择弹层 */
  .chip-box{display:flex;flex-wrap:wrap;gap:6px;min-height:40px;padding:8px 10px;border:1px solid var(--border);
    border-radius:var(--r-sm);background:var(--card-2)}
  .chip-box:empty::before{content:'还没有模型';font-size:var(--fs-xs);color:var(--muted-2)}
  .chip-tag{display:inline-flex;align-items:center;gap:6px;font-size:var(--fs-sm);padding:4px 9px;
    border-radius:999px;background:var(--brand-soft);border:1px solid var(--brand-line);color:var(--brand-text)}
  .chip-tag button{border:0;background:transparent;color:inherit;cursor:pointer;font-size:12px;line-height:1;
    padding:0;height:auto;width:auto}
  .pick-wrap{display:flex;flex-wrap:wrap;gap:6px;margin-top:4px}
  .pick-chip{font-size:var(--fs-sm);padding:5px 11px;border-radius:999px;border:1px solid var(--border);
    background:var(--card-2);color:var(--text);cursor:pointer;height:auto;font-weight:500}
  .pick-chip:hover{border-color:var(--border-strong)}
  .pick-chip.on{background:var(--brand-soft);border-color:var(--brand-line);color:var(--brand-text);font-weight:650}
  .pick-row{display:block;width:100%;height:auto;min-height:46px;text-align:left;padding:10px 12px;margin-top:6px;
    border-radius:var(--r-sm);border:1px solid var(--border);background:var(--card-2);
    font-size:var(--fs-base);cursor:pointer;line-height:1.5;justify-content:flex-start;font-weight:500;color:var(--text)}
  .pick-row:hover{border-color:var(--brand);background:var(--brand-soft)}
  .pick-row b{display:block;font-size:var(--fs-base);font-weight:650;color:var(--text)}
  .pick-row .pick-meta{display:block;font-size:var(--fs-xs);color:var(--muted);margin-top:2px}
  .bx-mask{position:fixed;inset:0;background:rgba(15,23,42,.36);backdrop-filter:blur(3px);
    display:flex;align-items:center;justify-content:center;z-index:80;animation:bxFade .16s ease;padding:16px}
  .bx-card{width:min(460px,100%);background:var(--card);border:1px solid var(--border);border-radius:var(--r-lg);
    padding:20px;box-shadow:var(--shadow-pop);animation:bxPop .2s var(--ease)}
  .bx-card h3{font-size:var(--fs-lg);font-weight:650;margin-bottom:3px}
  .bx-card .bx-sub{font-size:var(--fs-sm);color:var(--muted);margin-bottom:14px}
  .bx-row{display:flex;justify-content:space-between;gap:12px;font-size:var(--fs-base);padding:7px 0;
    border-bottom:1px dashed var(--border)}
  .bx-row:last-of-type{border-bottom:0}
  .bx-row span:first-child{color:var(--muted)}
  .bx-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:16px}

  /* ---------- 20. 连通性检测 ---------- */
  .probe-card{margin-bottom:16px}
  .probe-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 14px}
  .probe-row{display:flex;align-items:center;gap:10px;padding:9px 11px;border-radius:var(--r-sm);
    border:1px solid var(--border);background:var(--card-2);min-width:0}
  .probe-dot{width:8px;height:8px;border-radius:50%;background:var(--muted-2);flex:0 0 auto}
  .probe-dot[data-state="ok"]{background:var(--ok);box-shadow:0 0 0 3px var(--ok-soft)}
  .probe-dot[data-state="warn"]{background:var(--warn);box-shadow:0 0 0 3px var(--warn-soft)}
  .probe-dot[data-state="fail"]{background:var(--danger);box-shadow:0 0 0 3px var(--danger-soft)}
  .probe-dot[data-state="running"]{background:var(--brand);animation:pulse .9s ease-in-out infinite}
  .probe-main{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
  .probe-main b{font-size:var(--fs-base);font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .probe-main span{font-size:10.5px;color:var(--muted)}
  .probe-result{font-size:var(--fs-xs);color:var(--muted);max-width:180px;overflow:hidden;
    text-overflow:ellipsis;white-space:nowrap;flex:0 0 auto}
  @media (max-width:1200px){.probe-list{grid-template-columns:1fr}}

  /* ---------- 21. DS 独立路线 ---------- */
  .lane-card{margin-bottom:16px}
  .lane-columns{display:grid;grid-template-columns:1fr 1fr;gap:12px;min-width:0}
  @media (max-width:1100px){.lane-columns{grid-template-columns:1fr}}
  .lane-layout{display:grid;grid-template-columns:minmax(0,3fr) minmax(190px,1fr);gap:12px}
  .lane-box{position:relative;border:1px dashed var(--border-strong);border-radius:var(--r-md);padding:12px;
    background:var(--card-2);min-height:150px;min-width:0}
  .lane-box-head{display:flex;align-items:center;gap:8px;font-size:var(--fs-xs);color:var(--muted);
    margin-bottom:10px}
  .lane-box-head em{font-style:normal;color:var(--muted-2);font-size:10.5px}
  .lane-clear{font-size:var(--fs-xs);padding:4px 10px;border-radius:var(--r-xs);line-height:1.5;height:auto;
    border:1px solid var(--border);background:var(--card);color:var(--muted);cursor:pointer;font-weight:500}
  .lane-clear:hover{border-color:var(--danger);color:var(--danger);background:var(--danger-soft)}
  .lane-track{display:flex;flex-direction:column;gap:6px;min-height:46px;border-radius:var(--r-sm)}
  .lane-track.over{outline:1px dashed var(--brand-line);outline-offset:3px}
  .lane-node{position:relative;display:flex;flex-direction:column;gap:1px;padding:9px 46px 9px 12px;
    border-radius:var(--r-sm);border:1px solid var(--border);background:var(--card);cursor:grab;
    box-shadow:var(--shadow-sm);transition:border-color .12s ease,box-shadow .12s ease,transform .12s ease}
  .lane-node:hover{border-color:var(--border-strong);transform:translateY(-1px)}
  .lane-node::before{content:'';position:absolute;left:0;top:7px;bottom:7px;width:3px;
    border-radius:0 3px 3px 0;background:var(--accent,#818cf8)}
  .lane-node.dragging{opacity:.35}
  .lane-node.off{opacity:.6}
  .lane-node.over-top{box-shadow:0 -2px 0 var(--brand)}
  .lane-node.over-bottom{box-shadow:0 2px 0 var(--brand)}
  .lane-node b{font-size:var(--fs-sm);font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .lane-node span{font-size:10.5px;color:var(--muted)}
  .lane-node .dots,.lane-node .lane-x{position:absolute;top:50%;transform:translateY(-50%);
    border:0;background:transparent;color:var(--muted-2);cursor:pointer;border-radius:var(--r-xs);
    padding:4px 6px;line-height:1;font-size:12px;height:auto;width:auto}
  .lane-node .dots{right:26px}
  .lane-node .lane-x{right:4px;font-size:13px;color:var(--muted)}
  .lane-node .dots:hover,.lane-node .lane-x:hover{background:var(--card-2);color:var(--text)}
  .lane-slot{position:relative;display:flex;align-items:center;justify-content:center;
    min-height:46px;border:1px dashed var(--border-strong);border-radius:var(--r-sm);color:var(--muted-2);
    font-size:var(--fs-xs);transition:border-color .12s ease,color .12s ease,background .12s ease}
  .lane-slot:hover{border-color:var(--border-strong);color:var(--muted)}
  .lane-slot.over{border-color:var(--brand);color:var(--brand-text);background:var(--brand-soft)}
  .lane-pool{display:flex;flex-direction:column;gap:8px;border:1px dashed var(--border-strong);
    border-radius:var(--r-md);padding:12px;background:var(--card-2)}
  .lane-pool.over{border-color:var(--brand)}
  .lane-group{display:flex;flex-direction:column;gap:6px}
  .lane-group + .lane-group{margin-top:2px;padding-top:8px;border-top:1px dashed var(--border)}
  .lane-group-head{font-size:10px;font-weight:650;letter-spacing:.05em;color:var(--muted-2);
    text-transform:uppercase}
  .lane-pool-items{display:flex;flex-direction:column;gap:6px;min-height:56px}
  .lane-pool-tip{font-size:10px;color:var(--muted-2);line-height:1.5;margin-top:auto}
  @media (max-width:1100px){.lane-layout{grid-template-columns:1fr}}

  /* ---------- 22. 官方聊天记录 ---------- */
  .ds-layout{display:grid;grid-template-columns:minmax(300px,340px) minmax(0,1fr);gap:14px;align-items:start}
  .ds-side{display:flex;flex-direction:column;gap:14px;min-width:0}
  .ds-main{min-width:0}
  .ds-list{display:flex;flex-direction:column;max-height:calc(100vh - 300px);min-height:340px;overflow:auto;
    border:1px solid var(--border);border-radius:var(--r-md)}
  .ds-item{display:flex;align-items:center;gap:10px;padding:10px 12px;border-bottom:1px solid var(--border);
    cursor:pointer;transition:background .14s ease}
  .ds-item:last-child{border-bottom:none}
  .ds-item:hover{background:var(--card-2)}
  .ds-item .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--fs-base)}
  .ds-item .tm{width:104px;text-align:right;font-size:var(--fs-xs);color:var(--muted-2);white-space:nowrap;
    font-variant-numeric:tabular-nums}
  .ds-badge{min-width:62px;text-align:center;font-size:10px;line-height:1.6;padding:1px 6px;border-radius:999px;
    border:1px solid var(--border);color:var(--muted);white-space:nowrap;font-weight:650}
  .ds-badge.new{color:var(--warn);border-color:color-mix(in srgb,var(--warn) 45%,var(--border));
    background:var(--warn-soft)}
  .ds-badge.newer{color:var(--ok);border-color:color-mix(in srgb,var(--ok) 45%,var(--border));
    background:var(--ok-soft)}
  .ds-badge.same{opacity:.6}
  .ds-sched{display:flex;flex-direction:column;gap:10px}
  .ds-sched .line{display:flex;align-items:center;gap:8px;white-space:nowrap;font-size:var(--fs-base)}
  .ds-sched input[type=number]{width:100px;flex:0 0 auto}
  .ds-async{margin-top:14px;padding-top:12px;border-top:1px dashed var(--border);display:flex;
    flex-direction:column;gap:9px}
  .ds-async-head{font-size:var(--fs-base);font-weight:650;color:var(--text)}
  .ds-async .line{display:flex;align-items:center;gap:8px;white-space:nowrap;font-size:var(--fs-base)}
  .ds-async input[type=number]{width:100px;flex:0 0 auto}
  .ds-add{margin-top:12px;padding:12px;border:1px solid var(--border);border-radius:var(--r-md);
    background:var(--card-2)}
  .ds-add-row{display:flex;align-items:center;gap:10px}
  .ds-add-row label{width:64px;flex:0 0 auto;margin:0}
  .ds-add-row input{flex:1}
  .ds-token-box{border:1px solid var(--border);border-radius:var(--r-md);padding:10px 12px;background:var(--card-2)}
  .ds-token-box summary{cursor:pointer;font-size:var(--fs-base);color:var(--muted)}
  .ds-token-box summary:hover{color:var(--text)}
  .ds-token-box label{margin-top:10px}
  .ds-token-box textarea{width:100%;font-family:var(--mono);font-size:var(--fs-sm);resize:vertical;min-height:64px}
  @media (max-width:900px){
    .ds-layout{grid-template-columns:1fr}
    .ds-list{max-height:480px}
  }

  /* ---------- 23. 备份策略与列表 ---------- */
  .bk-policy{margin-top:14px;padding:12px 14px;border:1px solid var(--border);border-radius:var(--r-md);
    background:var(--card-2)}
  .bk-policy .set-card{margin-top:0}
  .bk-item{align-items:center;gap:8px;padding:10px 12px;border:1px solid var(--border);
    border-radius:var(--r-sm);margin-bottom:6px}
  .bk-stats .stat-card .v{font-size:var(--fs-xl);white-space:nowrap}

  /* ---------- 24. 进度条 ---------- */
  .import-bar{padding:10px 12px;border-bottom:1px solid var(--border);background:var(--card-2);flex:none;
    border-radius:var(--r-sm)}
  .import-track{height:5px;border-radius:3px;background:var(--brand-soft);overflow:hidden}
  .import-fill{height:100%;width:0;border-radius:3px;background:var(--brand);
    transition:width .28s var(--ease)}
  .import-line{display:flex;justify-content:space-between;gap:8px;margin-top:6px;
    font-size:var(--fs-xs);color:var(--muted)}
  .import-line span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .import-line span:last-child{flex:none;font-variant-numeric:tabular-nums;color:var(--brand-text);font-weight:650}


  /* ---------- 25. 会话管理（三栏） ---------- */
  .chats{flex:1;display:flex;flex-direction:column;min-height:0;width:100%;background:var(--card)}
  .chats-body{display:flex;flex:1;min-height:0;width:100%}
  .chat-list{width:var(--chat-pane-width,320px);flex:none;border-right:1px solid var(--border);
    display:flex;flex-direction:column;min-height:0;position:relative;background:var(--card)}
  .chat-list-head{padding:10px 12px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:8px}
  .chat-search{padding:10px 12px;border-bottom:1px solid var(--border)}
  .chat-search input{height:34px;background:var(--card-2);border-color:transparent;border-radius:var(--r-sm);
    font-size:var(--fs-base)}
  .chat-search input:hover{border-color:transparent}
  .chat-search input:focus{background:var(--card);border-color:var(--brand);box-shadow:var(--ring)}
  .chat-items{flex:1;overflow-y:auto;padding:8px 10px 20px}
  .chat-items.switching{animation:listIn .22s var(--ease)}
  .chat-time-sep{display:flex;align-items:center;gap:8px;font-size:10px;color:var(--muted-2);
    padding:12px 8px 6px;letter-spacing:.06em;font-weight:650;user-select:none;text-transform:uppercase}
  .chat-time-sep:before,.chat-time-sep:after{content:'';height:1px;background:var(--border);flex:1}
  .chat-time-sep:first-child{padding-top:4px}
  .chat-item{display:flex;align-items:center;gap:8px;padding:10px 12px;border-radius:var(--r-sm);
    cursor:pointer;border:1px solid transparent;margin-bottom:2px;position:relative;
    transition:background .14s ease,border-color .14s ease}
  .chat-item.fresh{animation:itemIn .26s var(--ease)}
  .chat-item:hover{background:var(--card-2)}
  .chat-item.on{background:var(--brand-soft)}
  .chat-item .ci-main{flex:1;min-width:0}
  .chat-item .ci-check{flex:none}
  .chat-item .t{font-size:var(--fs-base);font-weight:550;overflow:hidden;text-overflow:ellipsis;
    white-space:nowrap;display:flex;align-items:center;gap:6px}
  .chat-item .t span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
  .chat-item .t .pin{width:12px;height:12px;flex:none;stroke:var(--brand-text);fill:none;stroke-width:2;
    stroke-linecap:round;stroke-linejoin:round}
  .chat-item .m{font-size:10.5px;color:var(--muted-2);display:flex;gap:6px;align-items:center;margin-top:3px;
    font-variant-numeric:tabular-nums}
  .chat-item .more{flex:none;border:0;background:transparent;color:var(--muted);cursor:pointer;
    border-radius:var(--r-xs);width:26px;height:26px;line-height:1;font-size:15px;padding:0;opacity:0;
    letter-spacing:1px}
  .chat-item:hover .more,.chat-item.on .more{opacity:1}
  .chat-item .more:hover{background:var(--card-3);color:var(--text)}
  .multi-bar{display:flex;align-items:center;gap:6px;padding:8px 10px;flex:none;
    border-bottom:1px solid var(--border);background:var(--card-2);
    animation:slideDown .18s var(--ease)}
  .multi-bar .mb-count{font-size:var(--fs-sm);color:var(--brand-text);font-weight:650;white-space:nowrap}
  .pane-resizer{width:5px;flex:none;cursor:col-resize;background:transparent;margin-left:-2px;z-index:3;
    transition:background .15s ease}
  .pane-resizer:hover,.pane-resizer.dragging{background:var(--brand-line)}
  .chat-detail{flex:1;min-width:0;display:flex;flex-direction:column;min-height:0;background:var(--bg)}
  .chat-detail-head{padding:11px 18px;border-bottom:1px solid var(--border);display:flex;align-items:center;
    gap:10px;background:var(--card);flex:none}
  .chat-detail-head .t{font-weight:650;font-size:var(--fs-md);overflow:hidden;text-overflow:ellipsis;
    white-space:nowrap}
  .chat-detail-head .back{display:none}
  .detail-empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;
    gap:10px;color:var(--muted);font-size:var(--fs-base);padding:24px;text-align:center}
  .detail-empty svg{width:40px;height:40px;stroke:currentColor;fill:none;stroke-width:1.3;opacity:.4}
  .detail-empty .t{font-size:var(--fs-md);color:var(--text);font-weight:650}
  .detail-empty .d{font-size:var(--fs-base);max-width:320px;line-height:1.7;color:var(--muted)}

  /* ---------- 26. 消息与 Markdown ---------- */
  /* 阅读栏居中：宽屏两侧留白，窄屏自然贴边 */
  .chat-msgs{flex:1;overflow-y:auto;display:flex;flex-direction:column;gap:24px;align-items:flex-start;
    padding:28px max(24px,calc((100% - 880px) / 2)) 56px;scroll-padding-bottom:28px;
    scrollbar-gutter:stable;overscroll-behavior:contain}
  .msg{max-width:min(840px,100%);font-size:var(--fs-md);line-height:1.78;word-break:break-word;
    min-width:0}
  .msg .role{display:none}
  .msg.user{align-self:flex-end;display:flex;flex-direction:column;align-items:flex-end;max-width:min(680px,100%)}
  .msg.user .text{background:var(--brand);color:var(--on-brand);padding:11px 17px;
    border-radius:20px 20px 6px 20px;max-width:100%;white-space:pre-wrap;
    box-shadow:0 2px 8px -2px rgba(37,99,235,.35)}
  .msg.user .text a{color:#fff;text-decoration:underline}
  .msg.user .files{justify-content:flex-end}
  .msg.assistant{align-self:flex-start;width:min(840px,100%);max-width:100%}
  .msg.assistant .text{width:100%;max-width:100%;white-space:normal}
  .msg .text>*:first-child{margin-top:0}
  .msg .text>*:last-child{margin-bottom:0}

  .md-p{margin:0 0 10px}
  .md-p:last-child{margin-bottom:0}
  .md-h{margin:16px 0 8px;font-weight:650;line-height:1.35;letter-spacing:-.01em}
  .md-h1{font-size:var(--fs-xl)}.md-h2{font-size:17px}.md-h3{font-size:var(--fs-lg)}
  .md-h4,.md-h5,.md-h6{font-size:var(--fs-md);color:var(--muted)}
  .md-h:first-child{margin-top:0}
  .md-hr{height:1px;background:var(--border);margin:14px 0;border:0}
  .md-list{margin:6px 0 10px;padding-left:22px}
  .md-list li{margin:4px 0}
  .md-list li::marker{color:var(--muted-2)}
  .md-quote{border-left:3px solid var(--brand-line);padding:4px 0 4px 13px;margin:10px 0;
    color:var(--muted);background:linear-gradient(90deg,var(--brand-soft),transparent 60%);
    border-radius:0 var(--r-xs) var(--r-xs) 0}
  .md-inline-code{font:12px/1.5 var(--mono);padding:2px 5px;border-radius:5px;
    background:var(--card-2);border:1px solid var(--border)}
  /* 表格自身可横向滚动；边框画在单元格上，避免外框比内容宽出一截 */
  .md-table{border-collapse:collapse;margin:12px 0;font-size:var(--fs-base);
    display:block;overflow-x:auto;max-width:100%;width:max-content;min-width:100%}
  .md-table th,.md-table td{border:1px solid var(--border);padding:7px 12px;text-align:left;vertical-align:top}
  .md-table th{background:var(--card-2);font-weight:650;white-space:nowrap}
  .md-table tbody tr:nth-child(even) td{background:color-mix(in srgb,var(--text) 2%,transparent)}
  .md-link{color:var(--brand-text);text-decoration:none;
    border-bottom:1px solid color-mix(in srgb,var(--brand-text) 35%,transparent)}
  .md-link:hover{border-bottom-color:var(--brand-text)}
  /* 正文引用标记 [reference:N] / [citation:N]：渲染成上标序号，有来源时是链接 */
  .md-cite{font-size:.72em;line-height:0;vertical-align:super;font-weight:650;
    color:var(--brand-text);text-decoration:none;padding:0 1px;
    font-variant-numeric:tabular-nums}
  .md-cite a{color:inherit;text-decoration:none;border-radius:3px;padding:0 1px;cursor:pointer}
  .md-cite a:hover{background:var(--brand-soft);text-decoration:underline}
  .md-cite.plain{color:var(--muted);font-weight:600}
  .md-code{display:block;margin:12px 0;border:1px solid var(--border);border-radius:var(--r-md);
    overflow:hidden;background:var(--card-2);white-space:normal}
  .md-code-bar{display:flex;justify-content:space-between;align-items:center;gap:10px;
    padding:6px 10px 6px 12px;border-bottom:1px solid var(--border);font-size:var(--fs-xs);
    color:var(--muted);background:color-mix(in srgb,var(--text) 3%,transparent)}
  .md-code-bar button{border:0;background:transparent;color:var(--muted);cursor:pointer;
    font-size:var(--fs-xs);padding:3px 8px;border-radius:var(--r-xs);height:auto;font-weight:500}
  .md-code-bar button:hover{background:var(--card-3);color:var(--text)}
  .md-code pre{margin:0;padding:12px 14px;overflow:auto;font:12px/1.65 var(--mono);white-space:pre;
    color:var(--text)}
  /* 代码高亮：浅色 / 深色各一套（由令牌覆盖） */
  .md-code .tok-kw{color:var(--tok-kw)}
  .md-code .tok-str{color:var(--tok-str)}
  .md-code .tok-num{color:var(--tok-num)}
  .md-code .tok-com{color:var(--tok-com);font-style:italic}
  .md-code .tok-fn{color:var(--tok-fn)}

  /* 思考过程 */
  /* 折叠时收成一条胶囊，展开后占满阅读栏 */
  .think{width:fit-content;max-width:100%;margin:0 0 12px;border:1px dashed var(--border-strong);
    border-radius:var(--r-md);background:color-mix(in srgb,var(--text) 2.5%,transparent);overflow:hidden;
    transition:width .18s var(--ease)}
  .think[open]{width:100%}
  .think summary{cursor:pointer;padding:8px 12px;font-size:var(--fs-sm);color:var(--muted);
    list-style:none;display:flex;align-items:center;gap:6px;user-select:none;transition:color .15s ease}
  .think summary:hover{color:var(--text)}
  .think summary::-webkit-details-marker{display:none}
  .think summary svg{width:12px;height:12px;stroke:currentColor;fill:none;stroke-width:2;
    stroke-linecap:round;stroke-linejoin:round;transition:transform .18s var(--ease);flex:none}
  .think[open] summary svg{transform:rotate(90deg)}
  .think[open] summary{border-bottom:1px dashed var(--border)}
  .think .think-body{padding:10px 14px 14px;font-size:var(--fs-base);line-height:1.75;
    color:var(--muted);white-space:normal;max-height:360px;overflow:auto}
  .think .think-body .md-p{margin:0 0 8px;color:var(--muted)}
  .think .think-body .md-p:last-child{margin-bottom:0}
  .think .think-body .md-h{color:var(--muted);margin:10px 0 6px}
  .think .think-body .md-code{background:var(--card-2)}
  .think .think-body .md-inline-code{background:var(--card-3);border-color:transparent}

  /* 公式：块级居中，行内跟随文字；横向溢出时可滚动 */
  .math-block{margin:14px 0;overflow-x:auto;overflow-y:hidden;text-align:center;padding:4px 0}
  .math-block .katex{font-size:1.06em}
  .math:not(.math-block) .katex{font-size:1em}
  .katex-display{margin:0;overflow-x:auto;overflow-y:hidden;padding-bottom:2px}

  /* 附件 */
  .files{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px;align-items:flex-start}
  .thumb{max-width:190px;max-height:190px;border-radius:var(--r-md);border:1px solid var(--border);
    object-fit:cover;cursor:zoom-in;background:var(--card-2);
    transition:transform .16s ease,box-shadow .16s ease,border-color .16s ease}
  .thumb:hover{transform:scale(1.015);box-shadow:var(--shadow);border-color:var(--border-strong)}
  .thumb-wrap{position:relative;display:inline-flex;max-width:100%}
  .thumb-wrap .tag{position:absolute;right:6px;bottom:6px;font-size:10px;padding:2px 6px;
    border-radius:var(--r-xs);background:rgba(0,0,0,.5);color:#fff;pointer-events:none;max-width:150px;
    overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .file{display:inline-flex;align-items:center;gap:6px;font-size:var(--fs-sm);padding:5px 9px;
    border-radius:var(--r-sm);background:var(--card-2);border:1px solid var(--border);
    max-width:min(280px,100%);min-width:0;overflow:hidden;color:var(--text);text-decoration:none;cursor:pointer;
    transition:border-color .15s ease,background .15s ease}
  .file:hover{background:var(--brand-soft);border-color:var(--brand-line);text-decoration:none}
  .file svg{width:13px;height:13px;flex:none;stroke:currentColor;fill:none;stroke-width:1.8;
    stroke-linecap:round;stroke-linejoin:round}
  .file .fn{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1 1 auto}
  .file .fs{flex:0 0 auto;opacity:.65;font-size:10.5px;font-variant-numeric:tabular-nums}
  .file .dl{margin-left:2px;opacity:.65;font-size:10.5px;flex:0 0 auto}
  .msg.assistant .file{background:var(--brand-soft);border-color:transparent;color:var(--brand-text)}

  /* 工具调用 */
  .tools{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
  .tool{font-size:var(--fs-xs);padding:2px 8px;border-radius:999px;background:var(--brand-soft);
    color:var(--brand-text);border:0;font-weight:600}
  .tool-search{width:100%;border:1px solid var(--border);border-radius:var(--r-md);
    background:var(--card);overflow:hidden}
  .tool-search summary{cursor:pointer;padding:7px 11px;font-size:var(--fs-xs);color:var(--muted);
    list-style:none;user-select:none;display:flex;align-items:center;gap:6px;font-weight:600}
  .tool-search summary:hover{color:var(--text);background:var(--card-2)}
  .tool-search summary::-webkit-details-marker{display:none}
  .tool-search summary:before{content:'';width:0;height:0;border-left:5px solid currentColor;
    border-top:4px solid transparent;border-bottom:4px solid transparent;
    transition:transform .16s ease;display:inline-block}
  .tool-search[open] summary:before{transform:rotate(90deg)}
  .tool-search-list{padding:6px 10px 10px;display:flex;flex-direction:column;gap:6px;max-height:320px;
    overflow:auto;border-top:1px solid var(--border)}
  .sr{display:block;padding:9px 11px;border-radius:var(--r-sm);text-decoration:none;background:var(--card);
    border:1px solid var(--border);transition:border-color .14s ease,background .14s ease}
  .sr:hover{border-color:var(--brand-line);background:var(--card-2);text-decoration:none}
  .sr-title{color:var(--text);font-size:var(--fs-base);font-weight:550;line-height:1.5;
    overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
  .sr-host{color:var(--brand-text);font-size:10.5px;margin-top:3px;overflow:hidden;
    text-overflow:ellipsis;white-space:nowrap}
  .sr-snip{color:var(--muted);font-size:var(--fs-sm);line-height:1.6;margin-top:4px;overflow:hidden;
    display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}

  /* ---------- 27. 菜单 / 弹层 / 提示条 ---------- */
  .chat-menu{position:fixed;z-index:60;min-width:164px;padding:5px;border-radius:var(--r-md);
    background:var(--card);border:1px solid var(--border-strong);box-shadow:var(--shadow-pop);
    transform-origin:top right;animation:menuIn .16s var(--ease)}
  .chat-menu.closing{animation:menuOut .13s ease forwards;pointer-events:none}
  .chat-menu button{display:flex;align-items:center;gap:9px;width:100%;text-align:left;height:34px;
    border:0;background:transparent;color:var(--text);font-size:var(--fs-base);padding:0 10px;
    border-radius:var(--r-xs);cursor:pointer;font-weight:500;justify-content:flex-start}
  .chat-menu button:hover{background:var(--card-2)}
  .chat-menu button.danger{color:var(--danger)}
  .chat-menu button.danger:hover{background:var(--danger-soft)}
  .chat-menu button svg{width:15px;height:15px;flex:none;stroke:currentColor;fill:none;stroke-width:1.7;
    stroke-linecap:round;stroke-linejoin:round}
  .chat-menu hr{border:0;border-top:1px solid var(--border);margin:4px 6px}
  dialog{border:1px solid var(--border);border-radius:var(--r-lg);background:var(--card);color:var(--text);
    box-shadow:var(--shadow-pop);padding:0;max-width:min(520px,92vw)}
  dialog::backdrop{background:rgba(15,23,42,.4);backdrop-filter:blur(2px)}
  .toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%) translateY(10px);z-index:90;
    background:var(--text);color:var(--bg);border:0;border-radius:999px;padding:9px 18px;
    box-shadow:var(--shadow-pop);font-size:var(--fs-base);font-weight:500;opacity:0;
    transition:opacity .18s ease,transform .22s var(--ease);pointer-events:none;max-width:90vw;
    text-align:center}
  .toast.show{opacity:1;transform:translateX(-50%) translateY(0)}

  /* ---------- 28. 登录页 ---------- */
  .login{min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:24px;
    background:radial-gradient(900px 500px at 50% -10%,var(--brand-soft),transparent 70%),var(--bg)}
  .login .card{width:100%;max-width:380px;padding:30px 28px 26px;box-shadow:var(--shadow);margin:0}
  .login .lg-head{display:flex;flex-direction:column;align-items:center;gap:12px;margin-bottom:22px}
  .login .lg-head .mark{width:44px;height:44px;border-radius:13px;color:#fff;
    background:linear-gradient(140deg,#4d7cfe,#2563eb 60%,#1d4ed8);
    display:flex;align-items:center;justify-content:center;
    box-shadow:0 6px 18px -4px rgba(37,99,235,.45),inset 0 1px 0 rgba(255,255,255,.28)}
  .login .lg-head .mark svg{width:24px;height:24px;stroke:currentColor;fill:none;stroke-width:2;
    stroke-linecap:round;stroke-linejoin:round}
  .login h1{font-size:var(--fs-xl);font-weight:680;letter-spacing:-.02em;text-align:center}
  .login .meta{text-align:center;font-size:var(--fs-base)}
  .login label{margin-top:14px}
  .login .pw-wrap{position:relative;display:flex;align-items:center}
  .login .pw-wrap input{padding-right:40px}
  .login .pw-toggle{position:absolute;right:4px;top:50%;transform:translateY(-50%);width:28px;height:28px;
    padding:0;border:0;background:transparent;color:var(--muted-2);border-radius:var(--r-xs)}
  .login .pw-toggle:hover{background:var(--card-2);color:var(--text)}
  .login .pw-toggle svg{width:15px;height:15px}
  .login .row{margin-top:20px}
  .login .lg-foot{margin-top:16px;text-align:center;font-size:var(--fs-xs);color:var(--muted-2)}

  /* ---------- 28.5 会话管理 · 附件页 ---------- */
  .att-panel{flex:1;min-width:0;display:flex;flex-direction:column;min-height:0;background:var(--bg);
    padding:16px 18px 24px;overflow:auto}
  .att-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px}
  .att-search{flex:1;min-width:220px;display:flex;align-items:center}
  .att-search input{width:100%;height:36px;padding:0 12px;border-radius:var(--r-sm);
    border:1px solid var(--border);background:var(--card);color:var(--text);font-size:var(--fs-base)}
  .att-head select{height:36px;padding:0 10px;border-radius:var(--r-sm);border:1px solid var(--border);
    background:var(--card);color:var(--text);font-size:var(--fs-base)}
  .att-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(184px,1fr));gap:12px}
  .att-card{display:flex;flex-direction:column;min-width:0;border:1px solid var(--border);border-radius:var(--r-md);
    background:var(--card);overflow:hidden;transition:box-shadow .15s,transform .15s}
  .att-card:hover{box-shadow:var(--shadow-sm);transform:translateY(-1px)}
  .att-thumb{position:relative;height:128px;background:var(--card-2);display:flex;align-items:center;justify-content:center;
    color:var(--muted-2);cursor:zoom-in;overflow:hidden}
  .att-thumb img{width:100%;height:100%;object-fit:cover;display:block}
  .att-thumb .att-file-ico{width:42px;height:42px;opacity:.6}
  .att-body{padding:9px 10px 10px;display:flex;flex-direction:column;gap:4px;min-width:0}
  .att-name{font-size:var(--fs-sm);color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .att-meta{font-size:var(--fs-xs);color:var(--muted-2);display:flex;gap:8px;flex-wrap:wrap}
  .att-src{font-size:var(--fs-xs);color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}
  .att-src:hover{color:var(--brand-text);text-decoration:underline}
  .att-actions{display:flex;align-items:center;gap:6px;margin-top:2px}
  .att-actions .mini{height:24px;padding:0 8px;font-size:var(--fs-xs);line-height:1}
  /* 「下载」是 <a>，「会话」是 <button>：统一成同一种按钮外观，保证同一水平线 */
  .att-actions a.mini{display:inline-flex;align-items:center;justify-content:center;height:24px;padding:0 8px;
    font-size:var(--fs-xs);border:1px solid var(--border);border-radius:var(--r-sm);
    background:var(--card);color:var(--text);text-decoration:none;line-height:1;box-sizing:border-box}
  .att-actions a.mini:hover{background:var(--card-2);border-color:var(--border-strong)}
  .att-actions button.mini{box-sizing:border-box}
  .att-empty{grid-column:1/-1;padding:48px 12px;text-align:center;color:var(--muted-2);font-size:var(--fs-base)}

  /* ---------- 28.6 会话分源 / 详情 / 迁移 ---------- */
  .chat-src-bar{display:flex;gap:6px;padding:8px 12px;border-bottom:1px solid var(--border);overflow-x:auto;scrollbar-width:none}
  .chat-src-bar::-webkit-scrollbar{display:none}
  .chat-src-bar .src-pill{height:26px;padding:0 10px;border-radius:13px;border:1px solid var(--border);background:var(--card);color:var(--muted);font-size:11.5px;white-space:nowrap;cursor:pointer}
  .chat-src-bar .src-pill.on{background:var(--brand);border-color:var(--brand);color:#fff}
  .chat-item .src-badge{margin-left:6px;padding:0 5px;border-radius:4px;font-size:9.5px;background:var(--card-2);color:var(--muted);flex:none}
  .kv-list{display:flex;flex-direction:column;gap:6px;margin:6px 0 12px}
  .kv-row{display:flex;gap:10px;font-size:12px;line-height:1.6}
  .kv-row b{width:70px;color:var(--muted);font-weight:500;flex:none}
  .kv-row span{min-width:0;word-break:break-all}

  .sw{position:relative;display:inline-block;width:34px;height:18px;flex:none;cursor:pointer}
  .sw input{opacity:0;width:0;height:0;position:absolute}
  .sw i{position:absolute;inset:0;background:var(--border-strong);border-radius:9px;transition:.18s;display:block}
  .sw i:before{content:'';position:absolute;width:14px;height:14px;left:2px;top:2px;background:#fff;border-radius:50%;transition:.18s;box-shadow:0 1px 2px rgba(0,0,0,.2)}
  .sw input:checked + i{background:var(--brand)}
  .sw input:checked + i:before{transform:translateX(16px)}
  .ds-acc-list{display:flex;flex-direction:column;gap:6px;padding:8px 10px;min-height:44px}
  .ds-acc-row{display:flex;align-items:center;gap:8px;padding:7px 9px;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--card)}
  .ds-acc-row .nm{flex:1;min-width:0;font-size:var(--fs-sm);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .ds-acc-row .cur{font-size:9.5px;color:var(--brand-text);background:var(--brand-soft);border:1px solid var(--brand-line);border-radius:4px;padding:0 4px}
  .ds-acc-row .sw{display:flex;align-items:center;gap:4px;font-size:10.5px;color:var(--muted);flex:none}
  .ds-acc-empty{padding:14px;text-align:center;color:var(--muted-2);font-size:var(--fs-xs)}

  /* ---------- 29. 响应式 ---------- */
  @media (min-width:1180px){
    .stat-row{grid-template-columns:repeat(4,minmax(0,1fr))}
    .chat-list{width:var(--chat-pane-width,336px)}
    .chat-item.on{box-shadow:inset 2px 0 0 var(--brand)}
  }
  @media (max-width:1180px){
    .side{width:var(--side-w-collapsed)}
    .side .label,.side .nav-group{display:none}
    .side .nav button{justify-content:center;padding:0}
    .side .collapser{padding:0;justify-content:center}
    .side .collapser .t{display:none}
    .side .collapser svg{transform:rotate(180deg)}
    .page{padding:22px 22px 48px}
  }
  @media (max-width:900px){
    .topbar{padding:0 14px;gap:10px}
    .page{padding:18px 14px 40px}
    .page-head{padding-bottom:12px;margin-bottom:16px}
    .page-head h1{font-size:var(--fs-xl)}
    .split{grid-template-columns:1fr}
    .chat-list{width:260px}
    .card{padding:16px 16px}
    .set-row{flex-wrap:wrap;gap:10px}
    .board-rails,.board-lanes{min-width:0}
  }
  @media (max-width:720px){
    /* 窄屏会话：列表与详情二选一 */
    .chats{position:relative}
    .chat-list{width:100%;border-right:0}
    .chats.detail-open .chat-list{display:none}
    .chats:not(.detail-open) .chat-detail{display:none}
    .chat-detail-head .back{display:inline-flex}
    .pane-resizer{display:none}
    .chat-msgs{padding:20px 16px 40px;gap:20px}
    .msg.user{max-width:90%}
    .who #whoText{display:none}
    .logo .brand i{display:none}
    .stat-card{padding:14px 15px}
    .stat-card .v{font-size:var(--fs-2xl)}
    .cz-actions{margin-left:0;width:100%}
    .cz-actions button{flex:1}
  }
  @media (max-width:480px){
    .topbar{padding:0 10px;gap:8px}
    .chip{height:22px;padding:0 7px}
    #logout{padding:0 8px}
    .grid{grid-template-columns:1fr}
    .maint-grid{grid-template-columns:1fr}
  }

  /* ---------- 30. 动效与滚动条 ---------- */
  @keyframes pageIn{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
  @keyframes tabIn{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
  @keyframes itemIn{from{opacity:0;transform:translateY(-8px)}to{opacity:1;transform:none}}
  @keyframes listIn{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
  @keyframes slideDown{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
  @keyframes menuIn{from{opacity:0;transform:scale(.94) translateY(-4px)}to{opacity:1;transform:none}}
  @keyframes menuOut{from{opacity:1;transform:none}to{opacity:0;transform:scale(.96) translateY(-3px)}}
  @keyframes bxFade{from{opacity:0}to{opacity:1}}
  @keyframes bxPop{from{transform:scale(.95);opacity:0}to{transform:scale(1);opacity:1}}
  @keyframes pulse{0%,100%{opacity:1}50%{opacity:.35}}
  @media (prefers-reduced-motion:reduce){
    *,*::before,*::after{animation-duration:.001ms!important;animation-iteration-count:1!important;
      transition-duration:.001ms!important}
  }
  ::-webkit-scrollbar{width:10px;height:10px}
  ::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--text) 14%,transparent);border-radius:8px;
    border:2px solid transparent;background-clip:content-box}
  ::-webkit-scrollbar-thumb:hover{background:color-mix(in srgb,var(--text) 28%,transparent);
    background-clip:content-box}
  ::-webkit-scrollbar-track{background:transparent}
  ::selection{background:var(--brand-soft);color:var(--text)}

</style>
</head>
<body>

<div id="loginView" class="login hidden">
  <div class="card">
    <div class="lg-head">
      <span class="mark" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 15c2.5-6 11.5-6 14 0"/><circle cx="12" cy="8" r="2.2"/></svg></span>
      <div>
        <h1>登录中继</h1>
        <div class="meta" id="loginHint">使用管理员或普通账号登录</div>
      </div>
    </div>
    <label for="lu">用户名</label>
    <input id="lu" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="输入账号名" />
    <label for="lp">密码</label>
    <div class="pw-wrap">
      <input id="lp" type="password" autocomplete="current-password" placeholder="输入密码" />
      <button type="button" class="pw-toggle" id="pwToggle" title="显示 / 隐藏密码" aria-label="显示或隐藏密码">
        <svg viewBox="0 0 24 24"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>
      </button>
    </div>
    <div class="row"><button id="loginBtn" class="grow block">登录</button></div>
    <div class="lg-foot">回车即可登录 · 登录状态保存在本机 Cookie</div>
  </div>
</div>

<div id="app" class="shell hidden">
  <header class="topbar">
    <div class="logo">
      <span class="mark" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 15c2.5-6 11.5-6 14 0"/><circle cx="12" cy="8" r="2.2"/></svg></span>
      <span class="brand"><b id="brandName">中继控制台</b><i id="brandVer"></i></span>
    </div>
    <div class="spacer"></div>
    <div class="topbar-right">
      <span class="chip" id="syncChip">同步正常</span>
      <button type="button" class="ghost icon small" id="themeBtn" title="切换深色 / 浅色" aria-label="切换深色或浅色主题">
        <svg viewBox="0 0 24 24" id="themeIcon"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>
      </button>
      <div class="who"><span class="avatar" id="userAvatar">A</span><span id="whoText"></span></div>
      <button class="ghost small" id="logout">退出</button>
    </div>
  </header>

  <div class="body">
    <aside class="side" id="side">
      <nav class="nav" id="nav">
        <div class="nav-group">概览</div>
        <button data-tab="dashboard" class="on" title="仪表盘">
          <svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>
          <span class="label">仪表盘</span>
        </button>
        <button data-tab="chats" title="会话管理">
          <svg viewBox="0 0 24 24"><path d="M21 12a8 8 0 0 1-8 8H7l-4 3v-6.5A8 8 0 0 1 11 4h2a8 8 0 0 1 8 8z"/></svg>
          <span class="label">会话管理</span>
        </button>
        <div class="nav-group">数据</div>
        <button data-tab="devices" title="设备管理">
          <svg viewBox="0 0 24 24"><rect x="3" y="4" width="13" height="10" rx="2"/><path d="M7 20h6"/><rect x="17" y="9" width="4" height="11" rx="1.5"/></svg>
          <span class="label">设备管理</span>
        </button>
        <button data-tab="sync" title="数据同步">
          <svg viewBox="0 0 24 24"><path d="M4 9a8 8 0 0 1 13-3l3 3"/><path d="M20 4v5h-5"/><path d="M20 15a8 8 0 0 1-13 3l-3-3"/><path d="M4 20v-5h5"/></svg>
          <span class="label">数据同步</span>
        </button>
        <div class="nav-group">接口与配置</div>
        <button data-tab="upstream" title="上游接口">
          <svg viewBox="0 0 24 24"><path d="M12 3v7"/><path d="M5 14a7 7 0 0 0 14 0"/><circle cx="12" cy="12" r="1.6"/><path d="M5 14v3M19 14v3"/></svg>
          <span class="label">上游接口</span>
        </button>
        <button data-tab="settings" title="设置">
          <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 9 19a1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 9 4.6 1.7 1.7 0 0 0 10 3.1V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>
          <span class="label">设置</span>
        </button>
        <button data-tab="profile" title="个人资料">
          <svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>
          <span class="label">个人资料</span>
        </button>
      </nav>
      <button class="collapser" id="collapser" title="收起 / 展开侧边栏"><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg><span class="t">收起</span></button>
    </aside>

    <div class="main">
      <section data-view="dashboard">
        <div class="page">
          <div class="page-head">
            <div><h1>仪表盘</h1><div class="sub" id="dashSub">今日请求、活跃设备与存储</div></div>
            <div class="spacer"></div>
            <div class="seg" id="rangeSeg">
              <button data-range="1h">1h</button>
              <button data-range="24h" class="on">24h</button>
              <button data-range="3d">3天</button>
              <button data-range="7d">7天</button>
              <button data-range="14d">14天</button>
              <button data-range="30d">30天</button>
            </div>
          </div>
          <div class="stat-row">
            <div class="stat-card">
              <div class="stat-ico"><svg viewBox="0 0 24 24"><path d="M3 17l5-5 4 4 8-8"/><path d="M20 4h-4m4 0v4"/></svg></div>
              <div><div class="k">请求量</div><div class="v" id="kReq">-</div><div class="d" id="kReqSub">所选区间</div></div>
            </div>
            <div class="stat-card">
              <div class="stat-ico"><svg viewBox="0 0 24 24"><path d="M4 7V5h16v2"/><path d="M9 5v14"/><path d="M15 5v14"/><path d="M4 19h16"/></svg></div>
              <div><div class="k">Tokens</div><div class="v" id="kTok">-</div><div class="d">输入 + 输出</div></div>
            </div>
            <div class="stat-card">
              <div class="stat-ico"><svg viewBox="0 0 24 24"><rect x="3" y="4" width="13" height="10" rx="2"/><path d="M7 20h6"/><rect x="17" y="9" width="4" height="11" rx="1.5"/></svg></div>
              <div><div class="k">活跃设备</div><div class="v" id="kDev">-</div><div class="d">已签发令牌</div></div>
            </div>
            <div class="stat-card">
              <div class="stat-ico"><svg viewBox="0 0 24 24"><ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6"/><path d="M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/></svg></div>
              <div><div class="k">存储占用</div><div class="v" id="kStore">-</div><div class="d" id="kStoreSub">会话数据</div></div>
            </div>
          </div>

          <div class="card">
            <div class="card-head">
              <h2>API 用量</h2><div class="spacer"></div><div class="legend" id="barLegend"></div>
            </div>
            <div class="chart-box" id="barChart"><div class="tip" id="barTip"></div></div>
          </div>

          <div class="svc-grid" id="areaGrid"></div>

          <div class="card" style="margin-top:12px">
            <div class="card-head"><h2>最近活动</h2><div class="spacer"></div><span class="meta">每 5 秒刷新</span></div>
            <div class="list" id="callList"></div>
          </div>
        </div>
      </section>

      <section data-view="chats" class="hidden" style="flex:1;display:flex;min-height:0">
        <div class="chats">
          <!-- 列表/附件共用的标签栏：附件页也要能切回「全部 / 回收站」 -->
          <div class="chat-list-head" id="chatsHead">
            <div class="seg" id="chatSeg">
              <button data-trash="0" class="on">全部</button>
              <button data-trash="1">回收站</button>
              <button data-trash="files">附件</button>
            </div>
            <div class="spacer" style="flex:1"></div>
            <button id="clearTrashBtn" class="danger small hidden" style="margin-right:8px">清空</button>
            <span class="meta" id="chatCount"></span>
          </div>
          <div class="chats-body" id="chatsBody">
          <div class="chat-list" id="chatListPane">
            <div class="chat-search"><input id="chatSearch" placeholder="搜索会话标题…" /></div>
            <div class="chat-src-bar" id="chatSourceBar"></div>
            <!-- 多选操作栏：仅多选模式出现，占列表顶部一行，不覆盖第一条记录 -->
            <div class="multi-bar hidden" id="multiBar">
              <span class="mb-count" id="mbCount">已选 0</span>
              <div class="spacer" style="flex:1"></div>
              <button class="ghost small" id="mbAll">全选</button>
              <button class="ghost small" id="mbInvert">反选</button>
              <button class="danger small" id="mbDelete">删除</button>
              <button class="ghost small" id="mbExit">退出</button>
            </div>
            <div class="chat-items" id="chatItems"></div>
          </div>
          <div class="pane-resizer" id="paneResizer" title="拖动调整侧边栏宽度"></div>
          <div class="chat-detail" id="chatDetail">
            <div class="detail-empty"><svg viewBox="0 0 24 24"><path d="M21 12a8 8 0 0 1-8 8H8l-4 3v-4.5A8 8 0 1 1 21 12z"/><path d="M8.5 11h7M8.5 14.5h4.5"/></svg><div class="t">还没有选中会话</div><div class="d">从左侧列表点一条，这里会显示完整对话、代码块与附件</div></div>
          </div>
          <div class="att-panel hidden" id="attPanel">
            <div class="att-head">
              <div class="att-search"><input id="attSearch" placeholder="搜索附件名 / 所属会话标题…" /></div>
              <select id="attKind">
                <option value="">全部类型</option>
                <option value="image">只看图片</option>
                <option value="file">只看文件</option>
              </select>
              <span class="meta" id="attMeta">-</span>
            </div>
            <div class="att-grid" id="attGrid"></div>
            <div id="attSentinel" style="height:1px"></div>
            <div class="row" style="justify-content:center;margin-top:14px;padding-bottom:8px">
              <button class="ghost" id="attMore">加载更多</button>
            </div>
          </div>
          </div>
        </div>
      </section>

      <section data-view="devices" class="hidden">
        <div class="page">
          <div class="page-head">
            <div><h1>设备管理</h1><div class="sub">令牌与设备授权</div></div>
          </div>
          <div class="card">
            <div class="card-head"><h2>接入令牌</h2></div>
            <div class="token-form">
              <div class="split">
                <div><label for="tkName">名称</label><input id="tkName" placeholder="例如：手机 / 平板 / 办公室电脑" /></div>
                <div>
                  <label for="tkExpiry">有效期</label>
                  <select id="tkExpiry">
                    <option value="7">7 天</option>
                    <option value="30">30 天</option>
                    <option value="90" selected>90 天</option>
                    <option value="365">1 年</option>
                    <option value="custom">自定义日期…</option>
                    <option value="never">永不过期</option>
                  </select>
                </div>
              </div>
              <div class="row hidden" id="tkCustomRow" style="margin-top:8px">
                <input type="date" id="tkCustomDate" class="grow" />
              </div>
              <div class="row" style="margin-top:12px"><button id="tokenNew">生成令牌</button></div>
            </div>
            <div class="list" id="tokenList" style="margin-top:12px"></div>
            <div class="row" style="margin-top:10px"><button class="ghost hidden" id="tokenPurge">清理已过期</button></div>
            <div id="tokenOut" class="hidden" style="margin-top:10px">
              <div class="meta" style="margin-bottom:5px">只显示一次，请立刻复制到设备：</div>
              <div class="code" id="tokenText"></div>
            </div>
          </div>
        </div>
      </section>

      <section data-view="sync" class="hidden">
        <div class="page">
          <div class="page-head"><div><h1>数据同步</h1><div class="sub">存储、备份与维护</div></div></div>

          <div class="tabs" id="syncTabs">
            <button data-stab="storage" class="on">数据存储</button>
            <button data-stab="backup">数据备份</button>
            <button data-stab="maint">数据维护</button>
            <button data-stab="audit">审计日志</button>
            <button data-stab="dsweb">官方聊天记录</button>
          </div>

          <!-- ============ 数据存储 ============ -->
          <div class="tab-panel" data-spanel="storage">
            <div class="stat-row">
              <div class="stat-card"><div class="k">会话</div><div class="v" id="sChats">-</div><div class="d">未删除</div></div>
              <div class="stat-card"><div class="k">回收站</div><div class="v" id="sTrash">-</div><div class="d">可恢复</div></div>
              <div class="stat-card"><div class="k">同步游标</div><div class="v" id="sCursor">-</div><div class="d">最新变更序号</div></div>
              <div class="stat-card"><div class="k">保留期</div><div class="v" id="sRetention">-</div><div class="d">回收站</div></div>
            </div>

            <div class="card" id="storageCard">
              <div class="card-head"><h2>存储占用</h2><div class="spacer"></div>
                <span class="meta">storage-accounting-v1</span></div>
              <div class="storage-flex">
                <div class="donut-wrap">
                  <svg id="storageDonut" viewBox="0 0 120 120" class="donut"></svg>
                  <div class="donut-center"><div class="dc-v" id="donutTotal">-</div><div class="dc-k">合计</div></div>
                </div>
                <div class="storage-legend" id="storageLegend"></div>
              </div>
              <div class="hint" id="storageHint"></div>
              <div class="list" id="storageExtra" style="margin-top:8px"></div>
            </div>

            <div class="card">
              <div class="card-head"><h2>本地对话导入与导出</h2><div class="spacer"></div>
                <span class="meta">仅针对本地历史 · 导入会替换现有本地会话</span></div>
              <div class="row" style="margin-top:10px">
                <button id="importBtn">导入本地对话（zip）</button>
              </div>
              <div class="row" style="margin-top:8px">
                <button class="ghost" id="exportDeepseek">导出本地对话（DeepSeek 格式，含附件）</button>
              </div>
              <input type="file" id="importFile" accept=".zip,application/zip" class="hidden" />
              <div class="hidden" id="importBar">
                <div class="import-bar">
                  <div class="import-track"><div class="import-fill" id="importFill"></div></div>
                  <div class="import-line"><span id="importText">准备中…</span><span id="importPct">0%</span></div>
                </div>
              </div>
              <!-- 清空类操作统一收到「数据维护 → 危险操作」，此处只保留导入 -->
              <input type="hidden" id="clearConfirm" value="" />
              <button id="clearChatsBtn" class="hidden"></button>
            </div>
          </div>

          <!-- ============ 数据备份 ============ -->
          <div class="tab-panel hidden" data-spanel="backup">
            <div class="card" id="backupCard">
              <div class="card-head"><h2>备份</h2><div class="spacer"></div>
                <span class="meta" id="bkSummary">读取中…</span>
                <button id="backupCreate">立即手动备份</button></div>
              <div class="stat-row bk-stats" style="margin-top:4px">
                <div class="stat-card"><div class="k">手动备份</div><div class="v" id="bkManual">0</div><div class="d">不会被自动清理</div></div>
                <div class="stat-card"><div class="k">自动备份</div><div class="v" id="bkAuto">0</div><div class="d" id="bkAutoDesc">-</div></div>
                <div class="stat-card"><div class="k">数据库体积</div><div class="v" id="bkSize">-</div><div class="d">全部快照</div></div>
                <div class="stat-card"><div class="k">附件镜像</div><div class="v" id="bkBlobs">-</div><div class="d" id="bkBlobsDesc">个文件</div></div>
              </div>

              <div class="bk-policy">
                <div class="set-title">自动备份</div>
                <div class="set-row">
                  <div class="set-text"><b>定时备份</b><span>按固定间隔自动创建快照</span></div>
                  <label class="switch"><input type="checkbox" id="bkAutoEnabled" /><i></i></label>
                </div>
                <div class="set-row">
                  <div class="set-text"><b>间隔</b><span>1–720 小时</span></div>
                  <div class="set-input"><input id="bkInterval" type="number" min="1" max="720" step="1" /><em>小时</em></div>
                </div>
                <div class="set-row">
                  <div class="set-text"><b>自动备份保留</b><span>只清理自动备份；手动备份不限数量</span></div>
                  <div class="set-input"><input id="bkKeep" type="number" min="1" max="365" step="1" /><em>份</em></div>
                </div>
                <div class="set-foot">
                  <button id="bkPolicySave">保存</button>
                  <span class="meta" id="bkPolicyHint"></span>
                </div>
              </div>

              <div class="tabs-sub" id="bkTabs">
                <button data-bktab="manual" class="on">手动备份</button>
                <button data-bktab="auto">自动备份</button>
              </div>
              <div class="list" id="backupList" style="margin-top:10px"></div>
              <div class="hint" id="backupHint"></div>
            </div>
          </div>

          <!-- ============ 数据维护 ============ -->
          <div class="tab-panel hidden" data-spanel="maint">
            <div class="card cz-card" id="czCard">
              <div class="card-head"><h2>图片压缩</h2><div class="spacer"></div><span class="meta" id="czMeta">读取中…</span></div>
              <div class="cz-stats" id="czStats">
                <div class="cz-stat"><i>附件总量</i><b id="czTotal">-</b></div>
                <div class="cz-stat"><i>可压缩</i><b id="czCand">-</b></div>
                <div class="cz-stat"><i>预计释放</i><b id="czSaved">-</b></div>
              </div>
              <div class="cz-options">
                <div class="cz-options-head"><b>压缩方案</b><span class="meta" id="czPlanMeta"></span></div>
                <div class="cz-presets" id="czPresets"><div class="empty">读取预设…</div></div>
                <div class="cz-custom hidden" id="czCustom">
                  <label class="cz-field"><span>最长边</span>
                    <input type="range" id="czDim" min="320" max="4096" step="16" value="1600" />
                    <b id="czDimVal">1600</b>
                  </label>
                  <label class="cz-field"><span>质量</span>
                    <input type="range" id="czQuality" min="30" max="95" step="1" value="75" />
                    <b id="czQualityVal">75</b>
                  </label>
                  <label class="cz-field"><span>输出格式</span>
                    <select id="czFormat" class="grow">
                      <option value="webp">WebP（支持透明）</option>
                      <option value="jpeg">JPEG（不支持透明）</option>
                    </select>
                  </label>
                  <label class="cz-field"><span>最小处理体积</span>
                    <input type="number" id="czMinKb" min="0" max="51200" step="16" value="64" />
                    <em>KB</em>
                  </label>
                </div>
              </div>
              <div class="cz-runbar">
                <div class="cz-speed">
                  <span class="lb">处理速度</span>
                  <div class="cz-seg" id="czSpeedSeg"></div>
                </div>
                <div class="cz-actions">
                  <button id="czStart">开始压缩</button>
                  <button class="ghost danger hidden" id="czCancel">取消任务</button>
                </div>
                <div class="cz-progress hidden" id="czProgressWrap">
                  <div class="import-bar">
                    <div class="import-track"><div class="import-fill" id="czFill"></div></div>
                    <div class="import-line"><span id="czProgressText">准备中…</span><span id="czProgressPct">0%</span></div>
                  </div>
                </div>
                <div class="cz-result" id="czResult">选择方案后直接开始压缩；这里会显示可压缩数量与预计收益</div>
              </div>
              <div class="hint" id="czHint">压缩前会把原图硬链接备份到 data/backups/attachments-*</div>
            </div>

            <div class="card" id="maintCard">
              <div class="card-head"><h2>维护操作</h2><div class="spacer"></div>
                <span class="meta">按需执行，不会丢数据</span></div>
              <div class="maint-grid" id="maintList"></div>
            </div>
            <div class="card">
              <div class="card-head"><h2>危险操作</h2></div>
              <div class="maint-grid" id="maintDanger"></div>
            </div>
          </div>

          <!-- ============ 审计日志 ============ -->
          <div class="tab-panel hidden" data-spanel="audit">
            <div class="card" id="auditCard">
              <div class="card-head"><h2>审计日志</h2><div class="spacer"></div><span class="meta">最近 100 条</span></div>
              <div class="row" style="margin-bottom:12px">
                <button class="ghost" id="exportAudit">导出审计日志 CSV</button>
                <button class="ghost" id="exportCalls">导出调用日志 CSV</button>
                <button class="ghost" id="auditRefresh">刷新</button>
              </div>
              <div class="list" id="auditList"></div>
            </div>
          </div>

          <!-- ============ 官方聊天记录 ============ -->
          <div class="tab-panel hidden" data-spanel="dsweb">
            <div class="ds-layout">
              <div class="ds-side">
                <div class="card">
                  <div class="card-head"><h2>账号</h2><div class="spacer"></div><span class="meta" id="dsState">未连接</span></div>
                  <label class="line" style="display:flex;align-items:center;gap:8px;margin-bottom:8px">当前账号
                    <select id="dsAccount" class="grow"></select>
                  </label>
                  <div class="hint" id="dsAccountInfo"></div>
                  <div class="row" style="margin-top:10px">
                    <button class="ghost small" id="dsManage">去上游接口管理账号</button>
                  </div>
                </div>

                <div class="card">
                  <div class="card-head"><h2>定时拉取</h2><div class="spacer"></div><span class="meta">仅当前账号</span></div>
                  <div class="ds-sched">
                    <label class="line"><input type="checkbox" id="dsAutoEnabled" /> 启用定时拉取</label>
                    <label class="line">间隔
                      <input type="number" id="dsAutoSec" min="30" max="86400" step="10" value="300" /> 秒
                    </label>
                    <label class="line">范围
                      <select id="dsAutoMode" class="grow">
                        <option value="incremental">增量（只拉可同步）</option>
                        <option value="full">全量（全部远端会话）</option>
                      </select>
                    </label>
                    <div class="row"><button class="ghost" id="dsAutoSave">保存定时设置</button></div>
                    <div class="hint" id="dsAutoHint">间隔最小 30 秒；同一时间只跑一个拉取任务</div>
                  </div>
                  <div class="ds-async">
                    <div class="ds-async-head">异步拉取</div>
                    <label class="line"><input type="checkbox" id="dsAsyncEnabled" /> 开启</label>
                    <label class="line">间隔
                      <input type="number" id="dsAsyncSec" min="1" max="3600" step="1" value="1" /> 秒
                    </label>
                    <div class="row"><button class="ghost small" id="dsAsyncSave">保存异步设置</button></div>
                    <div class="hint" id="dsAsyncHint">开启后，第一次拉取每条之间等待设定秒数；默认 1 秒，出现 429 再调大</div>
                  </div>
                </div>

                <div class="card">
                  <div class="card-head"><h2>拉取</h2><div class="spacer"></div><span class="meta">先刷新右侧列表</span></div>
                  <label class="line" style="display:flex;align-items:center;gap:8px;margin-bottom:8px">冲突策略
                    <select id="dsMode" class="grow">
                      <option value="merge">按时间合并</option>
                      <option value="new">只导入本地没有的</option>
                    </select>
                  </label>
                  <div class="hint" style="margin:0 0 8px">拉取会同时下载附件</div>
                  <div class="row" style="flex-wrap:wrap;gap:8px">
                    <button id="dsPullSyncable">拉取可同步</button>
                    <button class="ghost" id="dsPullSelected">拉取选中</button>
                    <button class="ghost" id="dsPullAll">全量拉取</button>
                  </div>
                  <div class="row" style="margin-top:8px;flex-wrap:wrap;gap:8px;align-items:center">
                    <button class="ghost" id="dsFixFiles">补齐缺失附件</button>
                    <span class="meta" id="dsFilesHint"></span>
                  </div>
                  <div class="hint" id="dsFilesTip" style="margin-top:4px">失败附件会在下次定时拉取时重试；已归档的不重复下载</div>
                  <div class="hidden" id="dsProgressWrap" style="margin-top:12px">
                    <div class="import-bar">
                      <div class="import-track"><div class="import-fill" id="dsFill"></div></div>
                      <div class="import-line"><span id="dsProgressText">准备中…</span><span id="dsProgressPct">0%</span></div>
                    </div>
                    <div class="hint" id="dsStep" style="margin:6px 0 0"></div>
                    <div class="row" style="margin-top:6px"><button class="ghost small" id="dsCancel">取消任务</button></div>
                  </div>

                  <div class="hint" id="dsHint"></div>
                </div>
              </div>

              <div class="card ds-main" id="dsListCard">
                <div class="card-head">
                  <h2>远端会话</h2>
                  <div class="spacer"></div>
                  <span class="meta" id="dsListMeta">-</span>
                </div>
                <div class="row" style="margin-bottom:8px;flex-wrap:wrap;gap:8px">
                  <button class="ghost small" id="dsRefresh">刷新列表</button>
                  <button class="ghost small" id="dsSelectSyncable">选中可同步</button>
                  <button class="ghost small" id="dsSelectAll">全选</button>
                  <button class="ghost small" id="dsSelectNone">清空</button>
                  <span class="meta" id="dsQueue"></span>
                </div>
                <div class="ds-list" id="dsSessions">
                  <div class="empty">还没有读取远端列表</div>
                </div>
                <div class="hint" id="dsListHint">列表按更新时间标记可同步对话</div>
              </div>
            </div>
          </div>

        </div>
      </section>

      <section data-view="settings" class="hidden">
        <div class="page">
          <div class="page-head"><div><h1>设置</h1><div class="sub">中继配置</div></div></div>

          <div class="card" id="identityCard">
            <div class="card-head"><h2>显示身份</h2><div class="spacer"></div><span class="meta" id="idMeta">-</span></div>
            <label for="idSource">来源</label>
            <select id="idSource" class="grow"></select>
            <div id="idLocal" class="id-local">
              <div class="split">
                <div><label for="idName">名称</label><input id="idName" placeholder="留空则使用中继名称" maxlength="40" /></div>
                <div><label for="idAvatar">头像地址</label><input id="idAvatar" placeholder="https://…（可空）" /></div>
              </div>
            </div>
            <div class="row" style="margin-top:10px">
              <button id="idSave">保存</button>
              <span class="meta" id="idPreview"></span>
            </div>
            <div class="hint" id="idHint"></div>
          </div>

          <div class="card">
            <div class="card-head"><h2>更多设置</h2><div class="spacer"></div><span class="meta">改动即时生效，无需重启</span></div>
            <div id="moreSettings" class="settings-grid"></div>
            <div class="row" style="margin-top:14px">
              <button id="moreSettingsSave">保存设置</button>
              <button class="ghost danger" id="moreSettingsReset">恢复默认</button>
            </div>
          </div>

          <div class="card">
            <div class="card-head"><h2>运行信息</h2><div class="spacer"></div><span class="meta">启动参数只读，改环境变量后重启生效</span></div>
            <div id="runtimeInfo" class="grid"></div>
          </div>

          <div class="card" id="updateCard">
            <div class="card-head"><h2>版本更新</h2><div class="spacer"></div><span class="meta" id="updateMeta">未检查</span></div>
            <div class="grid" style="margin-bottom:10px">
              <div><div class="stat-label">当前版本</div><div id="updateCurrent">-</div></div>
              <div><div class="stat-label">最新版本</div><div id="updateLatest">-</div></div>
              <div><div class="stat-label">发布时间</div><div id="updateDate">-</div></div>
            </div>
            <div class="hint" id="updateHint" style="white-space:pre-wrap">打开设置页会自动检查一次，6 小时内复用结果</div>
            <div class="row" style="margin-top:10px;align-items:center">
              <button id="updateCheck">检查更新</button>
              <button id="updateApply" class="ghost hidden">下载并自动更新</button>
              <a id="updateLink" class="hidden" target="_blank" rel="noopener noreferrer" style="font-size:12.5px">查看发布页 →</a>
            </div>
            <div class="upd-progress hidden" id="updProgress">
              <div class="import-bar">
                <div class="import-track"><div class="import-fill" id="updFill"></div></div>
                <div class="import-line"><span id="updText">准备中…</span><span id="updPct">0%</span></div>
              </div>
              <div class="hint" id="updNote">更新过程中服务会重启，页面会自动刷新</div>
            </div>
          </div>

          <div class="card">
            <div class="card-head"><h2>中继配置</h2></div>
            <label for="relayName">中继名称</label>
            <div class="row"><input id="relayName" class="grow" /><button id="saveName">保存</button></div>
            <div class="hint" style="margin-top:6px">显示身份选择「本地」且名称为空时，客户端看到的就是这个名称</div>
            <div class="grid" style="margin-top:12px">
              <div><div class="stat-label">版本</div><div id="opVersion">-</div></div>
              <div><div class="stat-label">协议</div><div id="opSecure">-</div>
                <div class="meta" id="opSecureHint" style="margin-top:2px;font-size:10.5px"></div></div>
            </div>
            <div class="hint" style="margin-top:10px">
              HTTPS：公网建议用 Caddy / Nginx 终止 TLS；本机可 <span class="code" style="display:inline;padding:1px 5px">npm run cert</span> 生成自签证书后设置 <span class="code" style="display:inline;padding:1px 5px">RELAY_TLS_CERT</span> / <span class="code" style="display:inline;padding:1px 5px">RELAY_TLS_KEY</span>。
            </div>
          </div>

        </div>
      </section>

      <section data-view="upstream" class="hidden">
        <div class="page">
          <div class="page-head"><div><h1>上游接口</h1><div class="sub">对话与语音的请求来源</div></div></div>

          <div class="tabs" id="upTabs">
            <button data-utab="configured" class="on">已配置的上游</button>
            <button data-utab="dsh">登录 DSH 账号</button>
            <button data-utab="dsweb">登录 DS 账号</button>
            <button data-utab="api">官方 API</button>
            <button data-utab="thirdparty">第三方 API</button>
          </div>

          <!-- 已配置的上游：连通性 + 服务调度 -->
          <div class="tab-panel" data-upanel="configured">
          <div class="card probe-card">
            <div class="card-head"><h2>连通性检测</h2><div class="spacer"></div>
              <span class="meta" id="probeMeta">读取中…</span>
              <button class="ghost small" id="probeAll">全部检测</button></div>
            <div class="probe-list" id="probeList"><div class="empty">正在读取来源…</div></div>
          </div>

          <!-- 已配置的上游：积木编排 -->
          <div class="card board-card">
            <div class="card-head">
              <div><h2>服务调度</h2></div>
              <div class="spacer"></div>
              <div class="board-tools">
                <span class="meta" id="boardMeta">读取中…</span>
                <button class="ghost small" id="boardReload">刷新</button>
              </div>
            </div>
            <div class="board-body">
              <div class="board-main">
                <div class="board-root"><b>上游服务器</b><span>从上到下依次尝试</span></div>
                <div class="board-rails" id="boardRails"></div>
                <div class="board-lanes" id="boardLanes"></div>
              </div>
              <aside class="board-pool">
                <div class="pool-head"><b>可用来源</b></div>
                <div class="pool-items" id="boardPool"></div>
                <div class="pool-tip">拖到左侧通道加入<br />拖回这里从编排中移除</div>
              </aside>
            </div>
          </div>

          <!-- 服务调度（反代）：DS 账号与语音服务各一列 -->
          <div class="card lane-card">
            <div class="card-head"><h2>服务调度（反代）</h2><div class="spacer"></div>
              <span class="meta" id="dsMeta">未配置</span>
              <button class="lane-clear" id="dsClear">清空</button></div>
            <div class="lane-layout">
              <div class="lane-columns">
                <div class="lane-box">
                  <div class="lane-box-head"><span>DS 账号</span><em>开启即启用 · 可切换</em></div>
                  <div class="lane-track hidden" id="dsTrack"></div>
                  <div class="ds-acc-list" id="dsAccountList"></div>
                </div>
                <div class="lane-box">
                  <div class="lane-box-head"><span>语音服务</span><em>按顺序尝试</em></div>
                  <div class="lane-track" id="dsVoiceTrack"></div>
                </div>
              </div>
              <aside class="lane-pool">
                <div class="lane-group" style="display:none">
                  <div class="lane-group-head">DS 账号</div>
                  <div class="lane-pool-items" id="dsPool"></div>
                </div>
                <div class="lane-group">
                  <div class="lane-group-head">语音服务</div>
                  <div class="lane-pool-items" id="dsVoicePool"></div>
                </div>
                <div class="lane-pool-tip">拖到左侧加入；拖回这里移除</div>
              </aside>
            </div>
          </div>

          </div>

          <!-- 登录 DSH 账号 -->
          <div class="tab-panel hidden" data-upanel="dsh">
            <div class="card">
              <div class="card-head"><h2>DSH 账号</h2><div class="spacer"></div><button id="dshAdd">浏览器授权</button></div>
              <div class="list" id="dshList"></div>
              <div class="split" style="margin-top:12px">
                <div><label for="dshName">备注名</label><input id="dshName" placeholder="可选，便于区分" /></div>
                <div><label for="dshToken">DSH 令牌</label><input id="dshToken" type="password" placeholder="从已登录设备获取" /></div>
              </div>
              <div class="row" style="margin-top:8px"><button class="ghost" id="dshImport">导入令牌</button></div>
              <div class="hint" id="dshHint"></div>
              <div class="set-card">
                <div class="set-title">余额刷新</div>
                <div class="set-row">
                  <div class="set-text"><b>定时刷新</b><span>按固定间隔刷新全部 DSH 账号</span></div>
                  <label class="switch"><input type="checkbox" id="dshBalEnabled" /><i></i></label>
                </div>
                <div class="set-row">
                  <div class="set-text"><b>刷新间隔</b><span>最小 1 秒；默认 5 秒</span></div>
                  <div class="set-input"><input id="dshBalSec" type="number" min="1" max="86400" step="1" /><em>秒</em></div>
                </div>
                <div class="set-row">
                  <div class="set-text"><b>调用后刷新</b><span>每次用完某个账号刷新一次</span></div>
                  <label class="switch"><input type="checkbox" id="dshBalAfter" /><i></i></label>
                </div>
                <div class="set-foot">
                  <button id="dshBalSave">保存</button>
                  <span class="meta" id="dshBalHint"></span>
                </div>
              </div>
            </div>
          </div>

          <!-- 官方 API -->
          <div class="tab-panel hidden" data-upanel="api">
            <div class="card">
              <div class="card-head"><h2>官方 API</h2><div class="spacer"></div><span class="meta" id="envText"></span></div>
              <div class="split">
                <div><label for="upName">名称</label><input id="upName" placeholder="例如：官方 / 自建网关" /></div>
                <div><label for="upBase">Base URL</label><input id="upBase" placeholder="https://api.deepseek.com" /></div>
              </div>
              <label for="upKey">API Key</label>
              <input id="upKey" type="password" placeholder="sk-…" />
              <div class="row" style="margin-top:10px"><button id="upAdd">添加上游</button></div>
              <div class="hint" id="upHint"></div>
            </div>

            <div class="card">
              <div class="card-head"><h2>余额刷新</h2><div class="spacer"></div>
                <button class="ghost small" id="upBalRefreshNow">立即刷新全部</button>
              </div>
              <div class="hint" style="margin-bottom:12px">只刷新「官方 API」来源的余额</div>
              <div class="set-card" style="margin-top:0">
                <div class="set-row">
                  <div class="set-text"><b>定时刷新</b><span>按固定间隔查询所有官方 API 的余额</span></div>
                  <label class="switch"><input type="checkbox" id="upBalEnabled" /><i></i></label>
                </div>
                <div class="set-row">
                  <div class="set-text"><b>刷新间隔</b><span>最小 1 秒；默认 5 秒</span></div>
                  <div class="set-input"><input id="upBalSec" type="number" min="1" max="86400" step="1" /><em>秒</em></div>
                </div>
                <div class="set-row">
                  <div class="set-text"><b>调用后刷新</b><span>每次用完某个官方 API 刷新一次</span></div>
                  <label class="switch"><input type="checkbox" id="upBalAfter" /><i></i></label>
                </div>
                <div class="set-foot">
                  <button id="upBalSave">保存</button>
                  <span class="meta" id="upBalHint"></span>
                </div>
              </div>
            </div>
          </div>

          <!-- 第三方 API -->
          <div class="tab-panel hidden" data-upanel="thirdparty">
            <div class="card">
              <div class="card-head"><h2>第三方 API</h2></div>
              <div class="hint" style="margin-bottom:10px">兼容 OpenAI / Anthropic 协议；请求协议需与网关一致，中继不做转换</div>
              <div class="split">
                <div><label for="tpName">名称</label><input id="tpName" placeholder="例如：某某网关" /></div>
                <div><label for="tpBase">Base URL</label><input id="tpBase" placeholder="https://api.example.com/v1" /></div>
              </div>
              <div class="split">
                <div><label for="tpProtocol">API 协议</label>
                  <select id="tpProtocol">
                    <option value="openai">OpenAI Chat Completions</option>
                    <option value="anthropic">Anthropic Messages</option>
                  </select>
                </div>
                <div><label for="tpKey">API Key</label><input id="tpKey" type="password" placeholder="sk-…" /></div>
              </div>
              <label>模型目录（第一个为默认模型）</label>
              <div class="chip-box" id="tpModelChips"></div>
              <div class="row" style="margin-top:8px">
                <input id="tpModelInput" placeholder="输入模型名，回车添加，例如 gpt-4o-mini" style="flex:1" />
                <button class="ghost small" id="tpModelAdd">添加</button>
              </div>
              <div class="row" style="margin-top:10px"><button id="tpAdd">添加第三方上游</button></div>
              <div class="hint" id="tpHint"></div>
            </div>
          </div>

          <!-- 登录 DS 账号 -->
          <div class="tab-panel hidden" data-upanel="dsweb">
            <div class="card">
              <div class="card-head"><h2>DeepSeek 网页版账号</h2><div class="spacer"></div><span class="meta" id="upDsState">0 个账号</span></div>
              <div class="hint" style="margin-bottom:10px;padding:9px 11px;border-radius:8px;border:1px solid color-mix(in srgb,var(--warn) 40%,var(--border));background:color-mix(in srgb,var(--warn) 8%,transparent);line-height:1.7">
                <b>使用前请阅读</b><br>
                1. 这是<b>逆向网页版接口</b>，不是官方 API；官方随时可能改协议或收紧风控，导致拉取/转发失效<br>
                2. 频繁切换账号、短时间大量拉取，可能触发风控甚至临时封禁，请控制频率、只同步需要的会话<br>
                3. 令牌用 AES-GCM 加密保存在本机 <span class="code" style="display:inline;padding:1px 4px">data/</span> 目录，接口不回显；删除账号会同时删除令牌<br>
                4. 网页账号的语音、联网搜索、文件解析能力以官方网页版为准，可能随时变化；命中限额会自动切到下一个账号<br>
                5. 因使用本功能导致的账号限制、数据差异或其它后果，由使用者自行承担
              </div>
              <div class="list" id="upDsList"><div class="empty">还没有账号</div></div>
              <div class="ds-add">
                <div class="ds-add-row">
                  <label for="upDsLabel">备注名</label>
                  <input id="upDsLabel" placeholder="可空，如「工作号」" maxlength="40" />
                </div>
                <div class="row" style="margin-top:8px"><button id="upDsLogin">浏览器登录并添加</button></div>
              </div>
              <details class="ds-token-box" style="margin-top:12px">
                <summary>手动粘贴 userToken</summary>
                <label for="upDsLabel2">备注名</label>
                <input id="upDsLabel2" placeholder="可空，如「备用号」" maxlength="40" />
                <label for="upDsToken">userToken</label>
                <textarea id="upDsToken" rows="3" placeholder="粘贴完整的 userToken"></textarea>
                <div class="hint">F12 Console 执行 <span class="code" style="display:inline;padding:1px 4px">copy(JSON.parse(localStorage.userToken).value)</span> 后粘贴；显示 undefined 是正常的</div>
                <div class="row" style="margin-top:8px"><button class="ghost" id="upDsAddToken">添加账号</button></div>
              </details>
              <div class="hint" id="upDsHint"></div>
            </div>
          </div>

        </div>
      </section>

      <section data-view="profile" class="hidden">
        <div class="page">
          <div class="page-head"><div><h1>个人资料</h1><div class="sub">账户信息与安全</div></div></div>

          <div class="card">
            <div class="card-head"><h2>账户信息</h2></div>
            <div class="grid">
              <div><div class="stat-label">用户名</div><div id="pUser">-</div></div>
              <div><div class="stat-label">权限</div><div id="pRole">-</div></div>
              <div><div class="stat-label">中继版本</div><div id="pVersion">-</div></div>
            </div>
          </div>

          <div class="card">
            <div class="card-head"><h2>修改密码</h2></div>
            <label for="cp">新密码（至少 8 位）</label>
            <div class="row"><input id="cp" type="password" class="grow" /><button id="changePass">修改</button></div>
            <div class="hint">修改后当前登录会失效，该账号所有设备令牌也会一并失效</div>
          </div>






        </div>
      </section>
    </div>
  </div>
</div>

<dialog id="dshDlg">
  <div style="padding:18px">
    <h3 style="margin:0 0 4px">DSH 浏览器授权</h3>
    <div class="meta">若弹窗被拦截，可手动打开下面的地址</div>
    <div class="code" id="dshUrl" style="margin-top:8px"></div>
    <div class="row" style="margin-top:8px">
      <button class="ghost small" id="dshOpen">打开授权页</button>
      <button class="ghost small" id="dshCancel">取消</button>
    </div>
    <div class="meta" id="dshStatus" style="margin-top:8px">等待授权…</div>
    <label for="dshPaste">回调页打不开？把地址栏整条 URL 粘贴到这里</label>
    <input id="dshPaste" placeholder="http://127.0.0.1:.../oauth/callback?code=...&state=..." />
    <div class="row" style="margin-top:8px"><button id="dshComplete">手动完成</button></div>
  </div>
</dialog>

<div class="toast" id="toast"></div>

<script nonce="${nonce}">
(function () {
  'use strict'
  var state = null
  var usage = null
  var series = null
  var range = '24h'
  var metricPick = {}
  var chatMode = '0'
  var activeChat = null
  var chatCache = []
  /** 已渲染过的会话 id：用来判断哪些是「新增」，只给它们播入场动画 */
  var renderedChatIds = new Set()
  var multiMode = false
  var selectedChats = new Set()
  var openMenuFor = null
  var currentLogin = null
  var pollTimer = null

  var $ = function (id) { return document.getElementById(id) }
  /* 前端运行时错误上报：定位「xxx is not defined」这类只在特定操作出现的问题 */
  var reportedErrors = {}
  var reportClientError = function (info) {
    try {
      var key = String(info && info.message || '').slice(0, 120)
      if (!key || reportedErrors[key]) return
      reportedErrors[key] = 1
      var body = JSON.stringify({
        kind: info.kind || 'error',
        message: String(info.message || '').slice(0, 500),
        source: String(info.source || ''),
        line: info.line || 0,
        col: info.col || 0,
        stack: String(info.stack || '').slice(0, 2000),
        page: location.hash || location.pathname,
      })
      if (navigator.sendBeacon) {
        navigator.sendBeacon('/web/client-error', new Blob([body], { type: 'application/json' }))
      } else {
        fetch('/web/client-error', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: body,
          keepalive: true,
        }).catch(function () {})
      }
      toast('页面报错：' + key + '（已记录）')
    } catch (e) { /* 上报失败不能再抛错 */ }
  }
  window.addEventListener('error', function (ev) {
    reportClientError({
      kind: 'error',
      message: ev.message,
      source: ev.filename,
      line: ev.lineno,
      col: ev.colno,
      stack: ev.error && ev.error.stack,
    })
  })
  window.addEventListener('unhandledrejection', function (ev) {
    var reason = ev.reason
    reportClientError({
      kind: 'rejection',
      message: reason && (reason.message || String(reason)),
      stack: reason && reason.stack,
    })
  })

  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    })
  }
  /** 会话详情区空状态：图标 + 标题 + 说明，比原来一行灰字更清楚 */
  var emptyDetail = function (title, desc) {
    var icon = '<svg viewBox="0 0 24 24"><path d="M21 12a8 8 0 0 1-8 8H8l-4 3v-4.5A8 8 0 1 1 21 12z"/><path d="M8.5 11h7M8.5 14.5h4.5"/></svg>'
    return '<div class="detail-empty">' + icon +
      (title ? '<div class="t">' + esc(title) + '</div>' : '') +
      (desc ? '<div class="d">' + esc(desc) + '</div>' : '') +
      '</div>'
  }
  var toast = function (msg) {
    var el = $('toast')
    el.textContent = msg
    el.classList.add('show')
    clearTimeout(el._t)
    el._t = setTimeout(function () { el.classList.remove('show') }, 2200)
  }
  var bytes = function (n) {
    n = Number(n) || 0
    if (n > 1073741824) return (n / 1073741824).toFixed(2) + ' GB'
    if (n > 1048576) return (n / 1048576).toFixed(1) + ' MB'
    if (n > 1024) return (n / 1024).toFixed(1) + ' KB'
    return n + ' B'
  }
  var fmtNum = function (n) {
    n = Number(n) || 0
    if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M'
    if (n >= 10000) return (n / 1000).toFixed(1) + 'k'
    if (n >= 1000) return (n / 1000).toFixed(2) + 'k'
    return String(Math.round(n))
  }
  var fmtMs = function (n) { n = Number(n) || 0; return n >= 1000 ? (n / 1000).toFixed(2) + ' s' : Math.round(n) + ' ms' }
  var pad2 = function (v) { return String(v).padStart(2, '0') }
  var clock = function (at) {
    var d = new Date(at)
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds())
  }
  var dateText = function (at) {
    if (!at) return '-'
    var d = new Date(at)
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
  }
  var apiErrorText = function (data, status) {
    // 服务端错误体是 {error:{code,message}}，直接 new Error(obj) 会变成 [object Object]
    var err = data && data.error
    if (err && typeof err === 'object') return err.message || err.code || ('HTTP ' + status)
    if (typeof err === 'string' && err) return err
    return 'HTTP ' + status
  }
  var api = async function (path, options) {
    var init = Object.assign({ credentials: 'same-origin', headers: {} }, options || {})
    if (init.body && !init.headers['Content-Type']) init.headers['Content-Type'] = 'application/json'
    var res = await fetch(path, init)
    var data = await res.json().catch(function () { return {} })
    if (!res.ok) throw new Error(apiErrorText(data, res.status))
    return data
  }
  var setText = function (id, value) { var el = $(id); if (el) el.textContent = value }

  /* ---------------------------------------------------------- 图表 */

  var SERVICE_META = {
    'deepseek-flash': { name: 'DeepSeek Flash', color: '#4d6bfe', metrics: [{ k: 'requests', label: '请求' }, { k: 'tokens', label: 'Tokens' }] },
    'deepseek-v4-pro': { name: 'DeepSeek V4 Pro', color: '#7c5cf5', metrics: [{ k: 'requests', label: '请求' }, { k: 'tokens', label: 'Tokens' }] },
    'asr': { name: '语音识别 ASR', color: '#0ea5e9', metrics: [{ k: 'requests', label: '请求' }, { k: 'units', label: '时长(秒)' }] },
    'tts': { name: '语音合成 TTS', color: '#14b8a6', metrics: [{ k: 'requests', label: '请求' }, { k: 'units', label: '字数' }] },
    'files-api-ocr': { name: '文件解析 OCR', color: '#f59e0b', metrics: [{ k: 'requests', label: '请求' }, { k: 'units', label: '页数' }] },
    'server-tool-search': { name: '联网搜索', color: '#ec4899', metrics: [{ k: 'requests', label: '请求' }] },
    'server-tool-fetch': { name: '网页抓取', color: '#8b5cf6', metrics: [{ k: 'requests', label: '请求' }] },
    'server-tool-image-search': { name: '图片搜索', color: '#22c55e', metrics: [{ k: 'requests', label: '请求' }] }
  }
  var FALLBACK = ['#6366f1', '#0891b2', '#d97706', '#db2777', '#65a30d', '#7c3aed']
  var metaOf = function (service) {
    if (SERVICE_META[service]) return SERVICE_META[service]
    var hash = 0
    for (var i = 0; i < service.length; i++) hash = (hash * 31 + service.charCodeAt(i)) >>> 0
    return { name: service, color: FALLBACK[hash % FALLBACK.length], metrics: [{ k: 'requests', label: '请求' }, { k: 'tokens', label: 'Tokens' }] }
  }
  var svgNS = 'http://www.w3.org/2000/svg'
  var mk = function (tag, attrs) {
    var el = document.createElementNS(svgNS, tag)
    if (attrs) for (var k in attrs) el.setAttribute(k, attrs[k])
    return el
  }
  var rangeLabel = function (r) {
    return { '1h': '近 1 小时', '24h': '近 24 小时', '3d': '近 3 天', '7d': '近 7 天', '14d': '近 14 天', '30d': '近 30 天' }[r] || r
  }
  var two = function (n) { return String(n).padStart(2, '0') }
  var fmtClock = function (ms) {
    var d = new Date(ms)
    return two(d.getHours()) + ':' + two(d.getMinutes())
  }
  var fmtDayClock = function (ms) {
    var d = new Date(ms)
    return two(d.getMonth() + 1) + '/' + two(d.getDate()) + ' ' + fmtClock(ms)
  }
  /** 明确当前图表覆盖的时间窗，避免只看「近 24 小时」不知道起止 */
  var rangeWindow = function (s) {
    if (!s || !Array.isArray(s.buckets) || !s.buckets.length) return ''
    var start = s.buckets[0].at
    var span = (Number(s.bucketMs) || 0) * s.buckets.length
    var end = start + span
    return range === '1h'
      ? fmtClock(start) + ' → ' + fmtClock(end)
      : fmtDayClock(start) + ' → ' + fmtDayClock(end)
  }

  var renderBars = function () {
    var box = $('barChart')
    // tip 也是 box 的子节点，清空后必须放回去，否则 hover 提示直接消失
    var tip = $('barTip')
    if (!tip) {
      tip = document.createElement('div')
      tip.id = 'barTip'
      tip.className = 'tip'
    }
    tip.classList.add('tip-bar')
    // 整体清空：只删 svg 会让空状态提示每渲染一次追加一行
    while (box.firstChild) box.removeChild(box.firstChild)
    box.appendChild(tip)
    var legend = $('barLegend')
    legend.innerHTML = ''
    if (!series || !series.services.length) {
      box.insertAdjacentHTML('beforeend', '<div class="empty">所选区间内没有成功调用</div>')
      return
    }
    var list = series.services
    var buckets = series.buckets
    var n = buckets.length
    // 宽度跟随容器：固定 680 在宽屏会被拉扁，柱子间距失真
    var W = Math.max(540, Math.min(1500, Math.round(box.clientWidth || 680)))
    var H = 210, padL = 42, padR = 8, padT = 10, padB = 26
    var innerW = W - padL - padR
    var innerH = H - padT - padB
    var max = 1
    for (var i = 0; i < n; i++) {
      var t = 0
      for (var j = 0; j < list.length; j++) t += list[j].requests[i] || 0
      if (t > max) max = t
    }
    var svg = mk('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img' })
    ;[0, 0.5, 1].forEach(function (f) {
      var y = padT + innerH * (1 - f)
      svg.appendChild(mk('line', { x1: padL, y1: y, x2: W - padR, y2: y, stroke: 'currentColor', 'stroke-opacity': 0.10, 'stroke-width': 1 }))
      var tx = mk('text', { x: padL - 6, y: y + 3.5, 'text-anchor': 'end', 'font-size': 10, fill: 'currentColor', 'fill-opacity': 0.5 })
      tx.textContent = fmtNum(max * f)
      svg.appendChild(tx)
    })
    var slot = innerW / n
    var bw = Math.max(2, Math.min(24, slot * 0.6))
    for (var i2 = 0; i2 < n; i2++) {
      var x = padL + slot * i2 + (slot - bw) / 2
      var acc = 0
      for (var j2 = 0; j2 < list.length; j2++) {
        var v = list[j2].requests[i2] || 0
        if (!v) continue
        var h = (v / max) * innerH
        var y2 = padT + innerH - acc - h
        var rect = mk('rect', { x: x, y: y2, width: bw, height: Math.max(1.2, h), fill: metaOf(list[j2].service).color, rx: 1.3 })
        svg.appendChild(rect)
        acc += h
      }
    }
    // 每个时间桶铺一层透明命中区：鼠标放到柱子上能看到该时刻全部服务的明细
    for (var i4 = 0; i4 < n; i4++) {
      ;(function (idx) {
        var hit = mk('rect', { x: padL + slot * idx, y: padT, width: slot, height: innerH, fill: 'transparent' })
        hit.addEventListener('mouseenter', function () {
          var rows = []
          var total = 0
          for (var k = 0; k < list.length; k++) {
            var val = list[k].requests[idx] || 0
            if (!val) continue
            total += val
            rows.push('<i style="background:' + metaOf(list[k].service).color + '"></i>' +
              esc(metaOf(list[k].service).name) + '：' + fmtNum(val) + ' 次')
          }
          var hostRect = box.getBoundingClientRect()
          var svgRect = svg.getBoundingClientRect()
          tip.innerHTML = '<b>' + esc(buckets[idx].label) + '</b>' +
            '<div class="tip-rows">' + (rows.length ? rows.join('') : '无调用') + '</div>' +
            (rows.length > 1 ? '<div class="tip-sum">合计 ' + fmtNum(total) + ' 次</div>' : '')
          tip.style.left = (svgRect.left - hostRect.left + ((padL + slot * idx + slot / 2) / W) * svgRect.width) + 'px'
          tip.style.top = (svgRect.top - hostRect.top + 4) + 'px'
          tip.classList.add('show')
        })
        hit.addEventListener('mouseleave', function () { tip.classList.remove('show') })
        svg.appendChild(hit)
      })(i4)
    }

    // 刻度：约 6 个，且一定包含最后一格（否则看不出窗口截止到什么时候）
    var step = Math.max(1, Math.ceil((n - 1) / 6))
    var ticks = []
    for (var i3 = 0; i3 < n; i3 += step) ticks.push(i3)
    if (ticks[ticks.length - 1] !== n - 1) {
      if (n - 1 - ticks[ticks.length - 1] < step * 0.6) ticks[ticks.length - 1] = n - 1
      else ticks.push(n - 1)
    }
    ticks.forEach(function (idx) {
      var tx2 = mk('text', {
        x: padL + slot * idx + slot / 2, y: H - 8, 'text-anchor': 'middle',
        'font-size': 10, fill: 'currentColor', 'fill-opacity': 0.5
      })
      tx2.textContent = buckets[idx].label
      svg.appendChild(tx2)
    })
    box.appendChild(svg)
    list.forEach(function (s) {
      var item = document.createElement('span')
      var dot = document.createElement('i')
      dot.style.background = metaOf(s.service).color
      item.appendChild(dot)
      item.appendChild(document.createTextNode(metaOf(s.service).name))
      legend.appendChild(item)
    })
  }

  var renderArea = function (container, values, color, labels) {
    container.innerHTML = ''
    var n = values.length
    if (!n) return
    var W = 320, H = 74, pad = 3
    var max = 1
    for (var i = 0; i < n; i++) if (values[i] > max) max = values[i]
    var stepX = n > 1 ? (W - pad * 2) / (n - 1) : 0
    var pts = []
    for (var i2 = 0; i2 < n; i2++) {
      pts.push([pad + i2 * stepX, H - pad - (values[i2] / max) * (H - pad * 2)])
    }
    var svg = mk('svg', { viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'none', height: H })
    var line = pts.map(function (p, idx) { return (idx ? 'L' : 'M') + p[0].toFixed(1) + ',' + p[1].toFixed(1) }).join(' ')
    var area = line + ' L' + pts[pts.length - 1][0].toFixed(1) + ',' + (H - pad) + ' L' + pad + ',' + (H - pad) + ' Z'
    svg.appendChild(mk('path', { d: area, fill: color, 'fill-opacity': 0.16, stroke: 'none' }))
    svg.appendChild(mk('path', {
      d: line, fill: 'none', stroke: color, 'stroke-width': 1.7,
      'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'vector-effect': 'non-scaling-stroke'
    }))
    var tip = document.createElement('div')
    tip.className = 'tip'
    container.appendChild(svg)
    container.appendChild(tip)
    pts.forEach(function (p, idx) {
      var hit = mk('circle', { cx: p[0], cy: p[1], r: 7, fill: 'transparent' })
      hit.addEventListener('mouseenter', function () {
        var host = container.getBoundingClientRect()
        var box = svg.getBoundingClientRect()
        tip.innerHTML = '<b>' + esc(labels && labels[idx] != null ? labels[idx] : '') + '</b><br>' + fmtNum(values[idx])
        tip.style.left = (box.left - host.left + (p[0] / W) * box.width) + 'px'
        tip.style.top = (box.top - host.top + (p[1] / H) * box.height) + 'px'
        tip.classList.add('show')
      })
      hit.addEventListener('mouseleave', function () { tip.classList.remove('show') })
      svg.appendChild(hit)
    })
  }

  var renderAreas = function () {
    var grid = $('areaGrid')
    grid.innerHTML = ''
    if (!series) return
    var list = series.services.filter(function (s) { return s.totalRequests > 0 })
    if (!list.length) {
      grid.innerHTML = '<div class="card"><div class="empty">还没有调用记录。客户端接入并发起对话后，这里会按服务显示面积图</div></div>'
      return
    }
    var labels = series.buckets.map(function (b) { return b.label })
    list.forEach(function (s) {
      var meta = metaOf(s.service)
      var pick = metricPick[s.service] || meta.metrics[0].k
      var values = s[pick] || s.requests
      var sum = values.reduce(function (a, b) { return a + b }, 0)
      var card = document.createElement('div')
      card.className = 'svc-card'

      var top = document.createElement('div')
      top.className = 'svc-top'
      var dot = document.createElement('span')
      dot.className = 'svc-dot'
      dot.style.background = meta.color
      var name = document.createElement('span')
      name.className = 'svc-name'
      name.textContent = meta.name
      var total = document.createElement('span')
      total.className = 'svc-total'
      total.textContent = fmtNum(sum)
      top.appendChild(dot); top.appendChild(name); top.appendChild(total)

      var sub = document.createElement('div')
      sub.className = 'svc-sub'
      var tabs = document.createElement('div')
      tabs.className = 'svc-metrics'
      meta.metrics.forEach(function (m) {
        var b = document.createElement('button')
        b.textContent = m.label
        b.className = m.k === pick ? 'on' : ''
        b.onclick = function () { metricPick[s.service] = m.k; renderAreas() }
        tabs.appendChild(b)
      })
      var label = document.createElement('span')
      label.className = 'meta'
      label.textContent = pick === 'requests' ? s.totalRequests + ' 次' : ('合计 ' + fmtNum(sum))
      sub.appendChild(tabs); sub.appendChild(label)

      var chart = document.createElement('div')
      chart.className = 'chart-box'
      renderArea(chart, values, meta.color, labels)

      card.appendChild(top); card.appendChild(sub); card.appendChild(chart)
      grid.appendChild(card)
    })
  }

  var renderDashboard = function () {
    if (!series) return
    var t = series.totals || {}
    setText('kReq', fmtNum(t.requests || 0))
    setText('kTok', fmtNum(t.tokens || 0))
    setText('kReqSub', rangeWindow(series))
    setText('dashSub', (state && state.name ? state.name : '中继') + ' · ' + rangeLabel(range))
    if (state) {
      setText('kDev', state.counts ? state.counts.devices : 0)
      // 存储占用改用统一口径（正文 + 附件物理去重），只看正文会严重低估
      setText('kStoreSub', (state.stats ? state.stats.sessions : 0) + ' 个会话')
      // 异步补上含附件的真实占用，接口慢也不阻塞图表渲染
      api('/api/v1/storage').then(function (s) {
        if (s && typeof s.totalLive === 'number') {
          setText('kStore', bytes(s.totalLive))
          setText('kStoreSub', (s.chat ? s.chat.sessions : 0) + ' 个会话 · 含附件')
        }
      }).catch(function () { /* 失败时保留占位 */ })
    }
    renderBars()
    renderAreas()
  }

  var loadSeries = async function () {
    if (!state) return
    try {
      series = await api('/api/v1/usage/series?range=' + encodeURIComponent(range))
      renderDashboard()
    } catch (e) { setText('dashSub', '加载用量失败：' + e.message) }
  }

  /* ---------------------------------------------------------- 渲染 */

  /** 运行信息：启动参数只读展示，避免用户改了以为生效 */
  var renderRuntimeInfo = function (runtime) {
    var box = $('runtimeInfo')
    if (!box || !runtime) return
    box.innerHTML = ''
    var rows = [
      ['版本', 'v' + (runtime.version || '-')],
      ['监听', String(runtime.host) + ':' + runtime.port],
      ['数据文件', runtime.dataFile || '-'],
      ['文件目录', runtime.filesDir || '-'],
      ['代理请求上限', bytes(runtime.maxProxyBody)],
      ['同步请求上限', bytes(runtime.maxSyncBody)],
      ['单文件上限', bytes(runtime.maxFileBytes)],
      ['转发前缀', (runtime.proxyPrefixes || []).join(' ')],
      ['自动备份', (runtime.backup ? (runtime.backup.enabled ? ('每 ' + runtime.backup.intervalHours + ' 小时，保留 ' + runtime.backup.keep + ' 份') : '未开启') : '-')],
      ['续推缓冲', runtime.stream && runtime.stream.enabled ? '开启 · TTL ' + Math.round(runtime.stream.ttlMs / 60000) + ' 分钟' : '关闭'],
    ]
    rows.forEach(function (row) {
      var cell = document.createElement('div')
      var k = document.createElement('div')
      k.className = 'stat-label'
      k.textContent = row[0]
      var v = document.createElement('div')
      v.textContent = String(row[1])
      cell.appendChild(k)
      cell.appendChild(v)
      box.appendChild(cell)
    })
  }

  /* ---------------- 版本更新 ---------------- */
  var updateLoaded = false

  var fmtWhen = function (ms) {
    if (!ms) return '-'
    try { return new Date(Number(ms)).toLocaleString() } catch (e) { return '-' }
  }

  /** 更新卡片：ok=false 时只展示失败原因，不猜版本 */
  var renderUpdate = function (data) {
    var meta = $('updateMeta')
    if (!meta) return
    var link = $('updateLink')
    setText('updateCurrent', 'v' + (data.current || '-'))
    if (!data.ok) {
      meta.textContent = '检查失败'
      meta.style.color = 'var(--warn)'
      setText('updateLatest', '-')
      setText('updateDate', '-')
      setText('updateHint', (data.error || '未知错误') + (data.hint ? String.fromCharCode(10) + data.hint : ''))
      if (link) link.classList.add('hidden')
      if ($('updateApply')) $('updateApply').classList.add('hidden')
      return
    }
    setText('updateLatest', 'v' + (data.latest || '-'))
    setText('updateDate', fmtWhen(data.publishedAt))
    var autoNote = '自动更新：' + (data.auto ? '已开启' + (data.window ? '（窗口 ' + data.window + '）' : '') : '关闭')
    if (data.hasUpdate) {
      meta.textContent = '有新版本'
      meta.style.color = 'var(--warn)'
      if ($('updateApply')) $('updateApply').classList.toggle('hidden', !data.downloadUrl)
      var text = '当前 v' + data.current + ' → 最新 v' + data.latest + String.fromCharCode(10) + autoNote
      if (data.notes) text += String.fromCharCode(10) + String.fromCharCode(10) + data.notes
      setText('updateHint', text)
    } else {
      meta.textContent = '已是最新'
      meta.style.color = 'var(--ok)'
      setText('updateHint', '当前 v' + data.current + ' 已是最新，上次检查 ' + fmtWhen(data.checkedAt) + String.fromCharCode(10) + autoNote)
      if ($('updateApply')) $('updateApply').classList.add('hidden')
    }
    if (link) {
      if (data.releaseUrl) {
        link.href = data.releaseUrl
        link.classList.remove('hidden')
      } else {
        link.classList.add('hidden')
      }
    }
  }

  var loadUpdate = async function (force) {
    var btn = $('updateCheck')
    if (!btn) return
    var label = btn.textContent
    btn.disabled = true
    btn.textContent = '检查中…'
    try {
      renderUpdate(await api('/api/v1/system/update' + (force ? '?force=1' : '')))
    } catch (e) {
      renderUpdate({ ok: false, current: state ? state.version : '', error: e.message, hint: '' })
    } finally {
      btn.disabled = false
      btn.textContent = label
      updateLoaded = true
    }
  }

  /** 更多设置：由后端 SETTING_DEFS 驱动，以后加项不用改前端 */
  var loadMoreSettings = async function () {
    var box = $('moreSettings')
    if (!box) return
    try {
      var data = await api('/web/settings')
      box.innerHTML = ''
      var groupNames = { basic: '基础', import: '导入', retention: '保留策略', advanced: '高级' }
      var lastGroup = ''
      ;(data.settings || []).forEach(function (item) {
        if (item.group && item.group !== lastGroup) {
          lastGroup = item.group
          var head = document.createElement('div')
          head.className = 'set-group'
          head.textContent = groupNames[item.group] || item.group
          box.appendChild(head)
        }
        var wrap = document.createElement('div')
        wrap.className = 'set-item'
        var label = document.createElement('label')
        label.textContent = item.label
        var control = document.createElement('div')
        control.className = 'control'
        var input
        if (item.type === 'bool') {
          input = document.createElement('input')
          input.type = 'checkbox'
          input.checked = Boolean(item.value)
          label.appendChild(input)
          var stateText = document.createTextNode(item.value ? '已开启' : '已关闭')
          control.appendChild(stateText)
          input.onchange = function () { stateText.textContent = input.checked ? '已开启' : '已关闭' }
        } else if (item.type === 'select') {
          input = document.createElement('select')
          ;(item.options || []).forEach(function (opt) {
            var option = document.createElement('option')
            option.value = String(opt)
            option.textContent = String(opt)
            if (Number(item.value) === Number(opt)) option.selected = true
            input.appendChild(option)
          })
          control.appendChild(input)
        } else if (item.type === 'number') {
          input = document.createElement('input')
          input.type = 'number'
          if (item.min != null) input.min = String(item.min)
          if (item.max != null) input.max = String(item.max)
          input.value = String(item.value)
          control.appendChild(input)
        } else {
          input = document.createElement('input')
          input.type = 'text'
          input.value = item.value == null ? '' : String(item.value)
          control.appendChild(input)
        }
        input.dataset.key = item.key
        if (item.unit) {
          var unit = document.createElement('span')
          unit.className = 'unit'
          unit.textContent = item.unit
          control.appendChild(unit)
        }
        var hint = document.createElement('div')
        hint.className = 'hint'
        hint.textContent = item.hint || ''
        wrap.appendChild(label)
        wrap.appendChild(control)
        wrap.appendChild(hint)
        box.appendChild(wrap)
      })
      renderRuntimeInfo(data.runtime)
      var saveBtn = $('moreSettingsSave')
      if (saveBtn) saveBtn.classList.toggle('hidden', !state || !state.user || !state.user.isAdmin)
      // 检查更新只需登录；强制刷新走的是管理员接口，普通账号隐藏按钮
      var upBtn = $('updateCheck')
      if (upBtn) upBtn.classList.toggle('hidden', !state || !state.user || !state.user.isAdmin)
      if (!updateLoaded) void loadUpdate(false)
    } catch (e) {
      box.innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>'
    }
  }

  var currentIdentity = null

  /** 顶栏头像与名称：优先用「显示身份」，没有头像就退回首字母 */
  var applyIdentity = function () {
    if (!state) return
    var shown = (state.identity && state.identity.name) || state.user.displayName || state.user.username
    var avatar = (state.identity && state.identity.avatar) || state.user.avatar || ''
    setText('whoText', shown)
    var box = $('userAvatar')
    if (!box) return
    if (avatar) {
      if (box.tagName !== 'IMG' || box.getAttribute('src') !== avatar) {
        var img = document.createElement('img')
        img.className = 'avatar'
        img.src = avatar
        img.alt = ''
        img.referrerPolicy = 'no-referrer'
        img.onerror = function () {
          var span = document.createElement('span')
          span.className = 'avatar'
          span.textContent = (shown || 'A').slice(0, 1).toUpperCase()
          box.replaceWith(span)
          span.id = 'userAvatar'
        }
        box.replaceWith(img)
        img.id = 'userAvatar'
      }
    } else {
      box.textContent = (shown || 'A').slice(0, 1).toUpperCase()
    }
  }

  var identityLoaded = false
  var renderIdentity = async function () {
    if (!state || !$('idSource')) return
    if (!identityLoaded) {
      try {
        currentIdentity = await api('/api/v1/identity')
        identityLoaded = true
      } catch (e) { return }
    }
    var data = currentIdentity
    if (!data) return
    var sel = $('idSource')
    sel.innerHTML = ''
    ;(data.options || []).forEach(function (opt) {
      var o = document.createElement('option')
      o.value = opt.value
      o.textContent = opt.label + (opt.detail ? ' · ' + opt.detail : '')
      sel.appendChild(o)
    })
    sel.value = (data.identity && data.identity.source) || 'local'
    // 来源账号可能已被删除：回落到本地，避免下拉停在无效项
    if (![...sel.options].some(function (o) { return o.value === sel.value })) sel.value = 'local'
    if ($('idName')) $('idName').value = (data.settings && data.settings.name) || ''
    if ($('idAvatar')) $('idAvatar').value = (data.settings && data.settings.avatar) || ''
    if ($('idLocal')) $('idLocal').classList.toggle('hidden', sel.value !== 'local')
    setText('idMeta', '当前：' + ((data.identity && data.identity.name) || '-'))
    setText('idPreview', (data.identity && data.identity.avatar) ? '已设置头像' : '使用首字母头像')
  }

  var render = function () {
    if (!state) return
    $('loginView').classList.add('hidden')
    $('app').classList.remove('hidden')
    setText('brandName', '中继控制台')
    setText('brandVer', 'v' + (state.version || ''))
    applyIdentity()
    var chip = $('syncChip')
    chip.textContent = state.secure ? 'HTTPS' : 'HTTP'
    // 协议只是标识，不是告警：HTTP 用中性 chip，HTTPS 才用绿色
    chip.className = 'chip' + (state.secure ? ' ok' : '')
    setText('opVersion', 'v' + state.version)
    setText('opSecure', state.secure ? 'HTTPS' : 'HTTP')
    // HTTP 不一定代表公网不安全：可能只是隧道没声明 X-Forwarded-Proto
    setText('opSecureHint', state.secure
      ? '已识别为 HTTPS，Cookie 带 Secure'
      : '上游未声明 HTTPS（隧道可加 X-Forwarded-Proto: https）')
    setText('pUser', state.user.username)
    setText('pRole', state.user.isAdmin ? '管理员' : '普通账号')
    void renderIdentity()
    setText('pVersion', 'v' + state.version)
    var defaultDsh = state.dshAccounts.find(function (a) { return a.isDefault && a.status === 'ok' })
    setText('envText', !state.envUpstream
      ? '上游由管理员统一配置'
      : state.envUpstream.hasKey
        ? '环境变量已配置 Key'
        : defaultDsh ? ('未配置 Key，将使用 DSH 账号「' + defaultDsh.name + '」') : '未配置 Key')
    setText('dshHint', '授权回调：' + (state.dshRedirectUri || '-'))
    $('relayName').value = state.name || ''
    var isAdmin = state.user.isAdmin
    $('maintCard').classList.toggle('hidden', !isAdmin)
    $('auditCard').classList.toggle('hidden', !isAdmin)
    $('backupCreate').classList.toggle('hidden', !isAdmin)
    if ($('clearChatsBtn')) {
      $('clearChatsBtn').disabled = !isAdmin
      $('clearConfirm').disabled = !isAdmin
    }
    setText('sChats', state.counts ? state.counts.chats : 0)
    setText('sTrash', state.counts ? state.counts.trash : 0)
    setText('sCursor', state.stats ? state.stats.cursor : 0)
    setText('sRetention', (state.retentionDays || 7) + ' 天')
    renderDsh(); renderTokens(); renderOps(); renderRetention(); renderIdentity()
    if (usage) renderUsage()
    if (isAdmin) { loadBackups(); loadAudit() }
    void loadMoreSettings()
  }

  var renderRetention = function () {}


  /* ---------------- 上游接口（统一优先级） ---------------- */
  var upTab = 'configured'
  var upDsJob = ''
  var upDsTimer = null
  var upDsAccounts = []

  var upDsTime = function (ms) {
    if (!ms) return '从未'
    try { return new Date(Number(ms)).toLocaleString() } catch (e) { return '-' }
  }

  var loadUpDsStatus = async function () {
    try {
      var data = await api('/api/v1/dsweb/accounts')
      upDsAccounts = data.accounts || []
      renderUpDsAccounts()
      setText('upDsHint', upDsAccounts.length
        ? ''
        : '点击「浏览器登录并添加」，在弹窗里完成 DeepSeek 网页版登录即可')
    } catch (e) {
      setText('upDsHint', e.message)
    }
  }

  var mkSwitch = function (checked, title, onchange) {
    var label = document.createElement('label')
    label.className = 'sw'
    label.title = title || ''
    var cb = document.createElement('input')
    cb.type = 'checkbox'
    cb.checked = Boolean(checked)
    cb.onchange = onchange
    var track = document.createElement('i')
    label.appendChild(cb); label.appendChild(track)
    return { label: label, cb: cb }
  }

  var renderDsAccountList = function () {
    var box = $('dsAccountList')
    if (!box) return
    box.innerHTML = ''
    if (!upDsAccounts.length) {
      box.innerHTML = '<div class="ds-acc-empty">还没有登录 DS 账号</div>'
      return
    }
    upDsAccounts.forEach(function (a) {
      var row = document.createElement('div')
      row.className = 'ds-acc-row'
      var img = document.createElement('img')
      img.src = '/api/v1/client/avatar?source=' + encodeURIComponent('ds:' + a.id) + '&v=' + Date.now()
      img.style.cssText = 'width:22px;height:22px;border-radius:50%;object-fit:cover;flex:none;background:var(--card-2)'
      img.onerror = function () { img.style.display = 'none' }
      row.appendChild(img)
      var nm = document.createElement('div')
      nm.className = 'nm'
      nm.textContent = a.label || a.account || a.id
      nm.title = a.label || a.account || a.id
      row.appendChild(nm)
      var sw = mkSwitch(a.enabled !== false, '开启后客户端可切换到该账号；关闭则隐藏（不影响拉取/同步）', async function () {
        try {
          await api('/api/v1/dsweb/accounts/' + encodeURIComponent(a.id), { method: 'PUT', body: JSON.stringify({ enabled: sw.cb.checked }) })
          toast(sw.cb.checked ? '已启用该账号' : '已禁用该账号')
          await loadUpDsStatus()
          void loadChatSources()
        } catch (e) { sw.cb.checked = !sw.cb.checked; toast(e.message) }
      })
      row.appendChild(sw.label)
      if (!a.isDefault) {
        var setBtn = document.createElement('button')
        setBtn.className = 'ghost small'
        setBtn.textContent = '切换'
        setBtn.title = '设为当前使用的 DS 账号'
        setBtn.onclick = async function () {
          try {
            await api('/api/v1/dsweb/accounts/' + encodeURIComponent(a.id), { method: 'PUT', body: JSON.stringify({ isDefault: true }) })
            toast('已切换为 ' + (a.label || a.account || a.id))
            await loadUpDsStatus()
          } catch (e) { toast(e.message) }
        }
        row.appendChild(setBtn)
      }
      box.appendChild(row)
    })
  }

  var renderUpDsAccounts = function () {
    var box = $('upDsList')
    if (!box) return
    box.innerHTML = ''
    setText('upDsState', upDsAccounts.length + ' 个账号')
    if (!upDsAccounts.length) {
      box.innerHTML = '<div class="empty">还没有账号</div>'
      return
    }
    renderDsAccountList()
    upDsAccounts.forEach(function (a) {
      var row = document.createElement('div')
      row.style.cssText = 'display:flex;align-items:center;gap:9px;padding:8px 2px;border-bottom:1px solid var(--border)'
      var name = document.createElement('div')
      name.style.cssText = 'flex:1;min-width:0'
      var title = document.createElement('div')
      title.style.cssText = 'font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap'
      title.textContent = a.label || a.account || a.id
      var meta = document.createElement('div')
      meta.className = 'meta'
      meta.style.cssText = 'font-size:10.5px;color:var(--muted)'
      meta.textContent = (a.account ? a.account + ' · ' : '') +
        (a.schedule && a.schedule.enabled ? '定时 ' + a.schedule.intervalSec + 's' : '未开定时') +
        ' · 上次拉取 ' + upDsTime(a.lastSyncAt)
      name.appendChild(title)
      name.appendChild(meta)
      if (Number(a.limitedUntil) > Date.now()) {
        var lim = document.createElement('div')
        lim.className = 'meta'
        lim.style.cssText = 'font-size:10.5px;color:var(--warn)'
        lim.textContent = '限额中：' + (a.limitedReason || '额度用完') + ' · 恢复 ' + upDsTime(a.limitedUntil)
        name.appendChild(lim)
      }
      row.appendChild(name)
      var sw = mkSwitch(a.enabled !== false, '关闭后不出现在客户端账号切换里，定时拉取也会跳过', async function () {
        try {
          await api('/api/v1/dsweb/accounts/' + encodeURIComponent(a.id), { method: 'PUT', body: JSON.stringify({ enabled: sw.cb.checked }) })
          toast(sw.cb.checked ? '已启用该账号' : '已禁用该账号')
          void loadChatSources()
        } catch (e) { sw.cb.checked = !sw.cb.checked; toast(e.message) }
      })
      row.appendChild(sw.label)
      var renameBtn = document.createElement('button')
      renameBtn.className = 'ghost small'
      renameBtn.textContent = '重命名'
      renameBtn.onclick = async function () {
        var next = prompt('账号名称', a.label || a.account || '')
        if (next === null || !next.trim()) return
        try {
          await api('/api/v1/dsweb/accounts/' + encodeURIComponent(a.id), {
            method: 'PUT', body: JSON.stringify({ label: next.trim() }),
          })
          await loadUpDsStatus()
          toast('重命名成功')
        } catch (e) { toast(e.message) }
      }
      row.appendChild(renameBtn)
      if (Number(a.limitedUntil) > Date.now()) {
        var clearBtn = document.createElement('button')
        clearBtn.className = 'ghost small'
        clearBtn.textContent = '解除限额'
        clearBtn.onclick = async function () {
          try {
            await api('/api/v1/dsweb/accounts/' + encodeURIComponent(a.id), {
              method: 'PUT', body: JSON.stringify({ clearLimit: true }),
            })
            await loadUpDsStatus()
            toast('已解除限额标记')
          } catch (e) { toast(e.message) }
        }
        row.appendChild(clearBtn)
      }
      if (a.isDefault) {
        var badge = document.createElement('span')
        badge.className = 'ds-badge same'
        badge.textContent = '默认'
        row.appendChild(badge)
      } else {
        var setBtn = document.createElement('button')
        setBtn.className = 'ghost small'
        setBtn.textContent = '设为默认'
        setBtn.onclick = async function () {
          try {
            await api('/api/v1/dsweb/accounts/' + encodeURIComponent(a.id), {
              method: 'PUT', body: JSON.stringify({ isDefault: true }),
            })
            await loadUpDsStatus()
            toast('已设为默认')
          } catch (e) { toast(e.message) }
        }
        row.appendChild(setBtn)
      }
      var delBtn = document.createElement('button')
      delBtn.className = 'ghost small danger'
      delBtn.textContent = '删除'
      delBtn.onclick = async function () {
        if (!confirm('删除账号「' + (a.label || a.account || a.id) + '」？已同步的会话和附件不受影响')) return
        try {
          await api('/api/v1/dsweb/accounts/' + encodeURIComponent(a.id), { method: 'DELETE' })
          await loadUpDsStatus()
          toast('已删除')
        } catch (e) { toast(e.message) }
      }
      row.appendChild(delBtn)
      box.appendChild(row)
    })
  }

  var addUpDsAccount = async function (token, label) {
    var r = await api('/api/v1/dsweb/accounts', {
      method: 'POST',
      body: JSON.stringify({ token: token, label: label || '', isDefault: !upDsAccounts.length }),
    })
    return r
  }

  var upDsPoll = function () {
    if (upDsTimer) clearTimeout(upDsTimer)
    upDsTimer = setTimeout(async function () {
      if (!upDsJob) return
      try {
        var st = await api('/api/v1/dsweb/login/' + upDsJob)
        if (st.status === 'waiting') {
          setText('upDsHint', '已打开浏览器窗口，请完成登录…')
          upDsPoll()
          return
        }
        upDsJob = ''
        if (st.status === 'done') {
          toast('DS 账号已添加')
          setText('upDsHint', '登录成功，账号已加入列表')
          if ($('upDsLabel')) $('upDsLabel').value = ''
          void loadUpDsStatus()
        } else {
          setText('upDsHint', st.error || '登录未完成')
        }
      } catch (e) {
        upDsJob = ''
        setText('upDsHint', e.message)
      }
    }, 1500)
  }

  var startUpDsLogin = async function () {
    setText('upDsHint', '正在打开浏览器…')
    try {
      var label = $('upDsLabel') ? $('upDsLabel').value.trim() : ''
      var r = await api('/api/v1/dsweb/login/start', {
        method: 'POST', body: JSON.stringify({ label: label }),
      })
      upDsJob = r.id
      upDsPoll()
    } catch (e) {
      setText('upDsHint', e.message)
      toast(e.message)
    }
  }

  var switchUpTab = function (name) {
    upTab = name
    document.querySelectorAll('#upTabs button').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-utab') === name)
    })
    document.querySelectorAll('[data-upanel]').forEach(function (p) {
      p.classList.toggle('hidden', p.getAttribute('data-upanel') !== name)
    })
    if (name === 'configured') loadUpAll()
    if (name === 'dsh') { renderDsh(); void loadDshBalance() }
    if (name === 'dsweb') void loadUpDsStatus()
    if (name === 'api') void loadUpBalance()
  }

  // 标签点击：只在这里绑一次（之前误删过，切换会失效）
  ;(function () {
    var tabs = $('upTabs')
    if (!tabs) return
    tabs.addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-utab]')
      if (!btn) return
      switchUpTab(btn.getAttribute('data-utab'))
    })
  })()

  /* ---------------- 上游积木编排（行模型，DS 账号一块一个） ---------------- */
  var BOARD_CAPS = [
    { key: 'chat', label: '文字聊天' },
    { key: 'files', label: '文件解析' },
    { key: 'search', label: '网页搜索' },
    { key: 'speech', label: '语音服务' },
  ]
  var boardBlocks = []
  var boardRoutes = { chat: [], files: [], search: [], speech: [] }
  /** DS 独立路线：null = 未配置（全部账号参与），数组 = 严格顺序 */
  var boardDsLane = null
  var boardDragDs = false
  var boardSaveTimer = null

  var isDsBlock = function (b) { return Boolean(b) && (b.source === 'dsweb' || b.kind === 'dsweb') }
  var blockKeyOf = function (b) { return b.source === 'dsh' ? 'dsh:' + b.id : b.id }
  var blockByKey = function (key) {
    for (var i = 0; i < boardBlocks.length; i++) if (blockKeyOf(boardBlocks[i]) === key) return boardBlocks[i]
    return null
  }
  var MODEL_ALIAS = {
    'deepseek-flash': 'DeepSeek-Flash',
    'deepseek-v4-flash': 'DeepSeek-Flash',
    'deepseek-v4.1-flash': 'DeepSeek-Flash',
    'deepseek-chat': 'DeepSeek-Chat',
    'deepseek-pro': 'DeepSeek-Pro',
    'deepseek-v4-pro': 'DeepSeek-Pro',
    'deepseek-v4.1-pro': 'DeepSeek-Pro',
    'deepseek-reasoner': 'DeepSeek-Pro',
  }
  var canonModel = function (name) {
    var v = String(name == null ? '' : name).trim()
    if (!v) return ''
    return MODEL_ALIAS[v.toLowerCase()] || v
  }
  var isThirdPartyBlock = function (b) {
    return Boolean(b) && (b.source === 'thirdparty' || b.kind === 'thirdparty')
  }
  var modelsOf = function (b) {
    if (!b) return []
    if (isDsBlock(b)) return ['DeepSeek-Chat']
    var list = Array.isArray(b.models) ? b.models.filter(Boolean) : []
    if (list.length) return isThirdPartyBlock(b) ? list : list.map(canonModel)
    if (isThirdPartyBlock(b)) return []
    return ['DeepSeek-Flash', 'DeepSeek-Pro']
  }
  var modelOfEntry = function (entry) {
    if (!entry) return ''
    var block = blockByKey(entry.id)
    if (entry.model) return isThirdPartyBlock(block) ? entry.model : canonModel(entry.model)
    var models = modelsOf(block)
    return models[0] || ''
  }
  var blockAccent = function (b) {
    if (isDsBlock(b)) return '#818cf8'
    if (b.source === 'dsh') return '#34d399'
    if (b.source === 'thirdparty' || b.kind === 'thirdparty') return '#fbbf24'
    if (b.kind === 'deepseek') return '#60a5fa'
    return '#94a3b8'
  }
  var blockLabel = function (b) {
    if (b.source === 'dsh') return 'DSH 账号'
    if (isDsBlock(b)) return 'DS 账号'
    if (b.source === 'thirdparty' || b.kind === 'thirdparty') return '第三方 API'
    return b.kind === 'deepseek' ? 'DS API' : 'API'
  }
  var blockSupports = function (b, cap) {
    if (!b || isDsBlock(b)) return false
    if (isThirdPartyBlock(b)) return cap === 'chat'
    return true
  }
  var blockCaps = function (b) {
    if (isDsBlock(b)) return '文字 · 文件 · 搜索（独立路线）'
    if (b.source === 'thirdparty' || b.kind === 'thirdparty') return '文字聊天'
    return '文字 · 文件 · 搜索 · 语音'
  }

  /* DS 独立路线：账号积木 + 语音服务积木的有序列表
     null = 还没配置过（全部账号参与）；数组 = 严格按列表，[] = 不启用 DS */
  var dsAllBlocks = function () { return boardBlocks.filter(isDsBlock) }
  var dsVoiceBlocks = function () {
    return boardBlocks.filter(function (b) { return !isDsBlock(b) && blockSupports(b, 'speech') })
  }
  var isDsWebId = function (id) { return String(id).indexOf('dsweb') === 0 }
  var dsLaneIds = function () {
    if (Array.isArray(boardDsLane)) return boardDsLane.slice()
    return dsAllBlocks().map(blockKeyOf)
  }
  var dsAccountIds = function () { return dsLaneIds().filter(isDsWebId) }
  var dsVoiceIds = function () { return dsLaneIds().filter(function (id) { return !isDsWebId(id) }) }
  var dsComposeLane = function (accounts, voices) { return accounts.concat(voices) }
  var dsNodeMeta = function (b) {
    if (isDsBlock(b)) return 'DeepSeek-Chat'
    return '语音服务 · ' + blockLabel(b)
  }
  /** 往某一列里插入积木；index 是「该列内」的位置 */
  var dsLaneInsert = function (key, index, kind) {
    var ids = dsLaneIds()
    if (ids.indexOf(key) >= 0) {
      toast(kind === 'ds' ? '这个 DS 账号已经在路线里了' : '这个语音来源已经在路线里了')
      return
    }
    var accounts = dsAccountIds()
    var voices = dsVoiceIds()
    if (kind === 'ds') {
      var at = index === undefined || index === null ? accounts.length : Math.max(0, Math.min(index, accounts.length))
      accounts.splice(at, 0, key)
    } else {
      var vat = index === undefined || index === null ? voices.length : Math.max(0, Math.min(index, voices.length))
      voices.splice(vat, 0, key)
    }
    boardDsLane = dsComposeLane(accounts, voices)
    renderDsPanel(); saveBoard()
  }
  var dsLaneRemove = function (key) {
    boardDsLane = dsLaneIds().filter(function (id) { return id !== key })
    renderDsPanel(); saveBoard()
  }
  /** 列内重排：只在自己那一列移动 */
  var dsLaneReorder = function (key, index, kind) {
    var accounts = dsAccountIds()
    var voices = dsVoiceIds()
    var list = kind === 'ds' ? accounts : voices
    var from = list.indexOf(key)
    if (from < 0) return
    list.splice(from, 1)
    list.splice(Math.max(0, Math.min(index, list.length)), 0, key)
    boardDsLane = dsComposeLane(accounts, voices)
    renderDsPanel(); saveBoard()
  }
  var dsLaneClear = function () {
    boardDsLane = []
    renderDsPanel(); saveBoard()
  }

  var renderBoardRails = function () {
    var box = $('boardRails')
    if (!box) return
    box.innerHTML = ''
    BOARD_CAPS.forEach(function (cap) {
      var rail = document.createElement('div')
      rail.className = 'rail'
      var name = document.createElement('b')
      name.textContent = cap.label
      rail.appendChild(name)
      box.appendChild(rail)
    })
  }

  var modalShell = function (title, sub) {
    var mask = document.createElement('div')
    mask.className = 'bx-mask'
    var card = document.createElement('div')
    card.className = 'bx-card'
    var h = document.createElement('h3')
    h.textContent = title
    var s2 = document.createElement('div')
    s2.className = 'bx-sub'
    s2.textContent = sub || ''
    card.appendChild(h); card.appendChild(s2)
    mask.appendChild(card)
    mask.onclick = function (e) { if (e.target === mask) mask.remove() }
    document.body.appendChild(mask)
    return { mask: mask, card: card }
  }

  var openModelPicker = function (block, title, onPick, only) {
    var ui = modalShell(title, '选择这块积木在这一列使用的模型')
    ;(only && only.length ? only : modelsOf(block)).forEach(function (name) {
      var row = document.createElement('button')
      row.className = 'pick-row'
      row.textContent = name
      row.onclick = function () { ui.mask.remove(); onPick(name) }
      ui.card.appendChild(row)
    })
    var acts = document.createElement('div')
    acts.className = 'bx-actions'
    var cancel = document.createElement('button')
    cancel.className = 'ghost small'
    cancel.textContent = '取消'
    cancel.onclick = function () { ui.mask.remove() }
    acts.appendChild(cancel)
    ui.card.appendChild(acts)
  }

  var openBlockDetails = function (block, cap, index) {
    var entry = cap && index >= 0 ? (boardRoutes[cap] || [])[index] : null
    var ui = modalShell(block ? block.name : 'DS 账号', block
      ? blockLabel(block) + ' · ' + (block.enabled ? '启用中' : '已停用')
      : '')
    var rows = []
    if (block) {
      rows.push(['来源', blockLabel(block)])
      rows.push(['能力', blockCaps(block)])
      rows.push(['状态', block.enabled ? '启用' : '停用'])
      if (block.baseUrl && !isDsBlock(block)) rows.push(['API 地址', block.baseUrl])
      if (block.protocol) rows.push(['协议', block.protocol === 'anthropic' ? 'Anthropic Messages' : 'OpenAI'])
      if (block.hasKey !== undefined) rows.push(['密钥', block.hasKey ? '已保存' : '未保存'])
      if (block.balance !== undefined && block.balance !== null) {
        var balVal = (typeof block.balance === 'object' && block.balance !== null) ? block.balance.balance : block.balance
        var balNum = Number(balVal)
        rows.push(['余额', '¥' + (Number.isFinite(balNum) ? balNum.toFixed(2) : String(balVal))])
      }
      if (entry) rows.push(['当前模型', modelOfEntry(entry) || '—'])
      if (isDsBlock(block)) {
        var pos = dsLaneIds().indexOf(blockKeyOf(block))
        rows.push(['路线位置', pos >= 0 ? '第 ' + (pos + 1) + ' 位' : '不在路线中'])
      } else if (entry) rows.push(['优先级', '第 ' + (index + 1) + ' 位（该列）'])
    }
    rows.forEach(function (pair) {
      var row = document.createElement('div')
      row.className = 'bx-row'
      var k = document.createElement('span'); k.textContent = pair[0]
      var v = document.createElement('span'); v.textContent = pair[1]
      row.appendChild(k); row.appendChild(v)
      ui.card.appendChild(row)
    })

    if (block && entry && cap === 'chat' && modelsOf(block).length > 1 && !isDsBlock(block)) {
      var pickLabel = document.createElement('div')
      pickLabel.className = 'bx-sub'
      pickLabel.style.marginTop = '12px'
      pickLabel.textContent = '切换模型'
      ui.card.appendChild(pickLabel)
      var wrap = document.createElement('div')
      wrap.className = 'pick-wrap'
      modelsOf(block).forEach(function (name) {
        var chip = document.createElement('button')
        chip.className = 'pick-chip' + (modelOfEntry(entry) === name ? ' on' : '')
        chip.textContent = name
        chip.onclick = function () {
          if (modelOfEntry(entry) === name) return
          var list = boardRoutes[cap]
          var current = modelOfEntry(entry)
          var occupied = null
          for (var i = 0; i < list.length; i++) {
            if (i !== index && list[i].id === entry.id && modelOfEntry(list[i]) === name) occupied = list[i]
          }
          if (occupied) {
            if (!confirm('此模型被「' + (block.name || '同名积木') + ' · ' + name + '」占用，切换会与它替换。继续？')) return
            occupied.model = current
          }
          entry.model = name
          ui.mask.remove(); renderBoard(); saveBoard(); toast('模型已切换')
        }
        wrap.appendChild(chip)
      })
      ui.card.appendChild(wrap)
    }

    var acts = document.createElement('div')
    acts.className = 'bx-actions'
    if (block && !isDsBlock(block)) {
      var toggle = document.createElement('button')
      toggle.className = 'ghost small'
      toggle.textContent = block.enabled ? '停用' : '启用'
      toggle.onclick = async function () {
        try {
          if (block.source === 'dsh') {
            await api('/api/v1/dsh/accounts/' + encodeURIComponent(block.id), {
              method: 'PATCH', body: JSON.stringify({ disabled: block.enabled }),
            })
          } else {
            await api('/api/v1/upstreams/' + encodeURIComponent(block.id), {
              method: 'PATCH', body: JSON.stringify({ enabled: !block.enabled }),
            })
          }
          ui.mask.remove(); await loadUpAll(); toast('已保存')
        } catch (e) { toast(e.message) }
      }
      acts.appendChild(toggle)
      // DSH 账号、官方 API 与第三方网关都可以尝试查余额；
      // 第三方网关是否支持取决于它有没有实现 <base>/user/balance，不支持会明确报错。
      var bal = document.createElement('button')
      bal.className = 'ghost small'
      bal.textContent = '刷新余额'
      bal.onclick = async function () {
        try {
          if (block.source === 'dsh') {
            await api('/api/v1/dsh/accounts/' + encodeURIComponent(block.id) + '/refresh', { method: 'POST', body: '{}' })
          } else {
            await api('/api/v1/upstreams/' + encodeURIComponent(block.id) + '/balance', { method: 'POST', body: '{}' })
          }
          ui.mask.remove(); await loadUpAll(); toast('已刷新')
        } catch (e) { toast(e.message) }
      }
      acts.appendChild(bal)
      var del = document.createElement('button')
      del.className = 'danger small'
      del.textContent = '删除'
      del.onclick = async function () {
        if (!confirm('删除「' + (block.name || '该来源') + '」？')) return
        try {
          if (block.source === 'dsh') await api('/api/v1/dsh/accounts/' + encodeURIComponent(block.id), { method: 'DELETE' })
          else await api('/api/v1/upstreams/' + encodeURIComponent(block.id), { method: 'DELETE' })
          ui.mask.remove(); await loadUpAll(); toast('已删除')
        } catch (e) { toast(e.message) }
      }
      acts.appendChild(del)
    }
    var close = document.createElement('button')
    close.className = 'ghost small'
    close.textContent = '关闭'
    close.onclick = function () { ui.mask.remove() }
    acts.appendChild(close)
    ui.card.appendChild(acts)
  }

  var saveBoard = function () {
    if (boardSaveTimer) clearTimeout(boardSaveTimer)
    boardSaveTimer = setTimeout(async function () {
      boardSaveTimer = null
      try {
        var payload = {
          routes: boardRoutes,
        }
        // 只有数组才代表「用户配置过路线」；null 保持后端未配置状态
        if (Array.isArray(boardDsLane)) payload.dsLane = boardDsLane
        await api('/api/v1/upstreams/routes', { method: 'PUT', body: JSON.stringify(payload) })
        setText('boardMeta', '已保存 · ' + new Date().toLocaleTimeString())
      } catch (e) { toast('保存失败：' + e.message); await loadUpAll() }
    }, 300)
  }

  /**
   * 放进某列。只有「文字聊天」列允许同一积木按不同模型多次放置；
   * 其余三列一个积木只能出现一次，也没有模型维度。
   */
  var insertEntry = function (cap, key, model, index) {
    var block = blockByKey(key)
    if (!block) return false
    var models = modelsOf(block)
    var list = boardRoutes[cap] || []
    var chat = cap === 'chat'
    var effective = chat ? (model || (models[0] || '')) : ''
    if (chat) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].id === key && modelOfEntry(list[i]) === effective) {
          toast('这个模型已经在这一列了')
          return false
        }
      }
    } else if (list.some(function (e) { return e.id === key })) {
      toast('每个积木在这一列只能放一次')
      return false
    }
    var at = index === undefined || index === null ? list.length : Math.max(0, Math.min(index, list.length))
    list.splice(at, 0, {
      id: key,
      model: chat && effective !== (models[0] || '') ? effective : '',
    })
    boardRoutes[cap] = list
    renderBoard(); renderDsPanel(); saveBoard()
    return true
  }

  var dropBlockInto = function (cap, key, index) {
    var block = blockByKey(key)
    if (!block) return
    if (isDsBlock(block)) { toast('DS 账号在下方「DS 账号」里单独编排'); return }
    if (!blockSupports(block, cap)) {
      toast('第三方 API 只参与文字聊天，其它三列不支持')
      return
    }
    var list = boardRoutes[cap] || []
    var used = list.filter(function (e) { return e.id === key })
    // 非聊天列：一个积木只能放一次
    if (cap !== 'chat') {
      if (used.length) { toast('每个积木在这一列只能放一次'); return }
      insertEntry(cap, key, '', index)
      return
    }
    var models = modelsOf(block)
    // 第一次放置：直接放入默认模型
    if (!used.length) {
      insertEntry(cap, key, '', index)
      return
    }
    // 只有一个模型：同列只能放一次
    if (models.length <= 1) {
      toast('这个积木只有一个模型，同一列只能放一次')
      return
    }
    // 正好两个模型：第二次自动放第二个
    if (models.length === 2) {
      insertEntry(cap, key, models[1], index)
      return
    }
    // 三个及以上：让用户挑一个还没用过的
    var free = models.filter(function (m) {
      return !used.some(function (e) { return modelOfEntry(e) === m })
    })
    if (!free.length) {
      toast('这个积木的模型都放进来了')
      return
    }
    openModelPicker(block, '选择要放入的模型', function (name) {
      insertEntry(cap, key, name, index)
    }, free)
  }

  /** 空槽右上角「+」：从可用来源里挑一个放进这一格 */
  var openAddPicker = function (cap, rowIndex) {
    var capLabel = (BOARD_CAPS.find(function (item) { return item.key === cap }) || {}).label || cap
    var ui = modalShell('添加积木', '放入「' + capLabel + '」第 ' + (rowIndex + 1) + ' 行')
    var available = boardBlocks.filter(function (b) {
      if (!blockSupports(b, cap)) return false
      // 非聊天列已经放过的积木不再列出，避免「点了才发现放不进去」
      if (cap !== 'chat' && (boardRoutes[cap] || []).some(function (e) { return e.id === blockKeyOf(b) })) return false
      return true
    })
    if (!available.length) {
      var none = document.createElement('div')
      none.className = 'bx-sub'
      none.textContent = '没有可用于这一列来源'
      ui.card.appendChild(none)
    }
    available.forEach(function (b) {
      var row = document.createElement('button')
      row.className = 'pick-row'
      var title = document.createElement('b')
      title.textContent = b.name
      var meta = document.createElement('span')
      meta.className = 'pick-meta'
      var models = modelsOf(b)
      meta.textContent = blockLabel(b) + (cap === 'chat' && models.length ? ' · ' + models.join(' / ') : '')
      row.appendChild(title); row.appendChild(meta)
      row.onclick = function () {
        ui.mask.remove()
        dropBlockInto(cap, blockKeyOf(b), rowIndex)
      }
      ui.card.appendChild(row)
    })
    var acts = document.createElement('div')
    acts.className = 'bx-actions'
    var cancel = document.createElement('button')
    cancel.className = 'ghost small'
    cancel.textContent = '取消'
    cancel.onclick = function () { ui.mask.remove() }
    acts.appendChild(cancel)
    ui.card.appendChild(acts)
  }

  var removeAt = function (cap, index) {
    var list = boardRoutes[cap] || []
    if (index < 0 || index >= list.length) return
    list.splice(index, 1)
    boardRoutes[cap] = list
    renderBoard(); renderDsPanel(); saveBoard()
  }

  var performDrop = function (cap, rowIndex, after, payload) {
    if (!payload || !payload.key) return
    if (isDsBlock(blockByKey(payload.key))) { toast('DS 账号在下方「DS 账号」里单独编排'); return }
    var lane = boardRoutes[cap] || []
    var target = Math.min(rowIndex + (after ? 1 : 0), lane.length)
    // 列内重排
    if (payload.from === cap && payload.index >= 0) {
      var list = lane.slice()
      var moved = list.splice(payload.index, 1)[0]
      if (!moved) return
      if (payload.index < target) target -= 1
      list.splice(Math.max(0, Math.min(target, list.length)), 0, moved)
      boardRoutes[cap] = list
      renderBoard(); renderDsPanel(); saveBoard()
      return
    }
    // 跨列移动
    if (payload.from && payload.from !== cap && payload.index >= 0) {
      var src = boardRoutes[payload.from] || []
      var entry = src[payload.index]
      if (!entry) return
      var block = blockByKey(entry.id)
      if (!block || !blockSupports(block, cap)) {
        toast(block && isThirdPartyBlock(block) ? '第三方 API 只参与文字聊天' : '这个来源不支持该列')
        return
      }
      // 非聊天列每个积木只能有一个实例；模型维度也只属于文字聊天
      if (cap !== 'chat' && lane.some(function (e) { return e.id === entry.id })) {
        toast('每个积木在这一列只能放一次')
        return
      }
      var movedEntry = cap === 'chat' ? entry : { id: entry.id, model: '' }
      src.splice(payload.index, 1)
      boardRoutes[payload.from] = src
      // 目标列里位于插入点之前的同 id 实例会被移除，索引要相应前移
      var before = lane.slice(0, target).filter(function (e) { return e.id !== entry.id }).length
      var dst = lane.filter(function (e) { return e.id !== entry.id })
      dst.splice(Math.max(0, Math.min(before, dst.length)), 0, movedEntry)
      boardRoutes[cap] = dst
      renderBoard(); renderDsPanel(); saveBoard()
      return
    }
    dropBlockInto(cap, payload.key, target)
  }

  var bindDrop = function (el, cap, rowIndex) {
    var clear = function () { el.classList.remove('over-top', 'over-bottom') }
    el.addEventListener('dragover', function (e) {
      e.preventDefault(); e.stopPropagation()
      var rect = el.getBoundingClientRect()
      var after = e.clientY > rect.top + rect.height / 2
      el.classList.toggle('over-top', !after)
      el.classList.toggle('over-bottom', after)
    })
    el.addEventListener('dragleave', function (e) {
      if (e.relatedTarget && el.contains(e.relatedTarget)) return
      clear()
    })
    el.addEventListener('drop', function (e) {
      e.preventDefault(); e.stopPropagation()
      var after = el.classList.contains('over-bottom')
      clear()
      var payload = null
      try { payload = JSON.parse(e.dataTransfer.getData('text/plain')) } catch (err) { return }
      performDrop(cap, rowIndex, after, payload)
    })
  }

  var renderBoard = function () {
    renderBoardRails()
    var lanes = $('boardLanes')
    var pool = $('boardPool')
    if (!lanes || !pool) return
    lanes.innerHTML = ''
    var maxLane = 0
    BOARD_CAPS.forEach(function (cap) { maxLane = Math.max(maxLane, (boardRoutes[cap.key] || []).length) })
    // 末尾永远留一行空槽，方便把积木追加到列尾
    var totalRows = Math.max(maxLane, 1) + 1

    for (var r = 0; r < totalRows; r++) {
      BOARD_CAPS.forEach(function (cap) {
        var lane = boardRoutes[cap.key] || []
        var entry = lane[r]
        var cell = document.createElement('div')
        cell.className = 'cell'
        cell.dataset.cap = cap.key
        cell.dataset.row = String(r)
        cell.dataset.label = cap.label
        if (entry) {
          var blk = blockByKey(entry.id)
          if (blk) cell.appendChild(makeBoardBlock(blk, cap.key, r))
        } else {
          var slot = document.createElement('div')
          slot.className = 'cell-slot'
          var slotText = document.createElement('span')
          slotText.textContent = '放入'
          slot.appendChild(slotText)
          var addBtn = document.createElement('button')
          addBtn.className = 'slot-add'
          addBtn.textContent = '+'
          addBtn.title = '选择要放入的积木'
          addBtn.onclick = function (e) { e.stopPropagation(); openAddPicker(cap.key, r) }
          slot.appendChild(addBtn)
          cell.appendChild(slot)
        }
        bindDrop(cell, cap.key, r)
        lanes.appendChild(cell)
      })
    }

    pool.innerHTML = ''
    var available = boardBlocks.filter(function (b) { return !isDsBlock(b) })
    available.forEach(function (b) {
      var chip = document.createElement('div')
      chip.className = 'pool-chip'
      chip.draggable = true
      chip.style.setProperty('--accent', blockAccent(b))
      var n = document.createElement('div'); n.className = 'n'; n.textContent = b.name
      var s2 = document.createElement('div'); s2.className = 's'; s2.textContent = blockLabel(b)
      chip.appendChild(n); chip.appendChild(s2)
      chip.addEventListener('dragstart', function (e) {
        e.dataTransfer.setData('text/plain', JSON.stringify({ key: blockKeyOf(b), from: null, index: -1 }))
        e.dataTransfer.effectAllowed = 'copy'
        chip.style.opacity = '.5'
      })
      chip.addEventListener('dragend', function () { chip.style.opacity = '' })
      chip.addEventListener('dblclick', function () { openBlockDetails(b, null, -1) })
      pool.appendChild(chip)
    })
    if (!available.length) {
      pool.innerHTML = '<div class="pool-empty">还没有来源<br />先登录 DSH 账号或添加 API</div>'
    }
    var poolBox = document.querySelector('.board-pool')
    if (poolBox && !poolBox.dataset.bound) {
      poolBox.dataset.bound = '1'
      poolBox.addEventListener('dragover', function (e) { e.preventDefault(); pool.classList.add('over') })
      poolBox.addEventListener('dragleave', function () { pool.classList.remove('over') })
      poolBox.addEventListener('drop', function (e) {
        e.preventDefault(); pool.classList.remove('over')
        var payload = null
        try { payload = JSON.parse(e.dataTransfer.getData('text/plain')) } catch (err) { return }
        if (!payload) return
        if (payload.dsItem) { dsLaneRemove(payload.dsItem); return }
        if (!payload.from) return
        removeAt(payload.from, payload.index)
      })
    }
    var total = BOARD_CAPS.reduce(function (sum, cap) { return sum + (boardRoutes[cap.key] || []).length }, 0)
    var dsCount = dsLaneIds().length
    setText('boardMeta', boardBlocks.length + ' 个来源 · 四列 ' + total + ' 块' +
      (dsCount ? ' · DS 路线 ' + dsCount + ' 块' : ''))
    renderDsPanel()
  }

  var makeBoardBlock = function (block, cap, index) {
    var entry = (boardRoutes[cap] || [])[index]
    var el = document.createElement('div')
    el.className = 'blk' + (block.enabled ? '' : ' off')
    el.draggable = true
    el.style.setProperty('--accent', blockAccent(block))
    var title = document.createElement('div')
    title.className = 'bt'
    title.textContent = block.name
    title.title = block.name
    var sub = document.createElement('div')
    sub.className = 'bs'
    var model = cap === 'chat' && entry ? modelOfEntry(entry) : ''
    var kind = blockLabel(block)
    sub.textContent = model ? kind + ' · ' + model : kind
    var dots = document.createElement('button')
    dots.className = 'dots'
    dots.textContent = '···'
    dots.title = '查看详情 / 切换模型'
    dots.onclick = function (e) { e.stopPropagation(); openBlockDetails(block, cap, index) }
    el.appendChild(title); el.appendChild(sub); el.appendChild(dots)
    el.addEventListener('dragstart', function (e) {
      e.dataTransfer.setData('text/plain', JSON.stringify({ key: blockKeyOf(block), from: cap, index: index }))
      e.dataTransfer.effectAllowed = 'move'
      el.classList.add('dragging')
    })
    el.addEventListener('dragend', function () { el.classList.remove('dragging') })
    return el
  }

  /* ---------------- DS 独立路线（DS 账号 + 语音服务） ---------------- */
  var makeDsItem = function (block, index, laneKind) {
    var el = document.createElement('div')
    el.className = 'lane-node' + (block.enabled ? '' : ' off')
    el.draggable = true
    el.style.setProperty('--accent', blockAccent(block))
    var name = document.createElement('b')
    name.textContent = block.name
    name.title = block.name
    var meta = document.createElement('span')
    meta.textContent = dsNodeMeta(block)
    el.appendChild(name); el.appendChild(meta)
    var dots = document.createElement('button')
    dots.className = 'dots'
    dots.textContent = '···'
    dots.title = '查看详情'
    dots.onclick = function (e) { e.stopPropagation(); openBlockDetails(block, null, -1) }
    el.appendChild(dots)
    var kill = document.createElement('button')
    kill.className = 'lane-x'
    kill.textContent = 'x'
    kill.title = '从路线中移除'
    kill.onclick = function (e) { e.stopPropagation(); dsLaneRemove(blockKeyOf(block)) }
    el.appendChild(kill)
    el.addEventListener('dragstart', function (e) {
      e.dataTransfer.setData('text/plain', JSON.stringify({ dsItem: blockKeyOf(block), from: 'ds', index: index, laneKind: laneKind }))
      e.dataTransfer.effectAllowed = 'move'
      el.classList.add('dragging')
    })
    el.addEventListener('dragend', function () { el.classList.remove('dragging') })
    return el
  }

  /** 末尾空槽：虚线 + 放入提示 + 右上角「+」 */
  var makeDsSlot = function (index, kind) {
    var slot = document.createElement('div')
    slot.className = 'lane-slot'
    var text = document.createElement('span')
    text.textContent = index ? '放入' : (kind === 'ds' ? '拖入 DS 账号' : '拖入语音服务')
    slot.appendChild(text)
    var add = document.createElement('button')
    add.className = 'slot-add'
    add.textContent = '+'
    add.title = '选择要放入的积木'
    add.onclick = function (e) {
      e.stopPropagation()
      openDsPicker(index, kind)
    }
    slot.appendChild(add)
    return slot
  }

  /** 空槽「+」：DS 账号与语音服务来源任选 */
  var openDsPicker = function (index, kind) {
    var ui = modalShell('添加积木', '放进「' + (kind === 'ds' ? 'DS 账号' : '语音服务') + '」第 ' + (index + 1) + ' 位')
    var ids = dsLaneIds()
    var groups = kind === 'ds'
      ? [{ title: 'DS 账号', list: dsAllBlocks(), tag: 'DeepSeek-Chat' }]
      : [{ title: '语音服务', list: dsVoiceBlocks(), tag: '语音服务' }]
    var any = false
    groups.forEach(function (group) {
      var usable = group.list.filter(function (b) { return ids.indexOf(blockKeyOf(b)) < 0 })
      if (!usable.length) return
      any = true
      var head = document.createElement('div')
      head.className = 'bx-sub'
      head.style.marginTop = '10px'
      head.textContent = group.title
      ui.card.appendChild(head)
      usable.forEach(function (b) {
        var row = document.createElement('button')
        row.className = 'pick-row'
        var title = document.createElement('b')
        title.textContent = b.name
        var meta = document.createElement('span')
        meta.className = 'pick-meta'
        meta.textContent = blockLabel(b) + ' · ' + group.tag
        row.appendChild(title); row.appendChild(meta)
        row.onclick = function () {
          ui.mask.remove()
          dsLaneInsert(blockKeyOf(b), index, kind)
        }
        ui.card.appendChild(row)
      })
    })
    if (!any) {
      var none = document.createElement('div')
      none.className = 'bx-sub'
      none.textContent = '没有还可以加入的积木：先登录 DS 账号，或在「官方 API」添加来源'
      ui.card.appendChild(none)
    }
    var acts = document.createElement('div')
    acts.className = 'bx-actions'
    var cancel = document.createElement('button')
    cancel.className = 'ghost small'
    cancel.textContent = '取消'
    cancel.onclick = function () { ui.mask.remove() }
    acts.appendChild(cancel)
    ui.card.appendChild(acts)
  }

  var trackClear = function (track) {
    track.classList.remove('over')
    Array.prototype.forEach.call(track.querySelectorAll('.over-top, .over-bottom, .over'), function (el) {
      el.classList.remove('over-top', 'over-bottom', 'over')
    })
  }

  var trackHint = function (track, y, selector) {
    var items = track.querySelectorAll(selector)
    if (!items.length) { track.classList.add('over'); return }
    var target = null
    var after = true
    for (var i = 0; i < items.length; i++) {
      var rect = items[i].getBoundingClientRect()
      if (y < rect.top + rect.height / 2) { target = items[i]; after = false; break }
    }
    if (!target) target = items[items.length - 1]
    target.classList.add(after ? 'over-bottom' : 'over-top')
  }

  var dropIndexAt = function (track, y, selector) {
    var items = track.querySelectorAll(selector)
    for (var i = 0; i < items.length; i++) {
      var rect = items[i].getBoundingClientRect()
      if (y < rect.top + rect.height / 2) return i
    }
    return items.length
  }

  var bindDsTrack = function (track, kind) {
    if (track.dataset.bound) return
    track.dataset.bound = '1'
    track.addEventListener('dragover', function (e) {
      e.preventDefault(); e.stopPropagation()
      trackClear(track)
      trackHint(track, e.clientY, '.lane-node')
    })
    track.addEventListener('dragleave', function (e) {
      if (e.relatedTarget && track.contains(e.relatedTarget)) return
      trackClear(track)
    })
    track.addEventListener('drop', function (e) {
      e.preventDefault(); e.stopPropagation()
      var at = dropIndexAt(track, e.clientY, '.lane-node')
      trackClear(track)
      var payload = null
      try { payload = JSON.parse(e.dataTransfer.getData('text/plain')) } catch (err) { return }
      if (!payload) return
      // 四列的积木不在这里接
      if (!payload.dsItem) { toast(kind === 'ds' ? '这一列只放 DS 账号' : '这一列只放语音服务来源'); return }
      if (payload.from === 'ds') {
        if (payload.laneKind && payload.laneKind !== kind) {
          toast('不能把积木拖到另一列，请先移除再从右侧拖入')
          return
        }
        dsLaneReorder(payload.dsItem, at, kind)
      } else {
        dsLaneInsert(payload.dsItem, at, kind)
      }
    })
  }

  var bindDsPools = function (pools) {
    pools.forEach(function (pool) {
      if (!pool || pool.dataset.bound) return
      pool.dataset.bound = '1'
      pool.addEventListener('dragover', function (e) { e.preventDefault(); pool.classList.add('over') })
      pool.addEventListener('dragleave', function (e) {
        if (e.relatedTarget && pool.contains(e.relatedTarget)) return
        pool.classList.remove('over')
      })
      pool.addEventListener('drop', function (e) {
        e.preventDefault(); pool.classList.remove('over')
        var payload = null
        try { payload = JSON.parse(e.dataTransfer.getData('text/plain')) } catch (err) { return }
        if (payload && payload.dsItem) dsLaneRemove(payload.dsItem)
      })
    })
  }

  var makeLaneChip = function (block, meta) {
    var chip = document.createElement('div')
    chip.className = 'pool-chip'
    chip.draggable = true
    chip.style.setProperty('--accent', blockAccent(block))
    var n = document.createElement('div'); n.className = 'n'; n.textContent = block.name
    var s2 = document.createElement('div'); s2.className = 's'; s2.textContent = meta
    chip.appendChild(n); chip.appendChild(s2)
    chip.addEventListener('dragstart', function (e) {
      e.dataTransfer.setData('text/plain', JSON.stringify({ dsItem: blockKeyOf(block) }))
      e.dataTransfer.effectAllowed = 'copy'
      chip.style.opacity = '.5'
    })
    chip.addEventListener('dragend', function () { chip.style.opacity = '' })
    chip.addEventListener('dblclick', function () { openBlockDetails(block, null, -1) })
    return chip
  }

  var renderDsPanel = function () {
    var accountTrack = $('dsTrack')
    var voiceTrack = $('dsVoiceTrack')
    if (!accountTrack) return
    var accountIds = dsAccountIds()
    var voiceIds = dsVoiceIds()
    var ids = dsLaneIds()

    accountTrack.innerHTML = ''
    accountIds.map(blockByKey).filter(Boolean).forEach(function (b, i) {
      accountTrack.appendChild(makeDsItem(b, i, 'ds'))
    })
    accountTrack.appendChild(makeDsSlot(accountIds.length, 'ds'))

    if (voiceTrack) {
      voiceTrack.innerHTML = ''
      voiceIds.map(blockByKey).filter(Boolean).forEach(function (b, i) {
        voiceTrack.appendChild(makeDsItem(b, i, 'voice'))
      })
      voiceTrack.appendChild(makeDsSlot(voiceIds.length, 'voice'))
    }

    var pool = $('dsPool')
    if (pool) {
      pool.innerHTML = ''
      var accounts = dsAllBlocks()
      accounts.forEach(function (b) {
        var placed = ids.indexOf(blockKeyOf(b)) >= 0
        pool.appendChild(makeLaneChip(b, placed ? '已在路线' : 'DS 账号'))
      })
      if (!accounts.length) pool.innerHTML = '<div class="pool-empty">还没有登录 DS 账号</div>'
    }
    var voice = $('dsVoicePool')
    if (voice) {
      voice.innerHTML = ''
      var sources = dsVoiceBlocks()
      sources.forEach(function (b) {
        var placed = ids.indexOf(blockKeyOf(b)) >= 0
        voice.appendChild(makeLaneChip(b, placed ? '已在路线 · ' + blockLabel(b) : '语音服务 · ' + blockLabel(b)))
      })
      if (!sources.length) voice.innerHTML = '<div class="pool-empty">先添加官方 API 或 DSH 账号</div>'
    }
    setText('dsMeta', ids.length
      ? [
        accountIds.length ? accountIds.length + ' 个 DS 账号' : '',
        voiceIds.length ? voiceIds.length + ' 个语音来源' : '',
      ].filter(Boolean).join(' · ')
      : '未启用')
    bindDsTrack(accountTrack, 'ds')
    if (voiceTrack) bindDsTrack(voiceTrack, 'voice')
    // 拖到整个候选区（含分组间隙）都算移除
    bindDsPools([document.querySelector('.lane-pool')])
  }

  /* ---------------- 连通性检测 ---------------- */
  var probeResults = {}
  var probeRunning = new Set()
  var probeBusy = false
  var probeIdOf = function (b) { return b.source === 'dsh' ? 'dsh:' + b.id : b.id }

  var renderProbe = function () {
    var box = $('probeList')
    if (!box) return
    box.innerHTML = ''
    if (!boardBlocks.length) {
      box.innerHTML = '<div class="empty">还没有来源，先登录账号或添加 API</div>'
      setText('probeMeta', '0 个来源')
      return
    }
    boardBlocks.forEach(function (b) {
      var id = probeIdOf(b)
      var result = probeResults[id]
      var running = probeRunning.has(id)
      var row = document.createElement('div')
      row.className = 'probe-row'
      var dot = document.createElement('span')
      dot.className = 'probe-dot'
      dot.dataset.state = running ? 'running' : (result ? (result.ok ? (result.warning ? 'warn' : 'ok') : 'fail') : 'idle')
      var main = document.createElement('div')
      main.className = 'probe-main'
      var name = document.createElement('b')
      name.textContent = b.name
      var sub = document.createElement('span')
      sub.textContent = (b.kind === 'dsweb' ? 'DS 账号' : b.source === 'dsh' ? 'DSH 账号' : isThirdPartyBlock(b) ? '第三方 API' : '官方 API') +
        (b.enabled ? '' : ' · 已停用')
      main.appendChild(name); main.appendChild(sub)
      var text = document.createElement('span')
      text.className = 'probe-result'
      if (running) {
        text.textContent = '检测中…'
      } else if (result) {
        text.textContent = (result.ok ? (result.hint || '正常') : (result.error || '失败')) + ' · ' + result.ms + 'ms'
        text.title = result.hint || result.error || ''
      } else {
        text.textContent = '未检测'
      }
      var btn = document.createElement('button')
      btn.className = 'ghost small'
      btn.textContent = '检测'
      btn.disabled = probeBusy || running
      btn.onclick = async function () {
        probeRunning.add(id)
        renderProbe()
        try {
          var r = await api('/api/v1/upstreams/probe', { method: 'POST', body: JSON.stringify({ id: id }) })
          probeResults[id] = r.result
        } catch (e) {
          probeResults[id] = { ok: false, error: e.message, ms: 0 }
        } finally {
          probeRunning.delete(id)
          renderProbe()
        }
      }
      row.appendChild(dot); row.appendChild(main); row.appendChild(text); row.appendChild(btn)
      box.appendChild(row)
    })
    var done = Object.keys(probeResults).length
    var failed = Object.keys(probeResults).filter(function (k) { return !probeResults[k].ok }).length
    setText('probeMeta', done ? (done + '/' + boardBlocks.length + ' 已检测 · ' + failed + ' 个异常') : (boardBlocks.length + ' 个来源'))
    if ($('probeAll')) $('probeAll').disabled = probeBusy
  }

  var probeAll = async function () {
    if (probeBusy) return
    probeBusy = true
    probeRunning = new Set(boardBlocks.map(probeIdOf))
    renderProbe()
    try {
      var r = await api('/api/v1/upstreams/probe-all', { method: 'POST', body: '{}' })
      ;(r.results || []).forEach(function (item) { probeResults[item.id] = item })
      probeRunning = new Set()
      toast('检测完成：' + (r.ok || 0) + ' 个正常 / ' + (r.failed || 0) + ' 个异常')
    } catch (e) { toast('检测失败：' + e.message) } finally {
      probeBusy = false
      probeRunning = new Set()
      renderProbe()
    }
  }

  var loadUpAll = async function () {
    if (!state || !state.user.isAdmin) {
      setText('boardMeta', '仅管理员可编排来源')
      return
    }
    try {
      var r = await api('/api/v1/upstreams/all')
      boardBlocks = r.upstreams || []
      var rr = await api('/api/v1/upstreams/routes')
      boardRoutes = Object.assign({ chat: [], files: [], search: [], speech: [] }, rr.routes || {})
      boardDsLane = Array.isArray(rr.dsLane) ? rr.dsLane.map(function (e) { return e.id }) : null
      // 过期路线清理：四列里的 DS 网页条目、路线里已不存在的来源都丢掉
      var known = {}
      for (var bi = 0; bi < boardBlocks.length; bi++) known[blockKeyOf(boardBlocks[bi])] = true
      var migrated = false
      BOARD_CAPS.forEach(function (cap) {
        var before = (boardRoutes[cap.key] || []).length
        boardRoutes[cap.key] = (boardRoutes[cap.key] || []).filter(function (e) {
          return e.id !== 'dsweb' && !String(e.id).startsWith('dsweb_')
        })
        if (boardRoutes[cap.key].length !== before) migrated = true
      })
      if (Array.isArray(boardDsLane)) {
        var kept = boardDsLane.filter(function (id) { return known[id] })
        if (kept.length !== boardDsLane.length) {
          boardDsLane = kept
          migrated = true
        }
      }
      if (migrated) saveBoard()
      renderBoard()
      renderProbe()
    } catch (e) {
      setText('boardMeta', '加载失败：' + e.message)
    }
  }



  var renderDsh = function () {
    var list = $('dshList')
    if (!list) return
    list.innerHTML = ''
    if (!state.dshAccounts.length) {
      list.innerHTML = '<div class="empty">还没有绑定 DSH 账号。上游没有 Key 时，代理会自动使用默认账号</div>'
      return
    }
    state.dshAccounts.forEach(function (a) {
      var row = document.createElement('div')
      row.className = 'item'
      var avatar
      if (a.profile && a.profile.avatar) {
        avatar = document.createElement('img')
        avatar.className = 'avatar'
        avatar.src = a.profile.avatar
        avatar.alt = ''
        avatar.referrerPolicy = 'no-referrer'
      } else {
        avatar = document.createElement('div')
        avatar.className = 'avatar'
        avatar.textContent = (a.name || 'D')[0]
      }
      var name = document.createElement('span')
      name.className = 'name'
      var balance = ''
      if (a.profile && a.profile.balance && a.profile.balance.length) {
        balance = ' · ¥' + a.profile.balance.map(function (w) {
          var n = Number(w && w.balance)
          return Number.isFinite(n) ? n.toFixed(2) : String((w && w.balance) || '')
        }).join(' / ')
      }
      name.innerHTML = esc(a.name) + (a.isDefault ? ' <span class="pill">默认</span>' : '') +
        (a.status === 'ok' ? ' <span class="pill ok">正常</span>' : ' <span class="pill bad">异常</span>') +
        (a.disabled ? ' <span class="pill bad">已停用</span>' : '')
      var meta = document.createElement('span')
      meta.className = 'meta'
      meta.textContent = (a.profile && a.profile.email ? a.profile.email : '') + balance
      row.appendChild(avatar); row.appendChild(name); row.appendChild(meta)
      var refresh = document.createElement('button')
      refresh.className = 'ghost small'
      refresh.textContent = '刷新'
      refresh.onclick = async function () {
        refresh.disabled = true
        try {
          await api('/api/v1/dsh/accounts/' + encodeURIComponent(a.id) + '/refresh', { method: 'POST', body: '{}' })
          await load(); toast('已刷新')
        } catch (e) { toast(e.message) } finally { refresh.disabled = false }
      }
      row.appendChild(refresh)
      if (!a.isDefault) {
        var def = document.createElement('button')
        def.className = 'ghost small'
        def.textContent = '设为默认'
        def.onclick = async function () {
          await api('/api/v1/dsh/accounts/' + encodeURIComponent(a.id), { method: 'PATCH', body: JSON.stringify({ isDefault: true }) })
          await load(); toast('已设为默认')
        }
        row.appendChild(def)
      }
      var del = document.createElement('button')
      del.className = 'danger small'
      del.textContent = '删除'
      del.onclick = async function () {
        if (!confirm('删除 DSH 账号 ' + a.name + '？')) return
        await api('/api/v1/dsh/accounts/' + encodeURIComponent(a.id), { method: 'DELETE' })
        await load(); toast('已删除')
      }
      row.appendChild(del)
      list.appendChild(row)
    })
  }

  var loadDshBalance = async function () {
    try {
      var r = await api('/api/v1/dsh/refresh-settings')
      var cfg = r.settings || {}
      if ($('dshBalEnabled')) $('dshBalEnabled').checked = Boolean(cfg.enabled)
      if ($('dshBalAfter')) $('dshBalAfter').checked = Boolean(cfg.afterCall)
      if ($('dshBalSec')) $('dshBalSec').value = Number(cfg.intervalSec) || 5
      setText('dshBalHint', cfg.enabled ? '已开启，每 ' + (Number(cfg.intervalSec) >= 60 ? Math.round(cfg.intervalSec / 60) + ' 分钟' : cfg.intervalSec + ' 秒') + '刷新一次' : '未开启定时刷新')
    } catch (e) { setText('dshBalHint', e.message) }
  }

  var loadUpBalance = async function () {
    try {
      var r = await api('/api/v1/upstreams/refresh-settings')
      var cfg = r.settings || {}
      if ($('upBalEnabled')) $('upBalEnabled').checked = Boolean(cfg.enabled)
      if ($('upBalAfter')) $('upBalAfter').checked = Boolean(cfg.afterCall)
      if ($('upBalSec')) $('upBalSec').value = Number(cfg.intervalSec) || 5
      setText('upBalHint', cfg.enabled
        ? '已开启，每 ' + (Number(cfg.intervalSec) >= 60 ? Math.round(cfg.intervalSec / 60) + ' 分钟' : cfg.intervalSec + ' 秒') + '刷新一次'
        : '未开启定时刷新')
    } catch (e) { setText('upBalHint', e.message) }
  }

  var renderTokens = function () {
    var list = $('tokenList')
    if (!list) return
    list.innerHTML = ''
    var now = Date.now()
    var tokens = state.tokens || []
    var dead = tokens.filter(function (t) {
      return t.revokedAt || (!t.neverExpires && t.expiresAt > 0 && t.expiresAt < now)
    })
    $('tokenPurge').classList.toggle('hidden', dead.length === 0)
    if (!tokens.length) {
      list.innerHTML = '<div class="empty">还没有令牌，填写上方信息生成一个</div>'
      return
    }
    tokens.forEach(function (t) {
      var expired = !t.neverExpires && t.expiresAt > 0 && t.expiresAt < now
      var disabled = Boolean(t.disabledAt)
      var usable = !t.revokedAt && !expired
      var row = document.createElement('div')
      row.className = 'item'

      var info = document.createElement('div')
      info.style.minWidth = '0'
      info.style.flex = '1'
      var name = document.createElement('div')
      name.className = 'name'
      name.innerHTML = esc(t.name || t.device || '未命名') +
        (t.revokedAt ? ' <span class="pill bad">已吊销</span>'
          : expired ? ' <span class="pill warn">已过期</span>'
            : disabled ? ' <span class="pill warn">已禁用</span>'
              : ' <span class="pill ok">有效</span>')
      info.appendChild(name)
      var meta = document.createElement('div')
      meta.className = 'meta'
      meta.textContent = (t.prefix || '') + '… · 创建 ' + dateText(t.createdAt) +
        ' · ' + (t.neverExpires ? '永不过期' : '有效至 ' + dateText(t.expiresAt)) +
        (t.lastSeen ? ' · 最近 ' + dateText(t.lastSeen) : '')
      info.appendChild(meta)
      if (t.capabilities && t.capabilities.length) {
        var caps = document.createElement('div')
        caps.className = 'token-caps'
        t.capabilities.forEach(function (c) {
          var pill = document.createElement('span')
          pill.className = 'pill'
          pill.textContent = ({ chat:'聊天', speech:'语音', files:'文件', search:'搜索', tools:'工具', sync:'同步' })[c] || c
          caps.appendChild(pill)
        })
        info.appendChild(caps)
      }
      row.appendChild(info)

      var actions = document.createElement('div')
      actions.style.flex = 'none'
      actions.style.display = 'flex'
      actions.style.gap = '6px'
      if (usable) {
        var rename = document.createElement('button')
        rename.className = 'ghost small'
        rename.textContent = '重命名'
        rename.onclick = async function () {
          var next = prompt('新的名称（留空取消）', t.name || t.device || '')
          if (next === null) return
          next = next.trim()
          if (!next) return
          try {
            await api('/web/tokens/' + encodeURIComponent(t.id), {
              method: 'PATCH',
              body: JSON.stringify({ name: next }),
            })
            await load()
            toast('重命名成功')
          } catch (err) { toast(err.message) }
        }
        actions.appendChild(rename)

        var toggle = document.createElement('button')
        toggle.className = 'ghost small'
        toggle.textContent = disabled ? '启用' : '禁用'
        toggle.onclick = async function () {
          try {
            await api('/web/tokens/' + encodeURIComponent(t.id), {
              method: 'PATCH',
              body: JSON.stringify({ disabled: !disabled }),
            })
            await load(); toast(disabled ? '已启用' : '已禁用')
          } catch (e) { toast(e.message) }
        }
        actions.appendChild(toggle)
        var revoke = document.createElement('button')
        revoke.className = 'danger small'
        revoke.textContent = '删除'
        revoke.title = '删除即吊销，令牌立即失效'
        revoke.onclick = async function () {
          if (!confirm('删除这个令牌？删除后立即失效且不可恢复')) return
          try {
            await api('/web/tokens/' + encodeURIComponent(t.id), { method: 'DELETE' })
            await load(); toast('已删除')
          } catch (e) { toast(e.message) }
        }
        actions.appendChild(revoke)
      } else {
        var purge = document.createElement('button')
        purge.className = 'danger small'
        purge.textContent = '删除'
        purge.onclick = async function () {
          if (!confirm('从列表彻底删除这条令牌记录？')) return
          try {
            await api('/web/tokens/' + encodeURIComponent(t.id) + '?purge=1', { method: 'DELETE' })
            await load(); toast('已删除')
          } catch (e) { toast(e.message) }
        }
        actions.appendChild(purge)
      }
      row.appendChild(actions)
      list.appendChild(row)
    })
  }

  var OPS = [
    { id: 'optimize', name: '优化查询计划', desc: '刷新 SQLite 统计信息', done: '已优化' },
    { id: 'checkpoint', name: '合并 WAL', desc: '把预写日志合并回主库', done: 'WAL 已合并' },
    { id: 'integrity', name: '完整性检查', desc: '只读检查数据库是否损坏', done: '数据库完整' },
    { id: 'normalize', name: '修复会话结构', desc: '把错位与重复的消息整理成「提问 → 回答」，只改结构、不改文字', done: '已修复', confirm: '扫描并修复全部会话的消息顺序？' },
    { id: 'prune', name: '清理过期流水', desc: '删除超期的同步与调用记录', done: '已清理', confirm: '确定清理过期流水？' }
  ]

  /** 维护项 → 卡片：名称、说明、结果、按钮，一屏能看全 */
  /* ---------------- 图片压缩 ---------------- */
  var czMode = 'balanced'
  var czSpeed = 'normal'
  var czSpeeds = []
  var czPresets = []
  var czJob = ''
  var czTimer = null
  var czPlanTimer = null

  var scheduleCzPlan = function () {
    if (czPlanTimer) clearTimeout(czPlanTimer)
    czPlanTimer = setTimeout(function () { czPlanTimer = null; void loadCzPlan() }, 400)
  }

  var czNote = function (text) {
    var box = $('czResult')
    if (box) {
      box.classList.remove('empty')
      box.textContent = text
    }
  }

  var czOptions = function () {
    if (czMode !== 'custom') return { mode: czMode, speed: czSpeed }
    return {
      mode: 'custom',
      speed: czSpeed,
      maxDim: Number($('czDim').value) || 1600,
      quality: Number($('czQuality').value) || 75,
      format: $('czFormat').value === 'jpeg' ? 'jpeg' : 'webp',
      minBytes: Math.max(0, Number($('czMinKb').value) || 0) * 1024,
    }
  }

  var czQuery = function () {
    var opts = czOptions()
    return Object.keys(opts).map(function (k) { return k + '=' + encodeURIComponent(opts[k]) }).join('&')
  }

  var renderCzPresets = function () {
    var box = $('czPresets')
    if (!box) return
    box.innerHTML = ''
    if (!czPresets.length) { box.innerHTML = '<div class="empty">读取预设…</div>'; return }
    czPresets.forEach(function (p) {
      var el = document.createElement('div')
      el.className = 'cz-preset' + (p.key === czMode ? ' on' : '')
      var title = document.createElement('div')
      title.className = 't'
      title.textContent = p.label
      if (p.key === czMode) {
        var on = document.createElement('em')
        on.textContent = '已选择'
        title.appendChild(on)
      }
      var desc = document.createElement('div')
      desc.className = 'd'
      desc.textContent = p.desc
      var fig = document.createElement('div')
      fig.className = 'f'
      fig.textContent = '最长边 ' + p.maxDim + ' · 质量 ' + p.quality + ' · ' + String(p.format).toUpperCase() +
        ' · 跳过小于 ' + Math.round(p.minBytes / 1024) + ' KB'
      el.appendChild(title); el.appendChild(desc); el.appendChild(fig)
      el.onclick = function () {
        czMode = p.key
        if ($('czCustom')) $('czCustom').classList.toggle('hidden', czMode !== 'custom')
        renderCzPresets()
        void loadCzPlan()
      }
      box.appendChild(el)
    })
  }

  var renderCzSpeeds = function () {
    var box = $('czSpeedSeg')
    if (!box) return
    box.innerHTML = ''
    var list = czSpeeds.length ? czSpeeds : [
      { key: 'fast', label: '快速', concurrency: 8, cores: 'all' },
      { key: 'normal', label: '标准', concurrency: 2, cores: 'quarter' },
      { key: 'eco', label: '省资源', concurrency: 1, cores: 'one' },
    ]
    list.forEach(function (item) {
      var btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = item.label
      var cores = item.cores === 'all' ? '全部核心' : item.cores === 'quarter' ? '1/4 核心' : '单核'
      btn.title = '并发 ' + item.concurrency + '（' + cores + '）；只影响耗时，压缩后的体积与档位无关'
      if (item.key === czSpeed) btn.className = 'on'
      btn.onclick = function () {
        czSpeed = item.key
        renderCzSpeeds()
        void loadCzPlan()
      }
      box.appendChild(btn)
    })
  }

  var loadCzPlan = async function () {
    try {
      var data = await api('/api/v1/files/compress/plan?' + czQuery())
      czPresets = data.presets || []
      czSpeeds = data.speeds || []
      renderCzPresets()
      renderCzSpeeds()
      setText('czTotal', bytes(data.stats.bytes) + ' · ' + data.stats.blobs + ' 个')
      setText('czCand', bytes(data.stats.candidateBytes) + ' · ' + data.stats.candidates + ' 张')
      setText('czSaved', data.stats.candidates
        ? ('≈ ' + bytes(data.estimate.savedBytes) + '（' + Math.round(data.estimate.ratio * 100) + '%）')
        : '—')
      var codec = data.codec || {}
      var usable = Boolean(codec.available) || Boolean(data.ffmpeg && data.ffmpeg.available)
      var engineLabel = codec.engine === 'sharp'
        ? ('内置 sharp ' + (codec.version || '') + ' 已就绪（无需 ffmpeg）')
        : (data.ffmpeg && data.ffmpeg.available ? ('ffmpeg 已就绪 · ' + (data.ffmpeg.version || '').slice(0, 46)) : '未找到可用的图片编码器')
      setText('czMeta', engineLabel)
      if ($('czStart')) $('czStart').disabled = !usable || !data.stats.candidates
      if ($('czHint')) {
        $('czHint').textContent = usable
          ? '压缩前会把原图硬链接备份到 data/backups/attachments-*'
          : '没有可用的图片编码器：源码版请先双击「安装依赖.bat」安装内置 sharp；也可安装 ffmpeg 并设置 RELAY_FFMPEG'
      }
      setText('czPlanMeta', data.options.maxDim + ' px · 质量 ' + data.options.quality + ' · ' + data.options.format.toUpperCase() + ' · 候选 ' + data.stats.candidates + ' 张')
      var speedHit = czSpeeds.find(function (x) { return x.key === data.options.speed }) || {}
      czNote('方案「' + data.options.label + '」· ' + (speedHit.label || '标准') +
        (speedHit.concurrency ? '（并发 ' + speedHit.concurrency + '）' : '') +
        ' · 最长边 ' + data.options.maxDim + ' · 质量 ' + data.options.quality + ' · ' + data.options.format.toUpperCase() +
        ' · 候选 ' + data.stats.candidates + ' 张（' + bytes(data.stats.candidateBytes) + '），预计释放 ' + bytes(data.estimate.savedBytes))
    } catch (e) {
      setText('czMeta', '读取失败')
      czNote('读取方案失败：' + e.message)
    }
  }

  var czPoll = function () {
    if (czTimer) clearTimeout(czTimer)
    czTimer = setTimeout(async function () {
      if (!czJob) return
      try {
        var job = await api('/api/v1/files/compress/' + czJob)
        var pct = job.total ? Math.round((job.done * 100) / job.total) : 0
        if ($('czProgressWrap')) $('czProgressWrap').classList.remove('hidden')
        setText('czProgressPct', pct + '%')
        if ($('czFill')) $('czFill').style.width = Math.min(100, pct) + '%'
        setText('czProgressText',
          '处理 ' + job.done + '/' + job.total +
          ' · 已释放 ' + bytes(job.savedBytes) +
          ' · 跳过 ' + job.skipped + ' · 失败 ' + job.failed)
        if (job.status === 'running') { czPoll(); return }
        czJob = ''
        if ($('czCancel')) $('czCancel').classList.add('hidden')
        if (job.status === 'done') {
          toast('压缩完成：释放 ' + bytes(job.savedBytes))
          czNote('完成 · 压缩 ' + job.total + ' 张，释放 ' + bytes(job.savedBytes) + '，跳过 ' + job.skipped + '，失败 ' + job.failed)
        } else if (job.status === 'cancelled') {
          czNote('任务已取消')
        } else {
          czNote('任务失败：' + (job.error || '未知错误'))
        }
        void loadCzPlan()
        void loadStorage()
      } catch (e) {
        czJob = ''
        czNote('查询进度失败：' + e.message)
      }
    }, 700)
  }

  var startCz = async function () {
    if (!czPresets.length) { toast('方案还在读取，请稍候'); return }
    var opts = czOptions()
    if (!confirm('按当前方案压缩图片？压缩前会先备份原图，压缩不可逆但可从备份目录恢复')) return
    try {
      var r = await api('/api/v1/files/compress', { method: 'POST', body: JSON.stringify({ options: opts }) })
      czJob = r.job.id
      if ($('czCancel')) $('czCancel').classList.remove('hidden')
      if ($('czProgressWrap')) $('czProgressWrap').classList.remove('hidden')
      setText('czProgressPct', '0%')
      setText('czProgressText', '准备中…')
      if ($('czFill')) $('czFill').style.width = '0%'
      czPoll()
    } catch (e) { toast(e.message) }
  }

  var cancelCz = async function () {
    if (!czJob) { toast('当前没有任务'); return }
    try {
      await api('/api/v1/files/compress/' + czJob + '/cancel', { method: 'POST', body: '{}' })
      toast('已请求取消，当前文件处理完就停')
    } catch (e) { toast(e.message) }
  }

  var renderOps = function () {
    var list = $('maintList')
    if (!list) return
    list.innerHTML = ''
    OPS.forEach(function (o) {
      var card = document.createElement('div')
      card.className = 'maint-item' + (o.danger ? ' danger' : '')
      var head = document.createElement('div')
      head.className = 'mi-head'
      var name = document.createElement('div')
      name.className = 'mi-name'
      name.textContent = o.name
      head.appendChild(name)
      var desc = document.createElement('div')
      desc.className = 'mi-desc'
      desc.textContent = o.desc
      var foot = document.createElement('div')
      foot.className = 'mi-foot'
      var result = document.createElement('span')
      result.className = 'mi-result'
      var btn = document.createElement('button')
      btn.className = o.danger ? 'danger small' : 'ghost small'
      btn.textContent = '执行'
      btn.onclick = function () { runOp(o, btn, result) }
      foot.appendChild(result); foot.appendChild(btn)
      card.appendChild(head); card.appendChild(desc); card.appendChild(foot)
      list.appendChild(card)
    })

    // 危险操作：复用数据存储页的按钮，这里给出同一入口的卡片形式
    var danger = $('maintDanger')
    if (!danger) return
    danger.innerHTML = ''
    ;[
      { name: '清空回收站', desc: '删除回收站里的全部会话，立即释放空间，不可恢复', act: function () { $('clearTrashBtn').click() } },
      { name: '清空全部历史', desc: '删除所有会话与附件。点击后弹窗输入 CLEAR ALL 确认', act: function () { $('clearChatsBtn').click() } },
    ].forEach(function (d) {
      var card = document.createElement('div')
      card.className = 'maint-item danger'
      var head = document.createElement('div')
      head.className = 'mi-head'
      var name = document.createElement('div')
      name.className = 'mi-name'
      name.textContent = d.name
      head.appendChild(name)
      var desc = document.createElement('div')
      desc.className = 'mi-desc'
      desc.textContent = d.desc
      var foot = document.createElement('div')
      foot.className = 'mi-foot'
      var btn = document.createElement('button')
      btn.className = 'danger small'
      btn.textContent = '执行'
      btn.onclick = d.act
      foot.appendChild(btn)
      card.appendChild(head); card.appendChild(desc); card.appendChild(foot)
      danger.appendChild(card)
    })
  }

  var runOp = async function (o, btn, result) {
    if (o.confirm && !confirm(o.confirm)) return
    var old = btn.textContent
    btn.disabled = true
    btn.textContent = '执行中…'
    try {
      var r = await api('/web/maintenance', { method: 'POST', body: JSON.stringify({ action: o.id }) })
      var detail = o.done
      if (o.id === 'checkpoint') {
        var cp = r.result || {}
        detail = '回写 ' + (cp.checkpointed || 0) + ' 页，日志 ' + (cp.log || 0) + ' 页'
      } else if (o.id === 'integrity') {
        detail = '检查结果：' + ((r.result && r.result.integrity_check) || 'ok')
      } else if (o.id === 'normalize') {
        detail = '扫描 ' + ((r.result && r.result.scanned) || 0) + ' 个，修结构 ' + ((r.result && r.result.changed) || 0) + ' · 补 id ' + ((r.result && r.result.fixedIds) || 0) + ' · 还原时间 ' + ((r.result && r.result.restoredAt) || 0)
      } else if (o.id === 'prune') {
        detail = '清理变更 ' + ((r.result && r.result.changes) || 0) + ' 条、调用 ' + ((r.result && r.result.calls) || 0) + ' 条'
      }
      result.textContent = detail
      toast(o.name + ' 完成 · ' + clock(Date.now()))
    } catch (e) {
      result.textContent = '失败'; toast(e.message)
    } finally { btn.disabled = false; btn.textContent = old }
  }

  /**
   * 存储占用（storage-accounting-v1）：统一口径，避免「13MB 备份」这类误读。
   * 附件按 blobs 物理去重字节，备份单列，totalLive 不含备份。
   */
  var loadStorage = async function () {
    try {
      var s = await api('/api/v1/storage')
      var c = s.chat || {}
      var a = s.attachments || {}
      var bk = s.backups || {}
      setText('stChat', bytes(c.payloadBytes || 0))
      setText('stAttach', bytes(a.physicalBytes || 0))
      setText('stLive', bytes(s.totalLive || 0))
      setText('stBackup', bk ? bytes((bk.dbBytes || 0) + (bk.blobBytes || 0)) : '-')
      // 环形图：正文 / 附件 / 备份副本
      var parts = [
        { label: '聊天正文', value: c.payloadBytes || 0, color: 'var(--brand)' },
        { label: '附件原件', value: a.physicalBytes || 0, color: 'var(--ok)' },
        { label: '备份副本', value: (bk.dbBytes || 0) + (bk.blobBytes || 0), color: 'var(--warn)' },
      ]
      renderDonut(parts)
      renderStorageLegend(parts)
      var bits = [
        c.sessions + ' 条会话',
        a.physicalFiles + ' 个附件',
        '回收站 ' + (c.trashSessions || 0) + ' 条',
      ]
      if (s.tmp && s.tmp.bytes) bits.push('临时残留 ' + s.tmp.files + ' 个')
      setText('storageHint', bits.join(' · '))
      // 新版全 App 分析（含缓存/未知大文件），单独列在下面
      try {
        var v3Raw = await api('/api/v1/client/storage')
        var v3 = (v3Raw && v3Raw.data) || v3Raw || {}
        var extra = $('storageExtra')
        if (extra) {
          extra.innerHTML = ''
          ;(v3.breakdown || []).forEach(function (part) {
            var row = document.createElement('div')
            row.className = 'item'
            var grow = document.createElement('div')
            grow.className = 'grow'
            var name = document.createElement('div')
            name.className = 'name'
            name.textContent = part.label + (part.files ? '（' + part.files + ' 个）' : '')
            grow.appendChild(name)
            var val = document.createElement('span')
            val.className = 'meta'
            val.textContent = bytes(part.bytes || 0)
            row.appendChild(grow); row.appendChild(val)
            extra.appendChild(row)
          })
          ;(v3.unknown || []).forEach(function (part) {
            var row = document.createElement('div')
            row.className = 'item'
            var grow = document.createElement('div')
            grow.className = 'grow'
            var name = document.createElement('div')
            name.className = 'name'
            name.textContent = '未归类：' + part.path
            grow.appendChild(name)
            var val = document.createElement('span')
            val.className = 'meta'
            val.textContent = bytes(part.bytes || 0)
            row.appendChild(grow); row.appendChild(val)
            extra.appendChild(row)
          })
          if (v3.reclaimable && v3.reclaimable.bytes) {
            var tip = document.createElement('div')
            tip.className = 'hint'
            tip.textContent = '可回收：' + bytes(v3.reclaimable.bytes) + '（临时文件/日志）'
            extra.appendChild(tip)
          }
        }
      } catch (e) { /* 旧库没有 v3 接口时忽略 */ }
    } catch (e) {
      setText('storageHint', '加载失败：' + e.message)
    }
  }

  /** 相对时间：备份列表最关心「多久之前」 */
  var ago = function (time) {
    var diff = Date.now() - Number(time || 0)
    if (diff < 0) return '刚刚'
    var min = Math.floor(diff / 60000)
    if (min < 1) return '刚刚'
    if (min < 60) return min + ' 分钟前'
    var h = Math.floor(min / 60)
    if (h < 24) return h + ' 小时前'
    var d = Math.floor(h / 24)
    if (d < 30) return d + ' 天前'
    return Math.floor(d / 30) + ' 个月前'
  }

  var bkTab = 'manual'
  var bkData = null

  var renderBackupList = function () {
    var box = $('backupList')
    if (!box || !bkData) return
    var list = (bkData.backups || []).filter(function (b) { return bkTab === 'manual' ? b.manual : !b.manual })
    box.innerHTML = ''
    if (!list.length) {
      box.innerHTML = '<div class="empty">' + (bkTab === 'manual'
        ? '还没有手动备份。点右上角「立即手动备份」创建一份'
        : '还没有自动备份。开启自动备份后会按间隔生成') + '</div>'
      return
    }
    list.forEach(function (b) {
      var row = document.createElement('div')
      row.className = 'item bk-item'
      var info = document.createElement('div')
      info.className = 'grow'
      var name = document.createElement('div')
      name.className = 'name'
      name.textContent = b.label || ('快照 · ' + new Date(b.createdAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }))
      var meta = document.createElement('div')
      meta.className = 'meta'
      meta.textContent = [ago(b.createdAt), bytes(b.size)].join(' · ')
      info.appendChild(name)
      info.appendChild(meta)
      var badge = document.createElement('span')
      badge.className = 'pill' + (b.manual ? ' ok' : '')
      badge.textContent = b.manual ? '手动' : '自动'
      var result = document.createElement('span')
      result.className = 'meta'
      result.style.minWidth = '46px'
      var verify = document.createElement('button')
      verify.className = 'ghost small'
      verify.textContent = '校验'
      verify.onclick = async function () {
        verify.disabled = true
        result.textContent = '…'
        try {
          var r = await api('/api/v1/backups/' + encodeURIComponent(b.name) + '/verify', { method: 'POST' })
          result.textContent = r.ok ? '完整' : '损坏'
          result.style.color = r.ok ? 'var(--ok)' : 'var(--danger)'
        } catch (e) { result.textContent = '失败' } finally { verify.disabled = false }
      }
      var rename = document.createElement('button')
      rename.className = 'ghost small'
      rename.textContent = '重命名'
      rename.onclick = async function () {
        var next = prompt('新的备份名称（留空恢复默认）', b.label || '')
        if (next === null) return
        try {
          await api('/api/v1/backups/' + encodeURIComponent(b.name), { method: 'PATCH', body: JSON.stringify({ label: next }) })
          await loadBackups(); toast('重命名成功')
        } catch (e) { toast(e.message) }
      }
      var restore = document.createElement('button')
      restore.className = 'ghost small'
      restore.textContent = '恢复'
      restore.onclick = async function () {
        if (!confirm('用这份备份覆盖当前数据？恢复期间服务会中断几秒并在完成后自动重启')) return
        try {
          await api('/api/v1/backups/' + encodeURIComponent(b.name) + '/restore', { method: 'POST', body: '{}' })
          toast('正在恢复，服务即将重启…')
          var waited = 0
          var timer = setInterval(function () {
            waited += 2000
            fetch('/api/v1/relay/info', { credentials: 'same-origin' }).then(function (res) {
              if (res.ok) { clearInterval(timer); location.reload() }
            }).catch(function () {})
            if (waited > 120000) clearInterval(timer)
          }, 2000)
        } catch (e) { toast(e.message) }
      }
      var download = document.createElement('button')
      download.className = 'ghost small'
      download.textContent = '下载'
      download.onclick = function () { window.location.href = '/api/v1/backups/' + encodeURIComponent(b.name) + '/download' }
      var del = document.createElement('button')
      del.className = 'danger small'
      del.textContent = '删除'
      del.onclick = async function () {
        if (!confirm('删除这份备份？只删快照，不影响当前数据')) return
        await api('/api/v1/backups/' + encodeURIComponent(b.name), { method: 'DELETE' })
        await loadBackups(); toast('已删除')
      }
      row.appendChild(info)
      row.appendChild(badge)
      row.appendChild(result)
      row.appendChild(verify)
      row.appendChild(rename)
      row.appendChild(restore)
      row.appendChild(download)
      row.appendChild(del)
      box.appendChild(row)
    })
  }

  var loadBackups = async function () {
    if (!state || !state.user.isAdmin) return
    try {
      var data = await api('/api/v1/backups')
      bkData = data
      var list = data.backups || []
      var manual = list.filter(function (b) { return b.manual })
      var auto = list.filter(function (b) { return !b.manual })
      var total = list.reduce(function (sum, b) { return sum + b.size }, 0)
      var blobs = data.blobs || {}
      var policy = data.policy || {}
      setText('bkManual', manual.length)
      setText('bkAuto', auto.length)
      setText('bkAutoDesc', policy.auto ? ('每 ' + policy.intervalHours + ' 小时 · 保留 ' + policy.keep + ' 份') : '未开启')
      setText('bkSize', bytes(total))
      setText('bkBlobs', String(blobs.files || 0))
      setText('bkBlobsDesc', blobs.bytes > 0 ? bytes(blobs.bytes) : '未镜像')
      setText('bkSummary', '共 ' + list.length + ' 份 · ' + bytes(total))
      if ($('bkAutoEnabled')) $('bkAutoEnabled').checked = Boolean(policy.auto)
      if ($('bkInterval')) $('bkInterval').value = policy.intervalHours || 24
      if ($('bkKeep')) $('bkKeep').value = policy.keep || 7
      setText('backupHint', '手动备份不会被自动清理，只能手动删除')
      renderBackupList()
    } catch (e) { setText('backupHint', '加载失败：' + e.message) }
  }

  var renderUsage = function () {
    if (!usage) return
    var list = $('callList')
    list.innerHTML = ''
    var rows = usage.recent || []
    if (!rows.length) { list.innerHTML = '<div class="empty">暂无记录</div>'; return }
    rows.slice(0, 20).forEach(function (c) {
      var row = document.createElement('div')
      row.className = 'item'
      var name = c.model && c.model !== c.service ? c.model : (c.service || '')
      row.innerHTML = '<span class="meta" style="font-variant-numeric:tabular-nums">' + clock(c.at) + '</span>' +
        '<span class="name">' + esc(c.path) +
          (name ? ' <span class="pill">' + esc(name) + '</span>' : '') +
          (c.stream ? ' <span class="pill">流</span>' : '') +
          (c.dsh_id ? ' <span class="pill ok">DSH</span>' : '') + '</span>' +
        '<span class="meta">' + (c.status >= 400 ? '<span style="color:var(--danger)">' + c.status + '</span>' : c.status) + ' · ' + fmtMs(c.ms) + '</span>'
      list.appendChild(row)
    })
  }

  var pollUsage = async function () {
    if (document.hidden || !state) return
    try { usage = await api('/api/v1/relay/stats'); renderUsage() } catch (e) {}
  }

  /* ------------------------------------------------------ 会话管理 */

  var chatLoadToken = 0
  var loadChats = async function () {
    var myToken = ++chatLoadToken
    // 切换来源时先把列表清空，避免「标签切了、列表还是上一个来源」的错觉
    chatCache = []
    setText('chatCount', '…')
    renderChatList()
    // 非本地源：走客户端接口 v3 拉对应账号的历史（切换后服务端会顺手刷新官方列表）
    if (chatSource !== 'local' && chatMode !== 'files') {
      if (chatMode === '1') {
        // DS 账号没有回收站：删除即从账号里删掉，不可恢复
        chatCache = []
        setText('chatCount', 0)
        renderChatList()
        return
      }
      try {
        var kw = $('chatSearch') ? String($('chatSearch').value || '').trim() : ''
        // 一页 200 条，按 nextCursor 续拉（最多 10 页），避免早期会话因为超出首屏而「找不到」
        var rows = []
        var total = 0
        for (var pageNo = 0; pageNo < 10; pageNo += 1) {
          var pageRaw = await api('/api/v1/client/sessions?source=' + encodeURIComponent(chatSource) +
            '&refresh=' + (pageNo === 0 ? 'auto' : 'never') +
            '&limit=200&offset=' + rows.length +
            '&q=' + encodeURIComponent(kw))
          var page = (pageRaw && pageRaw.data) || pageRaw || {}
          total = Number(page.total) || 0
          var batch = page.sessions || []
          rows = rows.concat(batch)
          if (!batch.length || rows.length >= total) break
        }
        if (myToken !== chatLoadToken) return
        chatCache = rows.map(function (s) {
          return {
            id: s.id, title: s.title, updatedAt: s.updatedAt, rev: s.rev || 0, size: s.size,
            pinned: s.pinned, sourceLabel: s.sourceLabel, sourceKind: s.sourceKind, source: s.source,
          }
        })
        setText('chatCount', total || chatCache.length)
        renderChatList()
      } catch (e) { toast(e.message) }
      return
    }
    if (chatMode === 'files') {
      // 附件页不请求 /web/chats；切回来时刷新附件列表
      if ($('attPanel') && !$('attPanel').classList.contains('hidden')) void loadAttachments(true)
      return
    }
    try {
      // 只列「本地 / API」这一类，DS 账号的记录在各自标签下，互不混入
      var data = await api('/web/chats?trash=' + chatMode + '&source=local&limit=5000')
      if (myToken !== chatLoadToken) return
      chatCache = (data.chats || []).map(function (c) {
        return {
          id: c.id, title: c.title, updatedAt: c.updatedAt, rev: c.rev, size: c.size, pinned: c.pinned,
          deleted: c.deleted, deletedAt: c.deletedAt, source: c.source || 'local',
          sourceLabel: c.source === 'relay' ? 'API' : '',
        }
      })
      setText('chatCount', data.total || 0)
      renderChatList()
    } catch (e) { toast(e.message) }
  }

  /* ------------------------------------------------ 会话分源（本地/中继API/DS账号） */
  var chatSource = 'local'
  var chatSources = []

  var sourceText = function (s) {
    if (!s) return '本地 / API'
    if (s.kind === 'ds') return s.label || 'DS 账号'
    if (s.kind === 'relay') return s.label || 'API'
    return '本地 / API'
  }

  /** 来源分组：本地与 API 是一类，DS 账号各自一类（互不混合） */
  var sourceGroups = function () {
    var groups = []
    var local = chatSources.find(function (s) { return s.id === 'local' })
    // 服务端的 local.sessionCount 已经把 relay 合并进去了，别再相加（会重复计数）
    var localCount = local ? Number(local.sessionCount) || 0 : 0
    if (!local) {
      chatSources.forEach(function (s) {
        if (s.id === 'relay') localCount += Number(s.sessionCount) || 0
      })
    }
    groups.push({
      id: 'local',
      kind: 'local',
      label: '本地 / API',
      title: '本地记录与经 API 发出的对话',
      count: localCount,
      hasLocal: Boolean(local),
    })
    chatSources.forEach(function (s) {
      if (s.kind !== 'ds') return
      groups.push({ id: s.id, kind: 'ds', label: s.label || 'DS 账号', title: s.label || s.id, count: Number(s.sessionCount) || 0 })
    })
    return groups
  }

  var renderChatSourceBar = function () {
    var bar = $('chatSourceBar')
    if (!bar) return
    bar.innerHTML = ''
    var groups = sourceGroups()
    groups.forEach(function (s) {
      var b = document.createElement('button')
      b.className = 'src-pill' + (s.id === chatSource ? ' on' : '')
      b.textContent = s.label + (s.count ? ' ' + s.count : '')
      b.title = s.kind === 'ds' ? ('DS 账号 · ' + s.title) : s.title
      b.onclick = function () {
        if (s.id === chatSource) return
        chatSource = s.id
        activeChat = null
        renderChatSourceBar()
        if ($('clearTrashBtn')) $('clearTrashBtn').classList.toggle('hidden', chatMode !== '1' || chatSource !== 'local')
        $('chatDetail').innerHTML = emptyDetail('还没有选中会话', '从左侧列表点一条，这里会显示完整对话、代码块与附件')
        void loadChats()
      }
      bar.appendChild(b)
    })
  }

  var loadChatSources = async function () {
    try {
      var payload = await api('/api/v1/client/sources')
      var data = (payload && payload.data) || payload || {}
      chatSources = data.sources || []
      if (!chatSources.some(function (s) { return s.id === chatSource })) chatSource = 'local'
      renderChatSourceBar()
    } catch (e) {
      // 老库/接口异常时退化为只有本地
      chatSources = []
    }
  }

  var kvList = function (rows) {
    var box = document.createElement('div')
    box.className = 'kv-list'
    rows.forEach(function (item) {
      var row = document.createElement('div')
      row.className = 'kv-row'
      var key = document.createElement('b')
      key.textContent = item[0]
      var val = document.createElement('span')
      val.textContent = item[1]
      row.appendChild(key); row.appendChild(val)
      box.appendChild(row)
    })
    return box
  }

  var openChatDetail = async function (chat) {
    var ui = modalShell('会话详情', chat.title || '')
    var loading = document.createElement('div')
    loading.className = 'hint'
    loading.textContent = '读取中…'
    ui.card.appendChild(loading)
    try {
      var metaRes = await api('/api/v1/client/sessions/' + encodeURIComponent(chatSource) + '/' + encodeURIComponent(chat.id) + '/meta')
      var meta = (metaRes && metaRes.data) || metaRes || {}
      ui.card.removeChild(loading)
      ui.card.appendChild(kvList([
        ['名称', meta.title || chat.title || ''],
        ['来源', meta.sourceLabel || sourceText(chatSources.find(function (s) { return s.id === chatSource }))],
        ['大小', bytes(meta.size || chat.size || 0)],
        ['消息数', String(meta.messageCount || 0)],
        ['附件', (meta.attachmentCount || 0) + ' 个 / ' + bytes(meta.attachmentBytes || 0)],
        ['创建时间', meta.createdAt ? dsTime(meta.createdAt) : '—'],
        ['更新时间', meta.updatedAt ? dsTime(meta.updatedAt) : '—'],
        ['导入', meta.imported ? '是' : '否'],
        ['关联', meta.link ? (meta.link.source + ' · ' + meta.link.remoteId) : '—'],
      ]))
    } catch (e) {
      loading.textContent = '读取失败：' + e.message
    }
    var acts = document.createElement('div')
    acts.className = 'bx-actions'
    var close = document.createElement('button')
    close.className = 'ghost small'
    close.textContent = '关闭'
    close.onclick = function () { ui.mask.remove() }
    acts.appendChild(close)
    ui.card.appendChild(acts)
  }

  var startMigrate = async function (chat, from, to) {
    var ui = modalShell('迁移 / 复制', '目标：' + sourceText(chatSources.find(function (s) { return s.id === to })))
    var line = document.createElement('div')
    line.className = 'hint'
    line.textContent = '正在创建任务…'
    ui.card.appendChild(line)
    try {
      var resRaw = await api('/api/v1/client/jobs', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'transfer',
          from: { source: from, sessionIds: [chat.id] },
          to: { source: to },
          mode: 'copy',
          policy: { onConflict: 'ask' },
        }),
      })
      var res = (resRaw && resRaw.data) || resRaw || {}
      var job = res.job
      for (var i = 0; i < 900; i += 1) {
        await new Promise(function (resolve) { setTimeout(resolve, 700) })
        var gotRaw = await api('/api/v1/client/jobs/' + job.id)
        var got = (gotRaw && gotRaw.data) || gotRaw || {}
        job = got.job
        var pct = (job.progress && job.progress.percent) || 0
        line.textContent = '状态：' + (job.status === 'awaiting_input' ? '等待确认' : job.status) + ' · ' + pct + '%'
        if (job.status === 'awaiting_input') {
          var prompt = (job.prompts || [])[0]
          var pick = prompt ? prompt.defaultOption : 'new'
          if (prompt) {
            for (var k = 0; k < prompt.options.length; k += 1) {
              if (confirm(prompt.title + '\\n' + prompt.message + '\\n\\n确定 = ' + prompt.options[k].label)) { pick = prompt.options[k].id; break }
            }
            await api('/api/v1/client/jobs/' + job.id + '/inputs', { method: 'POST', body: JSON.stringify({ inputs: [{ promptId: prompt.id, optionId: pick }] }) })
            continue
          }
        }
        if (job.status !== 'running' && job.status !== 'queued') break
      }
      if (job.status === 'done') {
        line.textContent = '迁移完成：新增 ' + ((job.result && job.result.created) || 0) + ' 条'
        toast('迁移完成')
        await loadChats()
      } else {
        line.textContent = '结束：' + job.status + ((job.result && job.result.errors && job.result.errors[0]) ? (' · ' + job.result.errors[0]) : '')
      }
    } catch (e) {
      line.textContent = '迁移失败：' + e.message
    }
    var acts = document.createElement('div')
    acts.className = 'bx-actions'
    var close = document.createElement('button')
    close.className = 'ghost small'
    close.textContent = '关闭'
    close.onclick = function () { ui.mask.remove() }
    acts.appendChild(close)
    ui.card.appendChild(acts)
  }

  var openChatMigrate = function (chat) {
    var ui = modalShell('迁移 / 复制', '把「' + (chat.title || chat.id) + '」迁移到另一个账号')
    var targets = chatSources.filter(function (s) { return s.id !== chatSource })
    if (!targets.length) {
      var empty = document.createElement('div')
      empty.className = 'hint'
      empty.textContent = '没有其他可切换的账号'
      ui.card.appendChild(empty)
      return
    }
    targets.forEach(function (target) {
      var row = document.createElement('button')
      row.className = 'pick-row'
      row.textContent = '复制到 ' + sourceText(target)
      row.onclick = function () { ui.mask.remove(); void startMigrate(chat, chatSource, target.id) }
      ui.card.appendChild(row)
    })
  }

  /* ------------------------------------------------ 会话管理 · 附件页 */
  var attState = { q: '', kind: '', limit: 60, offset: 0, total: 0, items: [], loading: false, loaded: false }
  var attMode = function () { return chatMode === 'files' }

  var makeAttCard = function (f) {
    var card = document.createElement('div')
    card.className = 'att-card'
    var thumb = document.createElement('div')
    thumb.className = 'att-thumb'
    if (f.isImage && f.url) {
      var img = document.createElement('img')
      img.loading = 'lazy'
      img.decoding = 'async'
      img.alt = f.name || '图片'
      // 附件页优先用缩略图，避免一次加载几十张原图把滚动拖慢
      img.src = f.thumbUrl || f.url
      img.onclick = function () { window.open(f.url, '_blank', 'noopener') }
      thumb.appendChild(img)
    } else {
      thumb.innerHTML = '<svg class="att-file-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>'
    }
    var body = document.createElement('div')
    body.className = 'att-body'
    var name = document.createElement('div')
    name.className = 'att-name'
    name.textContent = f.name || '(未命名)'
    name.title = f.name || ''
    var meta = document.createElement('div')
    meta.className = 'att-meta'
    var sizeEl = document.createElement('span')
    sizeEl.textContent = bytes(f.size)
    meta.appendChild(sizeEl)
    var typeEl = document.createElement('span')
    typeEl.textContent = f.isImage ? '图片' : (String(f.mime || '').split(';')[0] || '文件')
    meta.appendChild(typeEl)
    meta.appendChild(document.createTextNode(new Date(Number(f.createdAt) || Date.now()).toLocaleDateString()))
    var src = document.createElement('div')
    src.className = 'att-src'
    var session = (f.sessions || [])[0]
    src.textContent = session ? (session.title || session.id) : '未关联会话'
    src.title = session ? '回到会话：' + (session.title || session.id) : ''
    if (session) src.onclick = function () { void openSessionFromAtt(session.id, session.source) }
    var actions = document.createElement('div')
    actions.className = 'att-actions'
    var dl = document.createElement('a')
    dl.className = 'ghost mini'
    dl.href = f.url
    dl.download = f.name || 'attachment'
    dl.textContent = '下载'
    actions.appendChild(dl)
    if (session) {
      var go = document.createElement('button')
      go.className = 'ghost mini'
      go.textContent = '会话'
      go.onclick = function () { void openSessionFromAtt(session.id, session.source) }
      actions.appendChild(go)
    }
    body.appendChild(name); body.appendChild(meta); body.appendChild(src); body.appendChild(actions)
    card.appendChild(thumb); card.appendChild(body)
    return card
  }

  var appendAttachments = function (files, reset) {
    var grid = $('attGrid')
    if (!grid) return
    if (reset) grid.innerHTML = ''
    if (reset && !files.length) {
      grid.innerHTML = '<div class="att-empty">' + (attState.q ? '没有匹配的附件' : '还没有附件') + '</div>'
      return
    }
    files.forEach(function (f) { grid.appendChild(makeAttCard(f)) })
  }

  var loadAttachments = async function (reset) {
    if (!attMode() || attState.loading) return
    attState.loading = true
    if (reset) { attState.offset = 0; attState.items = [] }
    try {
      var url = '/api/v1/files/attachments?limit=' + attState.limit + '&offset=' + attState.offset +
        '&q=' + encodeURIComponent(attState.q) + '&kind=' + encodeURIComponent(attState.kind)
      var data = await api(url)
      var files = data.files || []
      attState.total = Number(data.total) || 0
      attState.items = attState.items.concat(files)
      attState.offset = attState.items.length
      // 只追加新卡片：整块重绘会让已加载图片重新下载，越大越卡
      appendAttachments(files, reset)
      setText('attMeta', '已显示 ' + attState.items.length + ' / 共 ' + attState.total + ' 个' + (attState.q ? '（搜索：' + attState.q + '）' : ''))
      if ($('attMore')) $('attMore').classList.toggle('hidden', attState.items.length >= attState.total)
      // 首屏不满一页时继续补，保证滚动条能出现
      if (attState.items.length < attState.total && attState.items.length < 24) {
        attState.loading = false
        void loadAttachments(false)
        return
      }
    } catch (e) {
      toast(e.message)
    } finally {
      attState.loading = false
      attState.loaded = true
    }
  }

  var setAttMode = function (on) {
    var list = $('chatListPane')
    var res = $('paneResizer')
    var detail = $('chatDetail')
    var panel = $('attPanel')
    if (!panel) return
    if (list) list.classList.toggle('hidden', on)
    if (res) res.classList.toggle('hidden', on)
    if (detail) detail.classList.toggle('hidden', on)
    panel.classList.toggle('hidden', !on)
    // 顶栏标签保留（附件页也能切回全部/回收站），右侧计数改由附件统计显示
    if ($('chatCount')) $('chatCount').textContent = on ? '' : $('chatCount').textContent
    if (on && !attState.loaded) void loadAttachments(true)
  }

  var openSessionFromAtt = async function (id, source) {
    // 附件可能属于 DS 账号：先切到对应来源，再回列表找它（本地列表已不含 DS 记录）
    if (source && source !== 'local' && source !== 'relay' && source !== chatSource) {
      if (chatSources.some(function (s) { return s.id === source })) {
        chatSource = source
        activeChat = null
        renderChatSourceBar()
      }
    }
    var all = document.querySelector('#chatSeg button[data-trash="0"]')
    if (all) all.click()
    await loadChats()
    var hit = null
    for (var i = 0; i < chatCache.length; i += 1) if (chatCache[i].id === id) { hit = chatCache[i]; break }
    if (!hit) { toast('这个会话可能已被删除'); return }
    await openChat(id)
  }

  /**
   * 实时刷新：客户端新开/更新会话时，WebUI 列表也跟着变。
   * 走浏览器原生 EventSource（同源自动带 Cookie），服务端是 /api/v1/sync/stream。
   * 只有「本地没有的新会话」才触发全量拉取；已有会话只改时间并重排，避免频繁全量请求。
   */
  var liveSource = null
  var liveTimer = null
  var liveHasNew = false
  var applyLiveChange = function (evt) {
    if (!evt || !evt.id) return
    if (chatMode === '1') return // 回收站视图不跟随普通变更
    // DS 账号列表由客户端接口按账号刷新，不跟着通用变更事件走（否则每次都会触发官方列表刷新）
    if (chatSource !== 'local') return
    var idx = -1
    for (var i = 0; i < chatCache.length; i += 1) {
      if (chatCache[i].id === evt.id) { idx = i; break }
    }
    if (evt.deleted) {
      if (idx >= 0) {
        chatCache.splice(idx, 1)
        renderChatList()
      }
      return
    }
    if (idx < 0) {
      // 新会话：缺标题，需要拉一次列表
      liveHasNew = true
    } else if (Number(evt.updatedAt) > Number(chatCache[idx].updatedAt || 0)) {
      chatCache[idx].updatedAt = evt.updatedAt
      renderChatList()
      return
    }
    if (!liveHasNew) return
    if (liveTimer) clearTimeout(liveTimer)
    liveTimer = setTimeout(function () {
      liveTimer = null
      if (liveHasNew) {
        liveHasNew = false
        loadChats()
      }
    }, 700)
  }

  var startWebLive = function () {
    if (liveSource || typeof EventSource === 'undefined') return
    try {
      liveSource = new EventSource('/api/v1/sync/stream')
      liveSource.addEventListener('change', function (e) {
        try { applyLiveChange(JSON.parse(e.data)) } catch (err) { /* 忽略坏事件 */ }
      })
      // 断线由浏览器自动重连，这里不额外处理
    } catch (e) { liveSource = null }
  }

  /** 时间分组：今天 / 昨天 / 7天内 / 30天内 / 按月；侧边栏只画一条细线 */
  /** 轻量 Markdown：代码块（高亮/复制）、行内链接、加粗。全用 DOM 构造避免 XSS。 */
  var NL = String.fromCharCode(10)
  /** 极简着色：注释 / 字符串 / 数字 / 关键字，按字符扫描不用正则 */
  var CODE_KEYWORDS = ['const','let','var','function','return','if','else','for','while','class','new','import','from','export','async','await','try','catch','throw','null','true','false','undefined','def','print','lambda','public','private','static','void','int','string']
  var isWordChar = function (ch) { return ch && /[A-Za-z0-9_$]/.test(ch) }
  var highlightCode = function (src) {
    var frag = document.createDocumentFragment()
    var i = 0
    while (i < src.length) {
      var ch = src[i]
      var cls = ''
      var j = i + 1
      if (ch === '/' && src[i + 1] === '/') {
        j = src.indexOf(NL, i); if (j < 0) j = src.length; cls = 'tok-com'
      } else if (ch === '#') {
        j = src.indexOf(NL, i); if (j < 0) j = src.length; cls = 'tok-com'
      } else if (ch === '"' || ch === String.fromCharCode(39)) {
        var quote = ch; j = i + 1
        while (j < src.length) { if (src[j] === String.fromCharCode(92)) { j += 2; continue } if (src[j] === quote) { j += 1; break } j += 1 }
        cls = 'tok-str'
      } else if (ch >= '0' && ch <= '9') {
        while (j < src.length && ((src[j] >= '0' && src[j] <= '9') || src[j] === '.')) j += 1
        cls = 'tok-num'
      } else if (isWordChar(ch) && !isWordChar(src[i - 1])) {
        while (j < src.length && isWordChar(src[j])) j += 1
        if (CODE_KEYWORDS.indexOf(src.slice(i, j)) >= 0) cls = 'tok-kw'
      }
      var span = document.createElement('span')
      if (cls) span.className = cls
      span.textContent = src.slice(i, j)
      frag.appendChild(span)
      i = j
    }
    return frag
  }

  /* ---------------- Markdown 渲染 ----------------
     支持：代码块（可复制）、标题、无序/有序列表、引用、表格、行内/块级数学公式、
     加粗/斜体/行内代码/链接。
     设计原则：全部用 DOM API 拼装，绝不拼 innerHTML 字符串，避免 XSS。
  */

  var KATEX = null
  var katexReady = function () {
    if (!KATEX && typeof window !== 'undefined' && window.katex) KATEX = window.katex
    return KATEX
  }
  /** 公式渲染失败时退回等宽原文，不能让整段消息消失 */
  var renderMath = function (tex, displayMode) {
    var k = katexReady()
    var holder = document.createElement(displayMode ? 'div' : 'span')
    holder.className = displayMode ? 'math math-block' : 'math'
    if (!k) {
      holder.textContent = (displayMode ? '$$' + tex + '$$' : '$' + tex + '$')
      return holder
    }
    try {
      k.render(tex, holder, { displayMode: displayMode, throwOnError: false, strict: 'ignore' })
    } catch (e) {
      holder.textContent = (displayMode ? '$$' + tex + '$$' : '$' + tex + '$')
    }
    return holder
  }

  /** 行内解析：行内代码 / 公式 / 加粗 / 斜体 / 链接 / 裸链接 */
  /** 引用标记（reference/citation）解析：只在渲染 assistant 正文时启用，其它场合保持原样 */
  var citeList = null
  var parseCite = function (src, at) {
    if (src[at] !== '[') return null
    var end = src.indexOf(']', at + 1)
    if (end < 0) return null
    var inner = src.slice(at + 1, end)
    var colon = inner.indexOf(':')
    if (colon <= 0) return null
    var kind = inner.slice(0, colon)
    if (kind !== 'reference' && kind !== 'citation') return null
    var num = inner.slice(colon + 1)
    if (!num.length || num.length > 3) return null
    for (var n = 0; n < num.length; n += 1) {
      var code = num.charCodeAt(n)
      if (code < 48 || code > 57) return null
    }
    return { idx: Number(num), end: end + 1 }
  }
  var appendCite = function (box, idx) {
    var sup = document.createElement('sup')
    sup.className = 'md-cite'
    var item = citeList && citeList[idx]
    if (item && item.url) {
      var a = document.createElement('a')
      a.href = item.url
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      if (item.title) a.title = item.title
      a.textContent = String(idx + 1)
      sup.appendChild(a)
    } else {
      sup.className += ' plain'
      sup.textContent = String(idx + 1)
    }
    box.appendChild(sup)
  }
  var appendInline = function (box, text) {
    var src = String(text || '')
    var pos = 0
    var BS = String.fromCharCode(92)
    var isSpace = function (ch) {
      return ch === ' ' || ch === String.fromCharCode(9) || ch === String.fromCharCode(10) || ch === String.fromCharCode(13)
    }
    var pushText = function (t) {
      if (t) box.appendChild(document.createTextNode(t))
    }
    // 找闭合标记；以反斜杠开头的闭合符（如 \)）若紧邻反斜杠则视为转义，继续找下一个
    var findUnescaped = function (needle, from) {
      var at = src.indexOf(needle, from)
      while (at > 0 && src[at - 1] === BS) at = src.indexOf(needle, at + 1)
      return at
    }
    // 支持 $...$、$$...$$、\(...\)、\[...\]；$ 用空白/后续字母数字规则避开金额误判
    var mathAt = function (at) {
      // 转义美元符 \$ 不当公式分隔符
      if (src[at] === '$' && at > 0 && src[at - 1] === BS) return null
      var open = null
      var close = null
      var display = false
      var contentFrom = at
      if (src.startsWith(BS + '(', at)) { open = BS + '('; close = BS + ')'; contentFrom = at + 2 }
      else if (src.startsWith(BS + '[', at)) { open = BS + '['; close = BS + ']'; contentFrom = at + 2; display = true }
      else if (src.startsWith('$$', at)) { open = '$$'; close = '$$'; contentFrom = at + 2; display = true }
      else if (src[at] === '$') {
        var first = src[at + 1]
        if (!first || isSpace(first) || first === '$') return null
        open = '$'; close = '$'; contentFrom = at + 1
      } else return null
      var end = findUnescaped(close, contentFrom)
      while (open === '$' && end > contentFrom) {
        var before = src[end - 1]
        var after = src[end + 1]
        if (isSpace(before) || (after && /[0-9A-Za-z]/.test(after))) {
          end = findUnescaped(close, end + 1)
          continue
        }
        break
      }
      if (end < 0 || end === contentFrom) return null
      return { tex: src.slice(contentFrom, end), display: display, end: end + close.length }
    }
    while (pos < src.length) {
      // 找最近的一个行内标记
      var marks = [
        { ch: '\\u0060', kind: 'code' },
        { ch: '**', kind: 'strong' },
        { ch: BS + '(', kind: 'math' },
        { ch: BS + '[', kind: 'math' },
        { ch: '$$', kind: 'math' },
        { ch: '$', kind: 'math' },
        { ch: '[', kind: 'link' },
        { ch: 'http://', kind: 'url' },
        { ch: 'https://', kind: 'url' },
      ]
      var hit = null
      for (var mi = 0; mi < marks.length; mi += 1) {
        var at = src.indexOf(marks[mi].ch, pos)
        if (at < 0) continue
        if (!hit || at < hit.at) hit = { at: at, kind: marks[mi].kind, ch: marks[mi].ch }
      }
      if (!hit) { pushText(src.slice(pos)); break }
      if (hit.at > pos) pushText(src.slice(pos, hit.at))

      if (hit.kind === 'code') {
        var cEnd = src.indexOf('\\u0060', hit.at + 1)
        if (cEnd < 0) { pushText(src.slice(hit.at)); break }
        var code = document.createElement('code')
        code.className = 'md-inline-code'
        code.textContent = src.slice(hit.at + 1, cEnd)
        box.appendChild(code)
        pos = cEnd + 1
        continue
      }
      if (hit.kind === 'strong') {
        var sEnd = src.indexOf('**', hit.at + 2)
        if (sEnd < 0) { pushText(src.slice(hit.at)); break }
        var strong = document.createElement('strong')
        strong.textContent = src.slice(hit.at + 2, sEnd)
        box.appendChild(strong)
        pos = sEnd + 2
        continue
      }
      if (hit.kind === 'math') {
        var math = mathAt(hit.at)
        if (!math) { pushText(src.slice(hit.at, hit.at + 1)); pos = hit.at + 1; continue }
        box.appendChild(renderMath(math.tex, math.display))
        pos = math.end
        continue
      }
      if (hit.kind === 'link') {
        // 模型正文里的来源标记 [reference:N] / [citation:N] → 上标序号（有搜索结果时带链接）
        var cite = citeList === null ? null : parseCite(src, hit.at)
        if (cite) {
          appendCite(box, cite.idx)
          pos = cite.end
          continue
        }
        // [文字](url)
        var close = src.indexOf(']', hit.at + 1)
        var paren = close > 0 ? src.indexOf('(', close) : -1
        if (close > 0 && paren === close + 1) {
          var rparen = src.indexOf(')', paren + 1)
          if (rparen > 0) {
            var label = src.slice(hit.at + 1, close)
            var href = src.slice(paren + 1, rparen).trim()
            if (/^(https?:|mailto:)/i.test(href)) {
              var link = document.createElement('a')
              link.className = 'md-link'
              link.href = href
              link.target = '_blank'
              link.rel = 'noopener noreferrer'
              link.textContent = label || href
              box.appendChild(link)
              pos = rparen + 1
              continue
            }
          }
        }
        pushText('[')
        pos = hit.at + 1
        continue
      }
      // 裸链接：截到空白或中英文标点为止
      var endUrl = src.length
      var stops = [' ', String.fromCharCode(9), String.fromCharCode(10), '<', '>', '）', ')', '】', ']', '，', '。', String.fromCharCode(39), String.fromCharCode(34)]
      for (var si = 0; si < stops.length; si += 1) {
        if (!stops[si]) continue
        var idx = src.indexOf(stops[si], hit.at)
        if (idx >= 0 && idx < endUrl) endUrl = idx
      }
      // 结尾的英文句点不算链接的一部分
      while (endUrl > hit.at && /[.,;:!?]$/.test(src.slice(hit.at, endUrl))) endUrl -= 1
      // 兜底：结束位置必须前进，否则主循环会卡死（曾经有空分隔符导致整页冻结）
      if (endUrl <= hit.at) endUrl = hit.at + 1
      var raw = src.slice(hit.at, endUrl)
      var a = document.createElement('a')
      a.className = 'md-link'
      a.href = raw
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      a.textContent = raw.length > 58 ? raw.slice(0, 55) + '…' : raw
      a.title = raw
      box.appendChild(a)
      pos = endUrl
    }
  }

  /** 判断是否表格分隔行 | --- | :--: | */
  var isTableDivider = function (line) {
    var t = line.trim()
    if (t.indexOf('|') < 0) return false
    return /^\\|?[\\s:-]*-[\\s|:-]*$/.test(t.replace(/\\|/g, '|')) && /-/.test(t)
  }
  var splitRow = function (line) {
    var t = line.trim()
    if (t[0] === '|') t = t.slice(1)
    if (t[t.length - 1] === '|') t = t.slice(0, -1)
    return t.split('|').map(function (c) { return c.trim() })
  }

  var renderMarkdown = function (box, text) {
    var src = String(text || '').replace(/\\r\\n/g, '\\n')
    var BS = String.fromCharCode(92)
    var lines = src.split('\\n')
    var i = 0
    while (i < lines.length) {
      var line = lines[i]
      var trimmed = line.trim()

      // 围栏代码块
      if (trimmed.indexOf('\\u0060\\u0060\\u0060') === 0) {
        var lang = trimmed.slice(3).trim() || 'text'
        var buf = []
        i += 1
        while (i < lines.length && lines[i].trim().indexOf('\\u0060\\u0060\\u0060') !== 0) { buf.push(lines[i]); i += 1 }
        i += 1
        var code = buf.join('\\n')
        var wrap = document.createElement('div')
        wrap.className = 'md-code'
        var bar = document.createElement('div')
        bar.className = 'md-code-bar'
        var lab = document.createElement('span')
        lab.textContent = lang
        var copy = document.createElement('button')
        copy.textContent = '复制'
        copy.onclick = function (codeText) {
          return async function () {
            try {
              await navigator.clipboard.writeText(codeText)
              copy.textContent = '已复制'
              setTimeout(function () { copy.textContent = '复制' }, 1400)
            } catch (e) { toast('复制失败') }
          }
        }(code)
        bar.appendChild(lab); bar.appendChild(copy)
        var pre = document.createElement('pre')
        pre.appendChild(highlightCode(code))
        wrap.appendChild(bar); wrap.appendChild(pre)
        box.appendChild(wrap)
        continue
      }

      // 块级公式：$$...$$ 或 \[...\]（可跨行）；闭合后的尾随文本不丢弃
      var mathOpen = null
      var mathClose = null
      if (trimmed.indexOf('$$') === 0) { mathOpen = '$$'; mathClose = '$$' }
      else if (trimmed.indexOf(BS + '[') === 0) { mathOpen = BS + '['; mathClose = BS + ']' }
      if (mathOpen) {
        var texLines = []
        var rest = trimmed.slice(mathOpen.length)
        var closeAt = rest.indexOf(mathClose)
        if (closeAt >= 0) {
          box.appendChild(renderMath(rest.slice(0, closeAt), true))
          var tail = rest.slice(closeAt + mathClose.length).trim()
          if (tail) {
            var tailP = document.createElement('div')
            tailP.className = 'md-p'
            appendInline(tailP, tail)
            box.appendChild(tailP)
          }
          i += 1
          continue
        }
        if (rest) texLines.push(rest)
        i += 1
        var closed = false
        var tailAfter = ''
        while (i < lines.length) {
          var cur = lines[i]
          var atClose = cur.indexOf(mathClose)
          if (atClose >= 0) {
            if (cur.slice(0, atClose).trim()) texLines.push(cur.slice(0, atClose))
            tailAfter = cur.slice(atClose + mathClose.length).trim()
            i += 1
            closed = true
            break
          }
          texLines.push(cur)
          i += 1
        }
        box.appendChild(renderMath(texLines.join(String.fromCharCode(10)), true))
        if (tailAfter) {
          var afterP = document.createElement('div')
          afterP.className = 'md-p'
          appendInline(afterP, tailAfter)
          box.appendChild(afterP)
        }
        if (!closed) { /* 未闭合也照常渲染，避免吞掉后面内容 */ }
        continue
      }

      // 空行
      if (!trimmed) { i += 1; continue }

      // 标题
      var h = /^(#{1,6})\\s+(.*)$/.exec(trimmed)
      if (h) {
        var head = document.createElement('div')
        head.className = 'md-h md-h' + h[1].length
        appendInline(head, h[2])
        box.appendChild(head)
        i += 1
        continue
      }

      // 分隔线
      if (/^(-{3,}|\\*{3,}|_{3,})$/.test(trimmed)) {
        var hr = document.createElement('div')
        hr.className = 'md-hr'
        box.appendChild(hr)
        i += 1
        continue
      }

      // 引用
      if (trimmed.indexOf('>') === 0) {
        var quote = document.createElement('div')
        quote.className = 'md-quote'
        while (i < lines.length && lines[i].trim().indexOf('>') === 0) {
          var qline = lines[i].trim().replace(/^>\\s?/, '')
          var qdiv = document.createElement('div')
          appendInline(qdiv, qline)
          quote.appendChild(qdiv)
          i += 1
        }
        box.appendChild(quote)
        continue
      }

      // 表格
      if (trimmed.indexOf('|') >= 0 && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
        var headCells = splitRow(lines[i])
        i += 2
        var table = document.createElement('table')
        table.className = 'md-table'
        var thead = document.createElement('thead')
        var htr = document.createElement('tr')
        headCells.forEach(function (c) {
          var th = document.createElement('th')
          appendInline(th, c)
          htr.appendChild(th)
        })
        thead.appendChild(htr)
        table.appendChild(thead)
        var tbody = document.createElement('tbody')
        while (i < lines.length && lines[i].trim().indexOf('|') >= 0) {
          var cells = splitRow(lines[i])
          var tr = document.createElement('tr')
          cells.forEach(function (c) {
            var td = document.createElement('td')
            appendInline(td, c)
            tr.appendChild(td)
          })
          tbody.appendChild(tr)
          i += 1
        }
        table.appendChild(tbody)
        box.appendChild(table)
        continue
      }

      // 无序列表
      if (/^[-*+]\\s+/.test(trimmed)) {
        var ul = document.createElement('ul')
        ul.className = 'md-list'
        while (i < lines.length && /^[-*+]\\s+/.test(lines[i].trim())) {
          var li = document.createElement('li')
          appendInline(li, lines[i].trim().replace(/^[-*+]\\s+/, ''))
          ul.appendChild(li)
          i += 1
        }
        box.appendChild(ul)
        continue
      }

      // 有序列表
      if (/^\\d+[.)]\\s+/.test(trimmed)) {
        var ol = document.createElement('ol')
        ol.className = 'md-list'
        while (i < lines.length && /^\\d+[.)]\\s+/.test(lines[i].trim())) {
          var oli = document.createElement('li')
          appendInline(oli, lines[i].trim().replace(/^\\d+[.)]\\s+/, ''))
          ol.appendChild(oli)
          i += 1
        }
        box.appendChild(ol)
        continue
      }

      // 普通段落：连续的非空行合并，保留换行
      var para = document.createElement('div')
      para.className = 'md-p'
      appendInline(para, line)
      i += 1
      // 后续紧邻的普通行并入同一段落
      while (i < lines.length) {
        var nx = lines[i]
        var nt = nx.trim()
        if (!nt) break
        if (nt.indexOf('\\u0060\\u0060\\u0060') === 0 || nt.indexOf('$$') === 0 || nt.indexOf(BS + '[') === 0) break
        if (/^(#{1,6}\\s|>\\s?|[-*+]\\s|\\d+[.)]\\s)/.test(nt)) break
        if (/^(-{3,}|\\*{3,}|_{3,})$/.test(nt)) break
        if (nt.indexOf('|') >= 0 && i + 1 < lines.length && isTableDivider(lines[i + 1])) break
        para.appendChild(document.createElement('br'))
        appendInline(para, nx)
        i += 1
      }
      box.appendChild(para)
    }
  }

  var chatTimeLabel = function (time) {
    var DAY = 86400000
    var d = new Date(time)
    if (!time || Number.isNaN(d.getTime())) return '更早'
    var startOf = function (x) { var t = new Date(x); t.setHours(0, 0, 0, 0); return t.getTime() }
    var diff = Math.floor((startOf(Date.now()) - startOf(time)) / DAY)
    if (diff <= 0) return '今天'
    if (diff === 1) return '昨天'
    if (diff < 7) return '7 天内'
    if (diff < 30) return '30 天内'
    return d.getFullYear() + ' 年 ' + (d.getMonth() + 1) + ' 月'
  }

  var closeChatMenu = function (immediate) {
    if (!openMenuFor) return
    var el = openMenuFor
    openMenuFor = null
    if (immediate) {
      if (el.parentNode) el.parentNode.removeChild(el)
      return
    }
    // 先播放退出动画再移除，比瞬间消失自然
    el.classList.add('closing')
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el)
    }, 140)
  }

  var menuIcon = function (kind) {
    if (kind === 'rename') return '<svg viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4z"/></svg>'
    if (kind === 'multi') return '<svg viewBox="0 0 24 24"><path d="M9 6h11M9 12h11M9 18h11"/><path d="M3 6l1.5 1.5L7 5M3 12l1.5 1.5L7 11M3 18l1.5 1.5L7 17"/></svg>'
    if (kind === 'pin') return '<svg viewBox="0 0 24 24"><path d="M12 17v5"/><path d="M9 3h6l-1 6 4 3H6l4-3z"/></svg>'
    return '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5"/></svg>'
  }

  var showChatMenu = function (item, chat, anchor) {
    // 已有菜单立即移除，避免两个菜单短暂的退场动画叠在一起
    closeChatMenu(true)
    var menu = document.createElement('div')
    menu.className = 'chat-menu'
    var r = anchor.getBoundingClientRect()
    menu.style.left = Math.max(6, Math.min(r.left - 100, window.innerWidth - 175)) + 'px'
    menu.style.top = Math.min(r.bottom + 4, window.innerHeight - 230) + 'px'
    var add = function (label, kind, isDanger, fn) {
      var btn = document.createElement('button')
      if (isDanger) btn.className = 'danger'
      btn.innerHTML = menuIcon(kind) + '<span>' + label + '</span>'
      btn.onclick = function (e) { e.stopPropagation(); closeChatMenu(); fn() }
      menu.appendChild(btn)
    }
    add('详情', 'info', false, function () { void openChatDetail(chat) })
    add('迁移/复制', 'move', false, function () { openChatMigrate(chat) })
    add('重命名', 'rename', false, async function () {
      var name = prompt('新标题', chat.title || '')
      if (!name || !name.trim()) return
      try {
        if (chatSource === 'local') {
          await api('/web/chats/' + encodeURIComponent(chat.id) + '/title', { method: 'PATCH', body: JSON.stringify({ title: name.trim() }) })
        } else {
          await api('/api/v1/client/sessions/' + encodeURIComponent(chatSource) + '/' + encodeURIComponent(chat.id) + '/actions', {
            method: 'POST', body: JSON.stringify({ action: 'rename', title: name.trim() }),
          })
        }
        toast('已重命名'); await loadChats(); if (activeChat === chat.id) await openChat(chat.id)
      } catch (e) { toast(e.message) }
    })
    if (chatSource === 'local') add(multiMode && selectedChats.has(chat.id) ? '取消选择' : '多选', 'multi', false, function () {
      if (!multiMode) { multiMode = true; selectedChats = new Set([chat.id]) }
      else if (selectedChats.has(chat.id)) selectedChats.delete(chat.id)
      else selectedChats.add(chat.id)
      syncMultiBar()
      renderChatList()
    })
    add(chat.pinned ? '取消置顶' : '置顶', 'pin', false, async function () {
      try {
        if (chatSource === 'local') {
          await api('/web/chats/' + encodeURIComponent(chat.id) + '/pin', { method: 'POST', body: '{}' })
        } else {
          await api('/api/v1/client/sessions/' + encodeURIComponent(chatSource) + '/' + encodeURIComponent(chat.id) + '/actions', {
            method: 'POST', body: JSON.stringify({ action: 'pin', pinned: !chat.pinned }),
          })
        }
        toast(chat.pinned ? '已取消置顶' : '已置顶'); await loadChats()
      } catch (e) { toast(e.message) }
    })
    var hr = document.createElement('hr'); menu.appendChild(hr)
    add(chatMode === '1' ? '彻底删除' : '删除', 'trash', true, async function () {
      var msg = chatMode === '1' ? '彻底删除这条会话？不可恢复' : '删除这条会话？可在回收站恢复'
      if (chatSource !== 'local') msg = '删除这条官方会话？删除后不可恢复'
      if (!confirm(msg)) return
      try {
        if (chatSource === 'local') {
          var method = chatMode === '1' ? 'DELETE' : 'POST'
          var path = '/web/chats/' + encodeURIComponent(chat.id) + (chatMode === '1' ? '?purge=1' : '/trash')
          await api(path, { method: method, body: method === 'POST' ? '{}' : undefined })
        } else {
          await api('/api/v1/client/sessions/' + encodeURIComponent(chatSource) + '/' + encodeURIComponent(chat.id) + '/actions', {
            method: 'POST', body: JSON.stringify({ action: 'delete' }),
          })
        }
        if (activeChat === chat.id) {
          activeChat = null
          $('chatDetail').innerHTML = emptyDetail('还没有选中会话', '从左侧列表点一条，这里会显示完整对话、代码块与附件')
        }
        toast('已删除'); await loadChats()
      } catch (e) { toast(e.message) }
    })
    document.body.appendChild(menu)
    openMenuFor = menu
    item.appendChild(menu)
  }

  var renderChatList = function () {
    var box = $('chatItems')
    box.innerHTML = ''
    // 没有选中会话时回到列表视图（窄屏二选一）
    if (!activeChat) {
      var wrapEl = document.querySelector('.chats')
      if (wrapEl) wrapEl.classList.remove('detail-open')
    }
    // 多选栏与选中数保持一致（退出多选时自动隐藏）
    if (multiMode && !selectedChats.size) {
      // 全删完后没有选中项，保持栏可见但计数为 0，由 syncMultiBar 处理
    }
    syncMultiBar()
    var keyword = String(($('chatSearch') || {}).value || '').trim().toLowerCase()
    var list = chatCache.filter(function (c) {
      return !keyword || String(c.title).toLowerCase().includes(keyword)
    })
    if (!list.length) {
      var emptyText = chatMode === '1'
        ? (chatSource === 'local' ? '回收站为空' : 'DS 账号没有回收站：删除即不可恢复')
        : '还没有会话'
      box.innerHTML = '<div class="empty">' + emptyText + '</div>'
      return
    }
    // 置顶优先，其余按时间倒序（服务端已排好序）
    list = list.slice().sort(function (a, b) {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1
      return (b.updatedAt || 0) - (a.updatedAt || 0)
    })
    var lastLabel = ''
    list.forEach(function (c) {
      var label = c.pinned ? '置顶' : chatTimeLabel(c.updatedAt)
      if (label !== lastLabel) {
        var sep = document.createElement('div')
        sep.className = 'chat-time-sep'
        sep.textContent = label
        box.appendChild(sep)
        lastLabel = label
      }
      var item = document.createElement('div')
      item.className = 'chat-item' + ((activeChat === c.id || (multiMode && selectedChats.has(c.id))) ? ' on' : '')
      item.dataset.id = c.id
      // 首次出现（或距上次渲染后新增）的会话播放入场动画
      if (!renderedChatIds.has(c.id)) {
        item.classList.add('fresh')
        renderedChatIds.add(c.id)
      }
      if (multiMode) {
        var check = document.createElement('input')
        check.type = 'checkbox'
        check.className = 'ci-check'
        check.checked = selectedChats.has(c.id)
        check.onclick = function (e) {
          e.stopPropagation()
          if (check.checked) selectedChats.add(c.id); else selectedChats.delete(c.id)
          syncMultiBar()
          renderChatList()
        }
        item.appendChild(check)
      }
      var main = document.createElement('div')
      main.className = 'ci-main'
      var t = document.createElement('div')
      t.className = 't'
      if (c.pinned) {
        // 置顶用图标而不是 emoji，深浅色下都清晰
        t.innerHTML = '<svg class="pin" viewBox="0 0 24 24"><path d="M12 17v5"/><path d="M9 3h6l-1 6 4 3H6l4-3z"/></svg>'
      }
      var tt = document.createElement('span')
      tt.textContent = c.title || '(无标题)'
      t.appendChild(tt)
      if (c.sourceLabel) {
        var badge = document.createElement('span')
        badge.className = 'src-badge'
        badge.textContent = c.sourceLabel
        badge.title = '来源：' + c.sourceLabel
        t.appendChild(badge)
      }
      var m = document.createElement('div')
      m.className = 'm'
      // DS 会话在本地只是索引（rev 0），显示 rev 没有意义
      m.innerHTML = '<span>' + dateText(c.updatedAt) + '</span>' + (c.rev ? '<span>rev ' + c.rev + '</span>' : '') +
        (c.deleted ? '<span class="pill bad">已删除</span>' : '')
      main.appendChild(t); main.appendChild(m)
      item.appendChild(main)
      var more = document.createElement('button')
      more.className = 'more'
      more.textContent = '···'
      more.title = '更多操作'
      more.onclick = function (e) { e.stopPropagation(); showChatMenu(item, c, more) }
      item.appendChild(more)
      item.onclick = function () {
        if (multiMode) {
          if (selectedChats.has(c.id)) selectedChats.delete(c.id); else selectedChats.add(c.id)
          renderChatList()
        } else openChat(c.id)
      }
      box.appendChild(item)
    })
  }

  var openChat = async function (id, opts) {
    opts = opts || {}
    activeChat = id
    renderChatList()
    // 侧边栏跟随：把当前会话滚到可视区中间（从附件页「会话」跳过来时也能看到它在列表里的位置）
    try {
      var box = $('chatItems')
      var nodes = box ? box.querySelectorAll('.chat-item') : []
      var activeEl = null
      for (var ni = 0; ni < nodes.length; ni += 1) {
        if (nodes[ni].dataset && nodes[ni].dataset.id === id) { activeEl = nodes[ni]; break }
      }
      if (activeEl && activeEl.scrollIntoView) activeEl.scrollIntoView({ block: 'center', behavior: 'smooth' })
    } catch (e) { /* ignore */ }
    var wrap = document.querySelector('.chats')
    if (wrap) wrap.classList.add('detail-open')
    var detail = $('chatDetail')
    detail.innerHTML = emptyDetail(opts.refresh ? '重新从官方拉取…' : '加载中…', '')
    var srcObj = null
    for (var si = 0; si < chatSources.length; si += 1) { if (chatSources[si].id === chatSource) { srcObj = chatSources[si]; break } }
    var isDs = Boolean(srcObj && srcObj.kind === 'ds')
    try {
      var chat = { title: '' }
      var payload = {}
      var messages = []
      var deleted = false
      var stale = false
      var warning = ''
      if (isDs) {
        // DS 账号的会话一律走客户端接口：列表里可能只是 stub，这里会回官方取正文并写回本地
        var qs = opts.refresh ? '?refresh=1' : ''
        var res = await api('/api/v1/client/sessions/' + encodeURIComponent(chatSource) + '/' + encodeURIComponent(id) + qs)
        var got = (res && res.data) || res || {}
        chat = got.session || { id: id, title: '' }
        messages = Array.isArray(got.messages) ? got.messages : []
        payload = { title: chat.title || '', messages: messages }
        stale = Boolean(got.stale)
        warning = String(got.warning || '')
      } else {
        var data = await api('/web/chats/' + encodeURIComponent(id))
        chat = data.chat
        payload = chat.payload || {}
        messages = Array.isArray(payload.messages) ? payload.messages : []
        deleted = Boolean(chat.deleted)
      }
      var head = document.createElement('div')
      head.className = 'chat-detail-head'
      // 窄屏下列表与详情二选一，这里给一个返回入口
      var back = document.createElement('button')
      back.className = 'ghost icon small back'
      back.title = '返回会话列表'
      back.innerHTML = '<svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>'
      back.onclick = function () {
        var wrap = document.querySelector('.chats')
        if (wrap) wrap.classList.remove('detail-open')
      }
      head.appendChild(back)
      var title = document.createElement('div')
      title.className = 't'
      title.textContent = payload.title || chat.title || '(无标题)'
      head.appendChild(title)
      if (isDs) {
        var chip = document.createElement('span')
        chip.className = 'src-badge'
        chip.style.marginLeft = '8px'
        chip.textContent = sourceText(chatSources.find(function (s) { return s.id === chatSource }))
        head.appendChild(chip)
      } else if (chat.source === 'relay') {
        var apiChip = document.createElement('span')
        apiChip.className = 'src-badge'
        apiChip.style.marginLeft = '8px'
        apiChip.textContent = 'API'
        head.appendChild(apiChip)
      }
      var spacer = document.createElement('div')
      spacer.style.flex = '1'
      head.appendChild(spacer)
      if (isDs) {
        var refetch = document.createElement('button')
        refetch.className = 'ghost small'
        refetch.textContent = '重新拉取'
        refetch.title = '从 DeepSeek 官方重新读取这条会话'
        refetch.onclick = function () { void openChat(id, { refresh: true }) }
        head.appendChild(refetch)
        var dsDel = document.createElement('button')
        dsDel.className = 'danger small'
        dsDel.textContent = '删除'
        dsDel.onclick = async function () {
          if (!confirm('删除这条官方会话？删除后不可恢复')) return
          try {
            var r = await api('/api/v1/client/sessions/' + encodeURIComponent(chatSource) + '/' + encodeURIComponent(id) + '/actions', {
              method: 'POST', body: JSON.stringify({ action: 'delete' }),
            })
            activeChat = null
            await loadChats()
            detail.innerHTML = emptyDetail('已删除', '这条会话已从 DeepSeek 官方删除')
            toast((r && r.data && r.data.warning) ? ('已删除，但官方返回：' + r.data.warning) : '已删除')
          } catch (e) { toast(e.message) }
        }
        head.appendChild(dsDel)
      } else if (deleted) {
        var restore = document.createElement('button')
        restore.className = 'ghost small'
        restore.textContent = '恢复'
        restore.onclick = async function () {
          try {
            await api('/web/chats/' + encodeURIComponent(id) + '/restore', { method: 'POST', body: '{}' })
            await loadChats(); await openChat(id); toast('已恢复')
          } catch (e) { toast(e.message) }
        }
        head.appendChild(restore)
        var purge = document.createElement('button')
        purge.className = 'danger small'
        purge.textContent = '彻底删除'
        purge.onclick = async function () {
          if (!confirm('彻底删除后无法恢复，确定？')) return
          try {
            await api('/web/chats/' + encodeURIComponent(id) + '?purge=1', { method: 'DELETE' })
            activeChat = null; await loadChats()
            detail.innerHTML = emptyDetail('这条会话已彻底删除', '它不在回收站里，无法恢复')
            toast('已彻底删除')
          } catch (e) { toast(e.message) }
        }
        head.appendChild(purge)
      } else {
        var del = document.createElement('button')
        del.className = 'danger small'
        del.textContent = '删除'
        del.onclick = async function () {
          if (!confirm('删除后进入回收站，可在保留期内恢复。确定？')) return
          try {
            await api('/web/chats/' + encodeURIComponent(id), { method: 'DELETE' })
            activeChat = null; await loadChats()
            detail.innerHTML = emptyDetail('已移入回收站', '可以在左侧切到「回收站」恢复或彻底删除')
            toast('已移入回收站')
          } catch (e) { toast(e.message) }
        }
        head.appendChild(del)
      }
      var msgs = document.createElement('div')
      msgs.className = 'chat-msgs'
      if (!messages.length) {
        if (isDs) {
          // 不再用「这条会话没有消息」糊弄过去：给出原因和重试入口
          msgs.innerHTML = emptyDetail(stale ? '这条会话的正文暂时没取到' : '官方还没返回这条会话的正文', warning || '可能是官方接口限流或网络波动，点下面的按钮重试')
          var retry = document.createElement('button')
          retry.className = 'ghost small'
          retry.style.margin = '10px auto 0'
          retry.textContent = '重新拉取正文'
          retry.onclick = function () { void openChat(id, { refresh: true }) }
          msgs.appendChild(retry)
        } else {
          msgs.innerHTML = emptyDetail('这条会话没有消息', '可能导入时只有标题，或者内容为空')
        }
      } else {
        if (stale) {
          var staleTip = document.createElement('div')
          staleTip.className = 'hint'
          staleTip.textContent = '本地已有内容可读；从官方刷新失败：' + (warning || '未知原因')
          msgs.appendChild(staleTip)
        }
        var displayMessages = []
        messages.forEach(function (m) {
          if (m && m.role === 'assistant' && Array.isArray(m.versions) && m.versions.length) {
            m.versions.forEach(function (v, vi) {
              displayMessages.push(Object.assign({}, m, {
                content: v.content,
                blocks: v.blocks,
                thinking: v.thinking,
                __version: (vi + 1) + '/' + m.versions.length,
                __versionActive: v.id === m.activeVersionId,
              }))
            })
          } else {
            displayMessages.push(m)
          }
        })
        displayMessages.forEach(function (m) {
          var isUser = m.role === 'user'
          var bubble = document.createElement('div')
          bubble.className = 'msg ' + (isUser ? 'user' : 'assistant')
          var role = document.createElement('div')
          role.className = 'role'
          role.textContent = isUser ? '用户' : ('助手' + (m.__version ? ' · 版本 ' + m.__version : '') + (m.__versionActive ? '（当前）' : ''))
          bubble.appendChild(role)

          var blocks = Array.isArray(m.blocks) ? m.blocks : []
          var pick = function (types) {
            return blocks.filter(function (b) { return b && types.indexOf(b.type) >= 0 })
          }
          var thinking = isUser
            ? ''
            : (pick(['thinking', 'reasoning']).map(function (b) { return b.text || b.thinking || '' }).join('') || m.thinking || '')
          var textBlocks = pick(['text'])
          var body = isUser
            ? String(m.content || '')
            : (textBlocks.length ? textBlocks.map(function (b) { return b.text || '' }).join(String.fromCharCode(10) + String.fromCharCode(10)) : String(m.content || ''))
          var tools = isUser ? [] : pick(['tool', 'search', 'tool_search', 'image_search', 'tool_image_search', 'tool_open'])

          // 引用序号：[reference:N] / [citation:N] 对应「按 blocks 顺序摊平搜索结果」的下标。
          // 映射不可靠时（下标越界/没有搜索结果）只渲染上标数字，不猜链接。
          var cites = []
          if (!isUser) {
            blocks.forEach(function (b) {
              if (!b) return
              if (b.type !== 'search' && b.type !== 'image_search' && b.type !== 'tool_search' && b.type !== 'tool_image_search') return
              var results = Array.isArray(b.results) ? b.results : []
              results.forEach(function (r) {
                var u = plainText(r && r.url)
                cites.push({
                  url: /^https?:\\/\\//i.test(u) ? u : '',
                  title: plainText(r && (r.title || r.name || '')),
                })
              })
            })
          }

          // 思考过程默认折叠：不占阅读空间，需要时展开
          if (thinking) {
            var det = document.createElement('details')
            det.className = 'think'
            var sum = document.createElement('summary')
            sum.innerHTML = '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>'
            var lab = document.createElement('span')
            lab.textContent = '已深度思考 · ' + thinking.length + ' 字'
            sum.appendChild(lab)
            det.appendChild(sum)
            var thBody = document.createElement('div')
            thBody.className = 'think-body'
            renderMarkdown(thBody, thinking)
            det.appendChild(thBody)
            bubble.appendChild(det)
          }

          if (body) {
            var textEl = document.createElement('div')
            textEl.className = 'text'
            // 用轻量 Markdown 渲染：代码块可复制、URL 可点击
            // 引用标记只在 assistant 正文里转换；代码块/行内代码里的原样保留
            citeList = isUser ? null : cites
            try { renderMarkdown(textEl, body) } finally { citeList = null }
            bubble.appendChild(textEl)
          }

          var files = []
          if (Array.isArray(m.files)) files = m.files
          else if (Array.isArray(m.attachments)) files = m.attachments
          if (files.length) {
            var fbox = document.createElement('div')
            fbox.className = 'files'
            files.forEach(function (f) {
              if (!f) return
              var name = String(f.name || f.fileName || f.file_name || '')
              var mime = String(f.mime || f.type || '')
              var size = Number(f.size || f.file_size || 0)
              // 注意：这段代码在模板字符串里，正则里的反斜杠必须双写
              var isImg = f.kind === 'image' || /^image\\//.test(mime) || /\\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(name)
              var fileId = String(f.id || f.file_id || f.storageId || '')
              // 本地归档 id 是 file_xxx；官方 id 是 file-xxx（没下载成功时保留在 remoteId）
              var archived = f.archived === true || fileId.indexOf('file_') === 0
              var openOriginal = async function (mode) {
                if (!archived || !fileId) { toast('该附件没有本地原件（官方未提供下载）'); return }
                try {
                  var r = await api('/api/v1/files/originals/' + encodeURIComponent(fileId) + '/url?type=' + mode)
                  if (!r.url) throw new Error('没有可用的地址')
                  if (mode === 'download') {
                    var a = document.createElement('a')
                    a.href = r.url
                    a.download = name || 'attachment'
                    document.body.appendChild(a)
                    a.click()
                    document.body.removeChild(a)
                  } else {
                    window.open(r.url, '_blank', 'noopener')
                  }
                } catch (err) { toast(err.message) }
              }

              // 图片：有本地原件就只显示缩略图，不再挂一长串文件名
              if (isImg && archived && fileId) {
                var wrap = document.createElement('span')
                wrap.className = 'thumb-wrap'
                wrap.title = (name || '图片') + (size > 0 ? ' · ' + bytes(size) : '')
                var thumb = document.createElement('img')
                thumb.className = 'thumb'
                thumb.alt = name || '图片'
                thumb.loading = 'lazy'
                thumb.onclick = function (e) {
                  e.preventDefault(); e.stopPropagation()
                  openOriginal('inline')
                }
                api('/api/v1/files/originals/' + encodeURIComponent(fileId) + '/url?type=inline')
                  .then(function (r) { if (r && r.url) thumb.src = r.url })
                  .catch(function () {})
                wrap.appendChild(thumb)
                if (size > 0) {
                  var tag = document.createElement('span')
                  tag.className = 'tag'
                  tag.textContent = bytes(size)
                  wrap.appendChild(tag)
                }
                fbox.appendChild(wrap)
                return
              }

              // 其它文件：图标 + 截断文件名 + 大小 + 下载箭头
              var tagEl = document.createElement('a')
              tagEl.className = 'file'
              tagEl.href = '#'
              tagEl.title = archived ? ('下载 ' + (name || '附件')) : ((name || '附件') + ' · 未归档（官方没有提供原件）')
              tagEl.innerHTML = '<svg viewBox="0 0 24 24">' + (isImg
                ? '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="M21 16l-5-5-9 9"/>'
                : '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>') + '</svg>'
              var fn = document.createElement('span')
              fn.className = 'fn'
              fn.textContent = name || (isImg ? '图片' : '附件')
              tagEl.appendChild(fn)
              if (size > 0) {
                var sz = document.createElement('span')
                sz.className = 'fs'
                sz.textContent = bytes(size)
                tagEl.appendChild(sz)
              }
              var dl = document.createElement('span')
              dl.className = 'dl'
              dl.textContent = archived ? '↓' : '·'
              tagEl.appendChild(dl)
              tagEl.onclick = function (e) {
                e.preventDefault(); e.stopPropagation()
                if (!archived) { toast('该附件没有本地原件（官方未提供下载）'); return }
                openOriginal('download')
              }
              fbox.appendChild(tagEl)
            })
            bubble.appendChild(fbox)
          }

          if (tools.length) {
            var tbox = document.createElement('div')
            tbox.className = 'tools'
            tools.forEach(function (b) {
              var isSearch = b.type === 'search' || b.type === 'image_search'
                || b.type === 'tool_search' || b.type === 'tool_image_search'
              var results = Array.isArray(b.results) ? b.results.filter(function (r) { return r && plainText(r.url) }) : []
              // 有结果就渲染成可展开的链接列表，链接能直接打开
              if (isSearch && results.length) {
                var det = document.createElement('details')
                det.className = 'tool-search'
                var sum = document.createElement('summary')
                sum.textContent = (b.type === 'image_search' ? '图片搜索' : '联网搜索')
                  + ' · ' + results.length + ' 条结果'
                det.appendChild(sum)
                var list = document.createElement('div')
                list.className = 'tool-search-list'
                results.forEach(function (r) {
                  var url = plainText(r.url)
                  // 每条结果一个整块可点的链接，标题 + 域名 + 摘要纵向排列
                  var row = document.createElement('a')
                  row.className = 'sr'
                  if (/^https?:/i.test(url)) {
                    row.href = url
                    row.target = '_blank'
                    row.rel = 'noopener noreferrer'
                    row.title = url
                  } else {
                    // 非 http 链接不给出可点假象
                    row.href = 'javascript:void(0)'
                    row.style.cursor = 'default'
                  }
                  var title = document.createElement('div')
                  title.className = 'sr-title'
                  title.textContent = plainText(r.title) || url || '(无标题)'
                  row.appendChild(title)
                  var host = plainText(r.site || r.host)
                  if (!host && url) {
                    try { host = new URL(url).hostname } catch (e) { host = '' }
                  }
                  if (host) {
                    var meta = document.createElement('div')
                    meta.className = 'sr-host'
                    meta.textContent = host
                    row.appendChild(meta)
                  }
                  var snippet = plainText(r.snippet)
                  if (snippet) {
                    var sn = document.createElement('div')
                    sn.className = 'sr-snip'
                    sn.textContent = snippet
                    row.appendChild(sn)
                  }
                  list.appendChild(row)
                })
                det.appendChild(list)
                tbox.appendChild(det)
                return
              }
              // 没有结果的 tool_open / 普通工具调用不再渲染成“打开网页”这类小按钮；
              // 只保留上面真正带结果的联网搜索展示框，避免一排无信息量的胶囊。
              return
            })
            if (tbox.childNodes.length) bubble.appendChild(tbox)
          }

          if (!thinking && !body && !files.length && !tools.length) {
            var blank = document.createElement('div')
            blank.className = 'text'
            blank.style.opacity = '.55'
            blank.textContent = '（无文本内容）'
            bubble.appendChild(blank)
          }
          msgs.appendChild(bubble)
        })
      }
      detail.innerHTML = ''
      detail.appendChild(head)
      detail.appendChild(msgs)
    } catch (e) {
      // 读不到正文时也要给出可操作入口：重新拉取 / 删除，不能让用户卡在「加载失败」上
      var msg = (e && e.message) || String(e)
      var hit = null
      for (var ci = 0; ci < chatCache.length; ci += 1) if (chatCache[ci].id === id) { hit = chatCache[ci]; break }
      detail.innerHTML = ''
      var errHead = document.createElement('div')
      errHead.className = 'chat-detail-head'
      var errBack = document.createElement('button')
      errBack.className = 'ghost icon small back'
      errBack.title = '返回会话列表'
      errBack.innerHTML = '<svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>'
      errBack.onclick = function () {
        var w = document.querySelector('.chats')
        if (w) w.classList.remove('detail-open')
      }
      errHead.appendChild(errBack)
      var errTitle = document.createElement('div')
      errTitle.className = 't'
      errTitle.textContent = (hit && hit.title) || '(无标题)'
      errHead.appendChild(errTitle)
      var errSpacer = document.createElement('div')
      errSpacer.style.flex = '1'
      errHead.appendChild(errSpacer)
      if (isDs) {
        var errRetry = document.createElement('button')
        errRetry.className = 'ghost small'
        errRetry.textContent = '重新拉取'
        errRetry.onclick = function () { void openChat(id, { refresh: true }) }
        errHead.appendChild(errRetry)
        var errDel = document.createElement('button')
        errDel.className = 'danger small'
        errDel.textContent = '删除'
        errDel.onclick = async function () {
          if (!confirm('删除这条官方会话？删除后不可恢复')) return
          try {
            await api('/api/v1/client/sessions/' + encodeURIComponent(chatSource) + '/' + encodeURIComponent(id) + '/actions', {
              method: 'POST', body: JSON.stringify({ action: 'delete' }),
            })
            activeChat = null
            await loadChats()
            detail.innerHTML = emptyDetail('已删除', '官方删除失败时也已从本地列表移除')
            toast('已删除')
          } catch (err) { toast(err.message) }
        }
        errHead.appendChild(errDel)
      }
      detail.appendChild(errHead)
      var errBox = document.createElement('div')
      errBox.className = 'chat-msgs'
      errBox.innerHTML = emptyDetail('加载失败', msg + (isDs ? '（可以点「重新拉取」重试，或直接删除这条记录）' : ''))
      detail.appendChild(errBox)
    }
  }

  // 设备列表卡已移除（与令牌列表重复）；tab 切换调用保留为空操作
  var loadDevices = async function () {}

  var loadAudit = async function () {
    try {
      var data = await api('/web/audit?limit=30')
      var list = $('auditList')
      list.innerHTML = ''
      if (!data.items.length) { list.innerHTML = '<div class="empty">暂无记录</div>'; return }
      data.items.forEach(function (a) {
        var row = document.createElement('div')
        row.className = 'item'
        row.innerHTML = '<span class="meta">' + clock(a.at) + '</span><span class="name">' + esc(a.action) +
          '</span><span class="meta">' + esc(a.target || '') + ' ' + esc(a.detail || '') + '</span>'
        list.appendChild(row)
      })
    } catch (e) {}
  }

  var load = async function () {
    try {
      state = await api('/web/state')
      render()
      pollUsage()
      await loadSeries()
      if (!document.querySelector('[data-view="chats"]').classList.contains('hidden')) await loadChats()
      if (!document.querySelector('[data-view="devices"]').classList.contains('hidden')) await loadDevices()
    } catch (e) {
      state = null; usage = null; series = null
      $('loginView').classList.remove('hidden')
      $('app').classList.add('hidden')
      var msg = String(e.message || '')
      setText('loginHint', /401|未登录|令牌/.test(msg) ? '请登录' : ('请登录 · ' + msg))
    }
  }

  /** 数据同步页内的分栏切换 */
  var syncTab = 'storage'
  /** 把对象/数组安全地转成可读文本，避免渲染出 [object Object] */
  var plainText = function (value) {
    if (value === null || value === undefined) return ''
    if (typeof value === 'string') return value
    if (typeof value === 'number' || typeof value === 'boolean') return String(value)
    if (Array.isArray(value)) {
      return value.map(plainText).filter(Boolean).join(' / ')
    }
    if (typeof value === 'object') {
      var keys = ['text', 'title', 'name', 'query', 'content', 'url', 'snippet', 'keyword']
      for (var i = 0; i < keys.length; i += 1) {
        if (typeof value[keys[i]] === 'string' && value[keys[i]]) return value[keys[i]]
      }
    }
    return ''
  }

  /* ---------------- 官方聊天记录 ---------------- */
  var dsItems = []
  var dsSelected = {}
  var dsJob = ''
  var dsTimer = null
  var dsFetchedAt = 0
  var dsAccounts = []
  var dsAccountId = ''
  var dsQueue = []
  var dsAsyncLoaded = false

  var dsTime = function (ms) {
    if (!ms) return '-'
    try { return new Date(Number(ms)).toLocaleString() } catch (e) { return '-' }
  }

  var dsAccount = function () {
    for (var i = 0; i < dsAccounts.length; i += 1) {
      if (dsAccounts[i].id === dsAccountId) return dsAccounts[i]
    }
    return null
  }

  var fillDsSchedule = function (schedule) {
    if (!schedule) return
    if ($('dsAutoEnabled')) $('dsAutoEnabled').checked = Boolean(schedule.enabled)
    if ($('dsAutoSec')) $('dsAutoSec').value = Number(schedule.intervalSec) || 300
    if ($('dsAutoMode')) $('dsAutoMode').value = schedule.mode === 'full' ? 'full' : 'incremental'
    if ($('dsAutoHint')) {
      var text = '上次自动拉取：' + (schedule.lastRun ? dsTime(schedule.lastRun) : '从未')
      if (schedule.enabled) text += ' · 约每 ' + Number(schedule.intervalSec || 300) + ' 秒检查一次'
      $('dsAutoHint').textContent = text
    }
  }

  var fillDsAsync = function (prefs) {
    if (!prefs || dsAsyncLoaded) return
    dsAsyncLoaded = true
    if ($('dsAsyncEnabled')) $('dsAsyncEnabled').checked = Boolean(prefs.enabled)
    if ($('dsAsyncSec')) $('dsAsyncSec').value = Number(prefs.intervalSec) || 1
  }

  var renderDsAccounts = function () {
    var sel = $('dsAccount')
    if (sel) {
      sel.innerHTML = ''
      if (!dsAccounts.length) {
        var empty = document.createElement('option')
        empty.value = ''
        empty.textContent = '还没有账号'
        sel.appendChild(empty)
        dsAccountId = ''
      } else {
        if (!dsAccounts.some(function (a) { return a.id === dsAccountId })) dsAccountId = dsAccounts[0].id
        dsAccounts.forEach(function (a) {
          var opt = document.createElement('option')
          opt.value = a.id
          opt.textContent = (a.label || a.account || a.id) + (a.isDefault ? '（默认）' : '')
          sel.appendChild(opt)
        })
        sel.value = dsAccountId
      }
      sel.disabled = !dsAccounts.length
    }
    var acc = dsAccount()
    setText('dsState', acc ? (acc.activeJob ? '同步中' : '已连接') : '未连接')
    if ($('dsAccountInfo')) {
      $('dsAccountInfo').textContent = acc
        ? (acc.account ? acc.account + ' · ' : '') +
          '上次拉取：' + (acc.lastSyncAt ? dsTime(acc.lastSyncAt) : '从未') +
          (acc.activeJob ? ' · 任务运行中' : '') +
          (Number(acc.limitedUntil) > Date.now() ? ' · 限额中至 ' + dsTime(acc.limitedUntil) : '')
        : '还没有账号，去「上游接口 → 登录 DS 账号」添加'
    }
    if (acc) fillDsSchedule(acc.schedule)
  }

  var renderDsQueue = function () {
    if (!$('dsQueue')) return
    $('dsQueue').textContent = dsQueue.length ? ('排队中 ' + dsQueue.length + ' 个') : ''
  }

  var renderDsList = function () {
    var box = $('dsSessions')
    if (!box) return
    box.innerHTML = ''
    if (!dsItems.length) {
      box.innerHTML = '<div class="empty">还没有读取远端列表，点上方「刷新列表」</div>'
      setText('dsListMeta', '-')
      return
    }
    dsItems.forEach(function (item) {
      var row = document.createElement('label')
      row.className = 'ds-item'
      var cb = document.createElement('input')
      cb.type = 'checkbox'
      cb.checked = Boolean(dsSelected[item.id])
      cb.onchange = function () { dsSelected[item.id] = cb.checked }
      var title = document.createElement('span')
      title.className = 't'
      title.textContent = item.title || item.id
      title.title = item.title || item.id
      var badge = document.createElement('span')
      badge.className = 'ds-badge ' + (item.reason === 'new' ? 'new' : item.reason === 'newer' ? 'newer' : 'same')
      badge.textContent = item.reason === 'new' ? '本地没有' : item.reason === 'newer' ? '有更新' : '已同步'
      if (item.matchedBy === 'title') badge.textContent += ' · 同标题'
      var when = document.createElement('span')
      when.className = 'tm'
      when.textContent = dsTime(item.updatedAt)
      row.appendChild(title)
      row.appendChild(cb)
      row.appendChild(badge)
      row.appendChild(when)
      box.appendChild(row)
    })
    var syncable = dsItems.filter(function (item) { return item.syncable }).length
    setText('dsListMeta', dsItems.length + ' 条 · 可同步 ' + syncable + ' · ' + dsTime(dsFetchedAt))
  }

  var dsAttachmentStats = null
  /** 附件归档统计：给「补齐缺失附件」按钮显示进度与是否需要点 */
  var loadDsAttachmentStats = async function (refresh) {
    if (!dsAccountId) {
      if ($('dsFilesHint')) $('dsFilesHint').textContent = ''
      return
    }
    try {
      var s = await api('/api/v1/dsweb/attachments?account=' + encodeURIComponent(dsAccountId) + (refresh ? '&refresh=1' : ''))
      dsAttachmentStats = s
      if ($('dsFilesHint')) {
        $('dsFilesHint').textContent = s.total
          ? ('已归档 ' + s.archived + ' / 共 ' + s.total + '，缺失 ' + s.missing + '（' + (s.pendingSessions || 0) + ' 个会话）')
          : '还没有附件记录'
      }
      if ($('dsFixFiles')) $('dsFixFiles').disabled = !s.missing
    } catch (e) { /* 统计失败不影响主流程 */ }
  }

  /** 补齐：只重新下载「有官方 id、没有本地归档」的附件，不新增/不改写会话正文 */
  var startDsBackfill = async function () {
    if (!dsAccountId) { toast('先选择账号'); return }
    var hint = dsAttachmentStats && dsAttachmentStats.missing
      ? ('当前缺失 ' + dsAttachmentStats.missing + ' 个附件（' + dsAttachmentStats.pendingSessions + ' 个会话）。')
      : ''
    if (!confirm(hint + '\\n将用当前 DS 账号重新下载这些附件，每条会话之间会按「拉取间隔」限速。继续？')) return
    try {
      var r = await api('/api/v1/dsweb/backfill', { method: 'POST', body: JSON.stringify({ account: dsAccountId }) })
      if (r.nothingTodo) {
        toast('没有需要补齐的附件')
        void loadDsAttachmentStats(true)
        return
      }
      if (r.queued) {
        showDsProgress('排队中：第 ' + (r.position || 1) + ' 位，前面的任务结束后自动开始（待补 ' + (r.pendingFiles || 0) + ' 个附件）')
        toast('已有任务在运行，补齐请求已排队（第 ' + (r.position || 1) + ' 位）')
        watchDsQueue()
        return
      }
      dsJob = r.job
      showDsProgress('补齐缺失附件：' + (r.total || 0) + ' 个会话 / ' + (r.pendingFiles || 0) + ' 个附件')
      dsPoll()
    } catch (e) {
      if (/已有拉取任务/.test(String(e.message || ''))) {
        var attached = await attachDsRunning()
        if (attached) { toast('已有任务在运行，已接上进度'); return }
      }
      toast(e.message)
    }
  }

  var loadDsWeb = async function (accountId) {
    try {
      var q = accountId ? '?account=' + encodeURIComponent(accountId) : ''
      var status = await api('/api/v1/dsweb/status' + q)
      dsAccounts = status.accounts || []
      dsQueue = status.queue || []
      if (accountId) dsAccountId = accountId
      else if (status.accountId) dsAccountId = status.accountId
      fillDsAsync(status.async)
      renderDsAccounts()
      renderDsQueue()
      void loadDsAttachmentStats()
      // 已有任务在跑（或排队）：直接恢复进度显示，别让用户以为卡住
      if (status.activeJob && !dsJob) {
        dsJob = status.activeJob
        showDsProgress('接上正在运行的任务…')
        dsPoll()
      } else if (!status.activeJob && dsQueue.length && !dsJob) {
        showDsProgress('排队中：第 1 位，前面的任务完成后自动开始')
        watchDsQueue()
      }
      return status
    } catch (e) {
      toast(e.message)
      return null
    }
  }

  var loadDsLibrary = async function (refresh) {
    var btn = $('dsRefresh')
    var box = $('dsSessions')
    if (!dsAccountId) {
      if (box) box.innerHTML = '<div class="empty">还没有 DS 账号，去「上游接口 → 登录 DS 账号」添加</div>'
      return
    }
    if (btn) btn.disabled = true
    if (box && !dsItems.length) box.innerHTML = '<div class="empty">正在拉取完整列表，会话多时需要十几秒…</div>'
    try {
      var data = await api('/api/v1/dsweb/library?account=' + encodeURIComponent(dsAccountId) + (refresh ? '&refresh=1' : ''))
      dsItems = data.items || []
      dsFetchedAt = data.fetchedAt || 0
      dsSelected = {}
      renderDsList()
      if ($('dsListHint')) {
        $('dsListHint').textContent = '远端 ' + (data.total || 0) + ' 条，可同步 ' + (data.syncable || 0) + ' 条'
      }
    } catch (e) {
      if (box) box.innerHTML = '<div class="empty">读取失败：' + esc(e.message) + '</div>'
      toast(e.message)
    } finally {
      if (btn) btn.disabled = false
    }
  }

  var saveDsSchedule = async function () {
    if (!dsAccountId) { toast('先选择账号'); return }
    try {
      var saved = await api('/api/v1/dsweb/accounts/' + encodeURIComponent(dsAccountId) + '/schedule', {
        method: 'PUT',
        body: JSON.stringify({
          enabled: $('dsAutoEnabled').checked,
          intervalSec: Number($('dsAutoSec').value) || 300,
          mode: $('dsAutoMode').value,
        }),
      })
      fillDsSchedule(saved)
      toast(saved.enabled ? '这个账号的定时拉取已开启' : '这个账号的定时拉取已关闭')
    } catch (e) { toast(e.message) }
  }

  var saveDsAsync = async function () {
    try {
      var saved = await api('/api/v1/dsweb/async', {
        method: 'PUT',
        body: JSON.stringify({
          enabled: $('dsAsyncEnabled').checked,
          intervalSec: Number($('dsAsyncSec').value) || 1,
        }),
      })
      dsAsyncLoaded = true
      if ($('dsAsyncEnabled')) $('dsAsyncEnabled').checked = Boolean(saved.enabled)
      if ($('dsAsyncSec')) $('dsAsyncSec').value = Number(saved.intervalSec) || 1
      toast(saved.enabled ? '异步拉取已开启' : '异步拉取已关闭')
    } catch (e) { toast(e.message) }
  }

  var dsPoll = function () {
    if (dsTimer) clearTimeout(dsTimer)
    dsTimer = setTimeout(async function () {
      if (!dsJob) return
      try {
        var job = await api('/api/v1/dsweb/pull/' + dsJob)
        var pct = job.total ? Math.round((job.done * 100) / job.total) : (job.phase === 'listing' ? 3 : 0)
        setText('dsProgressPct', pct + '%')
        if ($('dsFill')) $('dsFill').style.width = Math.min(100, pct) + '%'
        var summary
        if (job.scope === 'files') {
          summary = '补齐附件 ' + job.done + '/' + job.total
          if (job.pendingFiles) summary += ' · 待补 ' + job.pendingFiles + ' 个'
        } else if (job.phase === 'listing') {
          summary = '读取远端列表…'
        } else {
          summary = !job.total ? '没有可拉取的会话' : ('拉取 ' + job.done + '/' + job.total)
        }
        var backfillNote = job.backfill && job.scope !== 'files'
          ? ' / 补附件会话 ' + job.backfill + '（成功 ' + job.backfillFiles + '，失败 ' + job.backfillFailed + '）'
          : ''
        setText('dsProgressText', summary +
          ' · 新增 ' + job.imported + ' / 合并 ' + job.merged + ' / 跳过 ' + job.skipped +
          ' / 附件 ' + job.files + ' / 失败 ' + job.failed + backfillNote)
        // 步骤行：附件进度 / 下一条倒计时，避免「卡在第一个」的错觉
        var stepText = ''
        if (job.nextInMs > 0) stepText = '下一条 ' + Math.ceil(job.nextInMs / 1000) + ' 秒后开始'
        else if (job.step) stepText = job.step
        if (job.currentTitle) stepText = (stepText ? stepText + ' · ' : '') + '当前：' + job.currentTitle
        setText('dsStep', stepText)
        if (job.status === 'running') { dsPoll(); return }
        dsJob = ''
        if (job.status === 'done') {
          if (job.scope === 'files') {
            toast('附件补齐完成：新归档 ' + job.files + ' 个，失败 ' + job.fileFailed + ' 个')
          } else {
            toast('拉取完成：新增 ' + job.imported + '，合并 ' + job.merged + '，附件 ' + job.files)
          }
          await loadChats()
          void loadDsWeb()
          void loadDsLibrary(true)
          void loadDsAttachmentStats(true)
        } else if (job.status === 'cancelled') {
          toast('任务已取消')
        } else {
          toast('拉取失败：' + (job.error || '未知错误'))
        }
        setText('dsStep', job.status === 'done' ? '任务完成' : (job.error || '任务结束'))
        if ($('dsProgressWrap')) {
          setTimeout(function () { $('dsProgressWrap').classList.add('hidden'); setText('dsStep', '') }, 6000)
        }
        dsQueue = []
        renderDsQueue()
      } catch (e) {
        dsJob = ''
        setText('dsStep', '查询进度失败：' + e.message)
        toast(e.message)
        if ($('dsProgressWrap')) setTimeout(function () { $('dsProgressWrap').classList.add('hidden') }, 4000)
      }
    }, 900)
  }

  var startDsPull = async function (scope) {
    if (!dsAccountId) { toast('先选择账号'); return }
    var ids = Object.keys(dsSelected).filter(function (id) { return dsSelected[id] })
    var syncable = dsItems.filter(function (item) { return item.syncable }).length
    if (scope === 'selected' && !ids.length) { toast('先勾选要拉取的会话'); return }
    if (scope === 'selected' && !confirm('拉取选中的 ' + ids.length + ' 条会话？')) return
    if (scope === 'syncable' && !confirm('拉取 ' + syncable + ' 条可同步会话？')) return
    if (scope === 'all' && !confirm('全量拉取该账号下的全部 ' + dsItems.length + ' 条会话？会话多时会持续较久')) return
    try {
      // 附件始终随会话一起下载（已归档的不会重复下载），不再提供关闭选项
      var body = { account: dsAccountId, mode: $('dsMode').value, withFiles: true }
      if (scope === 'all') body.all = true
      else if (scope === 'syncable') body.syncable = true
      else body.ids = ids
      var r = await api('/api/v1/dsweb/pull', { method: 'POST', body: JSON.stringify(body) })
      if (r.queued) {
        showDsProgress('排队中：第 ' + (r.position || 1) + ' 位，前面的任务完成后自动开始')
        toast('已加入异步队列（第 ' + (r.position || 1) + ' 位）')
        await loadDsWeb()
        watchDsQueue()
        return
      }
      dsJob = r.job
      if ($('dsProgressWrap')) $('dsProgressWrap').classList.remove('hidden')
      setText('dsProgressText', r.paceSec ? ('已提交，按每 ' + r.paceSec + ' 秒一条排队…') : '已提交，等待远端响应…')
      setText('dsProgressPct', '0%')
      if ($('dsFill')) $('dsFill').style.width = '0%'
      dsPoll()
    } catch (e) {
      // 已有任务在跑：直接接上那个任务的进度，而不是只弹一句「忙」
      if (/已有拉取任务/.test(String(e.message || ''))) {
        var attached = await attachDsRunning()
        if (attached) { toast('已有任务在运行，已接上进度'); return }
      }
      toast(e.message)
    }
  }

  /** 显示进度区并重置文案 */
  var showDsProgress = function (text) {
    if ($('dsProgressWrap')) $('dsProgressWrap').classList.remove('hidden')
    setText('dsProgressText', text || '准备中…')
    setText('dsProgressPct', '0%')
    if ($('dsFill')) $('dsFill').style.width = '0%'
  }

  /** 查询当前账号是否有在跑的任务，有就接上轮询 */
  var attachDsRunning = async function () {
    try {
      var st = await api('/api/v1/dsweb/status?account=' + encodeURIComponent(dsAccountId || ''))
      if (st.activeJob) {
        dsJob = st.activeJob
        showDsProgress('接上正在运行的任务…')
        dsPoll()
        return true
      }
    } catch (e) { /* ignore */ }
    return false
  }

  /** 异步排队：等队列前方的任务结束，出现活动任务后自动接上进度 */
  var dsQueueTimer = null
  var watchDsQueue = function () {
    if (dsQueueTimer) clearTimeout(dsQueueTimer)
    dsQueueTimer = setTimeout(async function () {
      try {
        var st = await api('/api/v1/dsweb/status?account=' + encodeURIComponent(dsAccountId || ''))
        if (st.activeJob) {
          dsJob = st.activeJob
          setText('dsStep', '队列任务已开始')
          dsPoll()
          return
        }
        var pos = (st.queue || []).findIndex(function (item) { return item.account === dsAccountId })
        if (pos >= 0) {
          setText('dsProgressText', '排队中：第 ' + (pos + 1) + ' 位')
          watchDsQueue()
          return
        }
        setText('dsProgressText', '队列为空，任务可能已完成')
        setText('dsStep', '可刷新远端列表查看结果')
        if ($('dsProgressWrap')) setTimeout(function () { $('dsProgressWrap').classList.add('hidden') }, 5000)
        void loadDsWeb()
        void loadDsLibrary(true)
      } catch (e) {
        watchDsQueue()
      }
    }, 2000)
  }

  var cancelDsJob = async function () {
    if (!dsJob) { toast('当前没有任务'); return }
    try {
      await api('/api/v1/dsweb/pull/' + dsJob + '/cancel', { method: 'POST', body: '{}' })
      toast('已请求取消，当前这条处理完就停')
    } catch (e) { toast(e.message) }
  }

  var switchSyncTab = function (name) {
    syncTab = name
    document.querySelectorAll('#syncTabs button').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-stab') === name)
    })
    document.querySelectorAll('[data-spanel]').forEach(function (p) {
      p.classList.toggle('hidden', p.getAttribute('data-spanel') !== name)
    })
    if (name === 'storage') loadStorage()
    if (name === 'backup') loadBackups()
    if (name === 'audit') loadAudit()
    if (name === 'maint') { renderOps(); void loadCzPlan() }
    if (name === 'dsweb') {
      void loadDsWeb().then(function (status) {
        if (status && (status.accounts || []).length && !dsItems.length) void loadDsLibrary(false)
      })
    }
  }

  /**
   * 存储占用环形图：正文 / 附件 / 备份 三段。
   * 备份是副本，视觉上单独一段但标注出来，避免和主数据混淆。
   */
  var renderDonut = function (parts) {
    var svg = $('storageDonut')
    if (!svg) return
    var total = parts.reduce(function (s, p) { return s + p.value }, 0)
    var R = 46
    var C = 2 * Math.PI * R
    svg.innerHTML = ''
    // 底环
    var base = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
    base.setAttribute('cx', '60'); base.setAttribute('cy', '60'); base.setAttribute('r', String(R))
    base.setAttribute('fill', 'none')
    base.setAttribute('stroke', 'var(--border)')
    base.setAttribute('stroke-width', '11')
    svg.appendChild(base)
    if (total <= 0) {
      setText('donutTotal', '-')
      return
    }
    var offset = 0
    parts.forEach(function (p) {
      if (p.value <= 0) return
      var len = (p.value / total) * C
      var seg = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
      seg.setAttribute('class', 'seg')
      seg.setAttribute('cx', '60'); seg.setAttribute('cy', '60'); seg.setAttribute('r', String(R))
      seg.setAttribute('fill', 'none')
      seg.setAttribute('stroke', p.color)
      seg.setAttribute('stroke-width', '11')
      seg.setAttribute('stroke-linecap', 'butt')
      seg.setAttribute('stroke-dasharray', len + ' ' + (C - len))
      seg.setAttribute('stroke-dashoffset', String(-offset))
      var tip = document.createElementNS('http://www.w3.org/2000/svg', 'title')
      tip.textContent = p.label + '：' + bytes(p.value)
      seg.appendChild(tip)
      svg.appendChild(seg)
      offset += len
    })
    setText('donutTotal', bytes(total))
  }

  var renderStorageLegend = function (parts) {
    var box = $('storageLegend')
    if (!box) return
    box.innerHTML = ''
    var total = parts.reduce(function (s, p) { return s + p.value }, 0)
    parts.forEach(function (p) {
      var row = document.createElement('div')
      row.className = 'lg'
      var dot = document.createElement('i')
      dot.style.background = p.color
      var k = document.createElement('span')
      k.className = 'lg-k'
      k.textContent = p.label
      var v = document.createElement('span')
      v.className = 'lg-v'
      v.textContent = bytes(p.value)
      var pct = document.createElement('span')
      pct.className = 'lg-p'
      pct.textContent = total > 0 ? Math.round((p.value / total) * 100) + '%' : '0%'
      row.appendChild(dot); row.appendChild(k); row.appendChild(pct); row.appendChild(v)
      box.appendChild(row)
    })
  }

  ;(function () {
    var tabs = $('syncTabs')
    if (!tabs) return
    tabs.addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-stab]')
      if (!btn) return
      switchSyncTab(btn.getAttribute('data-stab'))
    })
  })()

  var switchTab = function (name) {
    document.querySelectorAll('#nav button').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-tab') === name)
    })
    document.querySelectorAll('[data-view]').forEach(function (v) {
      var active = v.getAttribute('data-view') === name
      v.classList.toggle('hidden', !active)
      // 页面滚动发生在 .page 上，切页回到顶部，避免顶部卡片被藏起来
      if (active) {
        var page = v.querySelector('.page')
        if (page) page.scrollTop = 0
      }
    })
    if (name === 'dashboard') { pollUsage(); loadSeries() }
    if (name === 'chats') { loadChats(); startWebLive() }
    if (name === 'devices') loadDevices()
    if (name === 'upstream') { switchUpTab(upTab || 'configured'); void loadUpDsStatus() }
    if (name === 'sync' && state) {
      setText('sChats', state.counts ? state.counts.chats : 0)
      setText('sTrash', state.counts ? state.counts.trash : 0)
      setText('sCursor', state.stats ? state.stats.cursor : 0)
      setText('sRetention', (state.retentionDays || 7) + ' 天')
      // 进入页面默认停在「数据存储」，并按当前分栏加载对应数据
      switchSyncTab(syncTab || 'storage')
    }
    if (name === 'profile' && state && state.user.isAdmin) {
      loadBackups(); loadAudit()
    }
    if (name === 'settings' && state && state.user.isAdmin) {
      identityLoaded = false
      void renderIdentity()
    }
  }

  var applyCollapsed = function (collapsed) {
    var side = $('side')
    if (!side) return
    side.classList.toggle('collapsed', collapsed)
    // 只换文案，保留图标（之前用 textContent 会把 svg 和标签一起抹掉）
    var label = $('collapser').querySelector('.t')
    if (label) label.textContent = collapsed ? '展开' : '收起'
    $('collapser').title = collapsed ? '展开侧边栏' : '收起侧边栏'
    try { localStorage.setItem('relay-side', collapsed ? '1' : '0') } catch (e) {}
  }
  $('collapser').onclick = function () { applyCollapsed(!$('side').classList.contains('collapsed')) }
  try { if (localStorage.getItem('relay-side') === '1') applyCollapsed(true) } catch (e) {}

  document.querySelectorAll('#rangeSeg button').forEach(function (b) {
    b.onclick = function () {
      range = b.getAttribute('data-range')
      document.querySelectorAll('#rangeSeg button').forEach(function (x) { x.classList.toggle('on', x === b) })
      loadSeries()
    }
  })

  /** 多选操作栏：显隐与计数同步 */
  var syncMultiBar = function () {
    var bar = $('multiBar')
    if (!bar) return
    bar.classList.toggle('hidden', !multiMode)
    setText('mbCount', '已选 ' + selectedChats.size)
    $('mbDelete').disabled = selectedChats.size === 0
  }

  /** 批量处理选中会话 */
  var deleteSelected = async function () {
    var ids = [...selectedChats]
    if (!ids.length) return
    var msg = chatMode === '1'
      ? '彻底删除选中的 ' + ids.length + ' 条会话？不可恢复'
      : '删除选中的 ' + ids.length + ' 条会话？可在回收站恢复'
    if (!confirm(msg)) return
    var btn = $('mbDelete')
    btn.disabled = true
    var old = btn.textContent
    btn.textContent = '处理中…'
    try {
      for (var i = 0; i < ids.length; i += 1) {
        var path = '/web/chats/' + encodeURIComponent(ids[i]) + (chatMode === '1' ? '?purge=1' : '/trash')
        await api(path, { method: chatMode === '1' ? 'DELETE' : 'POST', body: chatMode === '1' ? undefined : '{}' })
      }
      toast('已处理 ' + ids.length + ' 条')
      multiMode = false
      selectedChats.clear()
      if (activeChat && ids.includes(activeChat)) activeChat = null
      syncMultiBar()
      await loadChats()
    } catch (e) {
      toast(e.message)
    } finally {
      btn.disabled = false
      btn.textContent = old
    }
  }

  /** 当前列表可见项（应用搜索过滤），全选/反选只作用于可见部分 */
  var visibleChats = function () {
    var keyword = String(($('chatSearch') || {}).value || '').trim().toLowerCase()
    return chatCache.filter(function (c) {
      return !keyword || String(c.title).toLowerCase().includes(keyword)
    })
  }

  $('mbAll').onclick = function () {
    visibleChats().forEach(function (c) { selectedChats.add(c.id) })
    syncMultiBar(); renderChatList()
  }
  $('mbInvert').onclick = function () {
    visibleChats().forEach(function (c) {
      if (selectedChats.has(c.id)) selectedChats.delete(c.id)
      else selectedChats.add(c.id)
    })
    syncMultiBar(); renderChatList()
  }
  $('mbDelete').onclick = deleteSelected
  $('mbExit').onclick = function () {
    multiMode = false
    selectedChats.clear()
    syncMultiBar()
    renderChatList()
  }

  // 侧边栏宽度拖拽
  ;(function () {
    var grip = $('paneResizer')
    var pane = $('chatListPane')
    if (!grip || !pane) return
    var dragging = false
    var startX = 0
    var startWidth = 0
    var applyWidth = function (w) {
      var width = Math.max(200, Math.min(760, w))
      pane.style.setProperty('--chat-pane-width', width + 'px')
    }
    grip.addEventListener('mousedown', function (e) {
      dragging = true
      startX = e.clientX
      startWidth = pane.getBoundingClientRect().width
      grip.classList.add('dragging')
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
      e.preventDefault()
      e.stopPropagation()
    })
    document.addEventListener('mousemove', function (e) {
      if (!dragging) return
      // 以按下时的宽度为基准 + 水平位移，不能直接用 clientX（侧边栏前面还有导航栏）
      applyWidth(startWidth + (e.clientX - startX))
    })
    document.addEventListener('mouseup', function () {
      if (!dragging) return
      dragging = false
      grip.classList.remove('dragging')
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      try { localStorage.setItem('relay.chatPaneWidth', pane.style.getPropertyValue('--chat-pane-width')) } catch (err) {}
    })
    try {
      var saved = localStorage.getItem('relay.chatPaneWidth')
      if (saved) pane.style.setProperty('--chat-pane-width', saved)
    } catch (err) {}
  })()

  // 点击空白处关闭会话菜单
  document.addEventListener('click', function (e) {
    if (openMenuFor && !openMenuFor.contains(e.target) && !e.target.classList.contains('more')) closeChatMenu()
  })

  document.querySelectorAll('#chatSeg button').forEach(function (b) {
    b.onclick = function () {
      chatMode = b.getAttribute('data-trash')
      $('clearTrashBtn').classList.toggle('hidden', chatMode !== '1' || chatSource !== 'local')
  void loadChatSources()
      document.querySelectorAll('#chatSeg button').forEach(function (x) { x.classList.toggle('on', x === b) })
      if (chatMode === 'files') {
        // 附件页：整块替换会话三栏
        setAttMode(true)
        if (!attState.loaded) void loadAttachments(true)
        return
      }
      setAttMode(false)
      activeChat = null
      $('chatDetail').innerHTML = emptyDetail('还没有选中会话', '从左侧列表点一条，这里会显示完整对话、代码块与附件')
      // 整列表淡入，让「全部 ↔ 回收站」的切换有明确的空间感
      var items = $('chatItems')
      if (items) {
        items.classList.remove('switching')
        // 强制回流，保证同一元素能重复触发动画
        void items.offsetWidth
        items.classList.add('switching')
      }
      loadChats()
    }
  })
  $('clearTrashBtn').classList.toggle('hidden', chatMode !== '1' || chatSource !== 'local')
  void loadChatSources()

  var attSearchTimer = null
  if ($('attSearch')) {
    $('attSearch').addEventListener('input', function () {
      var v = String($('attSearch').value || '').trim()
      if (attSearchTimer) clearTimeout(attSearchTimer)
      attSearchTimer = setTimeout(function () {
        attState.q = v
        void loadAttachments(true)
      }, 280)
    })
  }
  if ($('attKind')) {
    $('attKind').onchange = function () {
      attState.kind = $('attKind').value || ''
      void loadAttachments(true)
    }
  }
  if ($('attMore')) {
    $('attMore').onclick = function () { void loadAttachments(false) }
  }
  // 划到底部自动加载：附件页是滚动容器，观察底部哨兵即可
  var attObserver = null
  if ('IntersectionObserver' in window && $('attSentinel') && $('attPanel')) {
    attObserver = new IntersectionObserver(function (entries) {
      if (!attMode() || attState.loading) return
      if (!entries.some(function (e) { return e.isIntersecting })) return
      if (attState.items.length >= attState.total) return
      void loadAttachments(false)
    }, { root: $('attPanel'), rootMargin: '320px 0px' })
    attObserver.observe($('attSentinel'))
  }

  $('chatSearch').addEventListener('input', function () {
    if (chatMode === 'files') return
    if (!document.querySelector('[data-view="chats"]').classList.contains('hidden')) renderChatList()
  })

  // 导入聊天记录：XHR 带上传进度 → 后端后台解析 → 轮询进度
  var importBtn = $('importBtn')
  var importFile = $('importFile')
  var importBusy = false

  var setImportProgress = function (pct, text) {
    var fill = $('importFill')
    var label = $('importText')
    var pctEl = $('importPct')
    var value = Math.max(0, Math.min(100, pct))
    if (fill) fill.style.width = value + '%'
    if (label) label.textContent = text
    if (pctEl) pctEl.textContent = Math.round(value) + '%'
  }
  var showImportBar = function (show) {
    var bar = $('importBar')
    if (bar) bar.classList.toggle('hidden', !show)
  }

  var uploadZip = function (file, onProgress, url) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest()
      xhr.open('POST', url || '/web/import')
      xhr.setRequestHeader('content-type', 'application/octet-stream')
      xhr.upload.onprogress = function (e) {
        if (e.lengthComputable) onProgress(e.loaded / e.total)
      }
      xhr.onload = function () {
        var data = {}
        try { data = JSON.parse(xhr.responseText) } catch (e) {}
        if (xhr.status >= 200 && xhr.status < 300) resolve(data)
        else reject(new Error(data.error || ('HTTP ' + xhr.status)))
      }
      xhr.onerror = function () { reject(new Error('网络中断，上传失败')) }
      xhr.ontimeout = function () { reject(new Error('上传超时')) }
      xhr.send(file)
    })
  }

  // 后端解析阶段：35% → 100%
  var pollImportJob = function (jobId) {
    return new Promise(function (resolve, reject) {
      var tick = async function () {
        try {
          var job = await api('/web/import/' + encodeURIComponent(jobId))
          var ratio = job.total ? job.done / job.total : 0
          var text = '解析 ' + job.done + ' / ' + job.total
          if (job.title) text += ' · ' + job.title
          setImportProgress(35 + 65 * ratio, text)
          if (job.stage === 'done' || job.stage === 'failed') { resolve(job); return }
          setTimeout(tick, 350)
        } catch (e) { reject(e) }
      }
      tick()
    })
  }

  if (importBtn && importFile) {
    importBtn.onclick = function () { if (!importBusy) importFile.click() }
    importFile.onchange = async function () {
      var file = importFile.files && importFile.files[0]
      if (!file || importBusy) return
      // 导入是「替换」语义：会先清空服务器上的全部会话，必须让用户明确知道
      var existing = state && state.counts ? state.counts.chats : 0
      if (existing > 0) {
        var ok = confirm(
          '导入会用归档内容替换服务器上的全部 ' + existing + ' 条会话。现有会话、回收站与附件归档都会被删除，无法恢复。确定继续吗？'
        )
        if (!ok) {
          importFile.value = ''
          return
        }
      }
      importBusy = true
      importBtn.disabled = true
      var oldText = importBtn.textContent
      importBtn.textContent = '导入中…'
      showImportBar(true)
      var sizeText = (file.size / 1048576).toFixed(1) + ' MB'
      setImportProgress(0, '上传中 · ' + sizeText)
      try {
        // 导入固定是替换语义（服务端 ?mode=merge 可退回合并，UI 不暴露）
        var res = await uploadZip(file, function (ratio) {
          setImportProgress(ratio * 35, '上传 ' + Math.round(ratio * 100) + '% · ' + sizeText)
        })
        setImportProgress(35, '已上传，正在索引…')
        var job = await pollImportJob(res.jobId)

        if (job.stage === 'failed') throw new Error(job.error || '导入失败')
        var parts = ['导入 ' + job.imported + ' 条']
        if (job.cleared) parts.push('已清空 ' + job.cleared + ' 条')
        if (job.skipped) parts.push('跳过 ' + job.skipped)
        if (job.failed) parts.push('失败 ' + job.failed)
        if (job.images) parts.push('图片 ' + job.images + ' 张')
        var seconds = Math.max(1, Math.round((job.ms || 0) / 1000))
        setImportProgress(100, parts.join(' · ') + ' · ' + seconds + ' 秒')
        toast(parts.join('，'))
        if (job.errors && job.errors.length) console.warn('导入告警', job.errors)
        await loadChats()
        setTimeout(function () { showImportBar(false) }, 6000)
      } catch (e) {
        setImportProgress(0, '导入失败：' + e.message)
        toast('导入失败：' + e.message)
        setTimeout(function () { showImportBar(false) }, 9000)
      } finally {
        importBusy = false
        importBtn.disabled = false
        importBtn.textContent = oldText
        importFile.value = ''
      }
    }
  }

  // 导出为官方客户端兼容包：Cookie 会话直接走浏览器下载
  if ($('exportDeepseek')) {
    $('exportDeepseek').onclick = function () {
      var btn = $('exportDeepseek')
      var old = btn.textContent
      btn.disabled = true
      btn.textContent = '正在打包…'
      window.location.href = '/api/v1/export/deepseek.zip'
      setTimeout(function () { btn.disabled = false; btn.textContent = old }, 4000)
    }
  }

  /* ---------------- 官方聊天记录 ---------------- */
  if ($('dsAccount')) {
    $('dsAccount').onchange = function () {
      dsAccountId = $('dsAccount').value
      dsItems = []
      dsSelected = {}
      dsFetchedAt = 0
      renderDsList()
      void loadDsWeb(dsAccountId)
      void loadDsLibrary(false)
    }
    $('dsManage').onclick = function () {
      switchTab('upstream')
      switchUpTab('dsweb')
    }
    $('dsRefresh').onclick = function () { void loadDsLibrary(true) }
    $('dsSelectSyncable').onclick = function () {
      dsItems.forEach(function (item) { if (item.syncable) dsSelected[item.id] = true })
      renderDsList()
    }
    $('dsSelectAll').onclick = function () {
      dsItems.forEach(function (item) { dsSelected[item.id] = true })
      renderDsList()
    }
    $('dsSelectNone').onclick = function () {
      dsSelected = {}
      renderDsList()
    }
    $('dsPullSyncable').onclick = function () { void startDsPull('syncable') }
    $('dsPullSelected').onclick = function () { void startDsPull('selected') }
    $('dsPullAll').onclick = function () { void startDsPull('all') }
    if ($('dsFixFiles')) $('dsFixFiles').onclick = function () { void startDsBackfill() }
    $('dsAutoSave').onclick = function () { void saveDsSchedule() }
    $('dsAsyncSave').onclick = function () { void saveDsAsync() }
    $('dsCancel').onclick = function () { void cancelDsJob() }
  }

  if ($('czStart')) {
    $('czStart').onclick = function () { void startCz() }
    $('czCancel').onclick = function () { void cancelCz() }
    $('czDim').oninput = function () { setText('czDimVal', $('czDim').value); scheduleCzPlan() }
    $('czQuality').oninput = function () { setText('czQualityVal', $('czQuality').value); scheduleCzPlan() }
    $('czFormat').onchange = function () { void loadCzPlan() }
    $('czMinKb').onchange = function () { void loadCzPlan() }
    $('czMinKb').oninput = function () { scheduleCzPlan() }
  }

  $('loginBtn').onclick = async function () {
    try {
      await api('/web/login', { method: 'POST', body: JSON.stringify({ username: $('lu').value, password: $('lp').value }) })
      await load()
    } catch (e) { toast(e.message) }
  }
  $('lp').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('loginBtn').click() })
  $('lu').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('lp').focus() })
  if ($('pwToggle')) {
    $('pwToggle').onclick = function () {
      var box = $('lp')
      var show = box.type === 'password'
      box.type = show ? 'text' : 'password'
      $('pwToggle').title = show ? '隐藏密码' : '显示密码'
      box.focus()
    }
  }
  /* 主题切换：未手动选过就跟随系统，选过就记住 */
  var syncThemeIcon = function () {
    var btn = $('themeBtn')
    if (!btn) return
    var forced = document.documentElement.getAttribute('data-theme')
    var dark = forced ? forced === 'dark'
      : (window.matchMedia && window.matchMedia('(prefers-color-scheme:dark)').matches)
    var icon = $('themeIcon')
    if (icon) {
      icon.innerHTML = dark
        ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'
        : '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>'
    }
    btn.title = dark ? '切换到浅色' : '切换到深色'
  }
  if ($('themeBtn')) {
    $('themeBtn').onclick = function () {
      var forced = document.documentElement.getAttribute('data-theme')
      var dark = forced ? forced === 'dark'
        : (window.matchMedia && window.matchMedia('(prefers-color-scheme:dark)').matches)
      var next = dark ? 'light' : 'dark'
      document.documentElement.setAttribute('data-theme', next)
      try { localStorage.setItem('relay-theme', next) } catch (e) {}
      syncThemeIcon()
    }
    syncThemeIcon()
  }
  $('logout').onclick = async function () {
    try { await api('/web/logout', { method: 'POST', body: '{}' }) } catch (e) {}
    state = null; usage = null; series = null; await load()
  }
  document.querySelectorAll('#nav button').forEach(function (b) {
    b.onclick = function () { switchTab(b.getAttribute('data-tab')) }
  })



  if ($('dshBalSave')) {
    $('dshBalSave').onclick = async function () {
      try {
        var r = await api('/api/v1/dsh/refresh-settings', {
          method: 'PUT',
          body: JSON.stringify({
            enabled: $('dshBalEnabled').checked,
            afterCall: $('dshBalAfter').checked,
            intervalSec: Number($('dshBalSec').value) || 5,
          }),
        })
        var cfg = r.settings || {}
        setText('dshBalHint', cfg.enabled ? '已开启，每 ' + (Number(cfg.intervalSec) >= 60 ? Math.round(cfg.intervalSec / 60) + ' 分钟' : cfg.intervalSec + ' 秒') + '刷新一次' : '未开启定时刷新')
        toast('刷新设置已保存')
      } catch (e) { toast(e.message) }
    }
  }

  if ($('upBalSave')) {
    $('upBalSave').onclick = async function () {
      try {
        var r = await api('/api/v1/upstreams/refresh-settings', {
          method: 'PUT',
          body: JSON.stringify({
            enabled: $('upBalEnabled').checked,
            afterCall: $('upBalAfter').checked,
            intervalSec: Number($('upBalSec').value) || 5,
          }),
        })
        var cfg = r.settings || {}
        setText('upBalHint', cfg.enabled
          ? '已开启，每 ' + (Number(cfg.intervalSec) >= 60 ? Math.round(cfg.intervalSec / 60) + ' 分钟' : cfg.intervalSec + ' 秒') + '刷新一次'
          : '未开启定时刷新')
        toast('余额刷新设置已保存')
      } catch (e) { toast(e.message) }
    }
  }
  if ($('upBalRefreshNow')) {
    $('upBalRefreshNow').onclick = async function () {
      var btn = $('upBalRefreshNow')
      btn.disabled = true
      setText('upBalHint', '正在刷新…')
      try {
        var r = await api('/api/v1/upstreams/balance/refresh-all', { method: 'POST', body: '{}' })
        setText('upBalHint', '已刷新 ' + (r.ok || 0) + ' 个' + (r.failed ? '，失败 ' + r.failed + ' 个' : ''))
        toast('余额已更新')
        await loadUpAll()
      } catch (e) {
        setText('upBalHint', '刷新失败：' + e.message)
        toast(e.message)
      } finally { btn.disabled = false }
    }
  }

  if ($('boardReload')) $('boardReload').onclick = function () { void loadUpAll() }
  if ($('probeAll')) $('probeAll').onclick = function () { void probeAll() }
  if ($('dsClear')) $('dsClear').onclick = function () {
    if (!dsLaneIds().length) { toast('DS 路线已经是空的'); return }
    if (!confirm('清空 DS 路线？清空后不再走 DS 网页账号（账号本身不会被删除）')) return
    dsLaneClear()
  }

  var tpModels = []
  var renderTpModels = function () {
    var box = $('tpModelChips')
    if (!box) return
    box.innerHTML = ''
    tpModels.forEach(function (name, index) {
      var tag = document.createElement('span')
      tag.className = 'chip-tag'
      tag.appendChild(document.createTextNode(name))
      var del = document.createElement('button')
      del.type = 'button'
      del.textContent = '×'
      del.title = '移除'
      del.onclick = function () { tpModels.splice(index, 1); renderTpModels() }
      tag.appendChild(del)
      box.appendChild(tag)
    })
  }
  var addTpModel = function () {
    var input = $('tpModelInput')
    if (!input) return
    var name = input.value.trim()
    if (!name) return
    if (tpModels.indexOf(name) < 0) tpModels.push(name)
    input.value = ''
    renderTpModels()
    input.focus()
  }

  if ($('tpModelAdd')) $('tpModelAdd').onclick = addTpModel
  if ($('tpModelInput')) {
    $('tpModelInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); addTpModel() }
    })
  }

  if ($('tpAdd')) {
    $('tpAdd').onclick = async function () {
      var btn = $('tpAdd')
      btn.disabled = true
      try {
        await api('/api/v1/upstreams', {
          method: 'POST',
          body: JSON.stringify({
            name: $('tpName').value.trim() || '第三方 API',
            baseUrl: $('tpBase').value.trim(),
            apiKey: $('tpKey').value,
            kind: 'thirdparty',
            protocol: $('tpProtocol') && $('tpProtocol').value === 'anthropic' ? 'anthropic' : 'openai',
            models: tpModels.slice(),
          }),
        })
        $('tpName').value = ''
        $('tpBase').value = ''
        $('tpKey').value = ''
        tpModels = []
        renderTpModels()
        setText('tpHint', '已添加。到「已配置的上游」把它拖进「文字聊天」列即可启用')
        toast('已添加第三方上游')
        await loadUpAll()
      } catch (e) {
        setText('tpHint', '添加失败：' + e.message)
        toast(e.message)
      } finally { btn.disabled = false }
    }
  }

  $('upAdd').onclick = async function () {
    try {
      // 只粘贴 sk- Key 时也能提交：名称/Base URL 给默认值，服务端仍会再校验。
      var upName = $('upName').value.trim() || '官方 API'
      var upBase = $('upBase').value.trim() || (state.envUpstream && state.envUpstream.baseUrl) || 'https://api.deepseek.com'
      var upDefault = $('upDefault')
      await api('/api/v1/upstreams', {
        method: 'POST',
        body: JSON.stringify({
          name: upName, baseUrl: upBase,
          apiKey: $('upKey').value, isDefault: upDefault ? upDefault.checked : false,
        }),
      })
      $('upName').value = ''; $('upBase').value = ''; $('upKey').value = ''
      if (upDefault) upDefault.checked = false
      await load(); toast('已添加')
    } catch (e) { toast(e.message) }
  }

  var authMsg = function (msg) { setText('dshStatus', msg) }
  var closeDlg = function () {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
    if (currentLogin) { api('/api/v1/dsh/login/' + encodeURIComponent(currentLogin.loginId) + '/cancel', { method: 'POST', body: '{}' }).catch(function () {}) }
    currentLogin = null
    $('dshDlg').close()
  }
  if ($('upDsLogin')) {
    $('upDsLogin').onclick = function () { void startUpDsLogin() }
    $('upDsAddToken').onclick = async function () {
      var value = $('upDsToken').value.trim()
      if (!value) { toast('请粘贴 userToken'); return }
      var btn = $('upDsAddToken')
      btn.disabled = true
      btn.textContent = '验证中…'
      try {
        var labelInput = $('upDsLabel2') || $('upDsLabel')
        var r = await addUpDsAccount(value, labelInput ? labelInput.value.trim() : '')
        $('upDsToken').value = ''
        if (labelInput) labelInput.value = ''
        toast(r.reused ? '这个账号已经在列表里，已刷新令牌' : ('已添加，首屏 ' + r.firstPage + ' 条'))
        void loadUpDsStatus()
      } catch (e) {
        toast(e.message)
      } finally {
        btn.disabled = false
        btn.textContent = '添加账号'
      }
    }
  }

  $('dshAdd').onclick = async function () {
    try {
      var deviceId = localStorage.getItem('relay-device') || ''
      if (!deviceId) { deviceId = 'web-' + Math.random().toString(36).slice(2); localStorage.setItem('relay-device', deviceId) }
      var r = await api('/api/v1/dsh/login', { method: 'POST', body: JSON.stringify({ deviceId: deviceId }) })
      currentLogin = r
      $('dshUrl').textContent = r.authorizeUrl
      setText('dshStatus', '等待授权…')
      $('dshPaste').value = ''
      if (!$('dshDlg').open) $('dshDlg').showModal()
      window.open(r.authorizeUrl, 'dsh-auth', 'width=520,height=700')
      if (pollTimer) clearInterval(pollTimer)
      var tries = 0
      pollTimer = setInterval(async function () {
        tries += 1
        if (tries > 400) { clearInterval(pollTimer); authMsg('等待超时'); return }
        try {
          var s = await api('/api/v1/dsh/login/' + encodeURIComponent(r.loginId))
          if (s.status === 'ok') {
            clearInterval(pollTimer); pollTimer = null
            authMsg('授权成功'); await load(); closeDlg(); toast('已绑定')
          } else if (s.status === 'error') {
            clearInterval(pollTimer); pollTimer = null
            authMsg('授权失败：' + (s.message || '未知错误'))
          }
        } catch (e) {}
      }, 1500)
    } catch (e) { toast(e.message) }
  }
  $('dshOpen').onclick = function () { if (currentLogin) window.open(currentLogin.authorizeUrl, 'dsh-auth', 'width=520,height=700') }
  $('dshCancel').onclick = closeDlg
  $('dshComplete').onclick = async function () {
    if (!currentLogin) return
    try {
      var u = new URL($('dshPaste').value.trim())
      var code = u.searchParams.get('code') || ''
      var st = u.searchParams.get('state') || ''
      if (!code || !st) throw new Error('URL 里缺少 code 或 state')
      var r = await api('/api/v1/dsh/login/' + encodeURIComponent(currentLogin.loginId) + '/complete', {
        method: 'POST', body: JSON.stringify({ code: code, state: st }),
      })
      if (r.status === 'ok') { await load(); closeDlg(); toast('已绑定') }
      else authMsg(r.message || '失败')
    } catch (e) { authMsg(e.message) }
  }
  $('dshImport').onclick = async function () {
    try {
      var dshToken = $('dshToken').value.trim()
      if (!dshToken) throw new Error('请粘贴 DSH 令牌')
      if (/^sk-/i.test(dshToken)) {
        throw new Error('这看起来像 API Key：请到「API 接入」里添加；DSH 令牌导入只接受浏览器授权后的登录令牌')
      }
      await api('/api/v1/dsh/accounts', { method: 'POST', body: JSON.stringify({ name: $('dshName').value, token: dshToken }) })
      $('dshName').value = ''; $('dshToken').value = ''
      await load(); toast('已导入')
    } catch (e) { toast(e.message) }
  }

  $('saveName').onclick = async function () {
    try {
      await api('/web/settings', { method: 'POST', body: JSON.stringify({ name: $('relayName').value }) })
      await load(); toast('已保存')
    } catch (e) { toast(e.message) }
  }
  /** 清空全部历史：入口在「数据维护 → 危险操作」，用弹窗输入确认词，避免依赖页面上的输入框 */
  $('clearChatsBtn').onclick = async function () {
    var text = prompt('此操作会删除服务器上全部会话与附件，不可恢复' +
      String.fromCharCode(10) + '请输入 CLEAR ALL 确认：')
    if (text === null) return
    if (String(text).trim() !== 'CLEAR ALL') {
      toast('确认文字不匹配，已取消')
      return
    }
    if (!confirm('最后确认：真的删除所有历史记录吗？')) return
    try {
      var r = await api('/web/chats/clear', {
        method: 'POST',
        body: JSON.stringify({ confirm: 'CLEAR ALL' }),
      })
      toast('已清空 ' + r.sessions + ' 条会话、' + r.files + ' 个附件')
      await load()
    } catch (e) { toast(e.message) }
  }

  $('moreSettingsSave').onclick = async function () {
    var patch = {}
    document.querySelectorAll('#moreSettings [data-key]').forEach(function (el) {
      patch[el.dataset.key] = el.type === 'checkbox'
        ? el.checked
        : el.type === 'number' ? Number(el.value) : el.value
    })
    try {
      await api('/web/settings', { method: 'POST', body: JSON.stringify({ settings: patch }) })
      toast('已保存')
      await load()
    } catch (e) { toast(e.message) }
  }

  if ($('moreSettingsReset')) $('moreSettingsReset').onclick = async function () {
    if (!confirm('把所有运行参数恢复为默认值？（账号、会话、附件不受影响）')) return
    try {
      await api('/web/settings/reset', { method: 'POST', body: '{}' })
      toast('已恢复默认')
      void loadMoreSettings()
    } catch (e) { toast(e.message) }
  }

  if ($('updateCheck')) $('updateCheck').onclick = function () { void loadUpdate(true) }
  if ($('updateApply')) {
    $('updateApply').onclick = async function () {
      if (!confirm('下载新版本并覆盖程序文件？完成后会自动重启，期间服务中断几秒')) return
      var btn = $('updateApply')
      btn.disabled = true
      btn.textContent = '更新中…'
      if ($('updProgress')) $('updProgress').classList.remove('hidden')
      try {
        await api('/api/v1/system/update/apply', { method: 'POST', body: '{}' })
        var timer = setInterval(async function () {
          try {
            var r = await api('/api/v1/system/update/apply')
            var st = r.state || {}
            if ($('updFill')) $('updFill').style.width = (st.progress || 0) + '%'
            setText('updPct', (st.progress || 0) + '%')
            setText('updText', st.message || st.status || '更新中…')
            if (st.status === 'error') {
              clearInterval(timer)
              btn.disabled = false; btn.textContent = '下载并自动更新'
              setText('updNote', '更新失败：' + (st.message || ''))
            }
            if (st.status === 'done' || st.status === 'restarting') {
              clearInterval(timer)
              setText('updNote', '正在重启，页面稍后自动刷新…')
              var waited = 0
              var wait = setInterval(function () {
                waited += 2000
                fetch('/api/v1/relay/info', { credentials: 'same-origin' }).then(function (res) {
                  if (res.ok) { clearInterval(wait); location.reload() }
                }).catch(function () {})
                if (waited > 180000) clearInterval(wait)
              }, 2000)
            }
          } catch (e) {
            // 重启瞬间接口不可用，属正常
          }
        }, 1200)
      } catch (e) {
        btn.disabled = false; btn.textContent = '下载并自动更新'
        toast('更新失败：' + e.message)
      }
    }
  }

  $('changePass').onclick = async function () {
    try {
      await api('/web/password', { method: 'POST', body: JSON.stringify({ password: $('cp').value }) })
      toast('密码已修改，请重新登录')
      state = null; await load()
    } catch (e) { toast(e.message) }
  }

  $('tokenNew').onclick = async function () {
    try {
      var name = String($('tkName').value || '').trim() || '未命名设备'
      var expiry = $('tkExpiry').value
      var body = { name: name, capabilities: [] }
      if (expiry === 'never') body.neverExpires = true
      else if (expiry === 'custom') {
        var picked = $('tkCustomDate').value
        if (!picked) { toast('请选择到期日期'); return }
        // 选到当天 23:59:59，避免刚创建就过期
        var when = new Date(picked + 'T23:59:59')
        if (Number.isNaN(when.getTime()) || when.getTime() <= Date.now()) {
          toast('到期日期必须晚于今天')
          return
        }
        body.expiresAt = when.getTime()
      } else {
        body.days = Number(expiry) || 90
      }
      body.capabilities = []
      var r = await api('/web/tokens', { method: 'POST', body: JSON.stringify(body) })
      $('tokenOut').classList.remove('hidden')
      $('tokenText').textContent = r.token
      try { await navigator.clipboard.writeText(r.token) } catch (e) {}
      $('tkName').value = ''
      await load(); toast('已生成并复制到剪贴板')
    } catch (e) { toast(e.message) }
  }
  $('tkExpiry').onchange = function () {
    $('tkCustomRow').classList.toggle('hidden', $('tkExpiry').value !== 'custom')
  }
  // 日志导出：两处按钮共用一个处理函数
  var exportLog = function (kind) {
    var url = '/web/logs/export?kind=' + kind
    var a = document.createElement('a')
    a.href = url
    a.download = ''
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    toast('开始下载' + (kind === 'audit' ? '审计' : '调用') + '日志')
  }
  $('clearTrashBtn').onclick = async function () {
    if (!confirm('清空回收站？其中的会话将被彻底删除，不可恢复')) return
    try {
      var r = await api('/web/chats/trash?source=local', { method: 'DELETE' })
      toast('已清空 ' + r.count + ' 条')
      await load(); await loadChats()
    } catch (e) { toast(e.message) }
  }

  $('exportCalls').onclick = function () { exportLog('calls') }
  $('exportAudit').onclick = function () { exportLog('audit') }
  if ($('auditRefresh')) $('auditRefresh').onclick = function () { loadAudit(); toast('已刷新') }

  $('tokenPurge').onclick = async function () {
    if (!confirm('删除所有已过期的设备令牌？')) return
    try {
      var r = await api('/api/v1/auth/tokens/purge', { method: 'POST', body: '{}' })
      await load(); toast('已删除 ' + r.count + ' 条')
    } catch (e) { toast(e.message) }
  }
  if ($('idSource')) {
    var syncIdLocal = function () {
      if ($('idLocal')) $('idLocal').classList.toggle('hidden', $('idSource').value !== 'local')
    }
    $('idSource').onchange = syncIdLocal
    $('idSave').onclick = async function () {
      var btn = $('idSave')
      btn.disabled = true
      setText('idHint', '')
      try {
        var body = { source: $('idSource').value }
        if (body.source === 'local') {
          body.name = $('idName').value
          body.avatar = $('idAvatar').value
        }
        currentIdentity = await api('/api/v1/identity', { method: 'PUT', body: JSON.stringify(body) })
        identityLoaded = true
        await load()
        setText('idHint', '已保存')
        toast('显示身份已保存')
      } catch (e) {
        setText('idHint', '保存失败：' + e.message)
        toast('保存失败：' + e.message)
      } finally {
        btn.disabled = false
      }
    }
    syncIdLocal()
  }
  $('backupCreate').onclick = async function () {
    var btn = $('backupCreate')
    var old = btn.textContent
    btn.disabled = true; btn.textContent = '备份中…'
    try {
      var r = await api('/api/v1/backups', { method: 'POST', body: '{}' })
      bkTab = 'manual'
      document.querySelectorAll('#bkTabs button').forEach(function (x) {
        x.classList.toggle('on', x.getAttribute('data-bktab') === 'manual')
      })
      await loadBackups(); toast('备份完成 · ' + bytes(r.backup.size))
    } catch (e) { toast(e.message) } finally { btn.disabled = false; btn.textContent = old }
  }
  if ($('bkTabs')) {
    $('bkTabs').addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-bktab]')
      if (!btn) return
      bkTab = btn.getAttribute('data-bktab')
      document.querySelectorAll('#bkTabs button').forEach(function (x) { x.classList.toggle('on', x === btn) })
      renderBackupList()
    })
  }
  if ($('bkPolicySave')) {
    $('bkPolicySave').onclick = async function () {
      try {
        var r = await api('/api/v1/backups/policy', {
          method: 'PUT',
          body: JSON.stringify({
            enabled: $('bkAutoEnabled').checked,
            intervalHours: Number($('bkInterval').value) || 24,
            keep: Number($('bkKeep').value) || 7,
          }),
        })
        setText('bkPolicyHint', '已保存')
        await loadBackups()
        toast('自动备份设置已保存')
      } catch (e) { setText('bkPolicyHint', '保存失败：' + e.message) }
    }
  }

  setInterval(pollUsage, 5000)
  setInterval(function () {
    if (!document.hidden && state && !document.querySelector('[data-view="dashboard"]').classList.contains('hidden')) loadSeries()
  }, 30000)
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { pollUsage(); loadSeries() } })
  load()
})()
</script>
</body>
</html>`



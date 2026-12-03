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
<title>中继控制台</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='15' fill='%234d6bfe'/%3E%3Cpath d='M18 40c6-14 22-14 28 0' stroke='white' stroke-width='5' fill='none' stroke-linecap='round'/%3E%3Ccircle cx='32' cy='22' r='5' fill='white'/%3E%3C/svg%3E" />
<link rel="stylesheet" href="/vendor/katex/katex.min.css" />
<script nonce="${nonce}" src="/vendor/katex/katex.min.js" defer></script>
<style>
  /* 设计基准：Linear（awesome-design-md/linear.app/DESIGN.md）
     深色系为基准：canvas #010102 + surface 阶梯 + hairline 边框，lavender 唯一强调色；
     浅色按 Linear inverse 推导。阴影只用于浅色浮层，深色靠表面阶梯分层。 */
  :root{
    color-scheme:light dark;
    /* 表面阶梯（浅色 = Linear inverse 推导） */
    --bg:#f7f8fa;            /* canvas */
    --card:#ffffff;          /* surface-1 */
    --card-2:#f2f3f5;        /* surface-2：hover / 弹层 / 选中 */
    --border:#e5e7eb;        /* hairline */
    --border-strong:#cfd2d8; /* hairline-strong：聚焦环 */
    --text:#16171a;          /* ink */
    --muted:#61666e;         /* ink-subtle */
    --muted-2:#8a8f98;       /* ink-tertiary */
    --brand:#5e6ad2;         /* Linear lavender */
    --brand-hover:#4c56b8;
    --brand-soft:rgba(94,106,210,.10);
    --brand-line:rgba(94,106,210,.32);
    --danger:#d92d20; --ok:#27a644; --warn:#b45309;
    --radius:12px;           /* 卡片：rounded.lg */
    --radius-sm:8px;         /* 按钮/输入：rounded.md */
    --radius-xs:5px;         /* chips：rounded.xs */
    --shadow:0 1px 2px rgba(16,24,40,.05),0 4px 16px rgba(16,24,40,.06);
    --shadow-pop:0 8px 28px rgba(16,24,40,.14),0 2px 8px rgba(16,24,40,.08);
    /* 代码高亮（Atom One Light） */
    --tok-kw:#a626a4; --tok-str:#50a14f; --tok-num:#986801; --tok-com:#a0a1a7; --tok-fn:#4078f2;
  }
  @media (prefers-color-scheme:dark){
    :root{
      --bg:#010102;            /* canvas（Linear 最深的黑） */
      --card:#0f1011;          /* surface-1 */
      --card-2:#18191a;        /* surface-2 */
      --border:#23252a;        /* hairline */
      --border-strong:#34343a; /* hairline-strong */
      --text:#f7f8f8;          /* ink */
      --muted:#8a8f98;         /* ink-subtle */
      --muted-2:#62666d;       /* ink-tertiary */
      --brand:#5e6ad2;
      --brand-hover:#828fff;   /* Linear lavender hover（浅色反而更深，深色更亮） */
      --brand-soft:rgba(94,106,210,.14);
      --brand-line:rgba(94,106,210,.38);
      --danger:#f87171; --ok:#4ade80; --warn:#fbbf24;
      --shadow:none;           /* Linear：深色下不用阴影，靠表面阶梯 */
      --shadow-pop:0 12px 40px rgba(0,0,0,.5),0 2px 8px rgba(0,0,0,.4);
      /* 代码高亮（One Dark） */
      --tok-kw:#c678dd; --tok-str:#98c379; --tok-num:#d19a66; --tok-com:#5c6370; --tok-fn:#61afef;
    }
  }
  *{box-sizing:border-box}
  html,body{height:100%;overflow:hidden}
  body{margin:0;background:var(--bg);color:var(--text);
    font:14px/1.6 system-ui,-apple-system,"Segoe UI","Inter","PingFang SC","Microsoft YaHei",sans-serif;
    letter-spacing:-.01em;
    -webkit-font-smoothing:antialiased}
  a{color:var(--brand);text-decoration:none}
  .hidden{display:none!important}

  .shell{display:flex;flex-direction:column;height:100dvh}
  /* Linear top-nav 规范高度 56px */
  .topbar{height:56px;flex:none;display:flex;align-items:center;gap:12px;padding:0 16px;
    border-bottom:1px solid var(--border);background:var(--bg)}
  .logo{display:flex;align-items:center;gap:8px;font-weight:600;font-size:14.5px;white-space:nowrap;flex:none}
  .logo .mark{width:26px;height:26px;border-radius:8px;background:var(--brand);color:#fff;
    display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700}
  .logo .brand{display:flex;flex-direction:column;line-height:1.15}
  .logo .brand b{font-size:13.5px;letter-spacing:-.1px}
  .logo .brand i{font-style:normal;font-size:10.5px;color:var(--muted);font-weight:400}
  .search{flex:1;min-width:120px;max-width:340px}
  .search input{width:100%;height:32px;padding:0 12px;border-radius:var(--radius-sm);border:1px solid var(--border);
    background:var(--card);color:var(--text);font:inherit;font-size:13px;
    transition:border-color .15s ease,outline-color .15s ease}
  /* Linear：聚焦环 = 2px lavender-focus 半透明描边 */
  .search input:focus{outline:2px solid var(--brand-line);outline-offset:1px;border-color:var(--border-strong)}
  .topbar .spacer{flex:1}
  /* Linear status-badge：surface-2 + caption + pill */
  .chip{display:inline-flex;align-items:center;height:24px;padding:0 9px;border-radius:999px;
    font-size:11.5px;font-weight:500;background:var(--card-2);color:var(--muted);white-space:nowrap;
    border:1px solid var(--border)}
  .chip.ok{background:color-mix(in srgb,var(--ok) 14%,transparent);color:var(--ok);border-color:transparent}
  .chip.warn{background:color-mix(in srgb,var(--warn) 16%,transparent);color:var(--warn);border-color:transparent}
  .who{display:flex;align-items:center;gap:7px;font-size:12.5px;color:var(--muted);white-space:nowrap}
  .avatar{width:26px;height:26px;border-radius:50%;background:var(--brand-soft);color:var(--brand);
    display:flex;align-items:center;justify-content:center;font-weight:600;font-size:12px;flex:none}

  .body{flex:1;display:flex;min-height:0}
  .side{width:196px;flex:none;border-right:1px solid var(--border);background:var(--bg);
    display:flex;flex-direction:column;transition:width .16s ease;overflow:hidden}
  .side.collapsed{width:56px}
  .nav{flex:1;padding:8px 6px;display:flex;flex-direction:column;gap:1px;overflow-y:auto}
  .nav button{display:flex;align-items:center;gap:10px;height:36px;padding:0 9px;border:0;background:transparent;
    color:var(--muted);border-radius:var(--radius-sm);font:inherit;font-size:13.5px;cursor:pointer;width:100%;
    text-align:left;white-space:nowrap;flex:none;
    transition:background .15s ease,color .15s ease,padding .16s ease}
  /* Linear 层级靠表面提升，不靠叠加黑色 */
  .nav button:hover{background:var(--card-2);color:var(--text)}
  .nav button:active{transform:scale(.985)}
  .nav button.on{background:var(--brand-soft);color:var(--brand);font-weight:600}
  .nav svg{width:17px;height:17px;flex:none;stroke:currentColor;fill:none;stroke-width:1.7;
    stroke-linecap:round;stroke-linejoin:round;transition:transform .16s ease}
  .nav button.on svg{transform:scale(1.06)}
  .nav .label{overflow:hidden;text-overflow:ellipsis;opacity:1;transition:opacity .14s ease}
  .side.collapsed .label{display:none}
  /* 折叠按钮：整行可点，图标随状态转 180°，展开时左对齐更贴近导航 */
  .collapser{height:40px;flex:none;border-top:1px solid var(--border);background:transparent;border:0;
    color:var(--muted);cursor:pointer;font-size:12px;display:flex;align-items:center;gap:9px;
    padding:0 16px;transition:color .15s ease,background .15s ease}
  .collapser svg{width:16px;height:16px;stroke:currentColor;fill:none;stroke-width:1.8;
    stroke-linecap:round;stroke-linejoin:round;transition:transform .18s ease;flex:none}
  .collapser .t{font-size:12.5px}
  .side.collapsed .collapser{padding:0;justify-content:center}
  .side.collapsed .collapser .t{display:none}
  .side.collapsed .collapser svg{transform:rotate(180deg)}
  .collapser:hover{color:var(--text);background:var(--card-2)}

  .main{flex:1;min-width:0;display:flex;flex-direction:column;overflow:hidden}
  /* 关键：section 必须是受限高度的 flex 容器，否则 .page 的 flex:1 不生效，
     内容会撑高整块并被 .main 裁掉——表现就是「页面无法滚动」 */
  .main>section{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden;
    animation:pageIn .24s cubic-bezier(.22,.8,.3,1)}
  .main>section.hidden{display:none!important}
  .page{flex:1;min-height:0;overflow-y:auto;padding:18px 22px 40px;overscroll-behavior:contain}
  @keyframes pageIn{from{opacity:0;transform:translateY(7px)}to{opacity:1;transform:none}}
  @media (prefers-reduced-motion:reduce){
    .main>section{animation:none}
    .side,.nav button,.card,.stat-card{transition:none!important}
  }
  .page-head{display:flex;align-items:flex-start;gap:14px;flex-wrap:wrap;margin-bottom:14px}
  .page-head h1{font-size:19px;margin:0 0 2px;font-weight:650;letter-spacing:-.2px}
  .page-head .sub{color:var(--muted);font-size:12.5px}
  .page-head .spacer{flex:1}

  /* Linear 卡片：surface-1 + hairline 边框 + rounded.lg 12px，深色下无阴影 */
  .card{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);
    padding:16px;margin-bottom:12px;box-shadow:var(--shadow);
    transition:border-color .18s ease,box-shadow .18s ease}
  .card:hover{border-color:var(--border-strong)}
  .danger-zone{border-color:color-mix(in srgb,var(--danger) 34%,var(--border))}
  .danger-zone .card-head h2{color:var(--danger)}
  .danger-zone .hint{line-height:1.7}
  h2{font-size:13px;margin:0 0 10px;color:var(--muted);font-weight:600}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px}
  /* 更多设置：自适应列宽，宽屏一行放下 4 项，避免最后一项孤零零占三分之一 */
  .settings-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(228px,1fr));gap:12px 18px}
  .set-item{display:flex;flex-direction:column;gap:5px;padding:9px 0;border-bottom:1px solid var(--border)}
  .set-item:last-child{border-bottom:0}
  .set-item label{font-size:12.5px;font-weight:600;display:flex;align-items:center;gap:6px}
  .set-item .hint{margin:0;font-size:10.5px}
  .set-item input[type=checkbox]{width:auto;height:auto}
  .set-group{grid-column:1/-1;font-size:11px;font-weight:600;letter-spacing:.04em;color:var(--muted);
    text-transform:uppercase;padding-top:6px;margin-top:2px;border-top:1px dashed var(--border)}
  .set-group:first-child{border-top:0;margin-top:0;padding-top:0}
  .set-item .control{display:flex;gap:6px;align-items:center}
  .set-item .control input,.set-item .control select{flex:1;min-width:0}
  .set-item .unit{font-size:11px;color:var(--muted);flex:none}
  .stat-label{font-size:11px;color:var(--muted)}
  /* 令牌表单：能力用一排可勾选的胶囊 */
  .token-form{padding:7px 0 2px}
  .cap-checks{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px}
  .cap-checks label{display:inline-flex;align-items:center;gap:5px;margin:0;font-size:11.5px;
    padding:4px 9px;border:1px solid var(--border);border-radius:999px;cursor:pointer;
    background:var(--card);transition:border-color .15s ease,background .15s ease;font-weight:500;color:var(--muted)}
  .cap-checks label:hover{border-color:color-mix(in srgb,var(--brand) 40%,var(--border))}
  .cap-checks label:has(input:checked){border-color:var(--brand);background:var(--brand-soft);color:var(--brand)}
  .cap-checks input{width:auto;height:auto;margin:0}
  .token-caps{display:flex;flex-wrap:wrap;gap:4px;margin-top:2px}
  .token-caps .pill{font-size:10px;padding:1px 6px}
  /* 运行信息：列宽略大，路径类长值用等宽字体并允许在分隔符处折行 */
  #runtimeInfo{grid-template-columns:repeat(auto-fit,minmax(190px,1fr))}
  #runtimeInfo>div{min-width:0}
  #runtimeInfo>div>div:last-child{word-break:break-all;font-size:11.5px;line-height:1.55;
    font-family:ui-monospace,Menlo,Consolas,monospace;color:var(--text);opacity:.85}
  .stat{font-size:22px;font-weight:650;font-variant-numeric:tabular-nums;letter-spacing:-.4px}
  .stat-label{color:var(--muted);font-size:11.5px}
  .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  .grow{flex:1;min-width:0}
  label{display:block;font-size:12px;color:var(--muted);margin:9px 0 4px}
  input,select{width:100%;height:36px;padding:0 12px;border-radius:var(--radius-sm);border:1px solid var(--border);
    background:var(--card);color:var(--text);font:inherit;font-size:13px;
    transition:border-color .15s ease,outline-color .15s ease}
  input:focus,select:focus{outline:2px solid var(--brand-line);outline-offset:1px;border-color:var(--border-strong)}
  /* Linear button-primary：rounded.md 8px，hover 切换 lavender-hover */
  button{height:36px;padding:0 14px;border-radius:var(--radius-sm);border:1px solid transparent;background:var(--brand);
    color:#fff;font:inherit;font-size:13px;font-weight:500;cursor:pointer;white-space:nowrap;
    transition:background .15s ease,border-color .15s ease,color .15s ease}
  button:hover{background:var(--brand-hover)}
  button.ghost{background:transparent;border-color:var(--border);color:var(--text)}
  button.ghost:hover{background:var(--card-2);border-color:var(--border-strong)}
  button.danger{background:transparent;border-color:var(--border);color:var(--danger)}
  button.danger:hover{background:color-mix(in srgb,var(--danger) 10%,transparent);border-color:var(--danger)}
  button.small{height:28px;padding:0 9px;font-size:12px;border-radius:var(--radius-xs)}
  button:disabled{opacity:.45;cursor:default}

  .list{display:flex;flex-direction:column;gap:6px}
  .item{display:flex;align-items:center;gap:10px;padding:9px 11px;border:1px solid var(--border);
    border-radius:var(--radius-sm);min-width:0;background:var(--card);
    transition:border-color .15s ease,background .15s ease}
  .item:hover{border-color:var(--border-strong);background:var(--card-2)}
  .item .name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
  .meta{color:var(--muted);font-size:11.5px}
  .pill{font-size:10.5px;padding:1px 7px;border-radius:999px;background:var(--brand-soft);color:var(--brand);font-weight:500}
  .pill.ok{background:color-mix(in srgb,var(--ok) 14%,transparent);color:var(--ok)}
  .pill.bad{background:color-mix(in srgb,var(--danger) 14%,transparent);color:var(--danger)}
  .pill.warn{background:color-mix(in srgb,var(--warn) 16%,transparent);color:var(--warn)}
  .empty{color:var(--muted);font-size:12.5px;padding:14px 0;text-align:center}
  .hint{color:var(--muted);font-size:12px;margin-top:6px;line-height:1.65}
  .code{font:12px/1.6 ui-monospace,Menlo,monospace;background:var(--bg);border:1px solid var(--border);
    border-radius:8px;padding:8px 10px;word-break:break-all}
  .split{display:grid;grid-template-columns:1fr 1fr;gap:12px}
  .toast{position:fixed;left:50%;bottom:26px;transform:translateX(-50%) translateY(8px);z-index:80;
    background:var(--card-2);border:1px solid var(--border-strong);border-radius:999px;padding:8px 16px;
    box-shadow:var(--shadow-pop);font-size:13px;opacity:0;transition:.18s;pointer-events:none;max-width:90vw}
  .toast.show{opacity:1;transform:translateX(-50%) translateY(0)}
  /* 登录页：整屏垂直+水平居中，避免卡片贴顶、下方大片空白 */
  .login{min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:24px}
  .login .card{width:100%;max-width:380px;padding:26px 24px}
  .login h1{font-size:19px;margin:0 0 3px}

  .stat-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin-bottom:12px}
  /* ---- 页内 tab ---- */
  .tabs{display:flex;gap:2px;border-bottom:1px solid var(--border);margin-bottom:14px;overflow-x:auto}
  .tabs button{height:36px;padding:0 14px;border:0;border-bottom:2px solid transparent;background:transparent;
    color:var(--muted);font:inherit;font-size:13px;cursor:pointer;white-space:nowrap;border-radius:0;
    transition:color .16s ease,border-color .16s ease}
  .tabs button:hover{color:var(--text);background:transparent}
  .tabs button.on{color:var(--brand);border-bottom-color:var(--brand);font-weight:600}
  .tab-panel{animation:tabIn .22s cubic-bezier(.3,.8,.4,1)}
  @keyframes tabIn{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
  /* ---- 存储环形图 ---- */
  .storage-flex{display:flex;gap:22px;align-items:center;flex-wrap:wrap;margin:6px 0 4px}
  .donut-wrap{position:relative;width:132px;height:132px;flex:none}
  .donut{width:132px;height:132px;transform:rotate(-90deg)}
  .donut circle{transition:stroke-dasharray .5s cubic-bezier(.3,.8,.4,1),stroke-width .15s ease}
  .donut circle.seg:hover{stroke-width:15}
  .donut-center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;
    pointer-events:none}
  .donut-center .dc-v{font-size:15px;font-weight:650;letter-spacing:-.3px}
  .donut-center .dc-k{font-size:10px;color:var(--muted)}
  .storage-legend{display:flex;flex-direction:column;gap:8px;flex:1;min-width:170px}
  .storage-legend .lg{display:flex;align-items:center;gap:8px;font-size:12.5px}
  .storage-legend .lg i{width:9px;height:9px;border-radius:2px;flex:none}
  .storage-legend .lg .lg-k{color:var(--muted)}
  .storage-legend .lg .lg-v{margin-left:auto;font-variant-numeric:tabular-nums;font-weight:600}
  .storage-legend .lg .lg-p{color:var(--muted);font-size:11px;width:44px;text-align:right;flex:none}
  /* ---- 维护操作网格 ---- */
  /* 附件压缩：给足操作空间，左右两栏，右侧固定高度控制台 */
  .cz-card{padding-bottom:18px}
  .cz-grid{display:grid;grid-template-columns:minmax(300px,420px) minmax(380px,1fr);gap:22px;align-items:start;margin-top:6px}
  @media (max-width: 1280px){.cz-grid{grid-template-columns:1fr}}
  @media (max-width: 620px){.cz-stats{grid-template-columns:1fr}}
  .cz-col{display:flex;flex-direction:column;gap:14px;min-width:0}
  .cz-presets{display:flex;flex-direction:column;gap:10px}
  .cz-preset{display:flex;flex-direction:column;gap:6px;padding:14px 16px;border:1px solid var(--border);
    border-radius:10px;cursor:pointer;background:var(--card-2);transition:border-color .15s,box-shadow .15s}
  .cz-preset:hover{border-color:var(--border-strong)}
  .cz-preset.on{border-color:var(--brand);box-shadow:0 0 0 2px color-mix(in srgb,var(--brand) 18%,transparent)}
  .cz-preset .t{display:flex;align-items:center;gap:8px;font-size:13.5px;font-weight:600}
  .cz-preset .t em{font-style:normal;font-size:10.5px;font-weight:500;color:var(--brand);
    background:color-mix(in srgb,var(--brand) 10%,transparent);border-radius:999px;padding:1px 7px}
  .cz-preset .d{font-size:11.5px;color:var(--muted);line-height:1.7}
  .cz-preset .f{display:flex;gap:14px;font-size:10.5px;color:var(--muted-2);font-family:ui-monospace,Menlo,Consolas,monospace}
  .cz-custom{display:flex;flex-direction:column;gap:12px;padding:14px 16px;border:1px dashed var(--border);
    border-radius:10px;background:color-mix(in srgb,var(--text) 3%,transparent)}
  .cz-field{display:flex;align-items:center;gap:10px;font-size:12px;color:var(--muted)}
  .cz-field span{width:82px;flex:0 0 auto}
  .cz-field input[type=range]{flex:1;min-width:0;accent-color:var(--brand)}
  .cz-field b{width:44px;text-align:right;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;color:var(--text)}
  .cz-field em{font-style:normal;font-size:10.5px;color:var(--muted-2)}
  .cz-field select,.cz-field input[type=number]{flex:1;min-width:0}
  .cz-speed{display:flex;align-items:center;gap:12px;font-size:12px;color:var(--muted)}
  .cz-speed .lb{width:82px;flex:0 0 auto}
  .cz-seg{display:inline-flex;border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--card-2)}
  .cz-seg button{border:0;background:transparent;color:var(--muted);font-size:12px;padding:7px 14px;cursor:pointer;
    border-right:1px solid var(--border);font-family:inherit}
  .cz-seg button:last-child{border-right:0}
  .cz-seg button:hover{background:color-mix(in srgb,var(--text) 5%,transparent)}
  .cz-seg button.on{background:var(--brand);color:#fff}
  .cz-actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:2px}
  .cz-actions button{min-width:104px}
  .cz-right{gap:16px}
  .cz-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
  .cz-stat{display:flex;flex-direction:column;gap:5px;padding:14px 16px;border:1px solid var(--border);
    border-radius:10px;background:var(--card-2)}
  .cz-stat i{font-style:normal;font-size:10.5px;color:var(--muted);letter-spacing:.02em}
  .cz-stat b{font-size:19px;font-weight:600;font-family:ui-monospace,Menlo,Consolas,monospace}
  .cz-console{height:260px;overflow:auto;border:1px solid var(--border);border-radius:10px;
    background:color-mix(in srgb,var(--text) 4%,transparent);padding:12px 14px;
    font:11.5px/1.75 ui-monospace,Menlo,Consolas,monospace;color:var(--muted)}
  .cz-console .ln{white-space:pre-wrap;word-break:break-all}
  .cz-console .ln b{color:var(--text);font-weight:600}
  .cz-console .ln.warn{color:var(--warn)}
  .cz-console .ln.ok{color:var(--ok)}
  .cz-console .empty{font-family:inherit;font-size:11.5px}

  .maint-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:9px}
  .maint-item{display:flex;flex-direction:column;gap:6px;padding:12px 13px;border:1px solid var(--border);
    border-radius:var(--radius-sm);background:var(--card);transition:border-color .15s ease,background .15s ease}
  .maint-item:hover{border-color:var(--border-strong);background:var(--card-2)}
  .maint-item .mi-head{display:flex;align-items:center;gap:7px}
  .maint-item .mi-name{font-size:13px;font-weight:600}
  .maint-item .mi-desc{font-size:11.5px;color:var(--muted);line-height:1.55;flex:1}
  .maint-item .mi-foot{display:flex;align-items:center;gap:8px}
  .maint-item .mi-result{font-size:11px;color:var(--ok);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;
    white-space:nowrap}
  .maint-item.danger{border-color:color-mix(in srgb,var(--danger) 26%,var(--border))}
  .maint-item.danger .mi-name{color:var(--danger)}
  /* ---- 上游优先级列表 ---- */
  .up-list{display:flex;flex-direction:column;gap:7px}
  .up-row{display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--border);
    border-radius:var(--radius-sm);background:var(--card);transition:border-color .15s ease,opacity .18s ease,
    transform .18s ease}
  .up-row:hover{border-color:var(--border-strong)}
  .up-row.off{opacity:.55}
  .up-row.moving{transform:scale(.985)}
  .up-rank{width:22px;height:22px;flex:none;display:flex;align-items:center;justify-content:center;
    border-radius:6px;font-size:11px;font-weight:650;background:var(--brand-soft);color:var(--brand)}
  .up-main{flex:1;min-width:0}
  .up-name{font-size:13px;font-weight:600;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
  .up-ico{width:26px;height:26px;flex:none;border-radius:8px;display:flex;align-items:center;justify-content:center;
    background:var(--card-2);color:var(--muted)}
  .up-ico svg{width:14px;height:14px;stroke:currentColor;fill:none;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
  .up-ico.api{background:var(--brand-soft);color:var(--brand)}
  .up-ico.dsh{background:color-mix(in srgb,var(--ok) 12%,transparent);color:var(--ok)}
  .up-ico.low{background:color-mix(in srgb,var(--danger) 12%,transparent);color:var(--danger)}
  .up-meta{font-size:11px;color:var(--muted);margin-top:2px;overflow:hidden;text-overflow:ellipsis;
    white-space:nowrap}
  .up-balance{font-variant-numeric:tabular-nums}
  .up-acts{display:flex;gap:4px;flex:none;align-items:center}
  .up-acts button{padding:3px 8px;font-size:11px;min-width:26px;display:inline-flex;align-items:center;gap:4px}
  .up-acts button svg{width:12px;height:12px;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
  .up-acts button:disabled{opacity:.35;cursor:not-allowed}
  .up-thresh{display:flex;align-items:center;gap:5px;font-size:11px;color:var(--muted);flex:none}
  .up-thresh input{width:62px;height:26px;font-size:11.5px;padding:0 6px}
  .stat-card{background:var(--card);border:1px solid var(--border);border-radius:11px;padding:13px 15px;
    box-shadow:var(--shadow);display:flex;gap:11px;align-items:flex-start;
    transition:transform .16s ease,border-color .16s ease}
  .stat-card:hover{transform:translateY(-2px);border-color:color-mix(in srgb,var(--brand) 26%,var(--border))}
  .stat-ico{width:32px;height:32px;flex:none;border-radius:9px;display:flex;align-items:center;justify-content:center;
    background:var(--brand-soft);color:var(--brand)}
  .stat-ico svg{width:17px;height:17px;stroke:currentColor;fill:none;stroke-width:1.8;
    stroke-linecap:round;stroke-linejoin:round}
  .stat-card .k{color:var(--muted);font-size:11.5px}
  .stat-card .v{font-size:22px;font-weight:650;font-variant-numeric:tabular-nums;letter-spacing:-.4px;
    transition:color .2s ease}
  .stat-card .d{color:var(--muted);font-size:11px}
  .card-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px}
  .card-head h2{margin:0}
  .card-head .spacer{flex:1}
  .legend{display:flex;gap:10px;flex-wrap:wrap}
  .legend span{display:inline-flex;align-items:center;gap:5px;font-size:11px;color:var(--muted)}
  .legend i{width:8px;height:8px;border-radius:2px;display:inline-block}
  .chart-box{width:100%;position:relative}
  .chart-box svg{display:block;width:100%;overflow:visible}
  .tip{position:absolute;pointer-events:none;background:var(--card-2);border:1px solid var(--border-strong);
    border-radius:7px;padding:5px 8px;font-size:11.5px;box-shadow:var(--shadow-pop);white-space:nowrap;
    transform:translate(-50%,-125%);opacity:0;transition:opacity .1s;z-index:5;line-height:1.5}
  .tip.show{opacity:1}
  .tip b{font-weight:600}

  .svc-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:10px}
  .svc-card{background:var(--card);border:1px solid var(--border);border-radius:11px;padding:13px 15px;
    box-shadow:var(--shadow);display:flex;flex-direction:column;gap:7px}
  .svc-top{display:flex;align-items:center;gap:7px;min-width:0}
  .svc-dot{width:8px;height:8px;border-radius:2px;flex:none}
  .svc-name{font-weight:600;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .svc-total{margin-left:auto;font-variant-numeric:tabular-nums;font-weight:650;font-size:16px}
  .svc-sub{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  .svc-metrics{display:inline-flex;background:var(--bg);border:1px solid var(--border);border-radius:7px;padding:2px}
  .svc-metrics button{height:22px;padding:0 8px;font-size:11px;border-radius:5px;background:transparent;
    color:var(--muted);border:0;font-weight:400}
  .svc-metrics button.on{background:var(--card);color:var(--text);font-weight:500;box-shadow:0 1px 2px rgba(0,0,0,.07)}

  /* Linear pricing-tab：分段控件 = canvas 上的 pill，选中项是 surface 提升而非填色 */
  .seg{display:inline-flex;background:var(--card);border:1px solid var(--border);border-radius:8px;padding:2px;
    position:relative}
  .seg button{height:26px;padding:0 9px;border:0;background:transparent;color:var(--muted);
    font-size:12px;border-radius:6px;cursor:pointer;
    transition:color .18s ease,background .22s cubic-bezier(.3,.8,.4,1),box-shadow .22s ease}
  .seg button:hover{color:var(--text)}
  .seg button.on{background:var(--card-2);color:var(--text);font-weight:500;
    box-shadow:inset 0 0 0 1px var(--border-strong)}

  .chats{flex:1;display:flex;min-height:0;width:100%}
  .chat-list{width:var(--chat-pane-width, 300px);flex:none;border-right:1px solid var(--border);
    display:flex;flex-direction:column;min-height:0;position:relative;background:var(--card)}
  .chat-list-head{padding:10px 11px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:8px}
  .chat-items{flex:1;overflow-y:auto;padding:7px 8px 18px}
  /* 只有新增项才播放入场动画，避免整列表重绘时全部抖动 */
  .chat-item{transition:background .14s ease}
  .chat-item.fresh{animation:itemIn .26s cubic-bezier(.3,.8,.4,1)}
  @keyframes itemIn{from{opacity:0;transform:translateY(-9px)}to{opacity:1;transform:none}}
  /* 切换「全部 / 回收站」时整列表淡入 */
  .chat-items.switching{animation:listIn .22s cubic-bezier(.3,.8,.4,1)}
  @keyframes listIn{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
  /* 多选操作栏：粘在搜索栏下方，滚动列表时不遮挡内容 */
  .multi-bar{display:flex;align-items:center;gap:6px;padding:7px 10px;flex:none;
    border-bottom:1px solid var(--border);background:var(--card-2);
    animation:slideDown .18s cubic-bezier(.3,.8,.4,1)}
  .multi-bar .mb-count{font-size:11.5px;color:var(--brand);font-weight:600;white-space:nowrap}
  @keyframes slideDown{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
  .pane-resizer{width:6px;flex:none;cursor:col-resize;background:transparent;margin-left:-3px;z-index:3}
  .pane-resizer:hover,.pane-resizer.dragging{background:color-mix(in srgb,var(--brand) 45%,transparent)}
  .chat-search{padding:8px 10px;border-bottom:1px solid var(--border)}
  .chat-search input{width:100%;font-size:12.5px;padding:7px 10px;border-radius:var(--radius-sm);
    border:1px solid var(--border);background:var(--card-2);color:var(--text);font:inherit}
  .chat-search input:focus{outline:2px solid var(--brand-line);outline-offset:1px}
  .chat-time-sep{display:flex;align-items:center;gap:8px;font-size:10.5px;color:var(--muted);
    padding:12px 8px 5px;letter-spacing:.04em;font-weight:500;user-select:none}
  .chat-time-sep:before,.chat-time-sep:after{content:'';height:1px;background:var(--border);flex:1}
  .chat-time-sep:first-child{padding-top:5px}
  .chat-item{display:flex;align-items:center;gap:7px;padding:9px 10px;border-radius:10px;
    cursor:pointer;border:1px solid transparent;margin-bottom:3px;transition:background .14s ease,border-color .14s ease}
  .chat-item .ci-main{flex:1;min-width:0}
  .chat-item .ci-check{flex:none;width:auto;height:auto;margin:0}
  .chat-item .more{flex:none;border:0;background:transparent;color:var(--muted);cursor:pointer;
    border-radius:6px;width:24px;height:24px;line-height:1;font-size:16px;padding:0;opacity:0}
  .chat-item:hover{background:var(--card-2)}
  .chat-item:hover .more,.chat-item.on .more{opacity:1}
  .chat-item .more:hover{background:var(--card-2);color:var(--text)}
  .chat-item.on{background:var(--brand-soft);border-color:var(--brand-line)}
  .chat-item .t{font-size:13px;font-weight:550;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .chat-item .m{font-size:10.5px;color:var(--muted);display:flex;gap:6px;margin-top:3px}
  /* Linear surface-3 弹层：比卡片再高一级 */
  .chat-menu{position:fixed;z-index:60;min-width:150px;padding:5px;border-radius:11px;
    background:var(--card-2);border:1px solid var(--border-strong);
    box-shadow:var(--shadow-pop);
    transform-origin:top right;
    animation:menuIn .16s cubic-bezier(.2,.9,.3,1)}
  .chat-menu.closing{animation:menuOut .13s cubic-bezier(.4,0,1,1) forwards;pointer-events:none}
  @keyframes menuIn{from{opacity:0;transform:scale(.94) translateY(-4px)}to{opacity:1;transform:none}}
  @keyframes menuOut{from{opacity:1;transform:none}to{opacity:0;transform:scale(.96) translateY(-3px)}}
  .chat-menu button{display:flex;align-items:center;gap:9px;width:100%;text-align:left;
    border:0;background:transparent;color:var(--text);font-size:12.5px;padding:8px 10px;border-radius:7px;cursor:pointer}
  .chat-menu button:hover{background:color-mix(in srgb,var(--brand) 10%,transparent)}
  .chat-menu button.danger{color:var(--danger)}
  .chat-menu button.danger:hover{background:color-mix(in srgb,var(--danger) 10%,transparent)}
  .chat-menu button svg{width:15px;height:15px;flex:none;stroke:currentColor;fill:none;stroke-width:1.7}
  .chat-menu hr{border:0;border-top:1px solid var(--border);margin:4px 6px}
  .chat-detail{flex:1;min-width:0;display:flex;flex-direction:column;min-height:0}
  .chat-detail-head{padding:9px 14px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:8px}
  /* 导入进度：上传 0–35%，后台解析 35–100% */
  .import-bar{padding:9px 11px;border-bottom:1px solid var(--border);background:var(--brand-soft);flex:none}
  .import-track{height:4px;border-radius:2px;background:color-mix(in srgb,var(--brand) 16%,transparent);overflow:hidden}
  .import-fill{height:100%;width:0;border-radius:2px;background:var(--brand);
    transition:width .28s cubic-bezier(.3,.8,.4,1)}
  .import-line{display:flex;justify-content:space-between;gap:8px;margin-top:5px;
    font-size:10.5px;color:var(--muted)}
  .import-line span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .import-line span:last-child{flex:none;font-variant-numeric:tabular-nums;color:var(--brand);font-weight:600}
  .chat-detail-head .t{font-weight:600;font-size:13.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  /* 消息区仿 chat-demo：用户大圆角气泡右对齐，助手无气泡纯文本，正文不套 pre-wrap */
  .chat-msgs{flex:1;overflow-y:auto;padding:20px 26px 40px;display:flex;flex-direction:column;gap:22px;
    scrollbar-gutter:stable both-edges;overscroll-behavior:contain}
  .msg{max-width:min(760px,100%);font-size:14px;line-height:1.75;word-break:break-word}
  .msg.user{align-self:flex-end;display:flex;flex-direction:column;align-items:flex-end}
  .msg.user .role{display:none}
  .msg.user .text{background:color-mix(in srgb,var(--text) 6%,var(--bg));color:var(--text);
    padding:10px 17px;border-radius:20px;max-width:min(620px,100%);white-space:pre-wrap}
  .msg.user .files{justify-content:flex-end}
  .msg.assistant{align-self:stretch;max-width:100%}
  .msg.assistant .role{display:none}
  /* 助手气泡：卡片式，与用户气泡形成左右对话感 */
  .msg.assistant .text{white-space:normal;background:var(--card-2);border:1px solid var(--border);
    padding:12px 16px;border-radius:16px 16px 16px 4px;max-width:min(760px,100%)}
  .msg .role{font-size:10.5px;opacity:.5;margin-bottom:4px}
  /* ---- Markdown 元素 ---- */
  .md-p{margin:0 0 8px}
  .md-p:last-child{margin-bottom:0}
  .md-h{margin:12px 0 7px;font-weight:600;line-height:1.35;letter-spacing:-.01em}
  .md-h1{font-size:18px}.md-h2{font-size:16px}.md-h3{font-size:15px}
  .md-h4,.md-h5,.md-h6{font-size:14px;opacity:.9}
  .md-h:first-child{margin-top:0}
  .md-hr{height:1px;background:var(--border);margin:12px 0;border:0}
  .md-list{margin:4px 0 8px;padding-left:20px}
  .md-list li{margin:3px 0}
  .md-quote{border-left:3px solid var(--brand-line);padding:2px 0 2px 11px;margin:8px 0;
    color:var(--muted)}
  .md-inline-code{font:11.5px/1.5 ui-monospace,Menlo,Consolas,monospace;padding:1px 5px;border-radius:4px;
    background:color-mix(in srgb,var(--text) 8%,transparent)}
  .md-table{border-collapse:collapse;margin:9px 0;font-size:12.5px;display:block;overflow-x:auto;max-width:100%}
  .md-table th,.md-table td{border:1px solid var(--border);padding:5px 10px;text-align:left;vertical-align:top}
  .md-table th{background:var(--card-2);font-weight:600;white-space:nowrap}
  .md-table tr:nth-child(even) td{background:color-mix(in srgb,var(--text) 2%,transparent)}
  /* 公式：块级居中，行内跟随文字；横向溢出时可滚动 */
  .math-block{margin:10px 0;overflow-x:auto;overflow-y:hidden;text-align:center;padding:2px 0}
  .math-block .katex{font-size:1.06em}
  .math:not(.math-block) .katex{font-size:1em}
  .katex-display{margin:0}
  .msg .think{margin:0 0 7px;border:1px solid color-mix(in srgb,var(--text) 12%,transparent);
    border-radius:8px;background:color-mix(in srgb,var(--text) 4%,transparent);overflow:hidden}
  .msg .think summary{cursor:pointer;padding:5px 9px;font-size:11px;color:var(--muted);
    list-style:none;display:flex;align-items:center;gap:5px;user-select:none}
  .msg .think summary::-webkit-details-marker{display:none}
  .msg .think summary svg{width:11px;height:11px;stroke:currentColor;fill:none;stroke-width:2;
    stroke-linecap:round;stroke-linejoin:round;transition:transform .16s ease}
  .msg .think[open] summary svg{transform:rotate(90deg)}
  .msg .think .think-body{padding:0 10px 9px;font:11.5px/1.6 ui-monospace,Menlo,Consolas,monospace;
    color:var(--muted);white-space:pre-wrap;max-height:240px;overflow:auto}
  .msg .files{display:flex;flex-wrap:wrap;gap:7px;margin-top:8px;align-items:flex-start}
  .msg .thumb{max-width:180px;max-height:180px;border-radius:10px;border:1px solid var(--border);
    object-fit:cover;cursor:zoom-in;background:color-mix(in srgb,var(--text) 5%,transparent);
    transition:transform .16s ease,box-shadow .16s ease}
  .msg .thumb:hover{transform:scale(1.02);box-shadow:0 6px 18px rgba(0,0,0,.12)}
  .msg .file{display:inline-flex;align-items:center;gap:5px;font-size:11px;padding:4px 8px;
    border-radius:6px;background:color-mix(in srgb,#fff 16%,transparent);
    border:1px solid color-mix(in srgb,currentColor 22%,transparent);
    max-width:min(260px,100%);min-width:0;overflow:hidden;
    color:inherit;text-decoration:none;cursor:pointer}
  .msg .file:hover{background:color-mix(in srgb,var(--brand) 14%,transparent)}
  .msg .file .fn{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1 1 auto}
  .msg .file .fs{flex:0 0 auto;opacity:.6;font-size:10px}
  .msg .file .dl{margin-left:2px;opacity:.65;font-size:10px;flex:0 0 auto}
  .msg .thumb-wrap{position:relative;display:inline-flex;max-width:100%}
  .msg .thumb-wrap .tag{position:absolute;right:6px;bottom:6px;font-size:9.5px;padding:1px 5px;
    border-radius:6px;background:rgba(0,0,0,.45);color:#fff;pointer-events:none;max-width:150px;
    overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .msg .md-link{color:var(--brand);text-decoration:none;border-bottom:1px solid color-mix(in srgb,var(--brand) 35%,transparent)}
  .msg .md-link:hover{border-bottom-color:var(--brand)}
  .msg .md-code{display:block;margin:8px 0;border:1px solid var(--border);border-radius:8px;
    overflow:hidden;background:color-mix(in srgb,var(--text) 4%,transparent);white-space:normal}
  .msg .md-code-bar{display:flex;justify-content:space-between;align-items:center;
    padding:4px 9px;border-bottom:1px solid var(--border);font-size:10.5px;color:var(--muted)}
  .msg .md-code-bar button{border:0;background:transparent;color:var(--muted);cursor:pointer;font-size:10.5px;padding:2px 6px;border-radius:5px}
  .msg .md-code-bar button:hover{background:color-mix(in srgb,var(--text) 8%,transparent);color:var(--text)}
  .msg .md-code pre{margin:0;padding:9px 11px;overflow:auto;font:11.5px/1.6 ui-monospace,Menlo,Consolas,monospace;white-space:pre}
  /* 代码高亮：浅色用 Atom One Light，深色用 One Dark（由 @media 覆盖变量） */
  .msg .md-code .tok-kw{color:var(--tok-kw)}
  .msg .md-code .tok-str{color:var(--tok-str)}
  .msg .md-code .tok-num{color:var(--tok-num)}
  .msg .md-code .tok-com{color:var(--tok-com);font-style:italic}
  .msg .md-code .tok-fn{color:var(--tok-fn)}
  .msg.assistant .file{background:var(--brand-soft);border-color:transparent;color:var(--brand)}
  .msg .file svg{width:12px;height:12px;stroke:currentColor;fill:none;stroke-width:1.8;
    stroke-linecap:round;stroke-linejoin:round}
  .msg .tools{display:flex;flex-wrap:wrap;gap:5px;margin-top:7px}
  .msg .tool{font-size:10.5px;padding:2px 7px;border-radius:999px;background:var(--brand-soft);
    color:var(--brand);border:0}
  .msg .tool-search{width:100%;border:1px solid color-mix(in srgb,var(--brand) 24%,var(--border));
    border-radius:8px;background:color-mix(in srgb,var(--brand) 5%,transparent);overflow:hidden}
  .msg .tool-search summary{cursor:pointer;padding:4px 9px;font-size:10.5px;color:var(--brand);
    list-style:none;user-select:none}
  .msg .tool-search summary::-webkit-details-marker{display:none}
  .msg .tool-search summary:before{content:'▸ ';display:inline-block;transition:transform .15s ease}
  .msg .tool-search[open] summary:before{transform:rotate(90deg)}
  .msg .tool-search-list{padding:5px 8px 8px;display:flex;flex-direction:column;gap:5px;max-height:300px;overflow:auto}
  /* 单条搜索结果：整块可点，标题/域名/摘要分层，避免挤成一片 */
  .msg .tool-search-list .sr{display:block;padding:7px 9px;border-radius:7px;text-decoration:none;
    background:var(--card);border:1px solid var(--border);transition:border-color .14s ease,background .14s ease}
  .msg .tool-search-list .sr:hover{border-color:var(--brand-line);background:var(--card-2)}
  .msg .tool-search-list .sr-title{color:var(--text);font-size:12px;font-weight:500;line-height:1.45;
    overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
  .msg .tool-search-list .sr-host{color:var(--brand);font-size:10px;margin-top:2px;
    overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .msg .tool-search-list .sr-snip{color:var(--muted);font-size:10.5px;line-height:1.55;margin-top:3px;
    overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
  .detail-empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;
    gap:10px;color:var(--muted);font-size:12.5px;padding:24px;text-align:center}
  .detail-empty svg{width:38px;height:38px;stroke:currentColor;fill:none;stroke-width:1.3;opacity:.42}
  .detail-empty .t{font-size:13.5px;color:var(--text);font-weight:600;opacity:.75}
  .detail-empty .d{font-size:12px;max-width:320px;line-height:1.7}

  @media (max-width:900px){
    .side{width:56px}
    .side .label{display:none}
    .page{padding:14px 12px 32px}
    .split{grid-template-columns:1fr}
    .chat-list{width:190px}
    /* 搜索框保留，只收窄：隐藏后用户完全没法筛会话 */
    .search{max-width:150px}
    .logo .brand i{display:none}
  }

  /* === 简洁 redesign：少装饰、强层级、单强调色 ===
     目标：保留全部功能与 DOM 钩子，只重做视觉层级；
     浅色用纸面白 + 细边，深色用低对比灰黑，强调色只用于当前态与关键操作。 */
  :root{
    --bg:#f6f7f9;
    --card:#ffffff;
    --card-2:#f1f3f5;
    --border:#e3e6ea;
    --border-strong:#c9ced6;
    --text:#17181c;
    --muted:#626873;
    --muted-2:#8a909b;
    --brand:#2563eb;
    --brand-hover:#1d4ed8;
    --brand-soft:rgba(37,99,235,.10);
    --brand-line:rgba(37,99,235,.30);
    --danger:#dc2626;
    --ok:#16a34a;
    --warn:#d97706;
    --radius:10px;
    --radius-sm:8px;
    --radius-xs:6px;
    --shadow:none;
    --shadow-pop:0 14px 34px rgba(15,23,42,.13);
    --tok-kw:#7c3aed; --tok-str:#15803d; --tok-num:#b45309; --tok-com:#8a909b; --tok-fn:#1d4ed8;
  }
  @media (prefers-color-scheme:dark){
    :root{
      --bg:#0c0d10;
      --card:#111318;
      --card-2:#181b21;
      --border:#262b34;
      --border-strong:#3a414d;
      --text:#f3f4f6;
      --muted:#9aa0aa;
      --muted-2:#6d7480;
      --brand:#60a5fa;
      --brand-hover:#3b82f6;
      --brand-soft:rgba(96,165,250,.13);
      --brand-line:rgba(96,165,250,.38);
      --danger:#f87171;
      --ok:#4ade80;
      --warn:#fbbf24;
      --shadow:none;
      --shadow-pop:0 16px 40px rgba(0,0,0,.46);
      --tok-kw:#c084fc; --tok-str:#86efac; --tok-num:#fbbf24; --tok-com:#6d7480; --tok-fn:#93c5fd;
    }
  }
  html,body{height:100%;overflow:hidden}
  body{background:var(--bg);color:var(--text);
    font:13px/1.6 system-ui,-apple-system,"Segoe UI","Inter","PingFang SC","Microsoft YaHei",sans-serif;
    letter-spacing:0;-webkit-font-smoothing:antialiased}
  a{color:var(--brand)}
  .topbar{height:54px;padding:0 18px;gap:14px;background:var(--card);border-bottom:1px solid var(--border)}
  .logo{font-size:14px;font-weight:650;letter-spacing:-.01em}
  .logo .brand b{font-size:14px;letter-spacing:-.01em}
  .search{max-width:320px}
  .search input{height:32px;background:var(--card-2);border-color:transparent;border-radius:7px}
  .search input:focus{background:var(--card);border-color:var(--brand);outline:2px solid var(--brand-line)}
  .chip{height:24px;padding:0 9px;border-radius:6px;background:var(--card-2);border-color:var(--border);
    color:var(--muted);font-size:11px;font-weight:600}
  .chip.ok{background:color-mix(in srgb,var(--ok) 13%,transparent);color:var(--ok);border-color:transparent}
  .chip.warn{background:color-mix(in srgb,var(--warn) 14%,transparent);color:var(--warn);border-color:transparent}
  .who{font-size:12px;color:var(--muted)}
  .avatar{width:26px;height:26px;background:var(--brand-soft);color:var(--brand);font-size:11px}

  .side{width:208px;background:var(--card);border-right:1px solid var(--border)}
  .side.collapsed{width:56px}
  .nav{padding:10px 8px;gap:2px}
  .nav button{height:34px;padding:0 10px;border-radius:7px;color:var(--muted);font-size:13px;font-weight:500}
  .nav button:hover{background:var(--card-2);color:var(--text)}
  .nav button:active{transform:none}
  .nav button.on{background:var(--brand-soft);color:var(--brand);font-weight:650;
    box-shadow:inset 2px 0 0 var(--brand)}
  .nav button.on svg{transform:none}
  .nav svg{width:16px;height:16px;stroke-width:1.8}
  .collapser{height:40px;border-top:1px solid var(--border);color:var(--muted);font-size:12px}
  .collapser:hover{background:var(--card-2);color:var(--text)}

  .page{padding:24px 28px 48px}
  .page-head{margin-bottom:18px}
  .page-head h1{font-size:21px;font-weight:650;letter-spacing:-.02em}
  .page-head .sub{font-size:12.5px;color:var(--muted)}
  .card{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);
    box-shadow:none;padding:18px;margin-bottom:14px;transition:border-color .15s ease}
  .card:hover{border-color:var(--border-strong);box-shadow:none}
  h2{font-size:12px;color:var(--muted);font-weight:650;letter-spacing:.03em}
  .card-head{margin-bottom:12px}

  .stat-row{grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-bottom:14px}
  .stat-card{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);
    box-shadow:none;padding:15px 16px;gap:12px;transition:border-color .15s ease}
  .stat-card:hover{transform:none;border-color:var(--border-strong)}
  .stat-ico{width:34px;height:34px;border-radius:8px;background:var(--card-2);color:var(--brand)}
  .stat-card .k{font-size:12px;color:var(--muted)}
  .stat-card .v{font-size:24px;font-weight:650;letter-spacing:-.03em}
  .stat-card .d{font-size:11px;color:var(--muted-2)}
  .grid{gap:12px}
  .settings-grid{grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px 16px}
  .set-item{padding:10px 0;border-bottom:1px solid var(--border)}
  .set-item label{font-size:12.5px;color:var(--text)}
  .set-item .hint{font-size:11px}

  .seg,.svc-metrics{background:var(--card-2);border:1px solid var(--border);border-radius:8px;padding:2px}
  .seg button,.svc-metrics button{height:26px;border-radius:6px;color:var(--muted);font-size:12px;font-weight:500}
  .seg button:hover,.svc-metrics button:hover{color:var(--text);background:transparent}
  .seg button.on,.svc-metrics button.on{background:var(--card);color:var(--text);font-weight:600;
    box-shadow:0 1px 2px rgba(15,23,42,.08)}

  button{height:34px;padding:0 13px;border-radius:7px;background:var(--brand);color:#fff;
    font-size:12.5px;font-weight:550;transition:background .15s ease,border-color .15s ease,color .15s ease}
  button:hover{background:var(--brand-hover)}
  button.ghost{background:var(--card);border-color:var(--border);color:var(--text)}
  button.ghost:hover{background:var(--card-2);border-color:var(--border-strong)}
  button.danger{background:var(--card);border-color:color-mix(in srgb,var(--danger) 30%,var(--border));color:var(--danger)}
  button.danger:hover{background:color-mix(in srgb,var(--danger) 8%,transparent);border-color:var(--danger)}
  button.small{height:28px;padding:0 9px;border-radius:6px;font-size:11.5px}
  input,select{height:34px;border-radius:7px;border-color:var(--border);background:var(--card);
    color:var(--text);font-size:12.5px}
  input:focus,select:focus{border-color:var(--brand);outline:2px solid var(--brand-line)}

  .list{gap:6px}
  .item{padding:10px 12px;border-radius:8px;background:var(--card);border-color:var(--border)}
  .item:hover{background:var(--card-2);border-color:var(--border-strong)}
  .item .name{font-size:12.5px;font-weight:550}
  .meta{font-size:11px;color:var(--muted)}
  .pill{border-radius:5px;background:var(--card-2);color:var(--muted);font-weight:650}
  .pill.ok{background:color-mix(in srgb,var(--ok) 13%,transparent);color:var(--ok)}
  .pill.bad{background:color-mix(in srgb,var(--danger) 13%,transparent);color:var(--danger)}
  .pill.warn{background:color-mix(in srgb,var(--warn) 14%,transparent);color:var(--warn)}
  .empty{padding:18px 0;color:var(--muted);font-size:12px}
  .hint{font-size:11.5px;color:var(--muted);line-height:1.65}
  .code{background:var(--card-2);border-color:var(--border);border-radius:7px}

  .tabs{border-bottom:1px solid var(--border);margin-bottom:18px}
  .tabs button{height:34px;font-size:12.5px;color:var(--muted)}
  .tabs button:hover{color:var(--text);background:transparent}
  .tabs button.on{color:var(--brand);border-bottom-color:var(--brand);font-weight:650}

  .chart-box svg text{font-size:10px}
  .tip{background:var(--card);border-color:var(--border-strong);border-radius:7px;box-shadow:var(--shadow-pop);
    font-size:11px;color:var(--text)}
  .svc-grid{grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}
  .svc-card{border-radius:var(--radius);box-shadow:none;padding:14px 15px}
  .svc-card:hover{border-color:var(--border-strong)}
  .svc-name{font-size:12.5px}
  .svc-total{font-size:15px}

  .chats{background:var(--card)}
  .chat-list{width:var(--chat-pane-width,300px);background:var(--card);border-right:1px solid var(--border)}
  .chat-list-head{padding:10px 12px;border-bottom:1px solid var(--border)}
  .chat-search{padding:10px 12px;border-bottom:1px solid var(--border)}
  .chat-search input{background:var(--card-2);border-color:transparent;border-radius:7px}
  .chat-search input:focus{background:var(--card);border-color:var(--brand);outline:2px solid var(--brand-line)}
  .chat-items{padding:8px}
  .chat-item{border-radius:8px;padding:9px 10px;margin-bottom:2px;border-color:transparent}
  .chat-item:hover{background:var(--card-2)}
  .chat-item.on{background:var(--brand-soft);border-color:transparent}
  .chat-item .t{font-size:12.5px;font-weight:550}
  .chat-item .m{font-size:10.5px;color:var(--muted)}
  .chat-time-sep{font-size:10px;color:var(--muted-2)}
  .pane-resizer{width:5px;margin-left:-2px}
  .chat-detail-head{padding:10px 16px;border-bottom:1px solid var(--border);background:var(--card)}
  .chat-msgs{padding:24px 30px 44px;gap:20px}
  .msg{font-size:13.5px;line-height:1.75}
  .msg.user .text{background:var(--brand);color:#fff;border-radius:18px 18px 4px 18px;padding:10px 15px}
  .msg.assistant .text{background:transparent;border:0;border-radius:0;padding:0;max-width:min(780px,100%)}
  .msg .think{background:var(--card-2);border-color:var(--border);border-radius:8px}
  .msg .md-code{background:var(--card-2);border-color:var(--border);border-radius:8px}
  .msg .md-code-bar{border-bottom-color:var(--border)}
  .msg .thumb{border-radius:8px;box-shadow:none}
  .msg .thumb:hover{transform:none;box-shadow:none}
  .msg .file{border-radius:6px}
  .msg .tool-search{border-color:var(--border);background:var(--card)}
  .msg .tool-search-list .sr{background:var(--card);border-color:var(--border)}
  .msg .tool-search-list .sr:hover{background:var(--card-2);border-color:var(--border-strong)}
  .detail-empty{color:var(--muted)}
  .detail-empty .t{color:var(--text);font-weight:600}

  .storage-flex{gap:20px}
  .donut-center .dc-v{font-size:15px}
  .donut-center .dc-k{font-size:10px;color:var(--muted)}
  .maint-item{border-radius:8px;background:var(--card);padding:12px 13px}
  .maint-item:hover{background:var(--card-2);border-color:var(--border-strong)}
  .up-row{border-radius:8px;background:var(--card)}
  .up-row:hover{border-color:var(--border-strong)}
  .up-rank{border-radius:6px;background:var(--card-2);color:var(--brand)}
  .chat-menu{background:var(--card);border-color:var(--border-strong);box-shadow:var(--shadow-pop);border-radius:9px}
  .chat-menu button:hover{background:var(--card-2)}
  .chat-menu button.danger:hover{background:color-mix(in srgb,var(--danger) 9%,transparent)}
  .multi-bar{background:var(--card-2);border-bottom-color:var(--border)}
  .import-bar{background:var(--card-2);border-bottom-color:var(--border)}
  .import-track{background:color-mix(in srgb,var(--brand) 14%,transparent)}
  dialog{border:1px solid var(--border);border-radius:12px;background:var(--card);color:var(--text);
    box-shadow:var(--shadow-pop);padding:0}
  dialog::backdrop{background:rgba(15,23,42,.32)}
  .toast{background:var(--text);color:var(--bg);border:0;border-radius:8px;box-shadow:var(--shadow-pop);
    font-size:12.5px}
  .login{background:var(--bg)}
  .login .card{max-width:360px;padding:28px;box-shadow:none}
  .login h1{font-size:20px;letter-spacing:-.02em}
  .danger-zone{border-color:color-mix(in srgb,var(--danger) 30%,var(--border))}

  @media (prefers-reduced-motion:reduce){
    .main>section,.tab-panel,.chat-item.fresh,.chat-items.switching,.multi-bar,.chat-menu{animation:none!important}
    .side,.nav button,.card,.stat-card,.chat-item,.donut circle{transition:none!important}
  }
  @media (max-width:900px){
    .side{width:56px}
    .side .label{display:none}
    .topbar{padding:0 12px}
    .page{padding:18px 14px 36px}
    .chat-list{width:220px}
    .search{display:none}
    .logo .brand i{display:none}
  }

  /* === 对话渲染修正：统一阅读栏宽，思考不分栏，公式可横向滚动 === */
  .chat-msgs{align-items:flex-start;padding:26px 28px 56px;gap:24px;scroll-padding-bottom:28px}
  .msg{max-width:min(840px,100%)}
  .msg.user{align-self:flex-end}
  .msg.assistant{align-self:flex-start;width:min(840px,100%);max-width:100%}
  .msg.assistant .text{width:100%;max-width:100%}
  .msg .think{width:100%;max-width:100%;margin:0 0 10px;background:transparent;
    border:1px dashed var(--border-strong);border-radius:10px}
  .msg .think summary{padding:7px 11px;font-size:11.5px;color:var(--muted)}
  .msg .think .think-body{padding:2px 12px 12px;font-size:12.5px;line-height:1.7;font-family:inherit;
    color:var(--muted);white-space:normal;max-height:340px;overflow:auto}
  .msg .think .think-body .md-p{margin:0 0 8px;color:var(--muted)}
  .msg .think .think-body .md-p:last-child{margin-bottom:0}
  .msg .think .think-body .md-h{color:var(--muted);margin:10px 0 6px}
  .msg .think .think-body .md-code{background:color-mix(in srgb,var(--text) 4%,transparent)}
  .msg .think .think-body .md-inline-code{background:color-mix(in srgb,var(--text) 8%,transparent)}
  .math-block{margin:12px 0;overflow-x:auto;overflow-y:hidden;text-align:center;padding:4px 0}
  .katex-display{margin:0;overflow-x:auto;overflow-y:hidden;padding-bottom:2px}
  .msg .md-code,.msg .md-table{max-width:100%}
  @media (max-width:900px){
    .chat-msgs{padding:18px 14px 42px;gap:18px}
    .msg,.msg.assistant{width:100%;max-width:100%}
    .msg.user .text{max-width:92%}
  }
  /* 官方聊天记录：左侧功能块 + 右侧列表 */
  .ds-layout{display:grid;grid-template-columns:minmax(300px,340px) minmax(0,1fr);gap:14px;align-items:start}
  .ds-side{display:flex;flex-direction:column;gap:14px;min-width:0}
  .ds-main{min-width:0}
  .ds-list{display:flex;flex-direction:column;max-height:calc(100vh - 280px);min-height:340px;overflow:auto}
  .ds-item{display:flex;align-items:center;gap:9px;padding:9px 4px;border-bottom:1px solid var(--border);cursor:pointer}
  .ds-item:last-child{border-bottom:none}
  .ds-item:hover{background:var(--card-2)}
  .ds-item .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px}
  .ds-item input[type=checkbox]{width:16px;height:16px;min-width:16px;margin:0;padding:0;flex:0 0 auto;align-self:center}
  .ds-item .tm{width:104px;text-align:right;font-size:10.5px;color:var(--muted-2);white-space:nowrap}
  .ds-badge{min-width:62px;text-align:center;font-size:10px;line-height:1.6;padding:0 6px;border-radius:999px;border:1px solid var(--border);color:var(--muted);white-space:nowrap}
  .ds-badge.new{color:var(--warn);border-color:color-mix(in srgb,var(--warn) 45%,var(--border));background:color-mix(in srgb,var(--warn) 12%,transparent)}
  .ds-badge.newer{color:var(--ok);border-color:color-mix(in srgb,var(--ok) 45%,var(--border));background:color-mix(in srgb,var(--ok) 12%,transparent)}
  .ds-badge.same{opacity:.65}
  .ds-sched{display:flex;flex-direction:column;gap:9px}
  .ds-sched .line{display:flex;align-items:center;gap:8px;white-space:nowrap}
  .ds-sched input[type=checkbox]{width:16px;height:16px;min-width:16px;padding:0;flex:0 0 auto}
  .ds-sched input[type=number]{width:100px;flex:0 0 auto}
  .ds-async{margin-top:14px;padding-top:12px;border-top:1px dashed var(--border);display:flex;flex-direction:column;gap:8px}
  .ds-async-head{font-size:12px;font-weight:600;color:var(--text)}
  .ds-async .line{display:flex;align-items:center;gap:8px;white-space:nowrap;font-size:12px}
  .ds-async input[type=checkbox]{width:16px;height:16px;min-width:16px;padding:0;flex:0 0 auto}
  .ds-async input[type=number]{width:100px;flex:0 0 auto}
  @media (max-width:900px){
    .ds-layout{grid-template-columns:1fr}
    .ds-list{max-height:480px}
  }
</style>
</head>
<body>

<div id="loginView" class="login hidden">
  <div class="card">
    <h1>登录中继</h1>
    <div class="meta" id="loginHint">使用管理员或普通账号登录</div>
    <label for="lu">用户名</label>
    <input id="lu" autocomplete="username" />
    <label for="lp">密码</label>
    <input id="lp" type="password" autocomplete="current-password" />
    <div class="row" style="margin-top:14px"><button id="loginBtn" class="grow">登录</button></div>
  </div>
</div>

<div id="app" class="shell hidden">
  <header class="topbar">
    <div class="logo"><span class="brand"><b id="brandName">中继控制台</b></span></div>
    <div class="spacer"></div>
    <span class="chip" id="syncChip">同步正常</span>
    <div class="who"><span class="avatar" id="userAvatar">A</span><span id="whoText"></span></div>
    <button class="ghost small" id="logout">退出</button>
  </header>

  <div class="body">
    <aside class="side" id="side">
      <nav class="nav" id="nav">
        <button data-tab="dashboard" class="on" title="仪表盘">
          <svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>
          <span class="label">仪表盘</span>
        </button>
        <button data-tab="chats" title="会话管理">
          <svg viewBox="0 0 24 24"><path d="M21 12a8 8 0 0 1-8 8H7l-4 3v-6.5A8 8 0 0 1 11 4h2a8 8 0 0 1 8 8z"/></svg>
          <span class="label">会话管理</span>
        </button>
        <button data-tab="devices" title="设备管理">
          <svg viewBox="0 0 24 24"><rect x="3" y="4" width="13" height="10" rx="2"/><path d="M7 20h6"/><rect x="17" y="9" width="4" height="11" rx="1.5"/></svg>
          <span class="label">设备管理</span>
        </button>
        <button data-tab="sync" title="数据同步">
          <svg viewBox="0 0 24 24"><path d="M4 9a8 8 0 0 1 13-3l3 3"/><path d="M20 4v5h-5"/><path d="M20 15a8 8 0 0 1-13 3l-3-3"/><path d="M4 20v-5h5"/></svg>
          <span class="label">数据同步</span>
        </button>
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
          <div class="chat-list" id="chatListPane">
            <div class="chat-list-head">
              <div class="seg" id="chatSeg">
                <button data-trash="0" class="on">全部</button>
                <button data-trash="1">回收站</button>
              </div>
              <div class="spacer" style="flex:1"></div>
              <button id="clearTrashBtn" class="danger small hidden" style="margin-right:8px">清空</button>
              <span class="meta" id="chatCount"></span>
            </div>
            <div class="chat-search"><input id="chatSearch" placeholder="搜索会话标题…" /></div>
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
            <div class="detail-empty"><svg viewBox="0 0 24 24"><path d="M21 12a8 8 0 0 1-8 8H8l-4 3v-4.5A8 8 0 1 1 21 12z"/><path d="M8.5 11h7M8.5 14.5h4.5"/></svg><div class="t">还没有选中会话</div><div class="d">从左侧列表点一条，这里会显示完整对话、代码块与附件。</div></div>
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
            <div class="row" style="margin-top:10px"><button class="ghost hidden" id="tokenPurge">清理已吊销</button></div>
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
            </div>

            <div class="card">
              <div class="card-head"><h2>同步操作</h2></div>
              <div class="row">
                <button class="ghost" id="syncRefresh">刷新状态</button>
                <button class="ghost" id="syncFull">触发全量同步</button>
              </div>
              <div class="hint" id="syncHint">全量同步会让所有设备在下一次拉取时重新校验全部会话。</div>
            </div>

            <div class="card">
              <div class="card-head"><h2>聊天记录导入</h2><div class="spacer"></div>
                <span class="meta">导入会替换现有全部会话</span></div>
              <div class="row" style="margin-top:10px">
                <button id="importBtn">选择归档导入</button>
              </div>
              <div class="row" style="margin-top:8px">
                <button class="ghost" id="exportDeepseek">导出为 DeepSeek 格式（含附件）</button>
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
                <button id="backupCreate">立即备份</button></div>
              <div class="stat-row" style="margin-top:4px">
                <div class="stat-card"><div class="k">快照数量</div><div class="v" id="bkCount">-</div><div class="d">数据库快照</div></div>
                <div class="stat-card"><div class="k">数据库体积</div><div class="v" id="bkSize">-</div><div class="d">全部快照合计</div></div>
                <div class="stat-card"><div class="k">附件镜像</div><div class="v" id="bkBlobs">-</div><div class="d">增量一份，共享</div></div>
                <div class="stat-card"><div class="k">最近备份</div><div class="v" id="bkLatest">-</div><div class="d" id="bkPolicy">-</div></div>
              </div>
              <div class="hint" id="backupHint"></div>
              <div class="list" id="backupList" style="margin-top:12px"></div>
            </div>
          </div>

          <!-- ============ 数据维护 ============ -->
          <div class="tab-panel hidden" data-spanel="maint">
            <div class="card cz-card" id="czCard">
              <div class="card-head"><h2>附件压缩</h2><div class="spacer"></div><span class="meta" id="czMeta">读取中…</span></div>
              <div class="cz-grid">
                <div class="cz-col">
                  <div class="cz-presets" id="czPresets">
                    <div class="empty">读取预设…</div>
                  </div>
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
                        <option value="webp">WebP（推荐，支持透明）</option>
                        <option value="jpeg">JPEG（不支持透明）</option>
                      </select>
                    </label>
                    <label class="cz-field"><span>最小处理体积</span>
                      <input type="number" id="czMinKb" min="0" max="51200" step="16" value="64" />
                      <em>KB</em>
                    </label>
                  </div>
                  <div class="cz-speed">
                    <span class="lb">处理速度</span>
                    <div class="cz-seg" id="czSpeedSeg"></div>
                  </div>
                  <div class="cz-actions">
                    <button class="ghost" id="czPlan">预览方案</button>
                    <button id="czStart">开始压缩</button>
                    <button class="ghost danger hidden" id="czCancel">取消任务</button>
                  </div>
                  <div class="hint" id="czHint">压缩前会把受影响的附件备份到 data/backups/attachments-*（硬链接，不占额外空间）。只处理图片，文档与压缩包跳过。</div>
                </div>
                <div class="cz-col cz-right">
                  <div class="cz-stats" id="czStats">
                    <div class="cz-stat"><i>附件总量</i><b id="czTotal">-</b></div>
                    <div class="cz-stat"><i>可压缩</i><b id="czCand">-</b></div>
                    <div class="cz-stat"><i>预计释放</i><b id="czSaved">-</b></div>
                  </div>
                  <div class="cz-progress hidden" id="czProgressWrap">
                    <div class="import-bar">
                      <div class="import-track"><div class="import-fill" id="czFill"></div></div>
                      <div class="import-line"><span id="czProgressText">准备中…</span><span id="czProgressPct">0%</span></div>
                    </div>
                  </div>
                  <div class="cz-console" id="czLog"><div class="empty">选择预设后点「预览方案」查看可压缩的附件与预计收益</div></div>
                </div>
              </div>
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
                  <div class="hint">账号统一在「上游接口 → 登录 DS 账号」里添加 / 删除；这里只选择用哪个账号同步。</div>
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
                    <div class="hint" id="dsAutoHint">间隔最小 30 秒；同一时间只跑一个拉取任务。</div>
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
                  <div class="row" style="flex-wrap:wrap;gap:8px">
                    <button id="dsPullSyncable">拉取可同步</button>
                    <button class="ghost" id="dsPullSelected">拉取选中</button>
                    <button class="ghost" id="dsPullAll">全量拉取</button>
                  </div>
                  <div class="hidden" id="dsProgressWrap" style="margin-top:12px">
                    <div class="import-bar">
                      <div class="import-track"><div class="import-fill" id="dsFill"></div></div>
                      <div class="import-line"><span id="dsProgressText">准备中…</span><span id="dsProgressPct">0%</span></div>
                    </div>
                    <div class="row" style="margin-top:6px"><button class="ghost small" id="dsCancel">取消任务</button></div>
                  </div>

                  <div class="ds-async">
                    <div class="ds-async-head">异步拉取（全局）</div>
                    <label class="line"><input type="checkbox" id="dsAsyncEnabled" /> 开启</label>
                    <label class="line">间隔
                      <input type="number" id="dsAsyncSec" min="1" max="3600" step="10" value="120" /> 秒
                    </label>
                    <div class="row"><button class="ghost small" id="dsAsyncSave">保存异步设置</button></div>
                    <div class="hint" id="dsAsyncHint">开启后，账号的<b>第一次拉取</b>会按设定秒数逐条排队；已有任务时新任务进入队列，不再直接报忙。之后增量同步不受影响。</div>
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
                <div class="hint" id="dsListHint">左侧会先拉取完整列表，按标题和更新时间标记可同步的对话。</div>
              </div>
            </div>
          </div>

        </div>
      </section>

      <section data-view="settings" class="hidden">
        <div class="page">
          <div class="page-head"><div><h1>设置</h1><div class="sub">中继配置</div></div></div>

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
            <div class="hint" id="updateHint" style="white-space:pre-wrap">打开设置页会自动检查一次，6 小时内复用结果。</div>
            <div class="row" style="margin-top:10px;align-items:center">
              <button id="updateCheck">检查更新</button>
              <a id="updateLink" class="hidden" target="_blank" rel="noopener noreferrer" style="font-size:12.5px">查看发布页 →</a>
            </div>
          </div>

          <div class="card">
            <div class="card-head"><h2>中继配置</h2></div>
            <label for="relayName">显示名称</label>
            <div class="row"><input id="relayName" class="grow" /><button id="saveName">保存</button></div>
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
            <button data-utab="api">API 接入</button>
          </div>

          <!-- 已配置的上游：统一列表，按优先级从上到下调用 -->
          <div class="tab-panel" data-upanel="configured">
            <div class="card">
              <div class="card-head"><h2>调用顺序</h2><div class="spacer"></div>
                <span class="meta">从上到下依次尝试</span></div>
              <div class="hint" style="margin-bottom:10px">
                越靠上优先级越高。余额低于阈值的账号会被跳过；正在使用的连接不会中途切换。
              </div>
              <div class="up-list" id="upAllList"></div>
            </div>
          </div>

          <!-- 登录 DSH 账号 -->
          <div class="tab-panel hidden" data-upanel="dsh">
            <div class="card">
              <div class="card-head"><h2>DSH 账号</h2><div class="spacer"></div><button id="dshAdd">浏览器授权</button></div>
              <div class="hint" style="margin-bottom:10px">授权成功后自动加入「已配置的上游」，可添加多个账号。</div>
              <div class="list" id="dshList"></div>
              <div class="split" style="margin-top:12px">
                <div><label for="dshName">备注名</label><input id="dshName" placeholder="可选，便于区分" /></div>
                <div><label for="dshToken">DSH 令牌</label><input id="dshToken" type="password" placeholder="从已登录设备获取" /></div>
              </div>
              <div class="row" style="margin-top:8px"><button class="ghost" id="dshImport">导入令牌</button></div>
              <div class="hint" id="dshHint"></div>
            </div>
          </div>

          <!-- API 接入 -->
          <div class="tab-panel hidden" data-upanel="api">
            <div class="card">
              <div class="card-head"><h2>API 接入</h2><div class="spacer"></div><span class="meta" id="envText"></span></div>
              <div class="hint" style="margin-bottom:10px">添加后自动加入「已配置的上游」。</div>
              <div class="split">
                <div><label for="upName">名称</label><input id="upName" placeholder="例如：官方 / 自建网关" /></div>
                <div><label for="upBase">Base URL</label><input id="upBase" placeholder="https://api.deepseek.com" /></div>
              </div>
              <label for="upKey">API Key</label>
              <input id="upKey" type="password" placeholder="sk-…" />
              <div class="row" style="margin-top:10px"><button id="upAdd">添加上游</button></div>
            </div>
          </div>

          <!-- 登录 DS 账号 -->
          <div class="tab-panel hidden" data-upanel="dsweb">
            <div class="card">
              <div class="card-head"><h2>DeepSeek 网页版账号</h2><div class="spacer"></div><span class="meta" id="upDsState">0 个账号</span></div>
              <div class="hint" style="margin-bottom:10px">
                一个中继账号可以连多个 DS 网页账号。登录后：①「数据同步 → 官方聊天记录」可选账号拉取历史；② 聊天按「已配置的上游」顺序参与转发（文字/图片/文档可用，语音与工具仍走 API）。
              </div>
              <div class="hint" style="margin-bottom:10px;padding:9px 11px;border-radius:8px;border:1px solid color-mix(in srgb,var(--warn) 40%,var(--border));background:color-mix(in srgb,var(--warn) 8%,transparent);line-height:1.7">
                <b>使用前请阅读</b><br>
                1. 这是<b>逆向网页版接口</b>，不是官方 API；官方随时可能改协议或收紧风控，导致拉取/转发失效。<br>
                2. 频繁切换账号、短时间大量拉取，可能触发风控甚至临时封禁，请控制频率、只同步需要的会话。<br>
                3. 令牌用 AES-GCM 加密保存在本机 <span class="code" style="display:inline;padding:1px 4px">data/</span> 目录，接口不回显；删除账号会同时删除令牌。<br>
                4. 网页账号的语音、联网搜索、文件解析能力以官方网页版为准，可能随时变化；命中限额会自动切到下一个账号。<br>
                5. 因使用本功能导致的账号限制、数据差异或其它后果，由使用者自行承担。
              </div>
              <div class="list" id="upDsList"><div class="empty">还没有账号</div></div>
              <div class="row" style="flex-wrap:wrap;gap:8px;margin-top:12px">
                <input id="upDsLabel" placeholder="备注名（可空，如「工作号」）" style="max-width:200px" />
                <button id="upDsLogin">浏览器登录并添加</button>
              </div>
              <details style="margin-top:10px">
                <summary class="meta" style="cursor:pointer">手动粘贴 userToken</summary>
                <textarea id="upDsToken" rows="2" placeholder="粘贴 userToken" style="width:100%;margin-top:8px;font-family:var(--mono,monospace);font-size:12px"></textarea>
                <div class="hint">F12 Console 执行 <span class="code" style="display:inline;padding:1px 4px">copy(JSON.parse(localStorage.userToken).value)</span> 后粘贴；显示 undefined 是正常的。</div>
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
              <div><div class="stat-label">角色</div><div id="pRole">-</div></div>
              <div><div class="stat-label">中继版本</div><div id="pVersion">-</div></div>
            </div>
          </div>

          <div class="card">
            <div class="card-head"><h2>修改密码</h2></div>
            <label for="cp">新密码（至少 8 位）</label>
            <div class="row"><input id="cp" type="password" class="grow" /><button id="changePass">修改</button></div>
            <div class="hint">修改后当前登录会失效，该账号所有设备令牌也会一并失效。</div>
          </div>


          <div class="card" id="usersCard">
            <div class="card-head"><h2>账号管理</h2></div>
            <div class="list" id="userList"></div>
            <div class="split" style="margin-top:10px">
              <div><label for="nu">新账号用户名</label><input id="nu" placeholder="3-32 位" /></div>
              <div><label for="np">初始密码</label><input id="np" type="password" placeholder="至少 8 位" /></div>
            </div>
            <div class="row" style="margin-top:10px"><button id="userAdd">添加账号</button></div>
          </div>



        </div>
      </section>
    </div>
  </div>
</div>

<dialog id="dshDlg">
  <div style="padding:18px">
    <h3 style="margin:0 0 4px">DSH 浏览器授权</h3>
    <div class="meta">若弹窗被拦截，可手动打开下面的地址。</div>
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
  /** UI 图标：只用于按钮/状态标识，静态字符串，不拼接用户输入 */
  var uiIcon = function (name) {
    var paths = {
      api: '<path d="M14 3v5h5"/><path d="M14 3l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7z"/><path d="M9 13h6M9 17h4"/>',
      dsh: '<path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z"/><path d="M4 21a8 8 0 0 1 16 0"/>',
      wallet: '<path d="M3 7a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/><path d="M16 12h4v4h-4a2 2 0 0 1 0-4z"/>',
      refresh: '<path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/>',
      up: '<path d="M12 19V5"/><path d="M5 12l7-7 7 7"/>',
      down: '<path d="M12 5v14"/><path d="M19 12l-7 7-7-7"/>',
      edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>',
      trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
      test: '<path d="M9 3h6"/><path d="M10 3v6L4.5 19a2 2 0 0 0 1.8 3h11.4a2 2 0 0 0 1.8-3L14 9V3"/><path d="M7 15h10"/>',
      warn: '<path d="M12 3l10 18H2L12 3z"/><path d="M12 9v5"/><path d="M12 18h.01"/>',
    }
    return '<svg viewBox="0 0 24 24" aria-hidden="true">' + (paths[name] || paths.api) + '</svg>'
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
  var stamp = function (at) { return at ? dateText(at) + ' ' + clock(at) : '-' }
  var api = async function (path, options) {
    var init = Object.assign({ credentials: 'same-origin', headers: {} }, options || {})
    if (init.body && !init.headers['Content-Type']) init.headers['Content-Type'] = 'application/json'
    var res = await fetch(path, init)
    var data = await res.json().catch(function () { return {} })
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status))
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
    var tip = $('barTip')
    // 整体清空：只删 svg 会让空状态提示每渲染一次追加一行
    while (box.firstChild) box.removeChild(box.firstChild)
    var legend = $('barLegend')
    legend.innerHTML = ''
    if (!series || !series.services.length) {
      box.insertAdjacentHTML('beforeend', '<div class="empty">所选区间内没有成功调用</div>')
      return
    }
    var list = series.services
    var buckets = series.buckets
    var n = buckets.length
    var W = 680, H = 210, padL = 42, padR = 8, padT = 10, padB = 26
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
        bindTip(rect, box, tip, buckets[i2].label, metaOf(list[j2].service).name, v + ' 次')
        svg.appendChild(rect)
        acc += h
      }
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

  var bindTip = function (node, host, tip, xLabel, seriesName, valueText) {
    node.addEventListener('mouseenter', function () {
      var hr = host.getBoundingClientRect()
      var r = node.getBoundingClientRect()
      tip.innerHTML = '<b>' + esc(xLabel) + '</b><br>' + esc(seriesName) + '：' + esc(valueText)
      tip.style.left = (r.left - hr.left + r.width / 2) + 'px'
      tip.style.top = (r.top - hr.top) + 'px'
      tip.classList.add('show')
    })
    node.addEventListener('mouseleave', function () { tip.classList.remove('show') })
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
      grid.innerHTML = '<div class="card"><div class="empty">还没有调用记录。客户端接入并发起对话后，这里会按服务显示面积图。</div></div>'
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
      ['自动备份', (runtime.backup ? runtime.backup.intervalHours + ' 小时 / 保留 ' + runtime.backup.keep + ' 份' : '-')],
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
      return
    }
    setText('updateLatest', 'v' + (data.latest || '-'))
    setText('updateDate', fmtWhen(data.publishedAt))
    if (data.hasUpdate) {
      meta.textContent = '有新版本'
      meta.style.color = 'var(--warn)'
      var text = '当前 v' + data.current + ' → 最新 v' + data.latest
      if (data.notes) text += String.fromCharCode(10) + String.fromCharCode(10) + data.notes
      setText('updateHint', text)
    } else {
      meta.textContent = '已是最新'
      meta.style.color = 'var(--ok)'
      setText('updateHint', '当前 v' + data.current + ' 已是最新，上次检查 ' + fmtWhen(data.checkedAt) + '。')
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

  var render = function () {
    if (!state) return
    $('loginView').classList.add('hidden')
    $('app').classList.remove('hidden')
    setText('brandName', '中继控制台')
    setText('whoText', state.user.username + (state.user.isAdmin ? ' · 管理员' : ''))
    setText('userAvatar', (state.user.username || 'A')[0].toUpperCase())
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
    $('usersCard').classList.toggle('hidden', !isAdmin)
    $('maintCard').classList.toggle('hidden', !isAdmin)
    $('auditCard').classList.toggle('hidden', !isAdmin)
    // 表单已迁到「上游接口」页；这里判空，避免旧元素不存在时整页初始化失败
    if ($('upForm')) $('upForm').classList.toggle('hidden', !isAdmin)
    $('backupCreate').classList.toggle('hidden', !isAdmin)
    if ($('clearChatsBtn')) {
      $('clearChatsBtn').disabled = !isAdmin
      $('clearConfirm').disabled = !isAdmin
    }
    setText('sChats', state.counts ? state.counts.chats : 0)
    setText('sTrash', state.counts ? state.counts.trash : 0)
    setText('sCursor', state.stats ? state.stats.cursor : 0)
    setText('sRetention', (state.retentionDays || 7) + ' 天')
    renderUpstreams(); renderDsh(); renderTokens(); renderUsers(); renderOps(); renderRetention()
    if (usage) renderUsage()
    if (isAdmin) { loadBackups(); loadAudit() }
    void loadMoreSettings()
  }

  var renderRetention = function () {}


  /* ---------------- 上游接口（统一优先级） ---------------- */
  var upAllCache = []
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
        ? '共 ' + upDsAccounts.length + ' 个账号；拉取时可在「数据同步」里切换。'
        : '点击「浏览器登录并添加」，在弹窗里完成 DeepSeek 网页版登录即可。')
    } catch (e) {
      setText('upDsHint', e.message)
    }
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
      var renameBtn = document.createElement('button')
      renameBtn.className = 'ghost small'
      renameBtn.textContent = '改名'
      renameBtn.onclick = async function () {
        var next = prompt('账号备注名', a.label || a.account || '')
        if (next === null || !next.trim()) return
        try {
          await api('/api/v1/dsweb/accounts/' + encodeURIComponent(a.id), {
            method: 'PUT', body: JSON.stringify({ label: next.trim() }),
          })
          await loadUpDsStatus()
          toast('已改名')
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
        if (!confirm('删除账号「' + (a.label || a.account || a.id) + '」？已同步的会话和附件不受影响。')) return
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
          setText('upDsHint', '登录成功，账号已加入列表。')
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
    if (name === 'dsh') renderDsh()
    if (name === 'dsweb') void loadUpDsStatus()
  }

  var loadUpAll = async function () {
    if (!state || !state.user.isAdmin) {
      var box = $('upAllList')
      if (box) box.innerHTML = '<div class="empty">仅管理员可管理上游</div>'
      return
    }
    try {
      var r = await api('/api/v1/upstreams/all')
      upAllCache = r.upstreams || []
      renderUpAll()
    } catch (e) {
      var box2 = $('upAllList')
      if (box2) box2.innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>'
    }
  }

  var renderUpAll = function () {
    var box = $('upAllList')
    if (!box) return
    box.innerHTML = ''
    if (!upAllCache.length) {
      box.innerHTML = '<div class="empty">还没有配置任何上游。到「登录 DSH 账号」或「API 接入」添加。</div>'
      return
    }
    upAllCache.forEach(function (u, index) {
      var row = document.createElement('div')
      row.className = 'up-row' + (u.enabled ? '' : ' off')
      var hasBalance = u.balance !== undefined && u.balance !== null && Number.isFinite(Number(u.balance))
      var balance = hasBalance ? Number(u.balance) : null
      var minBalance = Number(u.minBalance || 0)
      var low = hasBalance && minBalance > 0 && balance < minBalance

      var rank = document.createElement('div')
      rank.className = 'up-rank'
      rank.textContent = String(index + 1)
      row.appendChild(rank)

      var isWeb = u.source === 'dsweb'
      var ico = document.createElement('div')
      ico.className = 'up-ico ' + (u.source === 'dsh' || isWeb ? 'dsh' : 'api') + (low ? ' low' : '')
      ico.innerHTML = uiIcon(low ? 'warn' : (u.source === 'dsh' || isWeb ? 'dsh' : 'api'))
      ico.title = low ? '余额低于阈值' : (u.source === 'dsh' ? 'DSH 账号' : isWeb ? 'DS 网页账号' : 'API 上游')
      row.appendChild(ico)

      var main = document.createElement('div')
      main.className = 'up-main'
      var name = document.createElement('div')
      name.className = 'up-name'
      name.appendChild(document.createTextNode(u.name || '(未命名)'))
      var kind = document.createElement('span')
      kind.className = 'pill'
      kind.textContent = u.source === 'dsh' ? 'DSH 账号' : isWeb ? 'DS 网页' : 'API'
      name.appendChild(kind)
      if (isWeb && Number(u.limitedUntil) > Date.now()) {
        var lim = document.createElement('span')
        lim.className = 'pill bad'
        lim.textContent = '限额中'
        lim.title = (u.limitedReason || '额度用完') + ' · 恢复 ' + new Date(Number(u.limitedUntil)).toLocaleString()
        name.appendChild(lim)
      }
      if (!u.enabled) {
        var off = document.createElement('span')
        off.className = 'pill bad'
        off.textContent = '停用'
        name.appendChild(off)
      }
      if (low) {
        var lowPill = document.createElement('span')
        lowPill.className = 'pill bad'
        lowPill.textContent = '余额不足'
        name.appendChild(lowPill)
      } else if (hasBalance) {
        var okPill = document.createElement('span')
        okPill.className = 'pill ok'
        okPill.textContent = '余额正常'
        name.appendChild(okPill)
      }
      if (u.balanceError) {
        var errPill = document.createElement('span')
        errPill.className = 'pill warn'
        errPill.textContent = '余额查询失败'
        errPill.title = u.balanceError
        name.appendChild(errPill)
      }
      main.appendChild(name)

      var meta = document.createElement('div')
      meta.className = 'up-meta'
      var bits = []
      if (u.source === 'api' && u.baseUrl) bits.push(u.baseUrl)
      if (isWeb) {
        bits.push('聊天 + 文件解析 + 网页搜索（一体）')
        if (Number(u.limitedUntil) > Date.now()) bits.push('限额至 ' + new Date(Number(u.limitedUntil)).toLocaleString())
      }
      if (u.source === 'dsh') bits.push('状态 ' + (u.status || 'unknown'))
      bits.push('优先级 ' + u.priority)
      if (minBalance > 0) bits.push('阈值 ' + minBalance)
      if (hasBalance) {
        bits.push('余额 ' + (u.balanceCurrency ? u.balanceCurrency + ' ' : '') + balance)
        if (u.balanceCheckedAt) bits.push('查于 ' + clock(u.balanceCheckedAt))
      } else if (u.source === 'api') {
        bits.push(u.balanceError ? '余额查询失败' : '余额未查询')
      }
      if (u.source === 'dsh' && u.wallets && u.wallets.length > 1) bits.push('钱包 ' + u.wallets.length + ' 项')
      meta.textContent = bits.join(' · ')
      main.appendChild(meta)
      row.appendChild(main)

      // 余额阈值：DSH 实时可查；API 上游用「刷新」后的缓存余额判断；DS 网页账号没有余额概念
      var th = document.createElement('label')
      th.className = 'up-thresh'
      th.style.display = isWeb ? 'none' : ''
      th.appendChild(document.createTextNode('阈值'))
      var inp = document.createElement('input')
      inp.type = 'number'
      inp.min = '0'
      inp.step = '0.01'
      inp.value = String(minBalance || 0)
      inp.title = u.source === 'dsh' ? '余额低于该值时跳过此账号' : '余额低于该值时跳过此 API（先点刷新写入余额缓存）'
      inp.onchange = function () {
        patchUp(u, { minBalance: Number(inp.value) || 0 })
      }
      th.appendChild(inp)
      if (!isWeb) row.appendChild(th)

      var acts = document.createElement('div')
      acts.className = 'up-acts'
      var up = document.createElement('button')
      up.className = 'ghost small'
      up.innerHTML = uiIcon('up') + '<span>上移</span>'
      up.title = '提高优先级'
      up.disabled = index === 0
      up.onclick = function () { moveUp(index) }
      var down = document.createElement('button')
      down.className = 'ghost small'
      down.innerHTML = uiIcon('down') + '<span>下移</span>'
      down.title = '降低优先级'
      down.disabled = index === upAllCache.length - 1
      down.onclick = function () { moveDown(index) }
      var refresh = document.createElement('button')
      refresh.className = 'ghost small'
      refresh.innerHTML = uiIcon('refresh') + '<span>余额</span>'
      refresh.title = u.source === 'dsh' ? '刷新 DSH 资料与余额' : '查询 API Key 余额并写入缓存'
      refresh.onclick = function () { refreshUp(u) }
      if (isWeb) refresh.classList.add('hidden')
      var toggle = document.createElement('button')
      toggle.className = 'ghost small'
      toggle.textContent = u.enabled ? '停用' : '启用'
      toggle.title = isWeb ? '停用后仍可同步聊天记录，但不会参与聊天转发' : '停用后不参与转发'
      toggle.onclick = function () { patchUp(u, { enabled: !u.enabled }) }
      if (u.source !== 'dsh') acts.appendChild(toggle)
      var rename = document.createElement('button')
      rename.className = 'ghost small'
      rename.innerHTML = uiIcon('edit') + '<span>改名</span>'
      rename.onclick = function () {
        var next = prompt('新的名称', u.name || '')
        if (next === null || !next.trim()) return
        patchUp(u, { name: next.trim() })
      }
      var del = document.createElement('button')
      del.className = 'ghost small'
      del.innerHTML = uiIcon('trash') + '<span>删除</span>'
      del.onclick = function () { removeUp(u) }
      acts.appendChild(up); acts.appendChild(down)
      if (!isWeb) acts.appendChild(refresh)
      if (u.source === 'api') {
        var test = document.createElement('button')
        test.className = 'ghost small'
        test.innerHTML = uiIcon('test') + '<span>检测</span>'
        test.title = '请求 /models 检测连通性与 Key'
        test.onclick = function () { testUp(u) }
        acts.appendChild(test)
      }
      acts.appendChild(rename); acts.appendChild(del)
      row.appendChild(acts)

      box.appendChild(row)
    })
  }

  /** 交换两行优先级：直接按索引写回 priority，最直观 */
  var swapPriority = async function (a, b) {
    if (a < 0 || b < 0 || a >= upAllCache.length || b >= upAllCache.length) return
    var x = upAllCache[a]
    var y = upAllCache[b]
    // 用位置索引作优先级，保证严格有序
    await patchUp(x, { priority: b }, true)
    await patchUp(y, { priority: a }, true)
    await loadUpAll()
  }
  var moveUp = function (i) { return swapPriority(i, i - 1) }
  var moveDown = function (i) { return swapPriority(i, i + 1) }

  var patchUp = async function (u, patch, silent) {
    try {
      if (patch.priority !== undefined || patch.minBalance !== undefined) {
        await api('/api/v1/upstreams/' + (u.source === 'dsh' ? 'dsh' : 'api') + '/' +
          encodeURIComponent(u.id) + '/priority', {
          method: 'PATCH',
          body: JSON.stringify({
            priority: patch.priority,
            minBalance: patch.minBalance,
          }),
        })
      }
      if (patch.enabled !== undefined) {
        await api('/api/v1/upstreams/' + encodeURIComponent(u.id), {
          method: 'PATCH', body: JSON.stringify({ enabled: Boolean(patch.enabled) }),
        })
      }
      if (patch.name !== undefined) {
        // 改名复用既有的上游/DSH 更新接口
        if (u.source === 'dsh') {
          await api('/api/v1/dsh/accounts/' + encodeURIComponent(u.id), {
            method: 'PATCH', body: JSON.stringify({ name: patch.name }),
          })
        } else {
          await api('/api/v1/upstreams/' + encodeURIComponent(u.id), {
            method: 'PATCH', body: JSON.stringify({ name: patch.name }),
          })
        }
      }
      if (!silent) {
        toast('已保存')
        await loadUpAll()
      }
    } catch (e) {
      toast(e.message)
      await loadUpAll()
    }
  }

  var removeUp = async function (u) {
    if (!confirm('删除上游「' + (u.name || u.id) + '」？')) return
    try {
      if (u.source === 'dsh') {
        await api('/api/v1/dsh/accounts/' + encodeURIComponent(u.id), { method: 'DELETE' })
      } else {
        await api('/api/v1/upstreams/' + encodeURIComponent(u.id), { method: 'DELETE' })
      }
      toast('已删除')
      await loadUpAll()
      renderDsh(); renderUpstreams()
    } catch (e) { toast(e.message) }
  }

  var refreshUp = async function (u) {
    try {
      if (u.source === 'dsh') {
        await api('/api/v1/dsh/accounts/' + encodeURIComponent(u.id) + '/refresh', { method: 'POST', body: '{}' })
      } else {
        await api('/api/v1/upstreams/' + encodeURIComponent(u.id) + '/balance', { method: 'POST', body: '{}' })
      }
      toast('余额已刷新')
      await loadUpAll()
      renderDsh(); renderUpstreams()
    } catch (e) {
      toast(e.message)
      await loadUpAll()
    }
  }

  var testUp = async function (u) {
    if (u.source !== 'api') return
    try {
      var r = await api('/api/v1/upstreams/' + encodeURIComponent(u.id) + '/test', { method: 'POST', body: '{}' })
      toast((r.ok ? '连通正常' : '连通失败') + ' · HTTP ' + r.status + ' · ' + fmtMs(r.ms) + (r.hint ? ' · ' + r.hint : ''))
    } catch (e) { toast(e.message) }
  }

  ;(function () {
    var tabs = $('upTabs')
    if (!tabs) return
    tabs.addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-utab]')
      if (!btn) return
      switchUpTab(btn.getAttribute('data-utab'))
    })
  })()

  var renderUpstreams = function () {
    var list = $('upList')
    if (!list) return
    list.innerHTML = ''
    if (!state.upstreams.length) {
      list.innerHTML = '<div class="empty">' + (state.envUpstream
        ? '还没有配置上游，当前使用环境变量中的 ' + esc(state.envUpstream.baseUrl)
        : '上游由管理员统一配置') + '</div>'
      return
    }
    state.upstreams.forEach(function (u) {
      var row = document.createElement('div')
      row.className = 'item'
      var name = document.createElement('span')
      name.className = 'name'
      name.innerHTML = esc(u.name) + (u.isDefault ? ' <span class="pill">默认</span>' : '') +
        (u.enabled ? '' : ' <span class="pill bad">停用</span>') +
        (u.hasKey ? ' <span class="pill ok">有 Key</span>' : ' <span class="pill warn">透传 / DSH</span>')
      var base = document.createElement('span')
      base.className = 'meta'
      base.textContent = u.baseUrl
      row.appendChild(name); row.appendChild(base)
      var test = document.createElement('button')
      test.className = 'ghost small'
      test.textContent = '测试'
      test.onclick = async function () {
        test.disabled = true
        try {
          var r = await api('/api/v1/upstreams/' + encodeURIComponent(u.id) + '/test', { method: 'POST', body: '{}' })
          toast((r.ok ? '连接成功 ' : '连接失败 ') + r.status + (r.hint ? ' · ' + r.hint : ''))
        } catch (e) { toast(e.message) } finally { test.disabled = false }
      }
      row.appendChild(test)
      if (state.user.isAdmin) {
        if (!u.isDefault) {
          var def = document.createElement('button')
          def.className = 'ghost small'
          def.textContent = '设为默认'
          def.onclick = async function () {
            await api('/api/v1/upstreams/' + encodeURIComponent(u.id), { method: 'PATCH', body: JSON.stringify({ isDefault: true }) })
            await load(); toast('已设为默认')
          }
          row.appendChild(def)
        }
        var del = document.createElement('button')
        del.className = 'danger small'
        del.textContent = '删除'
        del.onclick = async function () {
          if (!confirm('删除上游 ' + u.name + '？')) return
          await api('/api/v1/upstreams/' + encodeURIComponent(u.id), { method: 'DELETE' })
          await load(); toast('已删除')
        }
        row.appendChild(del)
      }
      list.appendChild(row)
    })
  }

  var renderDsh = function () {
    var list = $('dshList')
    if (!list) return
    list.innerHTML = ''
    if (!state.dshAccounts.length) {
      list.innerHTML = '<div class="empty">还没有绑定 DSH 账号。上游没有 Key 时，代理会自动使用默认账号。</div>'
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
        balance = ' · ¥' + a.profile.balance.map(function (w) { return w.balance }).join(' / ')
      }
      name.innerHTML = esc(a.name) + (a.isDefault ? ' <span class="pill">默认</span>' : '') +
        (a.status === 'ok' ? ' <span class="pill ok">正常</span>' : ' <span class="pill bad">异常</span>')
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
        rename.textContent = '改名'
        rename.onclick = async function () {
          var next = prompt('新的备注名（留空取消）', t.name || t.device || '')
          if (next === null) return
          next = next.trim()
          if (!next) return
          try {
            await api('/web/tokens/' + encodeURIComponent(t.id), {
              method: 'PATCH',
              body: JSON.stringify({ name: next }),
            })
            await load()
            toast('已改名')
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
        revoke.textContent = '吊销'
        revoke.onclick = async function () {
          if (!confirm('吊销后该令牌立即失效且不可恢复。确定？')) return
          try {
            await api('/web/tokens/' + encodeURIComponent(t.id), { method: 'DELETE' })
            await load(); toast('已吊销')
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

  var renderUsers = function () {
    if (!state.user.isAdmin) return
    var list = $('userList')
    list.innerHTML = ''
    state.users.forEach(function (u) {
      var row = document.createElement('div')
      row.className = 'item'
      var name = document.createElement('span')
      name.className = 'name'
      name.innerHTML = esc(u.username) + (u.is_admin ? ' <span class="pill">管理员</span>' : '') + (u.disabled ? ' <span class="pill bad">停用</span>' : '')
      var meta = document.createElement('span')
      meta.className = 'meta'
      meta.textContent = '创建于 ' + dateText(u.created_at)
      row.appendChild(name); row.appendChild(meta)
      if (u.id !== state.user.id) {
        var toggle = document.createElement('button')
        toggle.className = 'ghost small'
        toggle.textContent = u.disabled ? '启用' : '停用'
        toggle.onclick = async function () {
          await api('/api/v1/users/' + encodeURIComponent(u.id), { method: 'PATCH', body: JSON.stringify({ disabled: !u.disabled }) })
          await load(); toast('已更新')
        }
        row.appendChild(toggle)
        var reset = document.createElement('button')
        reset.className = 'ghost small'
        reset.textContent = '重置密码'
        reset.onclick = async function () {
          var pw = prompt('输入 ' + u.username + ' 的新密码（至少 8 位）')
          if (!pw) return
          try {
            await api('/api/v1/users/' + encodeURIComponent(u.id), { method: 'PATCH', body: JSON.stringify({ password: pw }) })
            toast('已重置，该账号所有令牌已失效')
          } catch (e) { toast(e.message) }
        }
        row.appendChild(reset)
        var del = document.createElement('button')
        del.className = 'danger small'
        del.textContent = '删除'
        del.onclick = async function () {
          if (!confirm('删除账号 ' + u.username + ' 及其全部数据？')) return
          await api('/api/v1/users/' + encodeURIComponent(u.id), { method: 'DELETE' })
          await load(); toast('已删除')
        }
        row.appendChild(del)
      }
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
  /* ---------------- 附件压缩 ---------------- */
  var czMode = 'balanced'
  var czSpeed = 'normal'
  var czSpeeds = []
  var czPresets = []
  var czJob = ''
  var czTimer = null
  var czLogSeen = 0
  var czPlanTimer = null

  var scheduleCzPlan = function () {
    if (czPlanTimer) clearTimeout(czPlanTimer)
    czPlanTimer = setTimeout(function () { czPlanTimer = null; void loadCzPlan() }, 400)
  }

  var czLogLine = function (text, cls) {
    var box = $('czLog')
    if (!box) return
    if (box.querySelector('.empty')) box.innerHTML = ''
    var line = document.createElement('div')
    line.className = 'ln' + (cls ? ' ' + cls : '')
    line.textContent = clock(Date.now()) + '  ' + text
    box.appendChild(line)
    while (box.childNodes.length > 200) box.removeChild(box.firstChild)
    box.scrollTop = box.scrollHeight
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
      { key: 'fast', label: '快速', concurrency: 4 },
      { key: 'normal', label: '标准', concurrency: 2 },
      { key: 'eco', label: '省资源', concurrency: 1 },
    ]
    list.forEach(function (item) {
      var btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = item.label
      btn.title = item.key === 'fast' ? '并发 ' + item.concurrency + '，压缩级别最低，体积略大'
        : item.key === 'normal' ? '并发 ' + item.concurrency + '，速度与体积平衡'
        : '并发 1，压缩级别最高，最慢但体积最小'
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
      var usable = Boolean(data.ffmpeg && data.ffmpeg.available)
      setText('czMeta', usable ? ('ffmpeg 已就绪 · ' + (data.ffmpeg.version || '').slice(0, 46)) : '未找到 ffmpeg')
      if ($('czStart')) $('czStart').disabled = !usable || !data.stats.candidates
      if ($('czHint')) {
        $('czHint').textContent = usable
          ? '压缩前会把受影响的附件备份到 data/backups/attachments-*（硬链接，不占额外空间）。只处理图片，文档与压缩包跳过。'
          : '没有找到 ffmpeg：装一个并确保在 PATH，或设置 RELAY_FFMPEG 指向 ffmpeg 可执行文件。'
      }
      czLogLine('方案：' + data.options.label + ' · 速度 ' + (czSpeeds.find(function (x) { return x.key === data.options.speed }) || {}).label + ' · 最长边 ' + data.options.maxDim +
        ' · 质量 ' + data.options.quality + ' · ' + data.options.format.toUpperCase() +
        ' · 候选 ' + data.stats.candidates + ' 张 / ' + bytes(data.stats.candidateBytes) +
        '，预计释放 ' + bytes(data.estimate.savedBytes))
    } catch (e) {
      setText('czMeta', '读取失败')
      czLogLine('读取方案失败：' + e.message, 'warn')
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
        var log = job.log || []
        for (var i = czLogSeen; i < log.length; i += 1) {
          var line = log[i]
          var cls = /失败|错误/.test(line.text) ? 'warn' : (/完成|备份完成/.test(line.text) ? 'ok' : '')
          czLogLine(line.text, cls)
        }
        czLogSeen = log.length
        if (job.status === 'running') { czPoll(); return }
        czJob = ''
        if ($('czCancel')) $('czCancel').classList.add('hidden')
        if (job.status === 'done') {
          toast('压缩完成：释放 ' + bytes(job.savedBytes))
          czLogLine('任务完成，附件目录与备份已更新', 'ok')
        } else if (job.status === 'cancelled') {
          czLogLine('任务已取消', 'warn')
        } else {
          czLogLine('任务失败：' + (job.error || '未知错误'), 'warn')
        }
        czLogSeen = 0
        void loadCzPlan()
        void loadStorage()
      } catch (e) {
        czJob = ''
        czLogLine('查询进度失败：' + e.message, 'warn')
      }
    }, 700)
  }

  var startCz = async function () {
    if (!czPresets.length) { toast('先读取方案'); return }
    var opts = czOptions()
    if (!confirm('按当前方案压缩附件？压缩前会先备份受影响的附件；压缩不可逆，可从备份目录手动恢复。')) return
    try {
      var r = await api('/api/v1/files/compress', { method: 'POST', body: JSON.stringify({ options: opts }) })
      czJob = r.job.id
      czLogSeen = 0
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
      { name: '清空回收站', desc: '删除回收站里的全部会话，立即释放空间，不可恢复。', act: function () { $('clearTrashBtn').click() } },
      { name: '清空全部历史', desc: '删除所有会话与附件。点击后弹窗输入 CLEAR ALL 确认。', act: function () { $('clearChatsBtn').click() } },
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
        a.physicalFiles + ' 个附件（去重）',
        '回收站 ' + (c.trashSessions || 0) + ' 条',
      ]
      if (s.tmp && s.tmp.bytes) bits.push('临时残留 ' + s.tmp.files + ' 个')
      setText('storageHint', bits.join(' · '))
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

  var loadBackups = async function () {
    if (!state || !state.user.isAdmin) return
    try {
      var data = await api('/api/v1/backups')
      var list = data.backups || []
      var total = list.reduce(function (s, b) { return s + b.size }, 0)
      var blobs = data.blobs || {}
      var policy = data.policy || {}
      setText('bkCount', list.length)
      setText('bkSize', bytes(total))
      setText('bkLatest', list.length ? ago(list[0].createdAt) : '暂无')
      setText('bkPolicy', policy.auto ? ('每 ' + policy.intervalHours + ' 小时 · 保留 ' + policy.keep + ' 份') : '未开启')
      setText('bkBlobs', blobs.bytes > 0 ? (bytes(blobs.bytes) + ' · ' + (blobs.files || 0) + ' 个') : '未镜像')

      var box = $('backupList')
      box.innerHTML = ''
      if (!list.length) {
        box.innerHTML = '<div class="empty">还没有备份。点右上角「立即备份」创建第一份。</div>'
        setText('backupHint', '')
        return
      }
      list.forEach(function (b) {
        var row = document.createElement('div')
        row.className = 'item bk-item'
        var info = document.createElement('div')
        info.className = 'grow'
        var name = document.createElement('div')
        name.className = 'name'
        name.style.fontFamily = 'ui-monospace,Menlo,monospace'
        name.style.fontSize = '11.5px'
        name.textContent = b.name
        var meta = document.createElement('div')
        meta.className = 'meta'
        // 一份备份 = 数据库快照 + 共享的附件镜像
        var parts = [ago(b.createdAt), bytes(b.size) + ' 数据库']
        if (blobs.bytes > 0) parts.push('附件 ' + bytes(blobs.bytes) + '（共享）')
        meta.textContent = parts.join(' · ')
        info.appendChild(name)
        info.appendChild(meta)
        var result = document.createElement('span')
        result.className = 'meta'
        result.style.minWidth = '52px'
        var verify = document.createElement('button')
        verify.className = 'ghost small'
        verify.textContent = '校验'
        verify.onclick = async function () {
          verify.disabled = true
          result.textContent = '校验中…'
          try {
            var r = await api('/api/v1/backups/' + encodeURIComponent(b.name) + '/verify', { method: 'POST' })
            result.textContent = r.ok ? '完整' : '损坏'
            result.style.color = r.ok ? 'var(--ok)' : 'var(--danger)'
          } catch (e) { result.textContent = '校验失败' } finally { verify.disabled = false }
        }
        var download = document.createElement('button')
        download.className = 'ghost small'
        download.textContent = '下载'
        download.onclick = function () { window.location.href = '/api/v1/backups/' + encodeURIComponent(b.name) + '/download' }
        var del = document.createElement('button')
        del.className = 'danger small'
        del.textContent = '删除'
        del.onclick = async function () {
          if (!confirm('删除备份 ' + b.name + '？此操作只删这份快照，不影响当前数据。')) return
          await api('/api/v1/backups/' + encodeURIComponent(b.name), { method: 'DELETE' })
          await loadBackups(); toast('已删除')
        }
        row.appendChild(info)
        row.appendChild(result)
        row.appendChild(verify)
        row.appendChild(download)
        row.appendChild(del)
        box.appendChild(row)
      })
      setText('backupHint', '共 ' + list.length + ' 份快照，占用 ' + bytes(total) +
        (blobs.bytes > 0 ? '（另有附件镜像 ' + bytes(blobs.bytes) + '，所有快照共用一份）' : '') + '。')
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

  var loadChats = async function () {
    try {
      var data = await api('/web/chats?trash=' + chatMode + '&limit=5000')
      chatCache = data.chats || []
      setText('chatCount', data.total || 0)
      renderChatList()
    } catch (e) { toast(e.message) }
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
        var idx = src.indexOf(stops[si], hit.at)
        if (idx >= 0 && idx < endUrl) endUrl = idx
      }
      // 结尾的英文句点不算链接的一部分
      while (endUrl > hit.at && /[.,;:!?]$/.test(src.slice(hit.at, endUrl))) endUrl -= 1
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
    add('重命名', 'rename', false, async function () {
      var name = prompt('新标题', chat.title || '')
      if (!name || !name.trim()) return
      try {
        await api('/web/chats/' + encodeURIComponent(chat.id) + '/title', {
          method: 'PATCH', body: JSON.stringify({ title: name.trim() }),
        })
        toast('已重命名'); await loadChats(); if (activeChat === chat.id) await openChat(chat.id)
      } catch (e) { toast(e.message) }
    })
    add(multiMode && selectedChats.has(chat.id) ? '取消选择' : '多选', 'multi', false, function () {
      if (!multiMode) { multiMode = true; selectedChats = new Set([chat.id]) }
      else if (selectedChats.has(chat.id)) selectedChats.delete(chat.id)
      else selectedChats.add(chat.id)
      syncMultiBar()
      renderChatList()
    })
    add(chat.pinned ? '取消置顶' : '置顶', 'pin', false, async function () {
      try {
        await api('/web/chats/' + encodeURIComponent(chat.id) + '/pin', { method: 'POST', body: '{}' })
        toast(chat.pinned ? '已取消置顶' : '已置顶'); await loadChats()
      } catch (e) { toast(e.message) }
    })
    var hr = document.createElement('hr'); menu.appendChild(hr)
    add(chatMode === '1' ? '彻底删除' : '删除', 'trash', true, async function () {
      var msg = chatMode === '1' ? '彻底删除这条会话？不可恢复。' : '删除这条会话？可在回收站恢复。'
      if (!confirm(msg)) return
      try {
        var method = chatMode === '1' ? 'DELETE' : 'POST'
        var path = '/web/chats/' + encodeURIComponent(chat.id) + (chatMode === '1' ? '?purge=1' : '/trash')
        await api(path, { method: method, body: method === 'POST' ? '{}' : undefined })
        if (activeChat === chat.id) {
          activeChat = null
          $('chatDetail').innerHTML = emptyDetail('还没有选中会话', '从左侧列表点一条，这里会显示完整对话、代码块与附件。')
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
      box.innerHTML = '<div class="empty">' + (chatMode === '1' ? '回收站为空' : '还没有会话') + '</div>'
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
      t.textContent = (c.pinned ? '📌 ' : '') + (c.title || '(无标题)')
      var m = document.createElement('div')
      m.className = 'm'
      m.innerHTML = '<span>' + dateText(c.updatedAt) + '</span><span>rev ' + c.rev + '</span>' +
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

  var openChat = async function (id) {
    activeChat = id
    renderChatList()
    var detail = $('chatDetail')
    detail.innerHTML = emptyDetail('加载中…', '')
    try {
      var data = await api('/web/chats/' + encodeURIComponent(id))
      var chat = data.chat
      var payload = chat.payload || {}
      var messages = Array.isArray(payload.messages) ? payload.messages : []
      var head = document.createElement('div')
      head.className = 'chat-detail-head'
      var title = document.createElement('div')
      title.className = 't'
      title.textContent = payload.title || chat.title || '(无标题)'
      head.appendChild(title)
      var spacer = document.createElement('div')
      spacer.style.flex = '1'
      head.appendChild(spacer)
      if (chat.deleted) {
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
            detail.innerHTML = emptyDetail('这条会话已彻底删除', '它不在回收站里，无法恢复。')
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
            detail.innerHTML = emptyDetail('已移入回收站', '可以在左侧切到「回收站」恢复或彻底删除。')
            toast('已移入回收站')
          } catch (e) { toast(e.message) }
        }
        head.appendChild(del)
      }
      var msgs = document.createElement('div')
      msgs.className = 'chat-msgs'
      if (!messages.length) {
        msgs.innerHTML = emptyDetail('这条会话没有消息', '可能导入时只有标题，或者内容为空。')
      } else {
        messages.forEach(function (m) {
          var isUser = m.role === 'user'
          var bubble = document.createElement('div')
          bubble.className = 'msg ' + (isUser ? 'user' : 'assistant')
          var role = document.createElement('div')
          role.className = 'role'
          role.textContent = isUser ? '用户' : '助手'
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
            renderMarkdown(textEl, body)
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
      detail.innerHTML = emptyDetail('加载失败', e.message)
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
    if ($('dsAsyncSec')) $('dsAsyncSec').value = Number(prefs.intervalSec) || 120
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
    $('dsQueue').textContent = dsQueue.length ? ('异步队列 ' + dsQueue.length + ' 个') : ''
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
        $('dsListHint').textContent = '远端 ' + (data.total || 0) + ' 条，可同步 ' + (data.syncable || 0) + ' 条；「本地没有」或「有更新」可一键选中。'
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
          intervalSec: Number($('dsAsyncSec').value) || 120,
        }),
      })
      dsAsyncLoaded = true
      if ($('dsAsyncEnabled')) $('dsAsyncEnabled').checked = Boolean(saved.enabled)
      if ($('dsAsyncSec')) $('dsAsyncSec').value = Number(saved.intervalSec) || 120
      toast(saved.enabled ? '异步拉取已开启' : '异步拉取已关闭')
    } catch (e) { toast(e.message) }
  }

  var dsPoll = function () {
    if (dsTimer) clearTimeout(dsTimer)
    dsTimer = setTimeout(async function () {
      if (!dsJob) return
      try {
        var job = await api('/api/v1/dsweb/pull/' + dsJob)
        var pct = job.total ? Math.round((job.done * 100) / job.total) : 0
        setText('dsProgressPct', pct + '%')
        if ($('dsFill')) $('dsFill').style.width = Math.min(100, pct) + '%'
        setText('dsProgressText',
          (job.phase === 'listing' ? '读取远端列表…' : ('拉取 ' + job.done + '/' + job.total)) +
          ' · 新增 ' + job.imported + ' / 合并 ' + job.merged + ' / 跳过 ' + job.skipped +
          ' / 附件 ' + job.files + ' / 失败 ' + job.failed)
        if (job.status === 'running') { dsPoll(); return }
        dsJob = ''
        if (job.status === 'done') {
          toast('拉取完成：新增 ' + job.imported + '，合并 ' + job.merged + '，附件 ' + job.files)
          await loadChats()
          void loadDsWeb()
          void loadDsLibrary(true)
        } else if (job.status === 'cancelled') {
          toast('任务已取消')
        } else {
          toast('拉取失败：' + (job.error || '未知错误'))
        }
        if ($('dsProgressWrap')) {
          setTimeout(function () { $('dsProgressWrap').classList.add('hidden') }, 2500)
        }
        dsQueue = []
        renderDsQueue()
      } catch (e) {
        dsJob = ''
        toast(e.message)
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
    if (scope === 'all' && !confirm('全量拉取该账号下的全部 ' + dsItems.length + ' 条会话？会话多时会持续较久。')) return
    try {
      var body = { account: dsAccountId, mode: $('dsMode').value }
      if (scope === 'all') body.all = true
      else if (scope === 'syncable') body.syncable = true
      else body.ids = ids
      var r = await api('/api/v1/dsweb/pull', { method: 'POST', body: JSON.stringify(body) })
      if (r.queued) {
        toast('已加入异步队列（第 ' + (r.position || 1) + ' 位）')
        await loadDsWeb()
        return
      }
      dsJob = r.job
      if ($('dsProgressWrap')) $('dsProgressWrap').classList.remove('hidden')
      setText('dsProgressText', r.paceSec ? ('已提交，按每 ' + r.paceSec + ' 秒一条排队…') : '已提交，等待远端响应…')
      setText('dsProgressPct', '0%')
      if ($('dsFill')) $('dsFill').style.width = '0%'
      dsPoll()
    } catch (e) { toast(e.message) }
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
      v.classList.toggle('hidden', v.getAttribute('data-view') !== name)
    })
    if (name === 'dashboard') { pollUsage(); loadSeries() }
    if (name === 'chats') { loadChats(); startWebLive() }
    if (name === 'devices') loadDevices()
    if (name === 'upstream') switchUpTab(upTab || 'configured')
    if (name === 'sync' && state) {
      setText('sChats', state.counts ? state.counts.chats : 0)
      setText('sTrash', state.counts ? state.counts.trash : 0)
      setText('sCursor', state.stats ? state.stats.cursor : 0)
      setText('sRetention', (state.retentionDays || 7) + ' 天')
      // 进入页面默认停在「数据存储」，并按当前分栏加载对应数据
      switchSyncTab(syncTab || 'storage')
    }
    if (name === 'profile' && state && state.user.isAdmin) { loadBackups(); loadAudit() }
  }

  var applyCollapsed = function (collapsed) {
    $('side').classList.toggle('collapsed', collapsed)
    $('collapser').textContent = collapsed ? '>' : '<'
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
      ? '彻底删除选中的 ' + ids.length + ' 条会话？不可恢复。'
      : '删除选中的 ' + ids.length + ' 条会话？可在回收站恢复。'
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
      $('clearTrashBtn').classList.toggle('hidden', chatMode !== '1')
      document.querySelectorAll('#chatSeg button').forEach(function (x) { x.classList.toggle('on', x === b) })
      activeChat = null
      $('chatDetail').innerHTML = emptyDetail('还没有选中会话', '从左侧列表点一条，这里会显示完整对话、代码块与附件。')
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
  $('clearTrashBtn').classList.toggle('hidden', chatMode !== '1')

  $('chatSearch').addEventListener('input', function () {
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
    $('dsAutoSave').onclick = function () { void saveDsSchedule() }
    $('dsAsyncSave').onclick = function () { void saveDsAsync() }
    $('dsCancel').onclick = function () { void cancelDsJob() }
  }

  if ($('czPlan')) {
    $('czPlan').onclick = function () { void loadCzPlan() }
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
  $('logout').onclick = async function () {
    try { await api('/web/logout', { method: 'POST', body: '{}' }) } catch (e) {}
    state = null; usage = null; series = null; await load()
  }
  document.querySelectorAll('#nav button').forEach(function (b) {
    b.onclick = function () { switchTab(b.getAttribute('data-tab')) }
  })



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
        var r = await addUpDsAccount(value, $('upDsLabel').value.trim())
        $('upDsToken').value = ''
        $('upDsLabel').value = ''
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
    var text = prompt('此操作会删除服务器上全部会话与附件，不可恢复。' +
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
    if (!confirm('清空回收站？其中的会话将被彻底删除，不可恢复。')) return
    try {
      var r = await api('/web/chats/trash', { method: 'DELETE' })
      toast('已清空 ' + r.count + ' 条')
      await load(); await loadChats()
    } catch (e) { toast(e.message) }
  }

  $('exportCalls').onclick = function () { exportLog('calls') }
  $('exportAudit').onclick = function () { exportLog('audit') }
  if ($('auditRefresh')) $('auditRefresh').onclick = function () { loadAudit(); toast('已刷新') }

  $('tokenPurge').onclick = async function () {
    if (!confirm('删除所有已吊销 / 已过期的设备令牌？')) return
    try {
      var r = await api('/api/v1/auth/tokens/purge', { method: 'POST', body: '{}' })
      await load(); toast('已删除 ' + r.count + ' 条')
    } catch (e) { toast(e.message) }
  }
  $('userAdd').onclick = async function () {
    try {
      await api('/api/v1/users', { method: 'POST', body: JSON.stringify({ username: $('nu').value, password: $('np').value }) })
      $('nu').value = ''; $('np').value = ''
      await load(); toast('已添加')
    } catch (e) { toast(e.message) }
  }
  $('backupCreate').onclick = async function () {
    var btn = $('backupCreate')
    var old = btn.textContent
    btn.disabled = true; btn.textContent = '备份中…'
    try {
      var r = await api('/api/v1/backups', { method: 'POST', body: '{}' })
      await loadBackups(); toast('备份完成 · ' + bytes(r.backup.size))
    } catch (e) { toast(e.message) } finally { btn.disabled = false; btn.textContent = old }
  }
  $('syncRefresh').onclick = async function () { await load(); toast('已刷新') }
  $('syncFull').onclick = async function () {
    if (!confirm('触发全量同步？各设备下次拉取会重新校验全部会话。')) return
    try {
      await api('/web/sync/full', { method: 'POST', body: '{}' })
      await load(); toast('已触发')
    } catch (e) { toast(e.message) }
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

/**
 * 浏览器半侧（DSH 客户端 bundle）。
 *
 * 形状由 `@deepseek-ai/dsh-client-modules` 决定：执行本文件只做一件事——
 * 向模块加载器注册一个 factory；`factory(require)` 返回一个 cordis 插件。
 * `require` 只认平台模块表（react / react-dom / @deepseek-ai/dsh-client-*），
 * 所以这里不写 import、不写 JSX，全部用 createElement。
 *
 * 数据全部来自宿主路由 `/dsh-skill-yuchen/*`；写操作（导入/命名/禁用/删除）一律转手给
 * 已注册的工具，面板不自己碰文件。
 */
window.__ModuleLoader__.load({
  id: 'dsh-skill-yuchen',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef } = React

    const ID = 'dsh-skill-yuchen'
    const KIND = 'skill-library'
    const ACCENT = '#5b7cfa'

    const SCOPE = {
      public: { label: '公共', color: '#5b7cfa' },
      toolbox: { label: '工作区', color: '#12a150' },
      session: { label: '对话', color: '#d99b0b' },
      builtin: { label: '内置', color: '#8b93a3' },
    }

    const CSS = `
.sl-root{--sl-accent:${ACCENT};--sl-line:color-mix(in srgb,currentColor 12%,transparent);--sl-soft:color-mix(in srgb,currentColor 6%,transparent);--sl-hover:color-mix(in srgb,currentColor 9%,transparent);--sl-muted:color-mix(in srgb,currentColor 62%,transparent);--sl-faint:color-mix(in srgb,currentColor 42%,transparent);
  display:flex;flex-direction:column;height:100%;min-height:0;padding:12px 12px 10px;font:inherit;color:inherit;font-size:12px;background-color:inherit}
.sl-head{display:flex;align-items:center;gap:7px}
.sl-dot{width:7px;height:7px;border-radius:99px;background:#12a150;flex:none}
.sl-title{font-weight:600;font-size:13px}
.sl-meta{margin-left:auto;font-size:10.5px;color:var(--sl-muted)}
.sl-btn{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 10px;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--sl-muted);font:inherit;font-size:11px;cursor:pointer;transition:background .12s,color .12s}
.sl-btn:hover{background:var(--sl-hover);color:inherit}
.sl-btn:disabled{opacity:.4;cursor:default;background:transparent}
.sl-seg{display:inline-flex;align-self:flex-start;gap:2px;padding:3px;border-radius:8px;background:var(--sl-soft);margin-top:10px;max-width:100%;overflow-x:auto}
.sl-seg button{flex:none;min-width:0;height:24px;border:0;background:none;font:inherit;font-size:11px;padding:0 11px;border-radius:6px;color:var(--sl-muted);cursor:pointer;white-space:nowrap;transition:background .12s,color .12s}
.sl-seg button:hover{color:inherit}
.sl-seg button[data-on="1"]{background:color-mix(in srgb,currentColor 11%,transparent);color:inherit;font-weight:600}
.sl-seg .n{font-size:10px;color:var(--sl-faint);margin-left:4px;font-variant-numeric:tabular-nums}
.sl-seg button[data-on="1"] .n{color:var(--sl-accent)}
.sl-search{margin:8px 0 2px}
.sl-search input{width:100%;height:28px;padding:0 9px;border-radius:6px;border:1px solid var(--sl-line);background:transparent;color:inherit;font:inherit;font-size:12px;outline:none}
.sl-search input:focus{border-color:var(--sl-accent);background:var(--sl-soft)}
.sl-picker{position:relative;display:inline-block;min-width:0}
.sl-picker-btn{display:inline-flex;align-items:center;gap:6px;height:26px;max-width:190px;padding:0 8px;border-radius:6px;border:1px solid var(--sl-line);background:transparent;color:inherit;font:inherit;font-size:11px;cursor:pointer}
.sl-picker-btn:hover{background:var(--sl-hover)}
.sl-picker-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sl-picker-caret{opacity:.45;font-size:9px;flex:none}
.sl-picker-backdrop{position:fixed;inset:0;z-index:60}
.sl-picker-menu{position:absolute;z-index:61;left:0;min-width:100%;max-width:280px;max-height:220px;overflow:auto;padding:4px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:#1b1e24;box-shadow:0 14px 34px rgba(0,0,0,.5)}
@media (prefers-color-scheme:light){.sl-picker-menu{background:#fff;border-color:rgba(0,0,0,.1)}}
.sl-picker-item{display:block;width:100%;text-align:left;padding:5px 8px;border:0;border-radius:5px;background:none;color:inherit;font:inherit;font-size:11.5px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sl-picker-item:hover{background:rgba(128,128,128,.18)}
.sl-picker-item.on{color:#5b7cfa;font-weight:600}
.sl-list{flex:1;min-height:0;overflow:auto;margin:0 -4px;padding:0 4px 6px;background-color:inherit}
.sl-group{display:flex;align-items:center;gap:5px;font-size:10px;letter-spacing:.02em;color:var(--sl-faint);padding:10px 4px 2px;position:sticky;top:0;background-color:inherit;-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);z-index:1}
.sl-group-t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sl-group .dot{width:5px;height:5px;border-radius:99px;opacity:.75}
.sl-group .c{margin-left:auto;color:var(--sl-faint);font-variant-numeric:tabular-nums}
.sl-card{position:relative;display:flex;gap:8px;padding:8px 34px 8px 8px;border-radius:10px;border:1px solid transparent}
.sl-card:hover{background:var(--sl-soft)}
.sl-card:focus-within{background:var(--sl-soft);border-color:var(--sl-line)}
.sl-card.batch{cursor:pointer}
.sl-card.batch.on{border-color:var(--sl-accent);background:color-mix(in srgb,var(--sl-accent) 10%,transparent)}
.sl-batch-box{flex:none;align-self:center;width:16px;height:16px;border-radius:5px;border:1.5px solid rgba(128,128,128,.5);display:grid;place-items:center;font-size:10px;line-height:1;color:transparent}
.sl-card.batch.on .sl-batch-box,.sl-trash-row.batch.on .sl-batch-box{background:var(--sl-accent);border-color:var(--sl-accent);color:#fff}
.sl-batch-count{font-size:11px;color:var(--sl-muted);font-variant-numeric:tabular-nums}
.sl-tile{width:26px;height:26px;border-radius:6px;display:grid;place-items:center;font-size:11px;font-weight:600;flex:none;margin-top:1px}
.sl-main{min-width:0;flex:1}
.sl-name{display:flex;gap:6px;align-items:baseline;min-width:0}
.sl-zh{font-weight:600;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sl-en{font-family:ui-monospace,Consolas,monospace;font-size:10.5px;color:var(--sl-faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sl-name.solo .sl-en{font-family:inherit;font-size:12.5px;font-weight:600;color:inherit}
.sl-desc{margin-top:2px;font-size:11.5px;line-height:1.5;color:var(--sl-muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.sl-tags{display:flex;gap:5px;margin-top:4px;flex-wrap:wrap}
.sl-pill{font-size:10px;line-height:16px;padding:0 6px;border-radius:99px;border:1px solid transparent;background:var(--sl-soft);color:var(--sl-muted)}
.sl-pill.warn{color:#d99b0b;background:color-mix(in srgb,#d99b0b 12%,transparent)}
.sl-more{position:absolute;right:4px;top:4px;opacity:0;transition:opacity .12s}
.sl-card:hover .sl-more,.sl-card:focus-within .sl-more,.sl-more.open{opacity:1}
.sl-more-btn{width:24px;height:24px;display:grid;place-items:center;padding:0;border:0;border-radius:6px;background:transparent;color:var(--sl-faint);font:inherit;font-size:15px;line-height:1;cursor:pointer;transition:background .12s,color .12s}
.sl-more-btn:hover{background:var(--sl-hover);color:inherit}
.sl-more-backdrop{position:fixed;inset:0;z-index:64}
.sl-more-menu{position:fixed;z-index:65;min-width:104px;padding:4px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:#1b1e24;box-shadow:0 14px 34px rgba(0,0,0,.5)}
@media (prefers-color-scheme:light){.sl-more-menu{background:#fff;border-color:rgba(0,0,0,.1)}}
.sl-more-item{display:block;width:100%;text-align:left;padding:6px 9px;border:0;border-radius:5px;background:none;color:inherit;font:inherit;font-size:11.5px;cursor:pointer;white-space:nowrap}
.sl-more-item:hover{background:rgba(128,128,128,.16)}
.sl-more-item.danger{color:#e5675c}
.sl-bar{display:flex;align-items:center;gap:6px;margin-top:8px;padding-bottom:8px;border-bottom:1px solid var(--sl-line)}
.sl-primary{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:26px;padding:0 12px;background:var(--sl-accent);color:#fff;border:0;border-radius:6px;font:inherit;font-size:11.5px;font-weight:600;cursor:pointer;transition:filter .12s}
.sl-primary:hover{filter:brightness(1.08)}
.sl-link{margin-left:auto;font-size:10.5px;color:var(--sl-muted);cursor:pointer;border:0;background:none;font-family:inherit}
.sl-link:hover{color:var(--sl-accent)}
.sl-link:disabled{opacity:.4;cursor:default}
.sl-empty{padding:36px 10px;text-align:center;color:var(--sl-muted);font-size:11.5px;line-height:1.7}
.sl-empty-t{font-size:12px}
.sl-empty-d{margin:6px auto 0;max-width:420px;font-size:11px;line-height:1.65;color:var(--sl-faint)}
.sl-scrim{position:fixed;inset:0;background:rgba(8,10,14,.45);display:grid;place-items:center;z-index:40}
.sl-sheet{width:min(380px,88vw);border-radius:10px;padding:16px;background:#1b1e24;color:#e8ebf1;border:1px solid rgba(255,255,255,.1);box-shadow:0 24px 60px rgba(0,0,0,.5);font-size:12px}
@media (prefers-color-scheme:light){.sl-sheet{background:#fff;color:#111;border-color:rgba(0,0,0,.08)}}
.sl-sheet h2{margin:0 0 2px;font-size:13.5px}
.sl-sheet p{margin:0 0 12px;font-size:11px;opacity:.62}
.sl-field{margin-bottom:10px}
.sl-field label{display:block;font-size:10.5px;opacity:.65;margin-bottom:4px}
.sl-field input{width:100%;height:28px;padding:0 8px;border-radius:6px;border:1px solid rgba(128,128,128,.24);background:transparent;color:inherit;font:inherit;font-size:12px;outline:none}
.sl-field input:focus{border-color:var(--sl-accent)}
.sl-field .sl-picker-btn{width:100%;height:28px;max-width:none;justify-content:space-between;font-size:12px}
.sl-sheet-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:14px}
.sl-move-list{display:flex;flex-direction:column;gap:6px;max-height:34vh;overflow:auto;margin:2px 0 4px}
.sl-move-opt{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;height:30px;border-radius:6px;border:1px solid rgba(128,128,128,.2);color:inherit;font-size:12px;text-align:left}
.sl-move-opt:hover{background:var(--sl-hover)}
.sl-move-opt.on{background:rgba(91,124,250,.14);border-color:rgba(91,124,250,.55)}
.sl-move-box{flex:none;width:14px;height:14px;border-radius:3px;border:1px solid rgba(128,128,128,.45);display:flex;align-items:center;justify-content:center;font-size:10px;line-height:1}
.sl-move-opt.on .sl-move-box{background:#5b7cfa;border-color:#5b7cfa;color:#fff}
.sl-move-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.sl-move-go{flex:none;font-size:10.5px;opacity:.55}
.sl-doc-sum{display:flex;align-items:center;gap:8px;font-size:11px;margin:0 0 8px;opacity:.8;flex-wrap:wrap}
.sl-doc-list{display:flex;flex-direction:column;gap:8px;max-height:44vh;overflow:auto;margin:2px 0 4px;padding-right:2px}
.sl-doc-row{border-left:2px solid var(--sl-line);padding:2px 0 2px 8px}
.sl-doc-row.select{cursor:pointer;padding:6px 8px;border-radius:0 7px 7px 0;transition:background .12s}
.sl-doc-row.select:hover{background:var(--sl-hover)}
.sl-doc-row.select.on{border-left-color:var(--sl-accent);background:var(--sl-soft)}
.sl-doc-row.select.disabled{opacity:.45;cursor:default}
.sl-doc-row.select.disabled:hover{background:none}
.sl-doc-row.select .sl-batch-box{width:15px;height:15px}
.sl-doc-row.select.on .sl-batch-box{background:var(--sl-accent);border-color:var(--sl-accent);color:#fff}
.sl-doc-row.error{border-left-color:#d92d20}
.sl-doc-row.warn{border-left-color:#d99b0b}
.sl-doc-row.info{border-left-color:#5b7cfa}
.sl-doc-top{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sl-doc-sev{font-size:10px;font-weight:600}
.sl-doc-row.error .sl-doc-sev{color:#e5675c}
.sl-doc-row.warn .sl-doc-sev{color:#d99b0b}
.sl-doc-row.info .sl-doc-sev{color:#5b7cfa}
.sl-doc-code{font-family:ui-monospace,Consolas,monospace;font-size:10px;opacity:.55}
.sl-doc-name{font-size:12px;font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sl-doc-msg{font-size:11px;opacity:.72;line-height:1.5;margin-top:1px}
.sl-doc-note{font-size:10.5px;opacity:.55;line-height:1.5;margin:0 0 6px}
.sl-doc-path{font-family:ui-monospace,Consolas,monospace;font-size:10px;opacity:.45;word-break:break-all;margin-top:1px}
.sl-diff-box{margin-top:4px}
.sl-diff-box summary{cursor:pointer;font-size:11px;opacity:.65;user-select:none}
.sl-diff{max-height:220px;overflow:auto;margin:5px 0 0;padding:6px 8px;border-radius:6px;background:var(--sl-soft);font-family:ui-monospace,Consolas,monospace;font-size:10.5px;line-height:1.55;white-space:pre-wrap;word-break:break-all}
.sl-diff-del{color:#d92d20;background:rgba(217,45,32,.07)}
.sl-diff-add{color:#067647;background:rgba(5,150,105,.08)}
.sl-doc-ok{font-size:12px;padding:14px 0 6px;text-align:center}
.sl-sheet.sl-doc-sheet{width:min(560px,94vw);max-height:min(680px,88vh);display:flex;flex-direction:column;overflow:hidden}
.sl-source{display:flex;gap:6px;align-items:stretch}
.sl-source input{flex:1;min-width:0;width:auto}
.sl-cand-src{font-family:ui-monospace,Consolas,monospace;font-size:11px;padding:6px 9px;border-radius:6px;background:var(--sl-soft);color:var(--sl-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:none}
.sl-sheet.sl-cand-sheet{max-height:min(600px,86vh);display:flex;flex-direction:column;overflow:hidden}
.sl-cand-field{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;margin-bottom:10px}
.sl-cand-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px}
.sl-cand-head-t{font-size:10.5px;opacity:.65}
.sl-cands{display:flex;flex-direction:column;gap:2px;flex:1 1 auto;min-height:0;max-height:34vh;overflow-y:auto;overscroll-behavior:contain;border:1px solid rgba(128,128,128,.2);border-radius:10px;padding:4px}
.sl-cand{display:flex;align-items:flex-start;gap:10px;width:100%;text-align:left;border:0;background:none;color:inherit;font:inherit;padding:8px 9px;border-radius:8px;cursor:pointer}
.sl-cand:hover{background:var(--sl-hover)}
.sl-cand.on{background:color-mix(in srgb,var(--sl-accent) 12%,transparent)}
.sl-cand.bad{opacity:.5;cursor:default}
.sl-cand-box{flex:none;width:16px;height:16px;margin-top:1px;border-radius:5px;border:1.5px solid rgba(128,128,128,.5);display:grid;place-items:center;font-size:10px;line-height:1;color:transparent}
.sl-cand.on .sl-cand-box{background:var(--sl-accent);border-color:var(--sl-accent);color:#fff}
.sl-cand-main{min-width:0;display:flex;flex-direction:column;gap:3px}
.sl-cand-name{font-size:12px;font-weight:600;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sl-cand-desc{font-size:11px;color:var(--sl-muted);line-height:1.55;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
.sl-scrim.sl-scrim-top{z-index:52}
.sl-sheet.sl-browse{width:min(560px,94vw);max-height:min(600px,86vh);display:flex;flex-direction:column;padding:14px 14px 12px}
.sl-browse-head{display:flex;align-items:baseline;gap:8px;margin-bottom:10px;min-width:0}
.sl-browse-head h2{margin:0;font-size:13.5px;flex:none}
.sl-browse-head p{margin:0;font-size:10.5px;opacity:.55;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sl-browse-count{margin-left:auto;flex:none;font-size:10px;opacity:.45;font-variant-numeric:tabular-nums}
.sl-browse-bar{display:flex;gap:6px;align-items:center;margin-bottom:8px}
.sl-browse-nav{width:26px;height:26px;flex:none;display:grid;place-items:center;padding:0;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--sl-muted);font:inherit;font-size:12px;line-height:1;cursor:pointer;transition:background .12s,color .12s}
.sl-browse-nav:hover:not(:disabled){background:var(--sl-hover);color:inherit}
.sl-browse-nav:disabled{opacity:.28;cursor:default}
.sl-browse-path{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,Consolas,monospace;font-size:11px;padding:5px 9px;border-radius:6px;background:var(--sl-soft);color:var(--sl-muted)}
.sl-browse-sec{display:flex;align-items:center;gap:8px;margin-bottom:8px;min-width:0}
.sl-browse-sec-t{flex:none;font-size:10px;opacity:.42;white-space:nowrap}
.sl-browse-shortcuts{display:flex;gap:4px;flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;flex:1;min-width:0;padding-bottom:1px}
.sl-browse-shortcuts::-webkit-scrollbar{display:none}
.sl-browse-chip{flex:none;font:inherit;font-size:10.5px;line-height:20px;padding:0 9px;border-radius:99px;border:1px solid transparent;background:var(--sl-soft);color:var(--sl-muted);cursor:pointer;white-space:nowrap;transition:background .12s,color .12s}
.sl-browse-chip:hover{background:var(--sl-hover);color:inherit}
.sl-browse-list{flex:1;min-height:120px;overflow:auto;overscroll-behavior:contain;border:1px solid var(--sl-line);border-radius:10px;padding:3px}
.sl-browse-row{display:grid;grid-template-columns:16px minmax(0,1fr) auto;align-items:center;gap:7px;height:28px;padding:0 6px;border-radius:6px}
.sl-browse-row:hover{background:var(--sl-hover)}
.sl-browse-row.on{background:color-mix(in srgb,var(--sl-accent) 14%,transparent);box-shadow:inset 2px 0 0 var(--sl-accent)}
.sl-browse-row.disabled{opacity:.55}
.sl-browse-ico{text-align:center;font-size:10px;opacity:.5;flex:none}
.sl-browse-row.dir .sl-browse-ico{color:var(--sl-accent);opacity:.8}
.sl-browse-row.dir{cursor:pointer}
.sl-browse-name{display:block;width:100%;text-align:left;border:0;background:none;color:inherit;font:inherit;font-size:11.5px;line-height:1.4;padding:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sl-browse-row.disabled .sl-browse-name{cursor:default;color:var(--sl-muted)}
.sl-browse-pick{flex:none;font:inherit;font-size:10px;height:20px;padding:0 8px;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--sl-muted);cursor:pointer;opacity:.55;transition:opacity .12s,background .12s,color .12s}
.sl-browse-row:hover .sl-browse-pick,.sl-browse-row:focus-within .sl-browse-pick,.sl-browse-row.on .sl-browse-pick{opacity:1}
.sl-browse-pick:hover{background:color-mix(in srgb,var(--sl-accent) 16%,transparent);color:var(--sl-accent)}
.sl-browse-empty{display:grid;place-items:center;flex:1;min-height:120px;padding:10px;text-align:center;font-size:11px;opacity:.55}
.sl-browse-foot{display:flex;align-items:center;gap:8px;margin-top:10px;padding-top:10px;border-top:1px solid var(--sl-line)}
.sl-browse-foot .hint{flex:1;min-width:0;font-size:10px;opacity:.42;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sl-primary:disabled{opacity:.4;cursor:default;filter:none}
.sl-trash-row{display:flex;gap:8px;align-items:center;padding:8px 0;border-top:1px solid var(--sl-line)}
.sl-trash-row .sl-en{white-space:normal;word-break:break-all}
.sl-trash-row.batch{cursor:pointer;border-radius:8px;padding:6px;border-top-color:transparent}
.sl-trash-row.batch:hover{background:var(--sl-hover)}
.sl-trash-row.batch.on{background:color-mix(in srgb,var(--sl-accent) 10%,transparent)}
.sl-trash-sheet{max-height:min(560px,86vh);display:flex;flex-direction:column;overflow:hidden}
.sl-trash-list{flex:1 1 auto;min-height:0;max-height:46vh;overflow-y:auto}
.sl-trash-group{padding:10px 4px 2px}
.sl-ws-group{display:flex;align-items:center;gap:6px;padding:10px 4px 3px 14px;font-size:10.5px;color:var(--sl-faint,#8a8f98)}
.sl-ws-name{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sl-toast{position:fixed;left:50%;bottom:26px;transform:translate(-50%,10px);background:#12161d;color:#fff;font-size:11.5px;padding:7px 12px;border-radius:8px;opacity:0;pointer-events:none;transition:all .18s;z-index:50;max-width:80vw}
.sl-toast[data-on="1"]{opacity:1;transform:translate(-50%,0)}
.sl-page{height:100%;min-height:0;display:flex;flex-direction:column;overflow:hidden;background-color:inherit}
.sl-page>.sl-root{max-width:860px;margin:0 auto;width:100%;height:100%;padding:18px 20px 14px}
.sl-root :focus-visible,.sl-sheet :focus-visible{outline:2px solid var(--sl-accent);outline-offset:1px}
`

    /**
     * 注入面板样式。
     * 注意必须**每次挂载都刷新** textContent：DSH 关开插件时页面不重载，
     * 只按 id 判"已注入就跳过"的话，样式会一直停在第一次挂载的版本，
     * 之后新加的类（比如禁用站分组）永远拿不到样式。
     */
    function ensureStyles() {
      if (typeof document === 'undefined') return
      const legacy = document.getElementById('dsh-skill-library-styles')
      if (legacy !== null) legacy.remove()
      let style = document.getElementById(`${ID}-styles`)
      if (style === null) {
        style = document.createElement('style')
        style.id = `${ID}-styles`
        document.head.appendChild(style)
      }
      if (style.textContent !== CSS) style.textContent = CSS
    }

    /**
     * 相对文档基址解析路由：DSH 的页面不走路径路由，基址就是站点根。
     * 注意要保留 search——只取 pathname 会把 `?cwd=` 丢掉（工作区技能一直查不到
     * 就是这么来的）。
     */
    function endpoint(path) {
      const relative = path.replace(/^\/+/, '')
      if (typeof document === 'undefined') return `/${relative}`
      const url = new URL(relative, document.baseURI)
      return `${url.pathname}${url.search}`
    }

    /**
     * 来源层 → 面板分组。
     * `bundled` 是随包分发的官方技能，既不是公共也不是工作区——它们对所有会话可见、
     * 但移不动（assertEditable 会拒绝），所以单独一组，并且不显示「禁用」。
     * 其余的 `custom`（customSkillDirs）也归到「内置」这组：同样不由本插件管理。
     */
    function scopeOf(source) {
      if (source === 'user-dsh' || source === 'user-agents') return 'public'
      if (source === 'project-dsh' || source === 'project-agents') return 'toolbox'
      if (source === 'runtime') return 'session'
      return 'builtin'
    }

    /** 不可搬迁/禁用的来源：只读展示。 */
    function isManaged(source) {
      return source === 'user-dsh' || source === 'user-agents' || source === 'project-dsh' || source === 'project-agents'
    }

    async function request(path, options = {}) {
      const response = await fetch(endpoint(path), {
        method: options.method ?? 'GET',
        headers: options.body === undefined ? { accept: 'application/json' } : { 'content-type': 'application/json' },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        // 生成中文介绍可能要等模型十几秒；关弹层时要能真正中断请求，不能把它丢在后台。
        signal: options.signal,
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok || body.ok !== true) {
        throw new Error(body.error ?? `HTTP ${response.status}`)
      }
      return body
    }

    function Tile(props) {
      const scope = SCOPE[props.scope] ?? SCOPE.public
      return h(
        'span',
        {
          className: 'sl-tile',
          style: { background: `color-mix(in srgb, ${scope.color} 18%, transparent)`, color: scope.color },
        },
        (props.name[0] ?? '?').toUpperCase(),
      )
    }

    function Card(props) {
      const skill = props.skill
      const managed = isManaged(skill.source)
      // bundled / custom 的文件不归本插件管，点了也只会被 assertEditable 拒掉，干脆不给
      const editable = skill.scope !== 'session' && managed
      // 批量模式下整卡变勾选：只有「能管理的」技能给勾选框，其余照旧
      const batchable = editable && props.batch === true
      // 三个行内操作收进「⋯」：一屏多张卡片时，三颗小按钮会一起冒出来抢视线。
      // 菜单用 fixed 定位（跟着按钮的 rect 算），否则会被 .sl-list 的 overflow 裁掉。
      const [menu, setMenu] = useState(null)
      // 「公共 / 工作区」已经由分组标题说过了，卡片上不再重复；这里只留额外信息
      const tags = [
        skill.source === 'custom' ? h('span', { key: 'custom', className: 'sl-pill' }, '自定义') : null,
        skill.modelInvocable ? null : h('span', { key: 'invoke', className: 'sl-pill warn' }, '模型不可主动调用'),
        skill.descriptionStatus === 'stale'
          ? h('span', { key: 'desc-stale', className: 'sl-pill warn' }, '介绍待更新')
          : null,
        skill.descriptionStatus === 'failed'
          ? h('span', { key: 'desc-failed', className: 'sl-pill warn' }, '上次生成失败')
          : null,
      ].filter(Boolean)
      const actions = [
        { key: 'i18n', label: '命名', run: () => props.onI18n(skill) },
        ['missing', 'stale', 'failed'].includes(skill.descriptionStatus)
          ? { key: 'describe', label: '补全介绍', run: () => props.onAudit(skill) }
          : null,
        editable
          ? {
              key: 'move',
              label: '移动 / 复制…',
              run: () => props.onMove(skill),
            }
          : null,
        editable ? { key: 'delete', label: '删除', danger: true, run: () => props.onDelete(skill) } : null,
        editable ? { key: 'disable', label: '禁用', run: () => props.onDisable(skill) } : null,
      ].filter((item) => item !== null)
      return h(
        'div',
        {
          className: `sl-card${batchable ? ' batch' : ''}${props.picked === true ? ' on' : ''}`,
          tabIndex: 0,
          onClick: batchable ? props.onToggle : undefined,
          onKeyDown: batchable
            ? (event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return
                event.preventDefault()
                props.onToggle()
              }
            : undefined,
        },
        batchable ? h('span', { className: 'sl-batch-box' }, props.picked === true ? '✓' : '') : null,
        h(Tile, { name: skill.name, scope: skill.scope }),
        h(
          'div',
          { className: 'sl-main' },
          h(
            'div',
            // 没有昵称时，英文名就是主标题：不要再用等宽小字当次要信息排
            { className: `sl-name${skill.displayName ? '' : ' solo'}` },
            skill.displayName ? h('span', { className: 'sl-zh' }, skill.displayName) : null,
            h('span', { className: 'sl-en' }, skill.name),
          ),
          h('div', { className: 'sl-desc' }, skill.displayDescription ?? skill.description),
          tags.length === 0 ? null : h('div', { className: 'sl-tags' }, ...tags),
        ),
        batchable
          ? null
          : h(
              'div',
              { className: `sl-more${menu === null ? '' : ' open'}` },
              h(
                'button',
                {
                  className: 'sl-more-btn',
                  title: '更多操作',
                  'aria-haspopup': 'menu',
                  'aria-expanded': menu === null ? 'false' : 'true',
                  onClick: (event) => {
                    event.stopPropagation()
                    // 以整张卡片为锚，菜单落在卡片下方而不是压在卡片右下角上
                    const anchor = event.currentTarget.closest('.sl-card') ?? event.currentTarget
                    const rect = anchor.getBoundingClientRect()
                    const below = rect.bottom + 6
                    // 贴着窗口底部的卡片往上翻，否则菜单会被视口切掉
                    const menuHeight = 36 * actions.length + 10
                    const top = below + menuHeight > window.innerHeight ? Math.max(8, rect.top - menuHeight - 6) : below
                    setMenu({ top, left: Math.max(8, Math.min(window.innerWidth - 124, rect.right - 116)) })
                  },
                },
                '⋯',
              ),
              menu === null ? null : h('div', { className: 'sl-more-backdrop', onClick: () => setMenu(null) }),
              menu === null
                ? null
                : h(
                    'div',
                    { className: 'sl-more-menu', role: 'menu', style: { top: menu.top, left: menu.left } },
                    ...actions.map((item) =>
                      h(
                        'button',
                        {
                          key: item.key,
                          role: 'menuitem',
                          className: `sl-more-item${item.danger ? ' danger' : ''}`,
                          onClick: () => {
                            setMenu(null)
                            item.run()
                          },
                        },
                        item.label,
                      ),
                    ),
                  ),
            ),
      )
    }

    /**
     * 自绘下拉。原生 `<select>` 的弹层用系统配色（Windows 上是白底），
     * 而面板文字是继承来的浅色，弹出来就是白底白字——所以这里自己画。
     */
    function Picker(props) {
      const [open, setOpen] = useState(false)
      const current = props.options.find((option) => option.value === props.value) ?? props.options[0]
      return h(
        'div',
        { className: 'sl-picker' },
        h(
          'button',
          {
            type: 'button',
            className: 'sl-picker-btn',
            title: current?.label ?? '',
            onClick: () => setOpen((value) => !value),
          },
          h('span', { className: 'sl-picker-label' }, current?.label ?? ''),
          h('span', { className: 'sl-picker-caret' }, '▾'),
        ),
        open ? h('div', { className: 'sl-picker-backdrop', onClick: () => setOpen(false) }) : null,
        open
          ? h(
              'div',
              {
                className: 'sl-picker-menu',
                style: props.up === true ? { bottom: 'calc(100% + 4px)' } : { top: 'calc(100% + 4px)' },
              },
              ...props.options.map((option) =>
                h(
                  'button',
                  {
                    key: option.value,
                    type: 'button',
                    className: `sl-picker-item${option.value === props.value ? ' on' : ''}`,
                    onClick: () => {
                      props.onChange(option.value)
                      setOpen(false)
                    },
                  },
                  option.label,
                ),
              ),
            )
          : null,
      )
    }

    /** 导入弹层的空态。候选选择是同一个弹层的第二屏，不另开一层。 */
    function closedSheet() {
      return { open: false, source: '', target: 'public', conflict: '', busy: false, candidates: [], picked: [], error: '' }
    }

    function Sheet(props) {
      if (props.open !== true) return null
      const candidates = props.candidates ?? []
      const picked = props.picked ?? []
      // 第二屏：包里有多个技能时，先让用户勾选，再带 names 回一次 /import
      const choosing = candidates.length > 0
      const validNames = candidates.filter((item) => item.valid !== false).map((item) => item.name)
      const allPicked = validNames.length > 0 && validNames.every((name) => picked.includes(name))
      return h(
        'div',
        { className: 'sl-scrim', onClick: (event) => event.target === event.currentTarget && props.onClose() },
        h(
          'div',
          { className: choosing ? 'sl-sheet sl-cand-sheet' : 'sl-sheet' },
          h('h2', null, choosing ? '选择要导入的技能' : '导入技能'),
          h(
            'p',
            null,
            choosing
              ? `包里找到 ${candidates.length} 个技能，勾选要导入的；一个都不勾就什么都不写。`
              : '目录、.zip、单个 .md 都行；包里有多个技能时会先让你勾选。',
          ),
          choosing
            ? h('div', { className: 'sl-cand-src', title: props.source }, props.source)
            : h(
                'div',
                { className: 'sl-field' },
                h('label', null, '来源路径'),
                h(
                  'div',
                  { className: 'sl-source' },
                  h('input', {
                    value: props.source,
                    placeholder: 'D:\\Downloads\\my-skill.zip',
                    onInput: (event) => props.onSource(event.target.value),
                    onKeyDown: (event) => event.key === 'Enter' && props.onSubmit(),
                  }),
                  h('button', { className: 'sl-btn', onClick: props.onBrowse }, '浏览…'),
                ),
              ),
          h(
            'div',
            { className: 'sl-field' },
            h('label', null, '装到哪里'),
            h(Picker, {
              value: props.target,
              options: [
                { value: 'public', label: '公共 · 跨项目' },
                ...props.workspaces.map((workspace) => ({
                  value: `ws:${workspace.path}`,
                  label: `工作区 · ${workspace.title}`,
                })),
              ],
              onChange: props.onTarget,
            }),
            props.workspaces.length === 0
              ? h('div', { style: { fontSize: 10.5, opacity: 0.6, marginTop: 4 } }, '还没有工作区：在 DSH 左侧建一个项目后会出现在这里')
              : null,
          ),
          choosing
            ? h(
                'div',
                { className: 'sl-field sl-cand-field' },
                h(
                  'div',
                  { className: 'sl-cand-head' },
                  h('span', { className: 'sl-cand-head-t' }, `技能（已选 ${picked.length} / ${validNames.length}）`),
                  h(
                    'button',
                    {
                      className: 'sl-btn',
                      onClick: () => props.onPickAll(allPicked ? [] : validNames),
                    },
                    allPicked ? '全不选' : '全选',
                  ),
                ),
                h(
                  'div',
                  { className: 'sl-cands' },
                  ...candidates.map((item) =>
                    h(
                      'button',
                      {
                        key: `${item.dir ?? ''}:${item.name}`,
                        type: 'button',
                        disabled: item.valid === false,
                        className: `sl-cand${picked.includes(item.name) ? ' on' : ''}${item.valid === false ? ' bad' : ''}`,
                        title: item.error ?? item.description ?? '',
                        onClick: () => props.onPick(item.name),
                      },
                      h('span', { className: 'sl-cand-box' }, '✓'),
                      h(
                        'div',
                        { className: 'sl-cand-main' },
                        h('span', { className: 'sl-cand-name' }, item.name || '（名字读不出）'),
                        h(
                          'span',
                          { className: 'sl-cand-desc' },
                          item.valid === false ? (item.error ?? '名字不合法，不能导入') : (item.description ?? ''),
                        ),
                      ),
                    ),
                  ),
                ),
              )
            : h(
                'div',
                { className: 'sl-field' },
                h('label', null, '同名技能怎么处理'),
                h(Picker, {
                  value: props.conflict,
                  options: [
                    { value: '', label: '先报错，让我看一眼' },
                    { value: 'rename', label: '改名导入，保留旧的' },
                    { value: 'skip', label: '跳过同名' },
                    { value: 'overwrite', label: '覆盖，旧版进禁用站' },
                  ],
                  onChange: props.onConflict,
                }),
              ),
          props.error === ''
            ? null
            : h('div', { style: { color: '#e5675c', fontSize: 11, marginTop: 4, wordBreak: 'break-all' } }, props.error),
          h(
            'div',
            { className: 'sl-sheet-actions' },
            choosing
              ? h('button', { className: 'sl-btn', style: { marginRight: 'auto' }, onClick: props.onBack }, '上一步')
              : null,
            h('button', { className: 'sl-btn', onClick: props.onClose }, '取消'),
            choosing
              ? h(
                  'button',
                  { className: 'sl-primary', disabled: picked.length === 0, onClick: props.onConfirm },
                  props.busy ? '导入中…' : `导入选中 ${picked.length} 个`,
                )
              : h('button', { className: 'sl-primary', onClick: props.onSubmit }, props.busy ? '导入中…' : '开始导入'),
          ),
        ),
      )
    }

    /**
     * 文件浏览器：宿主侧只读列目录，选中后把绝对路径回填到「来源路径」。
     * Electron 的 <input type="file"> 拿不到磁盘绝对路径（skill_import 要的是路径，
     * 而且要能选整棵目录），所以走 /browse 自己在面板里逐级点选。
     */
    function BrowseSheet(props) {
      if (props.open !== true) return null
      const entries = props.entries ?? []
      const shortcuts = props.shortcuts ?? []
      const workspaces = props.workspaces ?? []
      const rows = entries.map((entry) => {
        const enabled = entry.selectable === true
        const isDir = entry.kind === 'dir'
        return h(
          'div',
          {
            key: entry.path,
            className: `sl-browse-row ${isDir ? 'dir' : 'file'}${enabled ? '' : ' disabled'}${props.selected === entry.path ? ' on' : ''}`,
            title: entry.path,
            // 目录整行可点：进目录是最常做的事，不必去够右边那个小按钮
            onClick: enabled && isDir ? () => props.onEnter(entry.path) : undefined,
          },
          h('span', { className: 'sl-browse-ico' }, isDir ? '▸' : '·'),
          h(
            'button',
            {
              className: 'sl-browse-name',
              disabled: !enabled,
              onClick: enabled
                ? (event) => {
                    event.stopPropagation()
                    if (isDir) props.onEnter(entry.path)
                    else props.onPick(entry.path)
                  }
                : undefined,
            },
            entry.name,
          ),
          enabled
            ? h(
                'button',
                {
                  className: 'sl-browse-pick',
                  onClick: (event) => {
                    event.stopPropagation()
                    props.onPick(entry.path)
                  },
                },
                '选择',
              )
            : null,
        )
      })
      const nav = (label, title, onClick, disabled) =>
        h('button', { className: 'sl-browse-nav', title, 'aria-label': title, disabled, onClick }, label)
      return h(
        'div',
        {
          className: 'sl-scrim sl-scrim-top',
          onClick: (event) => event.target === event.currentTarget && props.onClose(),
        },
        h(
          'div',
          { className: 'sl-sheet sl-browse' },
          h(
            'div',
            { className: 'sl-browse-head' },
            h('h2', null, '浏览文件'),
            h('p', null, '点目录名进入；右侧「选择」把该目录或 .zip / .md 填回来源路径'),
            h('span', { className: 'sl-browse-count' }, `${entries.length} 项`),
          ),
          h(
            'div',
            { className: 'sl-browse-bar' },
            nav('↑', '上级目录', () => props.onEnter(props.parent), props.parent === null || props.parent === undefined),
            h('div', { className: 'sl-browse-path', title: props.path }, props.path || '…'),
            nav('↻', '刷新', props.onRefresh, false),
          ),
          h(
            'div',
            { className: 'sl-browse-sec' },
            h('span', { className: 'sl-browse-sec-t' }, '快捷'),
            h(
              'div',
              { className: 'sl-browse-shortcuts' },
              ...shortcuts.map((item) =>
                h(
                  'button',
                  { key: item.path, className: 'sl-browse-chip', title: item.path, onClick: () => props.onEnter(item.path) },
                  item.label,
                ),
              ),
              workspaces.length === 0
                ? null
                : h('span', { key: 'ws-sep', className: 'sl-browse-sec-t', style: { marginLeft: '4px' } }, '工作区'),
              ...workspaces.map((item) =>
                h(
                  'button',
                  { key: item.path, className: 'sl-browse-chip', title: item.path, onClick: () => props.onEnter(item.path) },
                  item.title,
                ),
              ),
            ),
          ),
          props.phase === 'error'
            ? h('div', { className: 'sl-browse-empty', style: { color: '#e5675c' } }, props.error || '读取失败')
            : props.phase === 'loading'
              ? h('div', { className: 'sl-browse-empty' }, '正在读取…')
              : rows.length === 0
                ? h('div', { className: 'sl-browse-empty' }, '这个目录里没有可用的目录或文件')
                : h('div', { className: 'sl-browse-list' }, rows),
          h(
            'div',
            { className: 'sl-browse-foot' },
            h(
              'button',
              {
                className: 'sl-primary',
                disabled: props.phase !== 'ok' || props.path === '',
                onClick: () => props.onPick(props.path),
              },
              '选择当前目录',
            ),
            h('span', { className: 'hint' }, props.path || ''),
            h('button', { className: 'sl-btn', onClick: props.onClose }, '取消'),
          ),
        ),
      )
    }

    /** 禁用站：禁用的技能在这里，可整棵搬回原路径；批量模式可多选恢复或彻底删除。 */
    function TrashSheet(props) {
      if (props.open !== true) return null
      const batchMode = props.batch === true
      let body
      if (props.phase === 'loading') {
        body = h('div', { style: { opacity: 0.6, padding: '10px 0' } }, '正在读取…')
      } else if (props.phase === 'error') {
        body = h('div', { style: { color: '#e5675c', padding: '10px 0', wordBreak: 'break-all' } }, props.error)
      } else if (props.items.length === 0) {
        body = h('div', { style: { opacity: 0.6, padding: '14px 0' } }, '禁用站是空的。禁用的技能会出现在这里，随时能恢复。')
      } else {
        const workspaces = props.workspaces ?? []
        const pathKey = (value) => String(value ?? '').replace(/[\\/]+/gu, '/').replace(/\/+$/u, '').toLowerCase()
        // cwd 是项目根（服务端已把 `…/.dsh/skills/<名字>` 截到项目根）；先拿工作区列表对名字，对不上才退回路径末段
        const wsTitleOf = (cwd) => {
          const key = pathKey(cwd)
          const ws = key === '' ? undefined : workspaces.find((entry) => pathKey(entry.path) === key)
          if (ws?.title) return ws.title
          const segments = String(cwd ?? '').split(/[\\/]/u).filter(Boolean)
          return segments.length > 0 ? segments[segments.length - 1] : '未命名工作区'
        }
        const publicItems = props.items.filter((item) => item.scope === 'public')
        const toolboxItems = props.items.filter((item) => item.scope !== 'public')
        // 工作区段内再按 cwd 分小组，小组顺序与条目顺序一致（保持 /trash 返回顺序）
        const wsOrder = []
        const byCwd = new Map()
        for (const item of toolboxItems) {
          const cwd = item.cwd ?? ''
          if (!byCwd.has(cwd)) {
            byCwd.set(cwd, [])
            wsOrder.push(cwd)
          }
          byCwd.get(cwd).push(item)
        }
        const rowOf = (item) => {
          const on = (props.picked ?? []).includes(item.id)
          return h(
            'div',
            {
              key: item.id,
              className: `sl-trash-row${batchMode ? ' batch' : ''}${on ? ' on' : ''}`,
              onClick: batchMode ? () => props.onToggle(item.id) : undefined,
            },
            batchMode ? h('span', { className: 'sl-batch-box' }, on ? '✓' : '') : null,
            h(
              'div',
              { style: { minWidth: 0, flex: 1 } },
              h('div', { className: 'sl-zh' }, item.name),
              h('div', { className: 'sl-en' }, item.origin ?? '（无索引，无法恢复）'),
            ),
            batchMode || item.origin === null
              ? null
              : h('button', { className: 'sl-btn', onClick: () => props.onRestore(item) }, '恢复'),
          )
        }
        const groupHead = (label, color, count) =>
          h(
            'div',
            { className: 'sl-group sl-trash-group' },
            h('span', { className: 'dot', style: { background: color } }),
            h('span', { className: 'sl-group-t', title: label }, label),
            h('span', { className: 'c' }, count),
          )
        body = h(
          'div',
          { className: 'sl-trash-list' },
          publicItems.length === 0 ? null : groupHead('公共', SCOPE.public.color, publicItems.length),
          ...publicItems.map(rowOf),
          toolboxItems.length === 0 ? null : groupHead('工作区', SCOPE.toolbox.color, toolboxItems.length),
          ...wsOrder.flatMap((cwd) => [
            h(
              'div',
              { key: `ws:${cwd}`, className: 'sl-ws-group', title: cwd || undefined },
              h('span', { className: 'sl-ws-name' }, wsTitleOf(cwd)),
            ),
            ...byCwd.get(cwd).map(rowOf),
          ]),
        )
      }
      return h(
        'div',
        { className: 'sl-scrim', onClick: (event) => event.target === event.currentTarget && props.onClose() },
        h(
          'div',
          { className: 'sl-sheet sl-trash-sheet' },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8 } },
            h('h2', { style: { margin: 0 } }, '禁用站'),
            batchMode
              ? [
                  h('span', { key: 'count', className: 'sl-batch-count' }, `已选 ${(props.picked ?? []).length}`),
                  h(
                    'button',
                    { key: 'all', className: 'sl-btn', onClick: props.onToggleAll },
                    props.allPicked === true ? '全不选' : '全选',
                  ),
                  h(
                    'button',
                    {
                      key: 'restore',
                      className: 'sl-btn',
                      disabled: (props.picked ?? []).length === 0 || props.busy === true,
                      onClick: props.onBatchRestore,
                    },
                    props.busy === true ? '处理中…' : '恢复',
                  ),
                  h(
                    'button',
                    {
                      key: 'delete',
                      className: 'sl-btn',
                      style: { color: '#e5675c' },
                      disabled: (props.picked ?? []).length === 0 || props.busy === true,
                      onClick: props.onBatchDelete,
                    },
                    '删除',
                  ),
                  h('button', { key: 'cancel', className: 'sl-btn', style: { marginLeft: 'auto' }, onClick: props.onCancelBatch }, '取消'),
                ]
              : [
                  h(
                    'button',
                    { key: 'batch', className: 'sl-btn', disabled: props.items.length === 0, onClick: props.onStartBatch },
                    '多选',
                  ),
                  h('button', { key: 'close', className: 'sl-btn', style: { marginLeft: 'auto' }, onClick: props.onClose }, '关闭'),
                ],
          ),
          h('p', { style: { margin: '6px 0 4px' } }, '恢复会把技能整棵搬回原来的位置，目标被占用时会拒绝。'),
          body,
        ),
      )
    }

    /** 删除确认：永久删除不可恢复，必须再弹一层确认，不依赖 window.confirm。 */
    function DeleteSheet(props) {
      if (props.open !== true || props.skill === null) return null
      const label = props.skill.displayName ?? props.skill.name
      return h(
        'div',
        { className: 'sl-scrim', onClick: (event) => event.target === event.currentTarget && props.onClose() },
        h(
          'div',
          { className: 'sl-sheet' },
          h('h2', null, '确认删除'),
          h('p', null, `${label}（${props.skill.name}）`),
          h(
            'p',
            { style: { opacity: 1, lineHeight: 1.6, margin: '0 0 6px' } },
            '删除后技能文件、介绍和它的自动优化备份都会被彻底移除，无法恢复，也不会进入禁用站。只想暂时停用请用「禁用」。',
          ),
          props.error === ''
            ? null
            : h('div', { style: { color: '#e5675c', fontSize: 11, marginTop: 4, wordBreak: 'break-all' } }, props.error),
          h(
            'div',
            { className: 'sl-sheet-actions' },
            h('button', { className: 'sl-btn', onClick: props.onClose }, '取消'),
            h(
              'button',
              { className: 'sl-primary', style: { background: '#d92d20' }, onClick: props.onConfirm },
              props.busy ? '删除中…' : '确认删除',
            ),
          ),
        ),
      )
    }

    /** 禁用确认：可恢复的操作，也不能依赖 window.confirm（宿主 webview 里不弹）。 */
    function DisableSheet(props) {
      if (props.open !== true || props.skill === null) return null
      const label = props.skill.displayName ?? props.skill.name
      return h(
        'div',
        { className: 'sl-scrim', onClick: (event) => event.target === event.currentTarget && props.onClose() },
        h(
          'div',
          { className: 'sl-sheet' },
          h('h2', null, '确认禁用'),
          h('p', null, `${label}（${props.skill.name}）`),
          h(
            'p',
            { style: { opacity: 1, lineHeight: 1.6, margin: '0 0 6px' } },
            '禁用会把技能整棵移进禁用站，官方立刻停止加载它；随时能在禁用站里恢复，不会丢文件。',
          ),
          props.error === ''
            ? null
            : h('div', { style: { color: '#e5675c', fontSize: 11, marginTop: 4, wordBreak: 'break-all' } }, props.error),
          h(
            'div',
            { className: 'sl-sheet-actions' },
            h('button', { className: 'sl-btn', onClick: props.onClose }, '取消'),
            h('button', { className: 'sl-primary', onClick: props.onConfirm }, props.busy ? '禁用中…' : '确认禁用'),
          ),
        ),
      )
    }

    /**
     * 移动 / 复制技能：公共 ↔ 工作区、工作区 ↔ 其他工作区。
     * 目标列成复选框：只勾一个且跨作用域＝移动（原位置不再保留）；
     * 勾多个（或勾的是同一作用域里的另一个项目）＝复制，每处各留一份。
     */
    function MoveSheet(props) {
      if (props.open !== true || props.skill === null) return null
      const label = props.skill.displayName ?? props.skill.name
      const targets = props.targets ?? []
      const picked = props.picked ?? []
      const keyOf = (target) => `${target.scope}:${target.cwd}`
      const pickedTargets = targets.filter((target) => picked.includes(keyOf(target)))
      const single = pickedTargets.length === 1 ? pickedTargets[0] : null
      const moving = single !== null && single.scope !== props.skill.scope
      const action = props.busy
        ? moving
          ? '移动中…'
          : '复制中…'
        : pickedTargets.length === 0
          ? '先勾选目标'
          : moving
            ? '移动到这里'
            : `复制到 ${pickedTargets.length} 处`
      return h(
        'div',
        { className: 'sl-scrim', onClick: (event) => event.target === event.currentTarget && props.onClose() },
        h(
          'div',
          { className: 'sl-sheet' },
          h('h2', null, '移动 / 复制技能'),
          h('p', null, `${label}（${props.skill.name}）· 现在：${props.skill.scope === 'public' ? '公共' : '工作区'}`),
          h(
            'p',
            { style: { opacity: 1, lineHeight: 1.6, margin: '0 0 6px' } },
            '勾一个 = 移动，原位置不再保留；勾多个 = 复制，每处各留一份、原位置不动。搬进工作区后只有那个项目的会话能看到它，公共则所有会话可见；目标已有同名技能时那一项会被拒绝。',
          ),
          h(
            'div',
            { className: 'sl-move-list' },
            ...targets.map((target) => {
              const on = picked.includes(keyOf(target))
              return h(
                'button',
                {
                  key: keyOf(target),
                  className: `sl-btn sl-move-opt${on ? ' on' : ''}`,
                  disabled: props.busy,
                  onClick: () => props.onToggle(target),
                },
                h('span', { className: 'sl-move-box' }, on ? '✓' : ''),
                h('span', { className: 'sl-move-name', style: { flex: 1 } }, target.label),
                h('span', { className: 'sl-move-go' }, target.scope === 'public' ? '所有会话' : '仅这个项目'),
              )
            }),
          ),
          props.error === ''
            ? null
            : h('div', { style: { color: '#e5675c', fontSize: 11, marginTop: 4, wordBreak: 'break-all' } }, props.error),
          h(
            'div',
            { className: 'sl-sheet-actions' },
            h('button', { className: 'sl-btn', onClick: props.onClose }, props.busy ? '处理中…' : '取消'),
            h(
              'button',
              {
                className: 'sl-primary',
                disabled: props.busy || pickedTargets.length === 0,
                onClick: props.onSubmit,
              },
              action,
            ),
          ),
        ),
      )
    }

    /**
     * 检测结果弹层：只读报告，不修文件。
     * 分组按 severity 显示，路径用等宽小字——用户真正要复制的是它。
     */
    function DoctorSheet(props) {
      if (props.open !== true) return null
      const data = props.data
      const issues = data?.issues ?? []
      const duplicates = data?.duplicates ?? []
      // 检测里能自动处理的（正文过大 / BOM）都收进左下角入口；按路径去重。
      // 同一技能同时命中两项时，优先保留正文过大的提示，名字缺了再补。
      const optimizeItems = []
      const optimizeByPath = new Map()
      for (const row of issues) {
        if (row.code !== 'body-too-large' && row.code !== 'bom') continue
        if (typeof row.path !== 'string' || row.path === '') continue
        const existing = optimizeByPath.get(row.path)
        if (existing !== undefined) {
          if (existing.name === '' && typeof row.name === 'string') existing.name = row.name
          if (row.code === 'body-too-large') existing.message = typeof row.message === 'string' ? row.message : ''
          continue
        }
        const item = {
          path: row.path,
          name: typeof row.name === 'string' ? row.name : '',
          message: typeof row.message === 'string' ? row.message : '',
        }
        optimizeByPath.set(row.path, item)
        optimizeItems.push(item)
      }
      const sevText = { error: '错误', warn: '警告', info: '提示' }
      let content
      if (props.phase === 'loading') {
        content = h('div', { className: 'sl-empty' }, '正在检查…')
      } else if (props.phase === 'error') {
        content = h(
          'div',
          { className: 'sl-empty' },
          h('div', null, '检测失败：'),
          h('div', { style: { opacity: 0.7, wordBreak: 'break-all' } }, props.error),
        )
      } else if (issues.length === 0 && duplicates.length === 0) {
        content = h(
          'div',
          { className: 'sl-doc-ok' },
          h('div', null, '检测通过，没有发现问题'),
          h('div', { style: { fontSize: 11, opacity: 0.6, marginTop: 4 } }, `扫描 ${data?.scanned?.length ?? 0} 个技能根目录`),
        )
      } else {
        content = [
          h(
            'p',
            { key: 'sum', className: 'sl-doc-sum' },
            h('span', null, `${data?.errors ?? 0} 错误`),
            h('span', null, `${data?.warnings ?? 0} 警告`),
            h('span', null, `${data?.infos ?? 0} 提示`),
            h('span', { style: { opacity: 0.6 } }, `· 扫描 ${data?.scanned?.length ?? 0} 个技能根目录`),
          ),
          h(
            'div',
            { key: 'list', className: 'sl-doc-list' },
            ...issues.map((row, index) => {
              return h(
                'div',
                { key: `i${index}`, className: `sl-doc-row ${row.severity}` },
                h(
                  'div',
                  { className: 'sl-doc-top' },
                  h('span', { className: 'sl-doc-sev' }, sevText[row.severity] ?? row.severity),
                  h('span', { className: 'sl-doc-code' }, row.code),
                  h('span', { className: 'sl-doc-name' }, row.name),
                ),
                h('div', { className: 'sl-doc-msg' }, row.message),
                h('div', { className: 'sl-doc-path' }, row.path),
              )
            }),
            ...duplicates.map((dup, index) =>
              h(
                'div',
                { key: `d${index}`, className: 'sl-doc-row warn' },
                h(
                  'div',
                  { className: 'sl-doc-top' },
                  h('span', { className: 'sl-doc-sev' }, '同名'),
                  h('span', { className: 'sl-doc-name' }, dup.name),
                ),
                h('div', { className: 'sl-doc-msg' }, `生效：${dup.effective ?? (data?.registryChecked === false ? '（面板未对照注册表）' : '（注册表里没有，可能全被丢弃）')}`),
                ...dup.paths.map((path) => h('div', { key: path, className: 'sl-doc-path' }, path)),
              ),
            ),
          ),
        ]
      }
      return h(
        'div',
        { className: 'sl-scrim', onClick: (event) => event.target === event.currentTarget && props.onClose() },
        h(
          'div',
          { className: 'sl-sheet sl-doc-sheet' },
          h('h2', null, '技能检测'),
          h(
            'p',
            { style: { margin: '2px 0 8px' } },
            '只读检查，不会修改任何文件。',
          ),
          h(
            'p',
            { className: 'sl-doc-note' },
            '检查项：缺少 SKILL.md、frontmatter 格式错误、name 不合规、描述为空或缺失、正文重复标题/空章节、引用的相对文件不存在、正文过大、软链接、同名技能互相遮蔽，以及插件自身残留的昵称记录、禁用站索引和锁文件。',
          ),
          data?.registryChecked === false
            ? h(
                'p',
                { className: 'sl-doc-note' },
                '面板里没有对话上下文，这里只检查磁盘，不核对官方注册表；要确认「官方有没有认出」，请在对话里运行 skill_doctor。',
              )
            : null,
          content,
          h(
            'div',
            { className: 'sl-sheet-actions' },
            props.auditCount > 0
              ? h(
                  'button',
                  {
                    className: 'sl-btn',
                    disabled: props.phase === 'loading',
                    onClick: props.onAudit,
                  },
                  `补全介绍（${props.auditCount}）`,
                )
              : null,
            optimizeItems.length > 0
              ? h(
                  'button',
                  {
                    className: 'sl-btn',
                    disabled: props.phase === 'loading',
                    onClick: () => props.onBatchOptimize?.(optimizeItems),
                  },
                  `优化技能（${optimizeItems.length}）`,
                )
              : null,
            h(
              'button',
              { className: 'sl-link', style: { marginRight: 'auto' }, onClick: props.onHistory },
              '优化历史',
            ),
            h('button', { className: 'sl-btn', onClick: props.onClose }, '关闭'),
            h(
              'button',
              { className: 'sl-primary', onClick: props.onRefresh, disabled: props.phase === 'loading' },
              props.phase === 'loading' ? '检查中…' : '重新检查',
            ),
          ),
        ),
      )
    }

    /** 优化前后对比：默认折叠，展开才渲染行，避免批量预览一屏全是 diff。 */
    function DiffView(props) {
      const diff = props.diff
      if (diff === null || diff === undefined || Array.isArray(diff.lines) === false || diff.lines.length === 0) return null
      return h(
        'details',
        { className: 'sl-diff-box' },
        h(
          'summary',
          null,
          `查看差异（+${diff.added} / -${diff.removed}${diff.truncated ? '，已截断' : ''}）`,
        ),
        h(
          'pre',
          { className: 'sl-diff' },
          ...diff.lines.map((line, index) =>
            h(
              'div',
              { key: index, className: `sl-diff-${line.type}` },
              `${line.type === 'del' ? '-' : '+'} ${line.text}`,
            ),
          ),
        ),
      )
    }

    /**
     * 批量优化：先勾选要处理的超限技能，再预览，确认后逐个写盘。
     * 每个技能仍由 skill_optimize 单独备份、单独写盘；这里只负责选择和汇总。
     */
    function BatchOptimizeSheet(props) {
      if (props.open !== true) return null
      const data = props.data
      const phase = props.phase
      const done = phase === 'done'
      const selecting = phase === 'select'
      const candidates = props.candidates ?? []
      const picked = props.picked ?? []
      const pickedSet = new Set(picked)
      let content
      if (selecting) {
        const allSelected = candidates.length > 0 && picked.length === candidates.length
        content = [
          h(
            'p',
            { key: 'sum', className: 'sl-doc-sum' },
            h('span', null, `共 ${candidates.length} 个可优化技能`),
            h('span', { style: { opacity: 0.6 } }, `已选 ${picked.length} 个`),
            h('button', { key: 'all', className: 'sl-link', onClick: props.onToggleAll }, allSelected ? '全不选' : '全选'),
          ),
          h(
            'div',
            { key: 'list', className: 'sl-doc-list' },
            ...candidates.map((item, index) => {
              const on = pickedSet.has(item.path)
              return h(
                'div',
                {
                  key: `${item.path}:${index}`,
                  className: `sl-doc-row select${on ? ' on' : ''}`,
                  role: 'checkbox',
                  'aria-checked': on ? 'true' : 'false',
                  tabIndex: 0,
                  onClick: () => props.onToggle(item.path),
                  onKeyDown: (event) => {
                    if (event.key !== 'Enter' && event.key !== ' ') return
                    event.preventDefault()
                    props.onToggle(item.path)
                  },
                },
                h(
                  'div',
                  { className: 'sl-doc-top' },
                  h('span', { className: 'sl-batch-box' }, on ? '✓' : ''),
                  h('span', { className: 'sl-doc-name' }, item.name || '未命名技能'),
                  h('span', { className: 'sl-doc-code' }, on ? '已选' : '未选'),
                ),
                item.message === '' ? null : h('div', { className: 'sl-doc-msg' }, item.message),
                h('div', { className: 'sl-doc-path' }, item.path),
              )
            }),
          ),
        ]
      } else if (phase === 'loading') {
        content = h('div', { className: 'sl-empty' }, `正在生成 ${picked.length} 个技能的优化计划…`)
      } else if (phase === 'error') {
        content = h(
          'div',
          { className: 'sl-empty' },
          h('div', null, '批量优化失败：'),
          h('div', { style: { opacity: 0.7, wordBreak: 'break-all' } }, props.error),
        )
      } else if (data === null) {
        content = h('div', { className: 'sl-empty' }, '没有可优化的内容')
      } else {
        const items = data.items ?? []
        const failed = items.filter((item) => item.ok !== true).length
        content = [
          h(
            'p',
            { key: 'sum', className: 'sl-doc-sum' },
            h('span', null, `${data.count} 个技能`),
            h('span', null, `${data.beforeBytes} → ${data.afterBytes} 字节`),
            h('span', { style: { opacity: 0.6 } }, done ? `${data.applied} 成功 / ${failed} 失败` : `省 ${data.savedBytes} 字节`),
          ),
          h(
            'div',
            { key: 'list', className: 'sl-doc-list' },
            ...items.map((item, index) => {
              const state = item.ok !== true ? '失败' : item.applied ? '已优化' : item.changed ? '可优化' : '无需优化'
              return h(
                'div',
                { key: `${item.path ?? 'item'}:${index}`, className: `sl-doc-row ${item.ok === true ? 'info' : 'error'}` },
                h(
                  'div',
                  { className: 'sl-doc-top' },
                  h('span', { className: 'sl-doc-name' }, item.name ?? '未命名技能'),
                  h('span', { className: 'sl-doc-code' }, state),
                  item.ok === true && item.changed
                    ? h('span', { className: 'sl-doc-code' }, `${item.beforeBytes} → ${item.afterBytes}`)
                    : null,
                ),
                item.path === null
                  ? null
                  : h('div', { className: 'sl-doc-path' }, item.path),
                item.error === null
                  ? null
                  : h('div', { className: 'sl-doc-msg' }, item.error),
                item.ok === true && item.moved > 0
                  ? h('div', { className: 'sl-doc-msg' }, `拆出 ${item.moved} 个 references 章节`)
                  : null,
                item.ok === true && item.bomRemoved === true
                  ? h('div', { className: 'sl-doc-msg' }, '去掉了 UTF-8 BOM')
                  : null,
                item.ok === true ? h(DiffView, { diff: item.diff }) : null,
              )
            }),
          ),
          h(
            'p',
            { key: 'note', style: { fontSize: 11, opacity: 0.7, lineHeight: 1.7, margin: '8px 0 0' } },
            done
              ? failed === 0
                ? '已逐个写入；每个技能都单独备份，可在优化历史里分别还原。'
                : '失败的技能没有写盘；成功的已单独备份，可在优化历史里分别还原。'
              : '确认后逐个写入；每个技能单独备份、单独可还原；一个失败不影响其他技能。',
          ),
        ]
      }
      const canApply = phase === 'ready' && data !== null && data.changed > 0 && props.busy !== true
      let actions
      if (selecting) {
        actions = [
          h('button', { key: 'cancel', className: 'sl-btn', onClick: props.onClose }, '取消'),
          h(
            'button',
            {
              key: 'preview',
              className: 'sl-primary',
              disabled: picked.length === 0 || props.busy === true,
              onClick: props.onPreview,
            },
            `预览选中 ${picked.length} 个`,
          ),
        ]
      } else if (done) {
        actions = [h('button', { key: 'close', className: 'sl-btn', onClick: props.onClose }, '关闭')]
      } else if (phase === 'loading') {
        actions = [
          h('button', { key: 'cancel', className: 'sl-btn', disabled: true }, '处理中…'),
        ]
      } else if (phase === 'error') {
        actions = [
          h(
            'button',
            { key: 'back', className: 'sl-link', style: { marginLeft: 0, marginRight: 'auto' }, onClick: props.onBack },
            '上一步',
          ),
          h('button', { key: 'cancel', className: 'sl-btn', onClick: props.onClose }, '取消'),
          h('button', { key: 'retry', className: 'sl-primary', onClick: props.onPreview }, '重试'),
        ]
      } else {
        actions = [
          h(
            'button',
            { key: 'back', className: 'sl-link', style: { marginLeft: 0, marginRight: 'auto' }, onClick: props.onBack },
            '上一步',
          ),
          h(
            'button',
            { key: 'cancel', className: 'sl-btn', disabled: props.busy === true, onClick: props.onClose },
            props.busy ? '处理中…' : '取消',
          ),
          canApply
            ? h('button', { key: 'apply', className: 'sl-primary', onClick: props.onApply }, `应用 ${data.changed} 个`)
            : null,
        ]
      }
      return h(
        'div',
        { className: 'sl-scrim', onClick: (event) => event.target === event.currentTarget && props.onClose() },
        h(
          'div',
          { className: 'sl-sheet sl-doc-sheet' },
          h('h2', null, done ? '批量优化结果' : selecting ? '选择要优化的技能' : '批量优化预览'),
          h(
            'p',
            { style: { margin: '2px 0 8px' } },
            done
              ? '本次批量处理的结果如下。'
              : selecting
                ? '检测里能自动处理的技能都在这里；勾选要处理的，再预览。'
                : '预览只读，不写文件；确认后才逐个写盘。',
          ),
          content,
          props.error === '' || phase === 'error'
            ? null
            : h('div', { style: { color: '#e5675c', fontSize: 11, marginTop: 4, wordBreak: 'break-all' } }, props.error),
          h('div', { className: 'sl-sheet-actions' }, ...actions),
        ),
      )
    }

    /**
     * 优化历史：列出每次自动优化留下的备份清单。
     * 单条「还原」先预览；批量模式先勾选，再统一预览，确认后才写。
     */
    function HistorySheet(props) {
      if (props.open !== true) return null
      const data = props.data
      const items = data?.entries ?? []
      const batchMode = props.batch === true
      const picked = props.picked ?? []
      const keyOf = (item) =>
        String(item.path ?? `id:${item.id}`).replace(/[\\/]+/gu, '/').toLowerCase()
      const restorableIds = []
      const restorableSeen = new Set()
      for (const item of items) {
        if (item.restorable !== true || typeof item.id !== 'string' || item.id === '') continue
        const key = keyOf(item)
        if (restorableSeen.has(key)) continue
        restorableSeen.add(key)
        restorableIds.push(item.id)
      }
      const pickedPaths = new Set(
        items.filter((item) => picked.includes(item.id)).map((item) => keyOf(item)),
      )
      const allPicked = restorableIds.length > 0 && restorableIds.every((id) => picked.includes(id))
      let content
      if (props.phase === 'loading') {
        content = h('div', { className: 'sl-empty' }, '正在读取优化历史…')
      } else if (props.phase === 'error') {
        content = h(
          'div',
          { className: 'sl-empty' },
          h('div', null, '读取失败：'),
          h('div', { style: { opacity: 0.7, wordBreak: 'break-all' } }, props.error),
        )
      } else if (items.length === 0) {
        content = h('div', { className: 'sl-empty' }, '还没有自动优化记录。')
      } else {
        const list = h(
          'div',
          { key: 'list', className: 'sl-doc-list' },
          ...items.map((item, index) => {
            const size = item.beforeBytes === null || item.afterBytes === null
              ? ''
              : `${item.beforeBytes} → ${item.afterBytes} 字节`
            const selectable = item.restorable === true
            const on = batchMode && picked.includes(item.id)
            const blocked = batchMode && selectable && !on && pickedPaths.has(keyOf(item))
            const state = blocked
              ? '同技能已选'
              : item.legacy
                ? '旧备份'
                : item.kind === 'pre-restore'
                  ? '还原前快照'
                  : item.status === 'restored'
                    ? '已还原'
                    : item.restorable
                      ? '可还原'
                      : '不可还原'
            const rowClass = `sl-doc-row info${batchMode ? ' select' : ''}${on ? ' on' : ''}${
              batchMode && (!selectable || blocked) ? ' disabled' : ''
            }`
            return h(
              'div',
              {
                key: item.id ?? `h${index}`,
                className: rowClass,
                role: batchMode ? 'checkbox' : undefined,
                'aria-checked': batchMode ? (on ? 'true' : 'false') : undefined,
                'aria-disabled': batchMode && (!selectable || blocked) ? 'true' : undefined,
                tabIndex: batchMode && selectable && !blocked ? 0 : undefined,
                onClick: batchMode && selectable && !blocked ? () => props.onToggle?.(item.id) : undefined,
                onKeyDown:
                  batchMode && selectable && !blocked
                    ? (event) => {
                        if (event.key !== 'Enter' && event.key !== ' ') return
                        event.preventDefault()
                        props.onToggle?.(item.id)
                      }
                    : undefined,
              },
              h(
                'div',
                { className: 'sl-doc-top' },
                batchMode ? h('span', { className: 'sl-batch-box' }, on ? '✓' : '') : null,
                h('span', { className: 'sl-doc-name' }, item.name),
                h('span', { className: 'sl-doc-code' }, state),
                !batchMode && item.restorable
                  ? h(
                      'button',
                      { className: 'sl-link', style: { marginLeft: 'auto' }, onClick: () => props.onRestore?.(item) },
                      '还原',
                    )
                  : null,
              ),
              h('div', { className: 'sl-doc-msg' }, `${item.at}${size === '' ? '' : ` · ${size}`}`),
              h('div', { className: 'sl-doc-path' }, item.path ?? '原始路径未记录，只能手工处理备份文件'),
            )
          }),
        )
        content = batchMode
          ? [
              h(
                'p',
                { key: 'sum', className: 'sl-doc-sum' },
                h('span', null, `${restorableIds.length} 个技能可还原`),
                h('span', { style: { opacity: 0.6 } }, `已选 ${picked.length} 条`),
                h('button', { key: 'all', className: 'sl-link', onClick: props.onToggleAll }, allPicked ? '全不选' : '全选'),
              ),
              list,
            ]
          : list
      }
      const actions = batchMode
        ? [
            h(
              'button',
              { key: 'cancel', className: 'sl-link', style: { marginLeft: 0, marginRight: 'auto' }, onClick: props.onCancelBatch },
              '取消批量',
            ),
            h('button', { key: 'close', className: 'sl-btn', onClick: props.onClose }, '关闭'),
            h(
              'button',
              {
                key: 'preview',
                className: 'sl-primary',
                disabled: picked.length === 0,
                onClick: props.onBatchRestore,
              },
              `预览还原 ${picked.length} 条`,
            ),
          ]
        : [
            restorableIds.length > 0
              ? h('button', { key: 'batch', className: 'sl-btn', onClick: props.onStartBatch }, '批量还原')
              : null,
            h('button', { key: 'close', className: 'sl-btn', style: { marginLeft: 'auto' }, onClick: props.onClose }, '关闭'),
          ]
      return h(
        'div',
        { className: 'sl-scrim', onClick: (event) => event.target === event.currentTarget && props.onClose() },
        h(
          'div',
          { className: 'sl-sheet sl-doc-sheet' },
          h('h2', null, '优化历史'),
          h(
            'p',
            { style: { margin: '2px 0 8px' } },
            batchMode
              ? '勾选要还原的记录；同一技能只选一条，先预览，确认后才写。'
              : '每次自动优化都会把原文件备份到 DSH 的备份目录，并记录原路径。选中一条可以预览，也可以批量勾选后一起还原；还原成功后原备份和还原前快照都会删除。',
          ),
          content,
          h('div', { className: 'sl-sheet-actions' }, ...actions),
        ),
      )
    }

    /** 还原预览：先看会覆盖什么、删哪些 references，确认后才写。 */
    function RestoreSheet(props) {
      if (props.open !== true) return null
      const data = props.data
      let content
      if (props.phase === 'loading') {
        content = h('div', { className: 'sl-empty' }, '正在读取备份…')
      } else if (props.phase === 'error') {
        content = h(
          'div',
          { className: 'sl-empty' },
          h('div', null, '还原失败：'),
          h('div', { style: { opacity: 0.7, wordBreak: 'break-all' } }, props.error),
        )
      } else if (data === null) {
        content = h('div', { className: 'sl-empty' }, '没有可还原的内容')
      } else {
        content = [
          h(
            'p',
            { key: 'sum', className: 'sl-doc-sum' },
            h('span', null, `${data.beforeBytes ?? '?'} → ${data.afterBytes ?? '?'} 字节`),
            h('span', null, `当前 ${data.currentBytes} 字节`),
          ),
          h('div', { key: 'path', className: 'sl-doc-path' }, data.path),
          data.changedSinceOptimize
            ? h(
                'div',
                { key: 'warn', className: 'sl-doc-note', style: { color: '#e5a23c' } },
                '注意：优化后 SKILL.md 又被修改过，还原会覆盖这些修改。确认还原时会先把当前版本另存一份。',
              )
            : null,
          data.removed.length === 0
            ? null
            : h(
                'div',
                { key: 'removed', className: 'sl-doc-msg', style: { margin: '8px 0' } },
                `将删除 references：${data.removed.join('、')}`,
              ),
          data.kept.length === 0
            ? null
            : h(
                'div',
                { key: 'kept', className: 'sl-doc-msg', style: { margin: '8px 0' } },
                `保留（内容已改过）：${data.kept.join('、')}`,
              ),
          h(
            'p',
            { key: 'note', style: { fontSize: 11, opacity: 0.7, lineHeight: 1.7, margin: '8px 0 0' } },
            '还原前会先把当前版本另存为一条「还原前快照」作写盘兜底；还原成功后原优化备份和这份快照都会删除。',
          ),
        ]
      }
      const canApply = props.phase === 'ready' && data !== null && props.busy !== true
      return h(
        'div',
        { className: 'sl-scrim', onClick: (event) => event.target === event.currentTarget && props.onClose() },
        h(
          'div',
          { className: 'sl-sheet sl-doc-sheet' },
          h('h2', null, '还原自动优化'),
          h(
            'p',
            { style: { margin: '2px 0 8px' } },
            '把 SKILL.md 恢复到这次优化之前，并删掉由这次优化生成的 references。',
          ),
          content,
          props.error === '' || props.phase === 'error'
            ? null
            : h('div', { style: { color: '#e5675c', fontSize: 11, marginTop: 4, wordBreak: 'break-all' } }, props.error),
          h(
            'div',
            { className: 'sl-sheet-actions' },
            h('button', { className: 'sl-btn', onClick: props.onClose }, props.busy ? '还原中…' : '取消'),
            canApply
              ? h('button', { className: 'sl-primary', onClick: props.onConfirm }, data.changedSinceOptimize ? '仍要还原' : '确认还原')
              : null,
          ),
        ),
      )
    }

    /** 批量还原预览 / 结果：逐条复用单条还原的校验与备份，一条失败不影响其他。 */
    function BatchRestoreSheet(props) {
      if (props.open !== true) return null
      const data = props.data
      const phase = props.phase
      const done = phase === 'done'
      const items = data?.items ?? []
      let content
      if (phase === 'loading') {
        content = h('div', { className: 'sl-empty' }, '正在读取选中的备份…')
      } else if (phase === 'error') {
        content = h(
          'div',
          { className: 'sl-empty' },
          h('div', null, '批量还原失败：'),
          h('div', { style: { opacity: 0.7, wordBreak: 'break-all' } }, props.error),
        )
      } else if (data === null) {
        content = h('div', { className: 'sl-empty' }, '没有可还原的内容')
      } else {
        const readyCount = items.filter((item) => item.ok === true).length
        const doneCount = items.filter((item) => item.ok === true && item.applied === true).length
        const failed = items.length - (done ? doneCount : readyCount)
        content = [
          h(
            'p',
            { key: 'sum', className: 'sl-doc-sum' },
            h('span', null, `${items.length} 条备份`),
            h('span', null, done ? `${doneCount} 条已还原` : `${readyCount} 条可还原`),
            failed > 0 ? h('span', { style: { opacity: 0.6 } }, `${failed} 条失败`) : null,
          ),
          h(
            'div',
            { key: 'list', className: 'sl-doc-list' },
            ...items.map((item, index) => {
              const preview = item.preview
              const state = item.ok !== true
                ? done
                  ? '失败'
                  : '预览失败'
                : done
                  ? item.applied === true
                    ? '已还原'
                    : '还原失败'
                  : preview?.changedSinceOptimize === true
                    ? '会覆盖改动'
                    : '可还原'
              const size =
                preview === undefined
                  ? ''
                  : `${preview.beforeBytes ?? '?'} → ${preview.afterBytes ?? '?'} 字节（当前 ${preview.currentBytes} 字节）`
              return h(
                'div',
                { key: `${item.id ?? 'item'}:${index}`, className: `sl-doc-row ${item.ok === true ? 'info' : 'error'}` },
                h(
                  'div',
                  { className: 'sl-doc-top' },
                  h('span', { className: 'sl-doc-name' }, item.name ?? '未命名技能'),
                  h('span', { className: 'sl-doc-code' }, state),
                  size === '' ? null : h('span', { className: 'sl-doc-code' }, size),
                ),
                h('div', { className: 'sl-doc-path' }, preview?.path ?? item.path ?? '原始路径未记录'),
                preview?.changedSinceOptimize === true
                  ? h('div', { className: 'sl-doc-msg' }, '注意：优化后文件又被改过；还原会先备份当前版本。')
                  : null,
                preview === undefined || preview.removed.length === 0
                  ? null
                  : h('div', { className: 'sl-doc-msg' }, `${preview.restored ? '已删除' : '将删除'} references：${preview.removed.join('、')}`),
                preview === undefined || preview.kept.length === 0
                  ? null
                  : h('div', { className: 'sl-doc-msg' }, `保留（内容已改过）：${preview.kept.join('、')}`),
                item.error === undefined
                  ? null
                  : h('div', { className: 'sl-doc-msg' }, item.error),
              )
            }),
          ),
          h(
            'p',
            { key: 'note', style: { fontSize: 11, opacity: 0.7, lineHeight: 1.7, margin: '8px 0 0' } },
            done
              ? failed === 0
                ? '已逐条还原；每条的原优化备份与还原前快照都已清理。'
                : '失败的条目没有写盘；成功的已各自清理原优化备份与还原前快照。'
              : '确认后逐条还原；每条会先另存「还原前快照」作写盘兜底，成功后连原优化备份一起清理；一条失败不影响其他。',
          ),
        ]
      }
      const canApply =
        phase === 'ready' && items.some((item) => item.ok === true) && props.busy !== true
      let actions
      if (phase === 'loading') {
        actions = [h('button', { key: 'loading', className: 'sl-btn', disabled: true }, '读取中…')]
      } else if (phase === 'error') {
        actions = [
          h(
            'button',
            { key: 'back', className: 'sl-link', style: { marginLeft: 0, marginRight: 'auto' }, onClick: props.onBack },
            '上一步',
          ),
          h('button', { key: 'close', className: 'sl-btn', onClick: props.onClose }, '关闭'),
        ]
      } else if (done) {
        actions = [h('button', { key: 'close', className: 'sl-btn', onClick: props.onClose }, '关闭')]
      } else {
        const ready = data?.items.filter((item) => item.ok === true).length ?? 0
        actions = [
          h(
            'button',
            {
              key: 'back',
              className: 'sl-link',
              style: { marginLeft: 0, marginRight: 'auto' },
              disabled: props.busy === true,
              onClick: props.onBack,
            },
            '上一步',
          ),
          h(
            'button',
            { key: 'cancel', className: 'sl-btn', disabled: props.busy === true, onClick: props.onClose },
            props.busy ? '还原中…' : '取消',
          ),
          canApply
            ? h('button', { key: 'apply', className: 'sl-primary', onClick: props.onApply }, `确认还原 ${ready} 条`)
            : null,
        ]
      }
      return h(
        'div',
        { className: 'sl-scrim', onClick: (event) => event.target === event.currentTarget && props.onClose() },
        h(
          'div',
          { className: 'sl-sheet sl-doc-sheet' },
          h('h2', null, done ? '批量还原结果' : '批量还原预览'),
          h(
            'p',
            { style: { margin: '2px 0 8px' } },
            done ? '本次批量还原的结果如下。' : '先核对每条会覆盖什么；确认后才逐条写盘。',
          ),
          content,
          props.error === '' || phase === 'error'
            ? null
            : h('div', { style: { color: '#e5675c', fontSize: 11, marginTop: 4, wordBreak: 'break-all' } }, props.error),
          h('div', { className: 'sl-sheet-actions' }, ...actions),
        ),
      )
    }

    /** 批量删除确认：跟单删同一套文案与红色确认，列前三个名字 + 总数。 */
    function BatchDeleteSheet(props) {
      if (props.open !== true) return null
      const names = props.names ?? []
      const label =
        names.length === 0 ? '' : `${names.slice(0, 3).join('、')}${names.length > 3 ? ` 等 ${names.length} 个` : ''}`
      return h(
        'div',
        { className: 'sl-scrim', onClick: (event) => event.target === event.currentTarget && props.onClose() },
        h(
          'div',
          { className: 'sl-sheet' },
          h('h2', null, `确认删除 ${names.length} 个技能`),
          h('p', null, label),
          h(
            'p',
            { style: { opacity: 1, lineHeight: 1.6, margin: '0 0 6px' } },
            '删除后技能文件、介绍和它的自动优化备份都会被彻底移除，无法恢复，也不会进入禁用站。只想暂时停用请用「禁用」。',
          ),
          props.error === ''
            ? null
            : h('div', { style: { color: '#e5675c', fontSize: 11, marginTop: 4, wordBreak: 'break-all' } }, props.error),
          h(
            'div',
            { className: 'sl-sheet-actions' },
            h('button', { className: 'sl-btn', onClick: props.onClose }, '取消'),
            h(
              'button',
              { className: 'sl-primary', style: { background: '#d92d20' }, onClick: props.onConfirm },
              props.busy ? '删除中…' : '确认删除',
            ),
          ),
        ),
      )
    }

    /** 命名：手填昵称 / 中文介绍，写进 sidecar。 */
    function I18nSheet(props) {
      if (props.open !== true || props.skill === null) return null
      return h(
        'div',
        { className: 'sl-scrim', onClick: (event) => event.target === event.currentTarget && props.onClose() },
        h(
          'div',
          { className: 'sl-sheet' },
          h('h2', null, '命名'),
          h('p', null, `${props.skill.name} · 现在：${props.skill.displayName ?? '（没有）'}`),
          h(
            'div',
            { className: 'sl-field' },
            h('label', null, `昵称（最多 ${10} 个字，可留空）`),
            h('input', {
              value: props.displayName,
              maxLength: 10,
              placeholder: 'PDF 工具',
              onInput: (event) => props.onName(event.target.value),
            }),
          ),
          h(
            'div',
            { className: 'sl-field' },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
              h('label', null, '中文介绍（自动生成，最多 50 个字，可修改）'),
              h(
                'button',
                { className: 'sl-btn', onClick: props.onAuto, disabled: props.busy !== '' },
                props.busy === 'generate' ? '生成中…' : '自动生成',
              ),
            ),
            h('input', {
              value: props.displayDescription,
              maxLength: 50,
              placeholder: '读取、拆分、合并 PDF',
              onInput: (event) => props.onDesc(event.target.value),
            }),
          ),
          props.error === ''
            ? null
            : h('div', { style: { color: '#e5675c', fontSize: 11, marginTop: 4, wordBreak: 'break-all' } }, props.error),
          h(
            'div',
            { className: 'sl-sheet-actions' },
            h('button', { className: 'sl-btn', onClick: props.onClose }, '取消'),
            h('button', { className: 'sl-primary', onClick: props.onSave }, props.busy === 'save' ? '保存中…' : '保存'),
          ),
        ),
      )
    }

    /** 介绍补全：只列缺失/过期/上次失败的技能，手填介绍永远不覆盖。 */
    function I18nAuditSheet(props) {
      if (props.open !== true) return null
      const items = props.items ?? []
      const busy = props.busy === true
      const statusText = { missing: '无介绍', stale: '介绍待更新', failed: '上次失败' }
      return h(
        'div',
        { className: 'sl-scrim', onClick: (event) => event.target === event.currentTarget && props.onClose() },
        h(
          'div',
          { className: 'sl-sheet sl-doc-sheet' },
          h('h2', null, items.length === 1 ? '补全介绍' : '介绍补全'),
          h(
            'p',
            { style: { margin: '2px 0 8px' } },
            '只补没有中文介绍、原文改过或上次生成失败的技能；已手填的介绍不会被覆盖。',
          ),
          items.length === 0
            ? h('div', { className: 'sl-empty' }, '都补好了，没有待处理的技能。')
            : h(
                'div',
                { className: 'sl-doc-list' },
                ...items.map((item, index) => {
                  const run = item.lastAttempt
                  const route = run === null || run === undefined
                    ? ''
                    : [run.provider, run.model].filter((part) => typeof part === 'string' && part !== '').join('/')
                  const time = run !== null && run !== undefined && typeof run.elapsedMs === 'number' ? ` · ${run.elapsedMs}ms` : ''
                  const attempt = run === null || run === undefined
                    ? ''
                    : run.ok === true
                      ? `${route === '' ? '上次生成' : `上次 ${route}`}${time}`
                      : `上次失败：${run.error ?? '未知错误'}${route === '' ? '' : ` · ${route}`}${time}`
                  return h(
                    'div',
                    { key: `${item.path ?? item.name}:${index}`, className: `sl-doc-row ${item.descriptionStatus === 'failed' ? 'error' : 'warn'}` },
                    h(
                      'div',
                      { className: 'sl-doc-top' },
                      h('span', { className: 'sl-doc-name' }, item.displayName ?? item.name),
                      h('span', { className: 'sl-doc-code' }, statusText[item.descriptionStatus] ?? item.descriptionStatus),
                      h(
                        'button',
                        {
                          className: 'sl-link',
                          style: { marginLeft: 'auto' },
                          disabled: busy,
                          onClick: () => props.onOne(item),
                        },
                        busy ? '处理中…' : '重试',
                      ),
                    ),
                    typeof item.displayDescription === 'string' && item.displayDescription !== ''
                      ? h('div', { className: 'sl-doc-msg' }, `当前：${item.displayDescription}`)
                      : null,
                    attempt === '' ? null : h('div', { className: 'sl-doc-msg' }, attempt),
                    h('div', { className: 'sl-doc-path' }, item.path),
                  )
                }),
              ),
          props.error === ''
            ? null
            : h('div', { style: { color: '#e5675c', fontSize: 11, marginTop: 4, wordBreak: 'break-all' } }, props.error),
          h(
            'div',
            { className: 'sl-sheet-actions' },
            h('button', { className: 'sl-btn', disabled: busy, onClick: props.onClose }, busy ? '处理中…' : '关闭'),
            items.length === 0
              ? null
              : h(
                  'button',
                  { className: 'sl-primary', disabled: busy, onClick: () => props.onAll(items) },
                  busy ? '补全中…' : `全部补全（${items.length}）`,
                ),
          ),
        ),
      )
    }

    function Panel() {
      const [state, setState] = useState({ phase: 'loading' })
      const [scope, setScope] = useState('all')
      const [query, setQuery] = useState('')
      const [tick, setTick] = useState(0)
      const [workspaces, setWorkspaces] = useState([])
      const [sheet, setSheet] = useState(closedSheet())
      const [browse, setBrowse] = useState({
        open: false,
        phase: 'idle',
        path: '',
        parent: null,
        selected: null,
        entries: [],
        shortcuts: [],
        error: '',
      })
      const [trash, setTrash] = useState({ open: false, phase: 'idle', items: [], error: '', batch: false, picked: [], busy: false })
      const [remove, setRemove] = useState({ open: false, skill: null, busy: false, error: '' })
      const [disable, setDisable] = useState({ open: false, skill: null, busy: false, error: '' })
      // 移动弹层：targets 在打开时快照（公共 → 各工作区，或工作区 → 公共）
      const [move, setMove] = useState({ open: false, skill: null, targets: [], picked: [], busy: false, error: '' })
      // 检测弹层：只读报告（公共 + 每个工作区各扫一遍，服务端合并）
      const [doctor, setDoctor] = useState({ open: false, phase: 'idle', data: null, error: '' })
      // 批量优化：从左下角「优化超限技能」进入，先多选，再预览，再逐个写盘。
      const [batchOptimize, setBatchOptimize] = useState({
        open: false,
        phase: 'idle',
        candidates: [],
        picked: [],
        data: null,
        error: '',
        busy: false,
      })
      // 优化历史与还原：历史层叠在检测层上，还原层再叠在历史上。
      const [history, setHistory] = useState({ open: false, phase: 'idle', data: null, error: '' })
      const [restore, setRestore] = useState({ open: false, phase: 'idle', data: null, error: '', busy: false })
      // 批量还原：先在历史层勾选，再进入预览 / 结果层；不预选，避免误覆盖。
      const [historyPick, setHistoryPick] = useState({ on: false, picked: [] })
      const [batchRestore, setBatchRestore] = useState({
        open: false,
        phase: 'idle',
        data: null,
        error: '',
        busy: false,
      })
      // 批量模式：整卡点选，工具栏换成「全选 / 禁用 / 删除 / 取消」
      const [batch, setBatch] = useState({ on: false, picked: [], busy: false })
      // 批量删除确认弹层；names/ids 在打开时快照，避免确认过程中列表刷新把内容清掉。
      // kind: 'skills' = 主面板批量删技能；'trash' = 禁用站批量清条目。
      const [batchRemove, setBatchRemove] = useState({ open: false, kind: 'skills', names: [], ids: [], busy: false, error: '' })
      const [i18n, setI18n] = useState({
        open: false,
        skill: null,
        displayName: '',
        displayDescription: '',
        busy: '',
        error: '',
      })
      // 介绍补全：focus 为单个技能路径时只看这一条；null 表示全部待处理。
      const [audit, setAudit] = useState({ open: false, focus: null, busy: false, error: '' })
      const [toast, setToast] = useState({ text: '', on: false })
      // 浏览请求的序号：目录切换是异步的，快速点两次时只有最后一次算数，
      // 否则慢的旧请求会把新结果覆盖掉，列表"闪一下"。
      const browseSeq = useRef(0)
      // 中文介绍生成任务：打开/关闭弹层、重复点「自动生成」时都要能中断上一单。
      // 只靠 busy 状态挡不住已经发出的 fetch——stale 请求会占着服务端的并发闸，
      // 下一次打开弹层就只能排在它后面，看起来一直「生成中…」。
      const i18nJob = useRef(
        /** @type {{ seq: number, controller: AbortController | null }} */ ({
          seq: 0,
          controller: null,
        }),
      )
      // 导入后的自动补介绍：2 路并发，多个技能不用一个一个等；服务端默认也放到 2。
      const importAuto = useRef(
        /** @type {{ queue: Array<{ name: string, path: string, cwd: string, conflict: string }>, running: boolean }} */ ({
          queue: [],
          running: false,
        }),
      )

      // 工作区列表来自宿主 `ctx.workspaceRegistry.list()`（就是 DSH 左侧那些项目）。
      // 只用于「导入 → 装到哪里」的下拉；列表本身按 /state 返回的分组直接展示。
      useEffect(() => {
        let alive = true
        request('/dsh-skill-yuchen/workspaces')
          .then((body) => {
            if (!alive) return
            setWorkspaces(body.items ?? [])
          })
          .catch(() => {})
        return () => {
          alive = false
        }
      }, [])

      useEffect(() => {
        let alive = true
        setState((prev) => ({ ...prev, phase: 'loading' }))
        request('/dsh-skill-yuchen/state')
          .then((body) => {
            if (!alive) return
            // 面板只列「能管理的」技能：bundled（官方内置）与 customSkillDirs 不归本插件管，
            // 禁用/搬移都会被拒，留在列表里只会误导，所以直接不显示。
            // runtime（对话内注册）没有磁盘路径，同样动不了。三类都不显示，
            // 剩下的「公共 / 工作区」正好等于可写范围。
            const groups = (body.groups ?? []).map((group) => {
              const isPublic = group.key === 'public'
              const ws = group.path ?? ''
              return {
                key: group.key,
                title: isPublic ? '公共' : group.title ?? ws,
                ws,
                scope: isPublic ? 'public' : 'toolbox',
                skills: (group.skills ?? [])
                  .map((row) => ({ ...row, scope: scopeOf(row.source), ws }))
                  .filter((row) => row.scope === 'public' || row.scope === 'toolbox'),
              }
            })
            setState({
              phase: 'ok',
              groups,
              trash: body.trash ?? 0,
            })
          })
          .catch((error) => {
            if (alive) setState({ phase: 'error', message: error instanceof Error ? error.message : String(error) })
          })
        return () => {
          alive = false
        }
      }, [tick])

      useEffect(() => {
        if (toast.on !== true) return undefined
        const timer = setTimeout(() => setToast({ text: '', on: false }), 2200)
        return () => clearTimeout(timer)
      }, [toast])

      const say = (text) => setToast({ text, on: true })
      const refresh = () => setTick((value) => value + 1)

      const groups = state.phase === 'ok' ? state.groups : []
      const skills = groups.flatMap((group) => group.skills ?? [])
      const pendingDescription = skills.filter((skill) =>
        skill.descriptionStatus === 'missing'
        || skill.descriptionStatus === 'stale'
        || skill.descriptionStatus === 'failed',
      )
      const auditItems = pendingDescription.filter(
        (skill) => audit.focus === null || keyOf(skill) === audit.focus,
      )
      const counts = { all: skills.length, public: 0, toolbox: 0 }
      for (const skill of skills) counts[skill.scope] += 1

      const q = query.trim().toLowerCase()
      const visible = skills.filter(
        (skill) =>
          (scope === 'all' || skill.scope === scope) &&
          (q === '' ||
            `${skill.name} ${skill.displayName ?? ''} ${skill.displayDescription ?? ''} ${skill.description}`
              .toLowerCase()
              .includes(q)),
      )

      // 按分组聚合可见技能，保持「公共 → 各工作区」的原始顺序；过滤后空的组不渲染。
      const sections = groups
        .map((group) => ({
          ...group,
          items: group.skills.filter((skill) => visible.includes(skill)),
        }))
        .filter((group) => group.items.length > 0)

      /** 工作区技能必须带 cwd，否则工具算不出项目根，会把它当成只读来源拒掉。 */
      function cwdSearchOf(skill) {
        const ws = skill?.ws ?? ''
        return ws === '' ? '' : `?cwd=${encodeURIComponent(ws)}`
      }

      /**
       * 批量勾选的键：用技能单元路径，而不是名字。
       * 同名技能可能同时存在于「公共」和多个工作区（各自是独立记录），
       * 按名字勾选会一次串上好几条，禁用/删除都会多删。
       */
      const keyOf = (skill) => skill?.path ?? skill?.name ?? ''

      /** 禁用是可恢复操作，仍然要确认一次——宿主 webview 不弹 window.confirm，用面板自己的确认层。 */
      function openDisable(skill) {
        setDisable({ open: true, skill, busy: false, error: '' })
      }

      async function confirmDisable() {
        const skill = disable.skill
        if (skill === null) return
        setDisable((prev) => ({ ...prev, busy: true, error: '' }))
        try {
          await request(`/dsh-skill-yuchen/disable${cwdSearchOf(skill)}`, {
            method: 'POST',
            body: { name: skill.name, path: skill.path },
          })
          setDisable({ open: false, skill: null, busy: false, error: '' })
          say(`已移进禁用站：${skill.name}`)
          refresh()
        } catch (error) {
          setDisable((prev) => ({ ...prev, busy: false, error: error instanceof Error ? error.message : String(error) }))
        }
      }

      function openDelete(skill) {
        setRemove({ open: true, skill, busy: false, error: '' })
      }

      /**
       * 移动 / 复制的目标列表在打开时算好：
       * - 公共技能 → 每个工作区各一条（可多选，勾几个就放几处）
       * - 工作区技能 → 「公共」一条 + 其它工作区各一条（本工作区自己不算）
       * 目标取自宿主的 workspaceRegistry（左侧项目），不是 /state 的技能分组——
       * 空工作区不会有分组，但照样能接收技能。
       */
      async function openMove(skill) {
        if (skill === null || skill === undefined) return
        // 打开时再取一次：面板常驻，用户可能刚在左侧加了项目。
        let items = workspaces
        try {
          const body = await request('/dsh-skill-yuchen/workspaces')
          if (Array.isArray(body.items)) {
            items = body.items
            setWorkspaces(items)
          }
        } catch {
          // 取不到就用挂载时缓存的那份
        }
        /** @param {string} value */
        const keyOfPath = (value) => String(value ?? '').replace(/[\\/]+/gu, '/').replace(/\/+$/u, '').toLowerCase()
        const seen = new Set()
        const workspaceTargets = items
          .filter((workspace) => {
            if (typeof workspace?.path !== 'string' || workspace.path === '') return false
            const key = keyOfPath(workspace.path)
            if (seen.has(key)) return false
            seen.add(key)
            return true
          })
          .map((workspace) => ({
            scope: 'toolbox',
            cwd: workspace.path,
            label: workspace.title || workspace.path,
          }))
        let targets = []
        if (skill.scope === 'public') {
          targets = workspaceTargets
        } else if (skill.scope === 'toolbox') {
          const own = keyOfPath(skill.ws)
          targets = [
            { scope: 'public', cwd: '', label: '公共（所有会话）' },
            ...workspaceTargets.filter((target) => keyOfPath(target.cwd) !== own),
          ]
        }
        if (targets.length === 0) {
          say('没有可用的工作区：先在 DSH 左侧添加一个项目再来')
          return
        }
        setMove({ open: true, skill, targets, picked: [], busy: false, error: '' })
      }

      /** 勾选 / 取消一个目标。 */
      function toggleMoveTarget(target) {
        if (target === undefined) return
        const key = `${target.scope}:${target.cwd}`
        setMove((prev) => ({
          ...prev,
          error: '',
          picked: prev.picked.includes(key)
            ? prev.picked.filter((item) => item !== key)
            : [...prev.picked, key],
        }))
      }

      /**
       * 提交：只勾一个且跨作用域 → 移动（原处不再保留）；
       * 勾多个、或勾的是同一作用域里的另一个项目 → 复制（每处各留一份）。
       */
      async function confirmMove() {
        const skill = move.skill
        if (skill === null || skill === undefined || move.busy) return
        const keyOf = (target) => `${target.scope}:${target.cwd}`
        const picked = move.targets.filter((target) => move.picked.includes(keyOf(target)))
        if (picked.length === 0) return
        const single = picked.length === 1 ? picked[0] : null
        const moving = single !== null && single.scope !== skill.scope
        setMove((prev) => ({ ...prev, busy: true, error: '' }))
        try {
          if (moving) {
            // 搬进工作区带目标项目的 cwd；搬回公共带技能自己所在工作区的 cwd
            // （否则 editableRoots 里没有那个项目根，工具会把它当只读来源拒掉）。
            const cwd = single.scope === 'toolbox' ? single.cwd : skill.ws ?? ''
            const search = cwd === '' ? '' : `?cwd=${encodeURIComponent(cwd)}`
            await request(`/dsh-skill-yuchen/move${search}`, {
              method: 'POST',
              body: { name: skill.name, scope: single.scope, path: skill.path },
            })
            setMove({ open: false, skill: null, targets: [], picked: [], busy: false, error: '' })
            say(`已把 ${skill.name} 移到${single.scope === 'public' ? '公共' : '工作区'}`)
            refresh()
            return
          }
          // 复制也要带源项目根：面板没有 agent scope，服务端靠 cwd 才能扫到工作区里的源技能。
          const sourceCwd = skill.ws ?? ''
          const search = sourceCwd === '' ? '' : `?cwd=${encodeURIComponent(sourceCwd)}`
          const body = await request(`/dsh-skill-yuchen/copy${search}`, {
            method: 'POST',
            body: {
              name: skill.name,
              path: skill.path,
              targets: picked.map((target) => (target.scope === 'public' ? 'public' : target.cwd)),
            },
          })
          const failed = (body.items ?? []).filter((item) => item.ok !== true)
          if (failed.length > 0) {
            const text = failed
              .map((item) => `${item.target === 'public' ? '公共' : item.target}：${item.error}`)
              .join('；')
            setMove((prev) => ({ ...prev, busy: false, error: text }))
          } else {
            setMove({ open: false, skill: null, targets: [], picked: [], busy: false, error: '' })
            say(`已复制 ${skill.name} 到 ${body.copied ?? picked.length} 处`)
          }
          refresh()
        } catch (error) {
          setMove((prev) => ({ ...prev, busy: false, error: error instanceof Error ? error.message : String(error) }))
        }
      }

      /** 检测：打开即查，结果只读展示；重新检查复用同一个弹层。 */
      async function runDoctor() {
        setDoctor((prev) => ({ ...prev, open: true, phase: 'loading', error: '' }))
        try {
          const body = await request('/dsh-skill-yuchen/doctor')
          setDoctor({ open: true, phase: 'ok', data: body, error: '' })
        } catch (error) {
          setDoctor((prev) => ({ ...prev, phase: 'error', error: error instanceof Error ? error.message : String(error) }))
        }
      }

      function openDoctor() {
        setDoctor({ open: true, phase: 'loading', data: null, error: '' })
        void runDoctor()
      }

      /** 介绍补全：focus 为 null 时补全部；传技能时只看这一条。 */
      function openAudit(skill) {
        setAudit({ open: true, focus: skill === undefined || skill === null ? null : keyOf(skill), busy: false, error: '' })
      }

      async function fillAudit(items) {
        const queue = (items ?? []).filter((item) => typeof item?.path === 'string' && item.path !== '')
        if (queue.length === 0 || audit.busy) return
        setAudit((prev) => ({ ...prev, busy: true, error: '' }))
        let ok = 0
        let failed = 0
        let firstError = ''
        const worker = async () => {
          for (;;) {
            const skill = queue.shift()
            if (skill === undefined) return
            try {
              await request(`/dsh-skill-yuchen/i18n${cwdSearchOf(skill)}`, {
                method: 'POST',
                body: { name: skill.name, path: skill.path, autoDescription: true },
              })
              ok += 1
            } catch (error) {
              failed += 1
              if (firstError === '') firstError = error instanceof Error ? error.message : String(error)
            }
          }
        }
        await Promise.all([worker(), worker()])
        setAudit((prev) => ({
          ...prev,
          busy: false,
          error: failed === 0 ? '' : `${failed} 个没补上：${firstError}`,
        }))
        refresh()
        say(failed === 0 ? `已补全 ${ok} 个中文介绍` : `补全 ${ok} 个，失败 ${failed} 个`)
      }

      /** 左下角「优化超限技能」：先带着候选打开多选层，不直接发请求。 */
      function openBatchOptimize(items) {
        const candidates = []
        const seen = new Set()
        for (const item of items ?? []) {
          const path = typeof item === 'string' ? item : item?.path
          if (typeof path !== 'string' || path === '' || seen.has(path)) continue
          seen.add(path)
          candidates.push({
            path,
            name: typeof item?.name === 'string' ? item.name : '',
            message: typeof item?.message === 'string' ? item.message : '',
          })
        }
        if (candidates.length === 0) return
        setBatchOptimize({
          open: true,
          phase: 'select',
          candidates,
          picked: candidates.map((item) => item.path),
          data: null,
          error: '',
          busy: false,
        })
      }

      /** 多选：只允许在「选择」阶段改，避免预览后勾选和服务端结果对不上。 */
      function toggleBatchPath(path) {
        setBatchOptimize((prev) => {
          if (prev.phase !== 'select') return prev
          const picked = prev.picked.includes(path)
            ? prev.picked.filter((item) => item !== path)
            : [...prev.picked, path]
          return { ...prev, picked }
        })
      }

      function toggleAllBatch() {
        setBatchOptimize((prev) => {
          if (prev.phase !== 'select') return prev
          const all = prev.candidates.length > 0 && prev.picked.length === prev.candidates.length
          return { ...prev, picked: all ? [] : prev.candidates.map((item) => item.path) }
        })
      }

      function backToBatchSelect() {
        setBatchOptimize((prev) => ({ ...prev, phase: 'select', data: null, error: '', busy: false }))
      }

      /** 只预览选中的这些技能；确认写盘前不改任何文件。 */
      async function previewBatchOptimize() {
        const paths = batchOptimize.picked
        if (paths.length === 0 || batchOptimize.busy) return
        setBatchOptimize((prev) => ({ ...prev, phase: 'loading', data: null, error: '', busy: true }))
        try {
          const body = await request('/dsh-skill-yuchen/optimize-batch', {
            method: 'POST',
            body: { paths },
          })
          setBatchOptimize((prev) => ({ ...prev, phase: 'ready', data: body, error: '', busy: false }))
        } catch (error) {
          setBatchOptimize((prev) => ({
            ...prev,
            phase: 'error',
            data: null,
            error: error instanceof Error ? error.message : String(error),
            busy: false,
          }))
        }
      }

      /** 批量写盘：每个技能由服务端单独备份、单独失败；全部成功才自动关层刷新检测。 */
      async function applyBatchOptimize() {
        const data = batchOptimize.data
        const paths = batchOptimize.picked
        if (data === null || data === undefined || paths.length === 0 || batchOptimize.busy) return
        setBatchOptimize((prev) => ({ ...prev, busy: true, error: '' }))
        try {
          const body = await request('/dsh-skill-yuchen/optimize-batch', {
            method: 'POST',
            body: { paths, apply: true },
          })
          await runDoctor()
          if (body.failed > 0) {
            setBatchOptimize((prev) => ({ ...prev, open: true, phase: 'done', data: body, error: '', busy: false }))
            say(`批量优化完成：${body.applied} 个成功，${body.failed} 个失败`)
          } else {
            setBatchOptimize({
              open: false,
              phase: 'idle',
              candidates: [],
              picked: [],
              data: null,
              error: '',
              busy: false,
            })
            say(body.applied === 0 ? '没有可优化的技能' : `已批量优化 ${body.applied} 个技能`)
          }
        } catch (error) {
          setBatchOptimize((prev) => ({
            ...prev,
            busy: false,
            error: error instanceof Error ? error.message : String(error),
          }))
        }
      }

      /** 优化历史：每次打开都重新读，避免还原后列表还是旧的。 */
      async function loadHistory() {
        setHistory((prev) => ({ ...prev, open: true, phase: 'loading', error: '' }))
        try {
          const body = await request('/dsh-skill-yuchen/optimize-history')
          setHistory({ open: true, phase: 'ok', data: body, error: '' })
        } catch (error) {
          setHistory((prev) => ({
            ...prev,
            phase: 'error',
            error: error instanceof Error ? error.message : String(error),
          }))
        }
      }

      function openHistory() {
        setHistory({ open: true, phase: 'loading', data: null, error: '' })
        setHistoryPick({ on: false, picked: [] })
        setBatchRestore({ open: false, phase: 'idle', data: null, error: '', busy: false })
        void loadHistory()
      }

      function closeHistory() {
        setHistory({ open: false, phase: 'idle', data: null, error: '' })
        setHistoryPick({ on: false, picked: [] })
        setBatchRestore({ open: false, phase: 'idle', data: null, error: '', busy: false })
      }

      function startHistoryBatch() {
        setHistoryPick({ on: true, picked: [] })
      }

      function cancelHistoryBatch() {
        setHistoryPick({ on: false, picked: [] })
      }

      /** 同一个技能可能有多条备份；批量里只允许选一条，避免后一次覆盖前一次。 */
      function historyKeyOf(item) {
        return String(item.path ?? `id:${item.id}`).replace(/[\\/]+/gu, '/').toLowerCase()
      }

      function toggleHistoryPicked(id) {
        const entries = history.data?.entries ?? []
        const target = entries.find((item) => item.id === id)
        if (target === undefined || target.restorable !== true) return
        setHistoryPick((prev) => {
          if (!prev.on) return prev
          if (prev.picked.includes(id)) return { ...prev, picked: prev.picked.filter((item) => item !== id) }
          const sameSkill = new Set(
            entries
              .filter((item) => item.restorable === true && historyKeyOf(item) === historyKeyOf(target))
              .map((item) => item.id),
          )
          return { ...prev, picked: [...prev.picked.filter((item) => !sameSkill.has(item)), id] }
        })
      }

      function toggleHistoryAll() {
        const entries = history.data?.entries ?? []
        const ids = []
        const seen = new Set()
        for (const item of entries) {
          if (item.restorable !== true || typeof item.id !== 'string' || item.id === '') continue
          const key = historyKeyOf(item)
          if (seen.has(key)) continue
          seen.add(key)
          ids.push(item.id)
        }
        setHistoryPick((prev) => {
          const all = ids.length > 0 && ids.every((id) => prev.picked.includes(id))
          return { ...prev, picked: all ? [] : ids }
        })
      }

      /** 批量预览：逐条读取备份，失败项单独记下，不阻断其他条目。 */
      async function previewBatchRestore() {
        const entries = history.data?.entries ?? []
        const selected = []
        const seen = new Set()
        for (const item of entries) {
          if (!historyPick.picked.includes(item.id) || item.restorable !== true) continue
          const key = historyKeyOf(item)
          if (seen.has(key)) continue
          seen.add(key)
          selected.push(item)
        }
        if (selected.length === 0) return
        setBatchRestore({ open: true, phase: 'loading', data: null, error: '', busy: true })
        const items = []
        try {
          for (const entry of selected) {
            try {
              const body = await request('/dsh-skill-yuchen/optimize-restore', {
                method: 'POST',
                body: { id: entry.id },
              })
              items.push({ id: entry.id, name: entry.name, path: entry.path, ok: true, preview: body })
            } catch (error) {
              items.push({
                id: entry.id,
                name: entry.name,
                path: entry.path,
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              })
            }
          }
          setBatchRestore({ open: true, phase: 'ready', data: { items }, error: '', busy: false })
        } catch (error) {
          setBatchRestore({
            open: true,
            phase: 'error',
            data: null,
            error: error instanceof Error ? error.message : String(error),
            busy: false,
          })
        }
      }

      /** 批量写盘：逐条复用单条还原；每条独立备份，失败不阻断后面的条目。 */
      async function applyBatchRestore() {
        const data = batchRestore.data
        if (data === null || data === undefined || batchRestore.busy) return
        const items = data.items ?? []
        if (!items.some((item) => item.ok === true)) return
        setBatchRestore((prev) => ({ ...prev, busy: true, error: '' }))
        const results = []
        for (const item of items) {
          if (item.ok !== true) {
            results.push(item)
            continue
          }
          try {
            const body = await request('/dsh-skill-yuchen/optimize-restore', {
              method: 'POST',
              body: {
                id: item.id,
                apply: true,
                force: item.preview.changedSinceOptimize === true,
              },
            })
            results.push({ ...item, applied: true, preview: body })
          } catch (error) {
            results.push({
              ...item,
              applied: false,
              error: error instanceof Error ? error.message : String(error),
            })
          }
        }
        const succeeded = results.filter((item) => item.ok === true && item.applied === true).length
        const failed = results.length - succeeded
        if (failed === 0) {
          setBatchRestore({ open: false, phase: 'idle', data: null, error: '', busy: false })
          closeHistory()
          say(`已批量还原 ${succeeded} 个技能`)
          refresh()
          await runDoctor()
          return
        }
        setBatchRestore({ open: true, phase: 'done', data: { items: results }, error: '', busy: false })
        setHistoryPick({ on: false, picked: [] })
        refresh()
        await loadHistory()
        await runDoctor()
        say(`批量还原完成：${succeeded} 个成功，${failed} 个失败`)
      }

      function closeBatchRestore() {
        setBatchRestore((prev) =>
          prev.busy ? prev : { open: false, phase: 'idle', data: null, error: '', busy: false },
        )
      }

      /** 点某条历史的「还原」：先预览，不直接写。 */
      async function previewRestore(item) {
        if (item === null || item === undefined || typeof item.id !== 'string') return
        setRestore({ open: true, phase: 'loading', data: null, error: '', busy: false })
        try {
          const body = await request('/dsh-skill-yuchen/optimize-restore', {
            method: 'POST',
            body: { id: item.id },
          })
          setRestore({ open: true, phase: 'ready', data: body, error: '', busy: false })
        } catch (error) {
          setRestore({
            open: true,
            phase: 'error',
            data: null,
            error: error instanceof Error ? error.message : String(error),
            busy: false,
          })
        }
      }

      /** 确认还原；文件在优化后又被改过时带 force，服务端仍会先备份当前版本。 */
      async function confirmRestore() {
        const data = restore.data
        if (data === null || data === undefined || restore.busy) return
        setRestore((prev) => ({ ...prev, busy: true, error: '' }))
        try {
          const body = await request('/dsh-skill-yuchen/optimize-restore', {
            method: 'POST',
            body: { id: data.id, apply: true, force: data.changedSinceOptimize === true },
          })
          setRestore({ open: false, phase: 'idle', data: null, error: '', busy: false })
          closeHistory()
          say(`已还原 ${body.name ?? data.name ?? '技能'}`)
          refresh()
          await runDoctor()
        } catch (error) {
          setRestore((prev) => ({
            ...prev,
            busy: false,
            error: error instanceof Error ? error.message : String(error),
          }))
        }
      }

      async function confirmDelete() {
        const skill = remove.skill
        if (skill === null) return
        setRemove((prev) => ({ ...prev, busy: true, error: '' }))
        try {
          await request(`/dsh-skill-yuchen/delete${cwdSearchOf(skill)}`, {
            method: 'POST',
            body: { name: skill.name, path: skill.path },
          })
          setRemove({ open: false, skill: null, busy: false, error: '' })
          say(`已永久删除 ${skill.name}`)
          refresh()
        } catch (error) {
          // 失败留在弹层里显示，别静默关掉让用户以为删成了
          setRemove((prev) => ({ ...prev, busy: false, error: error instanceof Error ? error.message : String(error) }))
        }
      }

      /** 批量模式只给「能管理的」技能勾选框，全选范围也跟当前过滤视图一致。 */
      const batchableVisible = visible.filter((skill) => isManaged(skill.source) && skill.scope !== 'session')
      const batchPickedSkills = visible.filter((skill) => batch.picked.includes(keyOf(skill)))
      const allBatchPicked = batchableVisible.length > 0 && batchableVisible.every((skill) => batch.picked.includes(keyOf(skill)))

      function startBatch() {
        setBatch({ on: true, picked: [], busy: false })
      }

      function stopBatch() {
        setBatch({ on: false, picked: [], busy: false })
      }

      function toggleBatch(key) {
        setBatch((prev) => ({
          ...prev,
          picked: prev.picked.includes(key) ? prev.picked.filter((item) => item !== key) : [...prev.picked, key],
        }))
      }

      function toggleBatchAll() {
        setBatch((prev) => ({
          ...prev,
          picked: allBatchPicked ? [] : batchableVisible.map((skill) => keyOf(skill)),
        }))
      }

      /**
       * 逐个走单条 /disable 或 /delete：服务端没有批量路由，循环调用既复用
       * 已有的权限与 cwd 逻辑，又能逐条汇报成败，不会因一个失败整批停下。
       */
      async function runBatch(action) {
        const targets = batchPickedSkills
        if (targets.length === 0 || batch.busy) return
        setBatch((prev) => ({ ...prev, busy: true }))
        let okCount = 0
        const failed = []
        for (const skill of targets) {
          try {
            await request(`/dsh-skill-yuchen/${action}${cwdSearchOf(skill)}`, {
              method: 'POST',
              body: { name: skill.name, path: skill.path },
            })
            okCount += 1
          } catch {
            failed.push(skill.name)
          }
        }
        stopBatch()
        refresh()
        const verb = action === 'delete' ? '永久删除' : '禁用'
        if (failed.length === 0) say(`已${verb} ${okCount} 个技能`)
        else say(`已${verb} ${okCount} 个，失败 ${failed.length} 个：${failed.join('、')}`)
      }

      function runBatchDisable() {
        return runBatch('disable')
      }

      function openBatchDelete() {
        if (batch.picked.length === 0 || batch.busy) return
        // 打开确认层时快照名字：确认过程中列表可能已经刷新，别引用会变的数据
        setBatchRemove({
          open: true,
          kind: 'skills',
          names: batchPickedSkills.map((skill) => skill.name),
          ids: [],
          busy: false,
          error: '',
        })
      }

      async function confirmBatchDelete() {
        setBatchRemove((prev) => ({ ...prev, busy: true, error: '' }))
        if (batchRemove.kind === 'trash') {
          // 失败时留在确认层里显示原因，别关掉让人以为删成了
          const ok = await runTrashPurge(batchRemove.ids)
          if (!ok) return
        } else {
          await runBatch('delete')
        }
        setBatchRemove({ open: false, kind: 'skills', names: [], ids: [], busy: false, error: '' })
      }

      /** 导入成功后自动补中文介绍；队列串行，失败不挡后面的技能。 */
      function queueImportDescriptions(items, cwd, importedCount) {
        const job = importAuto.current
        for (const item of items) {
          if (item.path === null || item.path === undefined || item.path === '') continue
          job.queue.push({ name: item.name, path: item.path, cwd, conflict: item.conflict ?? 'none' })
        }
        if (job.queue.length === 0 || job.running) return
        say(`已导入 ${importedCount} 个技能，正在自动生成中文介绍…`)
        void runImportDescriptions()
      }

      async function runImportDescriptions() {
        const job = importAuto.current
        if (job.running) return
        job.running = true
        let done = 0
        let failed = 0
        const worker = async () => {
          for (;;) {
            const item = job.queue.shift()
            if (item === undefined) return
            const controller = new AbortController()
            // 自动补介绍也不能无限等：单个技能 30 秒没结果就跳过，继续下一个
            const timer = setTimeout(() => controller.abort(), 30_000)
            try {
              await request(`/dsh-skill-yuchen/i18n${item.cwd === '' ? '' : `?cwd=${encodeURIComponent(item.cwd)}`}`, {
                method: 'POST',
                body: {
                  name: item.name,
                  path: item.path,
                  autoDescription: true,
                  // 覆盖/改名导入的是新内容，旧介绍不该继续沿用
                  ...(item.conflict === 'overwritten' || item.conflict === 'renamed' ? { overwrite: true } : {}),
                },
                signal: controller.signal,
              })
              done += 1
              refresh()
            } catch {
              failed += 1
            } finally {
              clearTimeout(timer)
            }
          }
        }
        try {
          // 2 路就够：再多容易撞上游模型的并发/限流，反而更慢
          const workers = Math.min(2, job.queue.length)
          await Promise.all(Array.from({ length: workers }, () => worker()))
        } finally {
          job.running = false
        }
        // 跑的过程中又导入了新技能：接着跑，别把队列留在那里
        if (job.queue.length > 0) {
          void runImportDescriptions()
          return
        }
        if (failed === 0) say(`已为 ${done} 个技能生成中文介绍`)
        else say(`已生成 ${done} 个中文介绍，${failed} 个失败；可在「命名」里重试`)
      }

      /**
       * 真正发导入请求。第二屏（已勾选候选）就是把 names 带上再发一次，
       * 其余参数（来源 / 目标工作区 / 同名策略）沿用第一屏。
       */
      async function runImport(names) {
        const toWorkspace = sheet.target.startsWith('ws:')
        const cwdOfTarget = toWorkspace ? sheet.target.slice(3) : ''
        setSheet((prev) => ({ ...prev, busy: true, error: '' }))
        try {
          const body = { source: sheet.source.trim(), scope: toWorkspace ? 'toolbox' : 'public' }
          if (sheet.conflict !== '') body.onConflict = sheet.conflict
          if (typeof names === 'string' && names !== '') body.names = names
          const search = cwdOfTarget === '' ? '' : `?cwd=${encodeURIComponent(cwdOfTarget)}`
          const value = await request(`/dsh-skill-yuchen/import${search}`, { method: 'POST', body })
          if (value.mode === 'choose') {
            // 多技能包：留在弹层里进第二屏，让用户勾；一个都不默认选中
            const candidates = value.candidates ?? []
            setSheet((prev) => ({ ...prev, busy: false, candidates, picked: [], error: '' }))
            return
          }
          const imported = (value.items ?? []).filter((item) => item.conflict !== 'skipped')
          setSheet(closedSheet())
          refresh()
          if (imported.length === 0) say(`已导入 ${value.count} 个技能`)
          // 导入完不再等用户打开「命名」：直接排队补中文介绍，列表里会陆续出现
          queueImportDescriptions(imported, cwdOfTarget, value.count)
        } catch (error) {
          // 失败留在弹层里，别关掉让人以为导成了
          setSheet((prev) => ({ ...prev, busy: false, error: error instanceof Error ? error.message : String(error) }))
        }
      }

      async function submitImport() {
        if (sheet.source.trim() === '') {
          say('先填一个路径')
          return
        }
        await runImport('')
      }

      /** 第二屏：把勾中的名字用逗号拼回去，带 names 再发一次。 */
      async function confirmImport() {
        if (sheet.picked.length === 0) {
          setSheet((prev) => ({ ...prev, error: '至少勾一个技能' }))
          return
        }
        await runImport(sheet.picked.join(','))
      }

      function togglePicked(name) {
        setSheet((prev) => ({
          ...prev,
          picked: prev.picked.includes(name) ? prev.picked.filter((item) => item !== name) : [...prev.picked, name],
        }))
      }

      /** 打开浏览器：已填过路径就从它所在目录开始（后端会把文件回退到父目录并高亮）。 */
      async function openBrowse() {
        setBrowse({
          open: true,
          phase: 'loading',
          path: '',
          parent: null,
          selected: null,
          entries: [],
          shortcuts: [],
          error: '',
        })
        await loadBrowse(sheet.source.trim())
      }

      async function loadBrowse(path) {
        const seq = ++browseSeq.current
        const hadEntries = browse.entries.length > 0
        // 切换目录时保留旧列表，别先清成「正在读取…」——那会整块闪一下。
        // 只在第一次打开（还没有任何条目）时显示 loading。
        setBrowse((prev) => ({ ...prev, phase: hadEntries ? prev.phase : 'loading', error: '' }))
        try {
          const search = path === '' ? '' : `?path=${encodeURIComponent(path)}`
          const body = await request(`/dsh-skill-yuchen/browse${search}`)
          if (seq !== browseSeq.current) return // 已有更新的请求，丢掉这次过期结果
          setBrowse({
            open: true,
            phase: 'ok',
            path: body.path ?? '',
            parent: body.parent ?? null,
            selected: body.selected ?? null,
            entries: body.entries ?? [],
            shortcuts: body.shortcuts ?? [],
            error: '',
          })
        } catch (error) {
          if (seq !== browseSeq.current) return
          const message = error instanceof Error ? error.message : String(error)
          setBrowse((prev) => ({
            ...prev,
            open: true,
            // 已经有旧列表时不整块换成错误页，避免闪；错误用 toast 提示
            phase: hadEntries ? 'ok' : 'error',
            error: message,
          }))
          if (hadEntries) say(message)
        }
      }

      function pickBrowse(path) {
        // 换了来源路径就回第一屏：旧的候选不再属于这个包
        setSheet((prev) => ({ ...prev, source: path, candidates: [], picked: [], error: '' }))
        setBrowse((prev) => ({ ...prev, open: false }))
      }

      async function openTrash() {
        setTrash({ open: true, phase: 'loading', items: [], error: '', batch: false, picked: [], busy: false })
        try {
          const body = await request('/dsh-skill-yuchen/trash')
          setTrash({ open: true, phase: 'ok', items: body.items ?? [], error: '', batch: false, picked: [], busy: false })
        } catch (error) {
          setTrash({ open: true, phase: 'error', items: [], error: error instanceof Error ? error.message : String(error), batch: false, picked: [], busy: false })
        }
      }

      async function restoreTrash(item) {
        const cwd = typeof item.cwd === 'string' && item.cwd !== '' ? item.cwd : ''
        try {
          const search = cwd === '' ? '' : `?cwd=${encodeURIComponent(cwd)}`
          await request(`/dsh-skill-yuchen/enable${search}`, { method: 'POST', body: { name: item.name, id: item.id } })
          say(`已恢复 ${item.name}`)
          setTrash((prev) => ({ ...prev, items: prev.items.filter((entry) => entry.id !== item.id) }))
          refresh()
        } catch (error) {
          say(error instanceof Error ? error.message : String(error))
        }
      }

      /** 禁用站批量：整行勾选；恢复逐个走 /enable，删除一次性走 /trash-purge。 */
      const trashPickedItems = trash.items.filter((item) => trash.picked.includes(item.id))
      const allTrashPicked = trash.items.length > 0 && trash.items.every((item) => trash.picked.includes(item.id))

      function startTrashBatch() {
        setTrash((prev) => ({ ...prev, batch: true, picked: [], busy: false }))
      }

      function cancelTrashBatch() {
        setTrash((prev) => ({ ...prev, batch: false, picked: [], busy: false }))
      }

      function toggleTrashPicked(id) {
        setTrash((prev) => ({
          ...prev,
          picked: prev.picked.includes(id) ? prev.picked.filter((item) => item !== id) : [...prev.picked, id],
        }))
      }

      function toggleTrashAll() {
        setTrash((prev) => ({
          ...prev,
          picked: allTrashPicked ? [] : prev.items.map((item) => item.id),
        }))
      }

      async function runTrashBatchRestore() {
        const targets = trashPickedItems
        if (targets.length === 0 || trash.busy) return
        setTrash((prev) => ({ ...prev, busy: true }))
        let okCount = 0
        const failed = []
        for (const item of targets) {
          if (item.origin === null) {
            failed.push(`${item.name}（无索引）`)
            continue
          }
          const cwd = typeof item.cwd === 'string' && item.cwd !== '' ? item.cwd : ''
          try {
            const search = cwd === '' ? '' : `?cwd=${encodeURIComponent(cwd)}`
            await request(`/dsh-skill-yuchen/enable${search}`, { method: 'POST', body: { name: item.name, id: item.id } })
            okCount += 1
            setTrash((prev) => ({ ...prev, items: prev.items.filter((entry) => entry.id !== item.id) }))
          } catch {
            failed.push(item.name)
          }
        }
        setTrash((prev) => ({ ...prev, batch: false, picked: [], busy: false }))
        refresh()
        if (failed.length === 0) say(`已恢复 ${okCount} 个技能`)
        else say(`已恢复 ${okCount} 个，失败 ${failed.length} 个：${failed.join('、')}`)
      }

      function openTrashBatchDelete() {
        if (trashPickedItems.length === 0 || trash.busy) return
        setBatchRemove({
          open: true,
          kind: 'trash',
          names: trashPickedItems.map((item) => item.name),
          ids: trashPickedItems.map((item) => item.id),
          busy: false,
          error: '',
        })
      }

      /** 批量彻底删除禁用站条目；成功返回 true，失败把原因留在确认层并返回 false。 */
      async function runTrashPurge(ids) {
        if (!Array.isArray(ids) || ids.length === 0) return false
        try {
          const value = await request('/dsh-skill-yuchen/trash-purge', { method: 'POST', body: { entries: ids } })
          setTrash((prev) => ({
            ...prev,
            batch: false,
            picked: [],
            busy: false,
            items: prev.items.filter((entry) => !ids.includes(entry.id)),
          }))
          say(`已彻底删除 ${value.purged ?? ids.length} 条`)
          refresh()
          return true
        } catch (error) {
          setTrash((prev) => ({ ...prev, busy: false }))
          setBatchRemove((prev) => ({ ...prev, busy: false, error: error instanceof Error ? error.message : String(error) }))
          return false
        }
      }

      /** 取消当前生成任务，并让还没回来的旧响应作废。 */
      function cancelI18nJob() {
        i18nJob.current.seq += 1
        i18nJob.current.controller?.abort()
        i18nJob.current.controller = null
      }

      /** 关闭弹层：取消在途生成，避免请求继续占服务端并发闸。 */
      function closeI18n() {
        cancelI18nJob()
        setI18n({ open: false, skill: null, displayName: '', displayDescription: '', busy: '', error: '' })
      }

      /** 判断异步回来的结果还属不属于当前弹层里的这个技能。 */
      function sameI18nSkill(current, skill) {
        return (
          current.open === true
          && current.skill !== null
          && current.skill.name === skill.name
          && (current.skill.path ?? '') === (skill.path ?? '')
        )
      }

      function openI18n(skill) {
        // 同一个技能可能被反复打开：先把上一单中断掉，再开新弹层。
        cancelI18nJob()
        setI18n({
          open: true,
          skill,
          displayName: skill.displayName ?? '',
          displayDescription: skill.displayDescription ?? '',
          busy: '',
          error: '',
        })
        // 中文介绍默认自动生成：没有已存的介绍才在打开时补一条；
        // 已有（手填或上次生成）就保留，不覆盖、也不白烧一次模型额度。
        if ((skill.displayDescription ?? '').trim() === '') {
          generateDescription(skill, '', false)
        }
      }

      /** 只写手填内容：昵称可以留空（列表回落英文名），但两个都空就没内容可存。 */
      async function saveI18n() {
        const name = i18n.displayName.trim()
        const description = i18n.displayDescription.trim()
        if (name === '' && description === '') {
          setI18n((prev) => ({ ...prev, error: '昵称和中文介绍至少要填一个' }))
          return
        }
        // 空串照原样发过去：服务端当成「清掉这一项」。
        const body = { name: i18n.skill.name, path: i18n.skill.path, displayName: name, displayDescription: description }
        setI18n((prev) => ({ ...prev, busy: 'save', error: '' }))
        try {
          const value = await request(`/dsh-skill-yuchen/i18n${cwdSearchOf(i18n.skill)}`, { method: 'POST', body })
          closeI18n()
          say(`${value.name} → ${value.displayName ?? '（沿用原名）'}`)
          refresh()
        } catch (error) {
          // 写失败（文件被占、sidecar 损坏）留在弹层里显示，别静默关掉
          setI18n((prev) => ({ ...prev, busy: '', error: error instanceof Error ? error.message : String(error) }))
        }
      }

      /** 生成中文介绍：只写介绍，昵称永远手填；announce=false 用于打开弹层时的静默补全。 */
      async function generateDescription(skill, typedName, announce = true, overwrite = false) {
        if (skill === null || skill === undefined) return
        cancelI18nJob()
        const seq = i18nJob.current.seq
        const controller = new AbortController()
        i18nJob.current.controller = controller
        // 客户端看门狗：模型偶发卡住时也要把按钮放回来，不能无限「生成中…」。
        // 30 秒比实测的 2–4 秒宽裕，又短于服务端单次 60 秒超时。
        let timedOut = false
        const timer = setTimeout(() => {
          timedOut = true
          controller.abort()
        }, 30_000)
        setI18n((prev) => (sameI18nSkill(prev, skill) ? { ...prev, busy: 'generate', error: '' } : prev))
        try {
          const body = { name: skill.name, path: skill.path, autoDescription: true }
          // 打开弹层时的自动补全不覆盖已有介绍；手动点「自动生成」才允许覆盖重来。
          if (overwrite) body.overwrite = true
          if (typedName.trim() !== '') body.displayName = typedName.trim()
          const value = await request(`/dsh-skill-yuchen/i18n${cwdSearchOf(skill)}`, {
            method: 'POST',
            body,
            signal: controller.signal,
          })
          if (i18nJob.current.seq !== seq) return
          // 生成成功：把介绍填回输入框，方便用户改；弹层不关，可继续编辑再保存。
          setI18n((prev) =>
            sameI18nSkill(prev, skill)
              ? { ...prev, displayDescription: value.displayDescription ?? prev.displayDescription, busy: '' }
              : prev,
          )
          if (announce) say(`${value.name} → 已生成中文介绍`)
        } catch (error) {
          if (i18nJob.current.seq !== seq) return
          const message = timedOut
            ? '生成超过 30 秒，已中断；可以点「自动生成」重试，或先手填'
            : error instanceof Error
              ? error.message
              : String(error)
          setI18n((prev) => (sameI18nSkill(prev, skill) ? { ...prev, busy: '', error: message } : prev))
        } finally {
          clearTimeout(timer)
          if (i18nJob.current.seq === seq) i18nJob.current.controller = null
        }
      }

      /** 按钮入口：用输入框里当前昵称覆盖重生成一次。 */
      function autoDescribeI18n() {
        return generateDescription(i18n.skill, i18n.displayName, true, true)
      }

      const header = h(
        'div',
        { className: 'sl-head' },
        h('span', { className: 'sl-dot' }),
        h('span', { className: 'sl-title' }, '技能库'),
        h('span', { className: 'sl-meta' }, state.phase === 'ok' ? `${counts.all} 个技能` : ''),
        h('button', { className: 'sl-btn', onClick: refresh, title: '重新读取' }, '刷新'),
      )

      const segments = h(
        'div',
        { className: 'sl-seg' },
        ...[
          ['all', '全部'],
          ['public', '公共'],
          ['toolbox', '工作区'],
        ].map(([key, label]) =>
          h(
            'button',
            { key, 'data-on': scope === key ? '1' : '0', onClick: () => setScope(key) },
            label,
            h('span', { className: 'n' }, counts[key]),
          ),
        ),
      )

      let body
      if (state.phase === 'loading') {
        body = h('div', { className: 'sl-empty' }, '正在读取…')
      } else if (state.phase === 'error') {
        body = h(
          'div',
          { className: 'sl-empty' },
          h('div', null, '读不到技能列表：'),
          h('div', { style: { opacity: 0.7, wordBreak: 'break-all' } }, state.message),
          h('button', { className: 'sl-btn', style: { marginTop: 10 }, onClick: refresh }, '重试'),
        )
      } else if (visible.length === 0) {
        // 空态别只给一行灰字：说清为什么空，并给一个能直接点的出口
        body = h(
          'div',
          { className: 'sl-empty' },
          h('div', { className: 'sl-empty-t' }, q !== '' ? '没有匹配的技能' : '还没有技能'),
          h(
            'div',
            { className: 'sl-empty-d' },
            q !== ''
              ? '换个关键词，或切到「全部」再看'
              : '公共技能放在 ~/.dsh/skills，工作区技能放在各仓库根的 .dsh/skills；也可以直接导入一个目录、.zip 或 .md',
          ),
          q !== ''
            ? null
            : h(
                'button',
                {
                  className: 'sl-primary',
                  style: { marginTop: 12 },
                  onClick: () => setSheet({ ...closedSheet(), open: true, target: 'public' }),
                },
                '导入技能',
              ),
        )
      } else {
        body = h(
          'div',
          { className: 'sl-list' },
          ...sections.map((section) =>
            h(
              'div',
              { key: section.key },
              h(
                'div',
                { className: 'sl-group' },
                h('span', { className: 'dot', style: { background: SCOPE[section.scope].color } }),
                h('span', { className: 'sl-group-t', title: section.title }, section.title),
                h('span', { className: 'c' }, section.items.length),
              ),
              ...section.items.map((skill) =>
                h(Card, {
                  key: `${section.key}:${skill.name}`,
                  skill,
                  onDelete: openDelete,
                  onDisable: openDisable,
                  onI18n: openI18n,
                  onMove: openMove,
                  onAudit: openAudit,
                  batch: batch.on,
                  picked: batch.picked.includes(keyOf(skill)),
                  onToggle: () => toggleBatch(keyOf(skill)),
                }),
              ),
            ),
          ),
        )
      }

      // 顶部工具条：导入 / 多选 / 禁用站。多选模式下整条换成勾选操作。
      const toolbar = batch.on
        ? h(
            'div',
            { className: 'sl-bar' },
            h('span', { className: 'sl-batch-count' }, `已选 ${batch.picked.length}`),
            h(
              'button',
              { className: 'sl-btn', onClick: toggleBatchAll },
              allBatchPicked ? '全不选' : '全选',
            ),
            h(
              'button',
              { className: 'sl-btn', disabled: batch.picked.length === 0 || batch.busy, onClick: runBatchDisable },
              batch.busy ? '处理中…' : '禁用',
            ),
            h(
              'button',
              {
                className: 'sl-btn',
                style: { color: '#e5675c' },
                disabled: batch.picked.length === 0 || batch.busy,
                onClick: openBatchDelete,
              },
              '删除',
            ),
            h('button', { className: 'sl-link', onClick: stopBatch }, '取消'),
          )
        : h(
            'div',
            { className: 'sl-bar' },
            h(
              'button',
              {
                className: 'sl-primary',
                onClick: () => setSheet({ ...closedSheet(), open: true, target: 'public' }),
              },
              '导入',
            ),
            h('button', { className: 'sl-btn', disabled: batchableVisible.length === 0, onClick: startBatch }, '多选'),
            h('button', { className: 'sl-btn', onClick: openDoctor }, '检测'),
            h('button', { className: 'sl-link', onClick: openTrash }, `禁用站 ${state.phase === 'ok' ? state.trash : 0}`),
          )

      return h(
        'div',
        { className: 'sl-root' },
        header,
        toolbar,
        segments,
        h(
          'div',
          { className: 'sl-search' },
          h('input', {
            value: query,
            placeholder: '搜索名字或描述',
            onInput: (event) => setQuery(event.target.value),
          }),
        ),
        body,
        h(Sheet, {
          open: sheet.open,
          source: sheet.source,
          target: sheet.target,
          conflict: sheet.conflict,
          busy: sheet.busy,
          candidates: sheet.candidates,
          picked: sheet.picked,
          error: sheet.error,
          workspaces,
          // 改了来源就等于换了包，候选作废，回第一屏
          onSource: (value) => setSheet((prev) => ({ ...prev, source: value, candidates: [], picked: [] })),
          onTarget: (value) => setSheet((prev) => ({ ...prev, target: value })),
          onConflict: (value) => setSheet((prev) => ({ ...prev, conflict: value })),
          onClose: () => setSheet(closedSheet()),
          onSubmit: submitImport,
          onBrowse: openBrowse,
          onPick: togglePicked,
          onPickAll: (names) => setSheet((prev) => ({ ...prev, picked: names })),
          onConfirm: confirmImport,
          onBack: () => setSheet((prev) => ({ ...prev, candidates: [], picked: [], error: '' })),
        }),
        h(BrowseSheet, {
          open: browse.open,
          phase: browse.phase,
          path: browse.path,
          parent: browse.parent,
          selected: browse.selected,
          entries: browse.entries,
          shortcuts: browse.shortcuts,
          workspaces,
          error: browse.error,
          onEnter: loadBrowse,
          onPick: pickBrowse,
          onRefresh: () => loadBrowse(browse.path),
          onClose: () => setBrowse((prev) => ({ ...prev, open: false })),
        }),
        h(TrashSheet, {
          open: trash.open,
          phase: trash.phase,
          items: trash.items,
          error: trash.error,
          batch: trash.batch,
          picked: trash.picked,
          busy: trash.busy,
          allPicked: allTrashPicked,
          workspaces,
          onRestore: restoreTrash,
          onStartBatch: startTrashBatch,
          onCancelBatch: cancelTrashBatch,
          onToggle: toggleTrashPicked,
          onToggleAll: toggleTrashAll,
          onBatchRestore: runTrashBatchRestore,
          onBatchDelete: openTrashBatchDelete,
          onClose: () => setTrash((prev) => ({ ...prev, open: false, batch: false, picked: [], busy: false })),
        }),
        h(I18nSheet, {
          open: i18n.open,
          skill: i18n.skill,
          displayName: i18n.displayName,
          displayDescription: i18n.displayDescription,
          busy: i18n.busy,
          error: i18n.error,
          onName: (value) => setI18n((prev) => ({ ...prev, displayName: value })),
          onDesc: (value) => setI18n((prev) => ({ ...prev, displayDescription: value })),
          onAuto: autoDescribeI18n,
          onSave: saveI18n,
          onClose: closeI18n,
        }),
        h(DeleteSheet, {
          open: remove.open,
          skill: remove.skill,
          busy: remove.busy,
          error: remove.error,
          onConfirm: confirmDelete,
          onClose: () => setRemove((prev) => ({ ...prev, open: false })),
        }),
        h(DisableSheet, {
          open: disable.open,
          skill: disable.skill,
          busy: disable.busy,
          error: disable.error,
          onConfirm: confirmDisable,
          onClose: () => setDisable((prev) => ({ ...prev, open: false })),
        }),
        h(MoveSheet, {
          open: move.open,
          skill: move.skill,
          targets: move.targets,
          picked: move.picked,
          busy: move.busy,
          error: move.error,
          onToggle: toggleMoveTarget,
          onSubmit: confirmMove,
          onClose: () => setMove((prev) => ({ ...prev, open: false })),
        }),
        h(DoctorSheet, {
          open: doctor.open,
          phase: doctor.phase,
          data: doctor.data,
          error: doctor.error,
          auditCount: pendingDescription.length,
          onAudit: () => openAudit(null),
          onRefresh: runDoctor,
          onBatchOptimize: openBatchOptimize,
          onHistory: openHistory,
          onClose: () => setDoctor((prev) => ({ ...prev, open: false })),
        }),
        h(HistorySheet, {
          open: history.open,
          phase: history.phase,
          data: history.data,
          error: history.error,
          batch: historyPick.on,
          picked: historyPick.picked,
          onRestore: previewRestore,
          onStartBatch: startHistoryBatch,
          onCancelBatch: cancelHistoryBatch,
          onToggle: toggleHistoryPicked,
          onToggleAll: toggleHistoryAll,
          onBatchRestore: previewBatchRestore,
          onClose: closeHistory,
        }),
        h(BatchRestoreSheet, {
          open: batchRestore.open,
          phase: batchRestore.phase,
          data: batchRestore.data,
          error: batchRestore.error,
          busy: batchRestore.busy,
          onApply: applyBatchRestore,
          onBack: closeBatchRestore,
          onClose: closeBatchRestore,
        }),
        h(RestoreSheet, {
          open: restore.open,
          phase: restore.phase,
          data: restore.data,
          error: restore.error,
          busy: restore.busy,
          onConfirm: confirmRestore,
          onClose: () => setRestore((prev) => ({ ...prev, open: false })),
        }),
        h(BatchOptimizeSheet, {
          open: batchOptimize.open,
          phase: batchOptimize.phase,
          candidates: batchOptimize.candidates,
          picked: batchOptimize.picked,
          data: batchOptimize.data,
          error: batchOptimize.error,
          busy: batchOptimize.busy,
          onToggle: toggleBatchPath,
          onToggleAll: toggleAllBatch,
          onPreview: previewBatchOptimize,
          onBack: backToBatchSelect,
          onApply: applyBatchOptimize,
          onClose: () =>
            setBatchOptimize((prev) => (prev.busy ? prev : { ...prev, open: false, error: '' })),
        }),
        h(BatchDeleteSheet, {
          open: batchRemove.open,
          names: batchRemove.names,
          busy: batchRemove.busy,
          error: batchRemove.error,
          onConfirm: confirmBatchDelete,
          onClose: () => setBatchRemove((prev) => ({ ...prev, open: false })),
        }),
        h(I18nAuditSheet, {
          open: audit.open,
          items: auditItems,
          busy: audit.busy,
          error: audit.error,
          onOne: (skill) => void fillAudit([skill]),
          onAll: (items) => void fillAudit(items),
          onClose: () => setAudit((prev) => (prev.busy ? prev : { ...prev, open: false, error: '' })),
        }),
        h('div', { className: 'sl-toast', 'data-on': toast.on ? '1' : '0' }, toast.text),
      )
    }

    /** 面板标题（tab 条上的文字）。 */
    function Title() {
      return h('span', null, '技能库')
    }

    /** 左侧栏那一行的图标。 */
    function Logo() {
      return h(
        'svg',
        {
          width: 16,
          height: 16,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        },
        h('path', { d: 'M12 3 4 7v10l8 4 8-4V7l-8-4Z' }),
        h('path', { d: 'M4 7l8 4 8-4M12 11v10' }),
      )
    }

    /** 整页形态：左侧栏点进来时渲染。 */
    function Page() {
      return h('div', { className: 'sl-page' }, h(Panel))
    }

    /**
     * 真正干活的挂载；服务不在就返回 false。
     * 形状照抄 dsh-context 的可用实现：guide 是**数组**，正文与标题各注册一个 slot。
     */
    function mount(scoped, disposers) {
      const tabs = scoped.sidebarRightTabs
      if (tabs === undefined || typeof tabs.register !== 'function') return false
      ensureStyles()
      const push = (dispose) => {
        if (typeof dispose === 'function') disposers.push(dispose)
      }

      push(
        tabs.register({
          id: ID,
          kind: KIND,
          title: () => '技能库',
          guide: [
            {
              id: ID,
              order: 30,
              title: () => '技能库',
              description: () => '查看、导入、命名、禁用与删除技能',
            },
          ],
        }),
      )
      push(
        scoped.slots.inject('sidebar.right.pane.tab', () =>
          scoped.slots.register({ name: 'sidebar.right.pane.tab', key: ID }, Panel),
        ),
      )
      push(
        scoped.slots.inject('sidebar.right.pane.tab.title', () =>
          scoped.slots.register({ name: 'sidebar.right.pane.tab.title', key: ID }, Title),
        ),
      )
      return true
    }

    return {
      name: ID,
      // 只声明真正会阻塞的服务。`sidebarRightTabs` **不**写进 inject：
      // 它是 ctx.reflect.provide 出来的，用 ctx.inject 在里面拿（cordis 对没声明的
      // 服务是直接抛错的，写进 inject 又会在服务名对不上时永远不 apply）。
      inject: ['slots'],
      apply(ctx) {
        // 左侧栏入口 + 整页：`sidebar.panellist` 的 id 与 `main` 的 key 同名，
        // 点左侧那一行就切到这一页（dshmarket 的「插件市场」是同一套写法）。
        //
        // 必须走 slots.inject 等槽就绪：这两个槽由 ui-sidebar 声明，我们的 apply
        // 可能比它早，直接 register 会抛（"slot 不存在"），而抛错会被 effect 吞掉，
        // 表现就是"左侧什么都没有、也不报错"。
        ctx.effect(() => {
          const disposers = []
          const push = (dispose) => {
            if (typeof dispose === 'function') disposers.push(dispose)
          }
          try {
            push(
              ctx.slots.inject('sidebar.panellist', () => {
                const dispose = ctx.slots.register(
                  { name: 'sidebar.panellist', id: ID, order: 2, label: () => '技能库' },
                  Logo,
                )
                // 留一条痕迹：槽等到了、行确实建了。排查"左侧不显示"时这条比什么都直接。
                console.info('[dsh-skill-yuchen] 左侧栏入口已注册')
                return dispose
              }),
            )
            push(ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: ID }, Page)))
          } catch (error) {
            console.warn('[dsh-skill-yuchen] 左侧栏入口注册失败：', error)
          }
          return () => {
            for (const dispose of disposers.splice(0)) dispose()
          }
        }, 'skill-library page')

        ctx.inject(['sidebarRightTabs'], (scoped) => {
          const disposers = []
          let mounted = false
          try {
            mounted = mount(scoped, disposers)
          } catch (error) {
            console.warn('[dsh-skill-yuchen] 面板注册失败：', error)
          }
          if (!mounted) {
            for (const dispose of disposers.splice(0)) dispose()
            if (scoped.sidebarRightTabs === undefined) {
              console.warn('[dsh-skill-yuchen] sidebarRightTabs 一直没出现，面板不注册')
            }
            return
          }
          return () => {
            for (const dispose of disposers.splice(0)) dispose()
          }
        })
      },
    }
  },
})

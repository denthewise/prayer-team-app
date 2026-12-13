import type { Ctx } from './deps.js';
import { ROLE_LABELS } from './db.js';

export const esc = (v: unknown): string =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** Keep only characters that are safe in a tel: link. */
export const telHref = (phone: string): string => `tel:${phone.replace(/[^0-9+]/g, '')}`;

export const csrfField = (ctx: Ctx | undefined): string =>
  ctx ? `<input type="hidden" name="_csrf" value="${esc(ctx.csrf)}">` : '';

export interface LayoutOpts {
  title: string;
  active?: 'requests' | 'weeks' | 'review' | 'people' | 'audit';
  ctx?: Ctx;
  demo: boolean;
  flash?: string;
  body: string;
}

export function layout(o: LayoutOpts): string {
  const roles = o.ctx?.roles ?? [];
  const link = (key: NonNullable<LayoutOpts['active']>, href: string, label: string) =>
    `<a href="${href}" class="${o.active === key ? 'active' : ''}">${label}</a>`;
  const nav: string[] = [];
  if (roles.includes('member') || roles.includes('content_admin')) nav.push(link('requests', '/', 'Requests'), link('weeks', '/weeks', 'Weeks'));
  if (roles.includes('content_admin')) nav.push(link('review', '/review', 'Review &amp; sync'));
  if (roles.includes('people_admin')) nav.push(link('people', '/admin/users', 'People'), link('audit', '/admin/audit', 'Audit log'));
  const who = o.ctx
    ? `<span class="who">${esc(o.ctx.user.display_name)}</span><span class="rolepill">${esc(roles.map((r) => ROLE_LABELS[r]).join(' · '))}</span>
       <form method="post" action="/logout" class="inline">${csrfField(o.ctx)}<button class="small">Sign out</button></form>`
    : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${esc(o.title)} · Prayer Team</title>
<link rel="stylesheet" href="/static/style.css"></head>
<body>
${o.demo ? '<div class="demo">DEMO MODE: simulated Planning Center, fake people and fake requests. No real data.</div>' : ''}
<header class="top"><span class="brand">Prayer Team</span><nav class="pills">${nav.join('')}</nav><div class="right">${who}</div></header>
<div class="panel"><main>
${o.flash ? `<p class="flash">${esc(o.flash)}</p>` : ''}
${o.body}
</main></div></body></html>`;
}

export const CSS = `
:root{--ink:#1f1f1f;--text:#3d3d3d;--muted:#6b6b6b;--line:#e0e0e0;--bar:#ececec;--blue:#007acc;--blue-dark:#0063a8;--warn:#8a5a00;--bad:#b3261e}
*{box-sizing:border-box}
html{background:#fff}
body{margin:0;min-height:100vh;font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:var(--text);
  background:linear-gradient(112deg,#bbcfa5,#b7d7b8 40%,#8cc3e8) fixed}
a{color:var(--blue);text-decoration:none}a:hover{text-decoration:underline}
.demo{background:#fff3cd;color:#5c4400;text-align:center;padding:.35rem;font-size:.85rem}
/* top bar: app name, pill navigation, signed-in user */
header.top{display:flex;gap:1rem;align-items:center;padding:.6rem 1rem;flex-wrap:wrap}
.brand{font-size:17px;font-weight:600;color:var(--ink);margin-right:.5rem}
nav.pills{display:flex;gap:.25rem;flex:1;flex-wrap:wrap}
nav.pills a{color:var(--ink);padding:.25rem .8rem;border-radius:999px;border:1px solid transparent}
nav.pills a:hover{background:rgba(255,255,255,.35);text-decoration:none}
nav.pills a.active{background:rgba(255,255,255,.6);border-color:rgba(255,255,255,.3)}
.right{display:flex;gap:.6rem;align-items:center}
.who{color:var(--ink)}.rolepill{font-size:12px;color:var(--text);background:rgba(255,255,255,.5);padding:.05rem .5rem;border-radius:999px}
/* one big white panel holds the page, like a sheet of paper */
.panel{background:#fff;border-radius:8px;margin:0 .5rem .5rem;min-height:calc(100vh - 6rem);box-shadow:0 1px 3px rgba(0,0,0,.12)}
main{max-width:88rem;margin:0 auto;padding:1.25rem 1.5rem 2rem}
h1{font-size:28px;font-weight:400;color:var(--ink);margin:0 0 .9rem}
h2{font-size:16px;font-weight:600;color:var(--ink);margin:1.25rem 0 .5rem}
/* tabs with a blue underline on the active one */
.tabbar{display:flex;gap:1.5rem;border-bottom:1px solid var(--line);margin:0 0 1rem;flex-wrap:wrap}
.tabbar a,.tabbar strong{padding:.5rem .1rem;font-size:15px;color:var(--ink);font-weight:400;margin-bottom:-1px;border-bottom:2px solid transparent}
.tabbar a:hover{text-decoration:none;border-bottom-color:var(--line)}
.tabbar strong.active{font-weight:600;color:var(--text);border-bottom-color:var(--blue)}
/* lists: grey section bars, quiet rows, small uppercase column headers */
table{width:100%;border-collapse:collapse}
th{text-align:left;font-size:12px;font-weight:700;letter-spacing:.15em;text-transform:uppercase;color:var(--muted);padding:.5rem .6rem;border-bottom:1px solid var(--line)}
td{padding:.55rem .6rem;border-bottom:1px solid var(--line);vertical-align:top}
tr:hover td{background:#fafafa}
.card{background:#fff;border:1px solid var(--line);border-radius:6px;padding:.9rem 1.1rem;margin:0 0 .75rem}
.card:target{outline:2px solid var(--blue)}
.sectionbar{background:var(--bar);font-size:12px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:var(--text);padding:.45rem .75rem;border-radius:4px;margin:1rem 0 .6rem}
label{display:block;margin:.6rem 0 .2rem;font-weight:600;font-size:13px;color:var(--text)}
input[type=text],input[type=date],select,textarea{width:100%;padding:.4rem .5rem;border:1px solid var(--line);border-radius:4px;font:inherit;color:var(--text);background:#fff}
input:focus,select:focus,textarea:focus{outline:2px solid rgba(0,122,204,.35);border-color:var(--blue)}
textarea{min-height:5.5rem}
/* buttons: blue for the main action, small white bordered for the rest */
button,.btn{background:var(--blue);color:#fff;border:1px solid var(--blue);border-radius:4px;padding:.35rem .8rem;font:inherit;cursor:pointer;display:inline-block;text-decoration:none}
button:hover,.btn:hover{background:var(--blue-dark);text-decoration:none}
button.secondary,button.small{background:#fff;color:var(--text);border:1px solid var(--line);font-size:13px;padding:.25rem .6rem}
button.secondary:hover,button.small:hover{background:#f4f4f4}
button.danger{background:#fff;color:var(--bad);border:1px solid #e6b8b4;font-size:13px;padding:.25rem .6rem}
button.danger:hover{background:#fdeceb}
button.link{background:none;border:0;color:var(--blue);padding:0}
form.inline{display:inline}
.muted{color:var(--muted)}.flag{color:var(--warn);font-weight:600}
.flash{background:#e8f4fc;border:1px solid #b6dbf2;padding:.5rem .75rem;border-radius:4px;margin:0 0 1rem}
.pill{display:inline-block;font-size:12px;padding:.05rem .5rem;border-radius:999px;background:#eef0f2;color:var(--muted)}
.row{display:flex;gap:.5rem;flex-wrap:wrap;align-items:center}
details{margin:.5rem 0 0}
details>summary{cursor:pointer;color:var(--blue);padding:.2rem 0}
details[open]>summary{margin-bottom:.5rem}
details .inner{border-top:1px solid var(--line);padding-top:.6rem}
.check{display:flex;gap:.5rem;align-items:center;font-size:15px;font-weight:600;margin:.4rem 0}.check input{width:1.1rem;height:1.1rem}
.followup .row{gap:.75rem;flex-wrap:nowrap}.followup label.check{margin:0;white-space:nowrap}.followup button{margin-left:.25rem}.row.head{gap:.4rem .9rem}.followup select{width:auto}.followup textarea{margin-top:.4rem}
.contact{margin:0}.weeks{margin:-.4rem 0 1rem;color:var(--muted)}
.crumb{color:var(--muted);font-size:16px;margin:0 0 .15rem}
.weekpick{display:flex;gap:.6rem;align-items:center;margin:0 0 1rem;position:relative}
.btngroup{display:inline-flex}.btngroup .sq+.sq{border-left:0}.btngroup .sq:first-child{border-radius:6px 0 0 6px}.btngroup .sq:last-child{border-radius:0 6px 6px 0}
.sq{display:inline-flex;width:2.6rem;height:2.6rem;align-items:center;justify-content:center;border:1px solid var(--line);border-radius:4px;background:#fff;color:var(--text);font-size:18px;text-decoration:none}
a.sq:hover{background:#f4f4f4;text-decoration:none}.sq.off{color:#c4c4c4}
.pillbtn{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:.55rem 1.4rem;font-size:16px;background:#fff;color:var(--ink);cursor:pointer;list-style:none}
.pillbtn::-webkit-details-marker{display:none}a.pillbtn:hover{background:#f4f4f4;text-decoration:none}
.dd{margin:0;position:relative}.dd>summary.sq{margin:0;padding:0;cursor:pointer;list-style:none;font-size:14px}.dd>summary.sq::-webkit-details-marker{display:none}.pillbtn.chip{cursor:default}.chip-btn{cursor:pointer}.dd.chipdd>summary.pillbtn{margin:0;min-width:11rem;text-align:center}
.dd .menu .sep{border-top:1px solid var(--line);margin:.3rem 0}
.pager{display:flex;gap:.75rem;align-items:center;margin:1rem 0;color:var(--muted)}.num{text-align:right;white-space:nowrap}
.weeknote{margin:-.5rem 0 .8rem}.dd .menu{position:absolute;z-index:5;top:3rem;left:0;min-width:16rem;background:#fff;border:1px solid var(--line);border-radius:6px;box-shadow:0 4px 14px rgba(0,0,0,.15);padding:.3rem;max-height:20rem;overflow:auto}
.dd .menu a{display:block;padding:.35rem .6rem;color:var(--ink);border-radius:4px}.dd .menu a:hover{background:#f1f6fb;text-decoration:none}.dd .menu a.cur{background:#e8f4fc;font-weight:600}
.sheet{font-size:13px}.sheet th{background:var(--bar);border-bottom:1px solid var(--line)}
.sheet td{padding:.4rem .5rem;vertical-align:top}.sheet tbody tr:nth-child(even) td{background:#fafafa}.sheet tr:target td{background:#e8f4fc}
.sheet .nm{font-weight:600;white-space:nowrap}.sheet .nw{white-space:nowrap}.sheet .em{white-space:nowrap}.sheet .rq{min-width:18rem}
.sheet .fu{min-width:17rem}.sheet tr.done td{color:var(--muted)}.small{font-size:12px}
.sheet .followup .row{gap:.5rem}.sheet .followup select{padding:.15rem .3rem;font-size:13px}.sheet .followup button{padding:.15rem .6rem;font-size:13px}
.sheet label.check{font-size:13px}.sheet details{margin:.3rem 0 0}.sheet details textarea{min-height:3rem;margin-top:.3rem}
table.hist{margin:.3rem 0}table.hist th{background:none;padding:.15rem .4rem}table.hist td{padding:.15rem .4rem;border-bottom:1px solid var(--line)}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:.75rem}
@media(max-width:600px){.grid2{grid-template-columns:1fr}.who{display:none}}
`;

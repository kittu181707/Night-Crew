export function esc(value: unknown) {
  return String(value ?? 'Not recorded').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

export function page(title: string, label: string, meta: string, content: string) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; base-uri 'none'">
<title>${esc(title)} · Night Crew</title>
<link rel="stylesheet" href="../nightcrew.css"></head><body><header><div>
<svg viewBox="0 0 280 133" aria-hidden="true"><defs><linearGradient id="dawn" x2="0" y2="1"><stop stop-color="#ffd58c"/><stop offset="1" stop-color="#ec8261"/></linearGradient></defs>
<path d="M65 100a75 75 0 0 1 150 0" fill="url(#dawn)"/><g fill="none" stroke="#86cabe"><path d="M0 101h280M35 109h210M78 117h125M113 125h55"/><path d="M45 19v20m-10-10h20m180 28v14m-7-7h14M195 5v12m-6-6h12"/></g></svg>
<nav><b>✦ Night Crew</b> &nbsp; / &nbsp; ${esc(label)}</nav><h1>${esc(title)}</h1><p>${esc(meta)}</p></div></header>
<main>${content}</main></body></html>`;
}

export function section(n: string, title: string, body: string) {
  return `<section><h2><small>${n}</small>${title}</h2>${body || '<p class="muted">None recorded.</p>'}</section>`;
}

export const stylesheet = `
*{box-sizing:border-box}body{margin:0;background:#f6f5ef;color:#17283b;font:16px/1.55 system-ui,sans-serif}
main,header>div{max-width:1056px;margin:auto;padding:32px clamp(18px,5vw,48px)}
header{background:#11223a;color:#f8f5e9}header>div{position:relative;overflow:hidden;padding-bottom:65px}
nav,small,code,.tag{font:13px/1.6 ui-monospace,Consolas,monospace;overflow-wrap:anywhere}
nav{letter-spacing:.14em;text-transform:uppercase;color:#9dd9ce}nav b{color:#ffc879}
h1,h2{font:normal clamp(38px,6vw,64px)/1.12 Georgia,serif;letter-spacing:-.035em;margin:26px 0 10px;overflow-wrap:anywhere}
h1,header p{position:relative;max-width:72%}header p{color:#cdddea;margin:0}svg{position:absolute;width:30%;right:3%;bottom:15%}
h2{font-size:30px;margin:0 0 15px}h2 small{color:#38726a;margin-right:14px;vertical-align:middle}
section{padding:27px 0;border-bottom:1px solid #cdd4ce}a{color:#075f5b;font-weight:600;text-underline-offset:4px;overflow-wrap:anywhere}
p{margin:6px 0}small,.muted{color:#526373}.stats{display:flex;flex-wrap:wrap;position:relative;margin-top:-65px;background:white;border-radius:12px;border:1px solid #d7dfdb;box-shadow:0 6px 16px #1020330c}
.stats div{flex:1 0 100px;padding:18px;text-align:center}.stats b{display:block;font:36px Georgia,serif}.stats div:first-child{background:#b7eadc;border-radius:11px}
.row{display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;padding:15px 0;border-top:1px solid #dde1db}
.row>div{flex:1;min-width:190px;overflow-wrap:anywhere}.row:last-child{padding-bottom:0}.tag{padding:4px 10px;border-radius:6px;background:#d3eee2;color:#17564f}
.warn{background:#ffe4bf;color:#803900}.track{display:flex;height:22px;overflow:hidden;gap:2px;border-radius:5px;margin:14px 0}
.track a{background:#397d78;min-width:2px}.track a:nth-child(even){background:#213956}.track a.alert{background:#cb6027}
.samples{overflow:auto;max-height:26rem}.samples table{min-width:680px}.samples thead th{position:sticky;top:0;background:#11223a;color:white}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{padding:10px 6px;text-align:left;border-bottom:1px solid #dce0db;overflow-wrap:anywhere}
details{margin:16px 0}summary{cursor:pointer;color:#075f5b;font-weight:600}li{margin:.45em 0;overflow-wrap:anywhere}
footer{margin:24px 0}code{display:block}article{background:white;border:1px solid #d7dfdb;border-radius:10px;padding:18px;margin:10px 0}
@media(max-width:660px){svg{width:95px;top:10px;right:0}h1,header p{max-width:100%}nav{max-width:75%}.stats div{flex-basis:33%;padding:11px 4px}body{font-size:14px}}
@media print{body,header{background:white;color:black}svg{display:none}nav,header p{color:black}section{break-inside:avoid}}

` + Array.from({ length: 101 }, (_, i) =>
  `.track .duration-${i}{flex:${i}}
`).join('');

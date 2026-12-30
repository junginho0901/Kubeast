// Draft: one console window that rises out of the first screen and follows one incident as the page scrolls.
// No library; the page's own scroll is untouched. u is the place in the story: 0 the first screen, then the scenes.
(function () {
  var tale = document.getElementById('tale'), stage = tale.querySelector('.tale-stage'), win = tale.querySelector('.tale-win')
  var hero = tale.querySelector('.hero'), text = hero.querySelector('.hero-text'), art = hero.querySelector('.hero-art')
  var items = [].slice.call(tale.querySelectorAll('.tale-words li')), foot = tale.querySelector('.tale-foot'), more = tale.querySelector('.tale-more'), chips = [].slice.call(more.querySelectorAll('li')), ticks = tale.querySelector('.tale-ticks')
  var still = matchMedia('(prefers-reduced-motion: reduce)'), narrow = matchMedia('(max-width: 1000px)')
  var LAST = 14.05, AT = [1, 2.05, 3.1, 4.1, 4.98, 5.97, 7.17, 8.17, 8.82, 9.92, 10.75, 11.65] // where each scene starts, and where the last one ends
  // The scenes 4-5 and 9-11 stand between the others: old(u) is the others' own clock, which waits meanwhile, and at(o) its reverse.
  var A = 4.08, GAP = 1.77, Z = 7, REST = 1.95
  var old = function (u) { return u < A ? u : u < A + GAP ? A : u < Z + GAP ? u - GAP : Z }
  var at = function (o) { return o <= A ? o : o < Z ? o + GAP : o + GAP + REST }
  var L = function (ko, en) { return '<span lang="ko">' + ko + '</span><span lang="en">' + en + '</span>' }
  var clamp = function (v) { return v < 0 ? 0 : v > 1 ? 1 : v }
  var part = function (p, a, b) { return clamp((p - a) / (b - a)) }
  var ease = function (t) { return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2 }
  var mix = function (a, b, t) { return a + (b - a) * t }
  var fade = function (u, a, b, c, d) { return ease(part(u, a, b)) * (1 - ease(part(u, c, d))) }
  function keys(u, rows) { // rows of [place, values...]: the values at u, eased between two rows
    if (u <= rows[0][0]) return rows[0].slice(1)
    for (var i = 1; i < rows.length; i++) if (u <= rows[i][0]) { var a = rows[i - 1], b = rows[i], t = ease(part(u, a[0], b[0])); return a.slice(1).map(function (v, n) { return mix(v, b[n + 1], t) }) }
    return rows[rows.length - 1].slice(1)
  }
  function show(el, v) { el.style.opacity = v; el.style.visibility = v > .002 ? 'visible' : 'hidden' }

  // ---- the console's screens (1200 x 750), made after the 0.9.0 screens with made-up names
  var HOT = '#fb923c', B = '#38bdf8', V = '#a78bfa', G = '#34d399', Y = '#fbbf24', R = '#f87171'
  var QUERY = 'sum by (pod) (increase(kube_pod_container_status_restarts_total{namespace="commerce"}[10m]))'
  var hot = [], heal = []
  for (var i = 0; i <= 60; i++) hot.push(i < 35 ? 0 : i < 37 ? 1 : i < 40 ? 2 : i < 45 ? 3 : 4)
  for (i = 0; i <= 60; i++) heal.push(i < 15 ? 0 : i < 17 ? 1 : i < 20 ? 2 : i < 25 ? 3 : i < 48 ? 4 : i < 50 ? 3 : i < 52 ? 2 : i < 54 ? 1 : 0)
  var wave = function (base, amp, seed) { return hot.map(function (_, n) { return base + amp * (Math.sin(n * .55 + seed) + .5 * Math.sin(n * 1.3 + seed * 2)) }) }
  var line = function (v, w, h, max) { return v.map(function (y, n) { return (n ? 'L' : 'M') + (n / (v.length - 1) * w).toFixed(1) + ' ' + (h - y / max * h).toFixed(1) }).join('') }
  function chart(x, y, w, h, max, step, times, series) {
    var s = '<svg style="left:' + x + 'px;top:' + y + 'px" width="' + w + '" height="' + h + '">'
    for (var g = 0; g <= max; g += step) { var gy = h - g / max * h; s += '<line x1="0" x2="' + w + '" y1="' + gy + '" y2="' + gy + '" stroke="#ffffff12"/><text x="-10" y="' + (gy + 4) + '" text-anchor="end">' + g + (max > 10 ? '%' : '') + '</text>' }
    times.forEach(function (t, n) { s += '<text x="' + n / 3 * w + '" y="' + (h + 22) + '" text-anchor="' + (n === 3 ? 'end' : n ? 'middle' : 'start') + '">' + t + '</text>' })
    series.forEach(function (q) {
      if (q.fill) s += '<path class="draw" d="' + line(q.v, w, h, max) + 'L' + w + ' ' + h + 'L0 ' + h + 'Z" fill="' + q.c + '" opacity=".13"/>'
      s += '<path' + (q.fill ? ' class="draw"' : '') + ' d="' + line(q.v, w, h, max) + '" fill="none" stroke="' + q.c + '" stroke-width="' + (q.fill ? 2.6 : 1.8) + '" stroke-linejoin="round"/>'
    })
    return s + '</svg>'
  }
  var panel = function (x, y, w, h, title, inner) { return '<div class="k-panel" style="left:' + x + 'px;top:' + y + 'px;width:' + w + 'px;height:' + h + 'px"><b>' + title + '</b>' + inner + '</div>' }
  var groups = [['Core', ['Overview', 'Cluster View', 'Infra Map', 'Alerts', 'AI Chat', 'Change History']], ['Observability', ['Dashboards', 'Explore', 'Logs']], ['Workloads', ['Pods', 'Deployments']]]
  var side = function (on, cluster) { return '<div class="k-side"><div class="k-brand"><img src="icon.svg" alt="">Kubeast</div><div class="k-pick">' + (cluster || '<i></i>prod-seoul') + '</div>' + groups.map(function (g) { return '<small>' + g[0] + '</small>' + (g[1].indexOf(on) < 0 && g[0] !== 'Core' ? '' : g[1].map(function (n) { return '<span class="n' + (n === on ? ' on' : '') + '">' + n + '</span>' }).join('')) }).join('') + '<small>Network</small><small>Security</small><small>Helm</small></div>' }
  var head = function (title, sub, tools) { return '<h5>' + title + '</h5><div class="k-sub">' + sub + '</div><div class="k-tools">' + (tools || '') + '</div>' }
  var bars = function (rows, cls) { return '<div class="bars ' + (cls || '') + '">' + rows.map(function (r) { return '<div>' + r[0] + '<i style="--v:' + r[2] + '%;--c:' + (r[3] || B) + '"></i><u>' + r[1] + '</u></div>' }).join('') + '</div>' }
  var refresh = '<span class="k-btn">' + L('새로고침', 'Refresh') + '</span>'
  function dash(cls, data, times, ready) {
    var small = [chart(52, 56, 268, 142, 100, 50, times, [{ v: wave(56, 9, 1), c: Y }, { v: wave(38, 7, 3), c: V }, { v: wave(22, 6, 5), c: B }]), chart(52, 56, 268, 142, 100, 50, times, [{ v: wave(66, 3, 2), c: V }, { v: wave(47, 2, 4), c: B }, { v: wave(30, 2, 6), c: G }])]
    return '<div class="k-screen ' + cls + '">' + side('Dashboards') + '<div class="k-main">' + head('Commerce services', 'prod · commerce', '<span class="k-btn">' + L('지난 1h', 'Last 1h') + '</span><span class="k-btn go">' + L('편집', 'Edit') + '</span>')
      + panel(24, 102, 308, 104, 'Pods ready', ready) + panel(348, 102, 308, 104, 'Requests', '<em style="color:' + G + '">1.8k/s</em>') + panel(672, 102, 308, 104, 'p95 latency', '<em style="color:' + G + '">412 ms</em>')
      + panel(24, 222, 600, 504, 'Restarts by pod', '<span class="k-more">⋮</span>' + chart(44, 62, 530, 352, 5, 1, times, [{ v: hot.map(function () { return .015 }), c: G }, { v: data, c: HOT, fill: 1 }]) + '<div class="k-legend"><span><i style="background:' + HOT + '"></i>checkout-api-6f5d4c8b7-q9wnr</span><span><i style="background:' + G + '"></i>cart-api-7c9f8d6b5-x2kqp</span></div>')
      + panel(640, 222, 340, 244, 'CPU usage by pod', small[0]) + panel(640, 482, 340, 244, 'Memory used by pod', small[1])
  }
  var ITEMS = [['크게 보기', 'View larger'], ['질의 보기', 'Show queries'], ['값을 표로 보기', 'Show values as a table'], ['Explore에서 열기', 'Open in Explore'], ['링크 복사', 'Copy link'], 0, ['이 패널 설명', 'Explain this panel'], ['이 패널을 AI에게 묻기', 'Ask AI about this panel']]
  var words = function (ko, en) { var w = function (t) { return t.split(' ').map(function (x) { return '<span data-c>' + x + ' </span>' }).join('') }; return '<div class="say"><span lang="ko">' + w(ko) + '</span><span lang="en">' + w(en) + '</span></div>' }
  var tool = function (n) { return '<div class="k-tool">' + n + '</div>' }
  // the cluster as Infra Map draws it: nodes by zone below, Services above them, the Ingress on top
  function map() {
    var P = function (x, y, z) { return [(478 + (x - y) * .866).toFixed(1), (250 + (x + y) * .5 - z).toFixed(1)] }
    var face = function (pts, fill, o) { return '<path d="M' + pts.join('L') + 'Z" fill="' + fill + '"' + (o ? ' opacity="' + o + '"' : '') + '/>' }
    var cube = function (x, y, z, w, d, h, c) { return face([P(x, y + d, z), P(x + w, y + d, z), P(x + w, y + d, z + h), P(x, y + d, z + h)], c[1]) + face([P(x + w, y, z), P(x + w, y + d, z), P(x + w, y + d, z + h), P(x + w, y, z + h)], c[2]) + face([P(x, y, z + h), P(x + w, y, z + h), P(x + w, y + d, z + h), P(x, y + d, z + h)], c[0]) }
    var slab = function (x, y, z, w, d) { return face([P(x, y, z), P(x + w, y, z), P(x + w, y + d, z), P(x, y + d, z)], '#ffffff', .05) }
    var text = function (x, y, z, t, c, a) { var q = P(x, y, z); return '<text x="' + q[0] + '" y="' + q[1] + '" fill="' + (c || '#98a4b5') + '" text-anchor="' + (a || 'middle') + '">' + t + '</text>' }
    var label = function (x, y, z, t) { var q = P(x, y, z), w = t.length * 7.4 + 30; return '<g transform="translate(' + q[0] + ' ' + q[1] + ')"><rect x="' + -w / 2 + '" y="-36" width="' + w + '" height="24" rx="6" fill="#3b1d24"/><text x="0" y="-20" fill="#f87171" text-anchor="middle" style="font-size:12.5px;font-weight:600">✕ ' + t + '</text><path d="M0 -12V0" stroke="#f87171"/></g>' }
    var ring = function (x, y, z) { var q = P(x, y, z); return '<ellipse cx="' + q[0] + '" cy="' + q[1] + '" rx="30" ry="16" fill="none" stroke="#f87171" stroke-width="3"/><ellipse cx="' + q[0] + '" cy="' + q[1] + '" rx="40" ry="22" fill="none" stroke="#f87171" opacity=".35" stroke-width="3"/>' }
    var grey = ['#5b6676', '#3b4453', '#4a5464'], dark = ['#3f4857', '#2a313d', '#343c4a'], red = ['#f87171', '#a83d3d', '#c94f4f'], amber = ['#fbbf24', '#a87c12', '#c99616'], out = ''
    var z2 = 140, z3 = 250
    out += slab(-60, -60, z3, 420, 46) + slab(-40, 20, z2, 120, 150) + slab(100, 20, z2, 120, 150) + slab(240, 20, z2, 120, 150)
    ;['seoul-1a', 'seoul-1b', 'seoul-1c'].forEach(function (zone, n) {
      var x = -40 + n * 140
      out = out + slab(x, 200, 0, 120, 190) + text(x + 60, 420, 0, zone)
      for (var i = 0; i < 3; i++) {
        var y = 214 + i * 58
        out += cube(x + 16, y, 0, 88, 40, 10, grey)
        for (var k = 0; k < 10; k++) out += cube(x + 24 + (k % 5) * 15, y + 6 + (k > 4 ? 17 : 0), 10, 10, 11, 9, n === 1 && i === 1 && k === 7 ? amber : dark)
      }
    })
    ;['commerce', 'observability', 'kube-system'].forEach(function (ns, n) {
      var x = -40 + n * 140
      out += text(x + 60, 196, z2, ns)
      for (var k = 0; k < 6; k++) out += cube(x + 22 + (k % 3) * 30, 45 + Math.floor(k / 3) * 40, z2, 16, 16, 14, n === 0 && !k ? red : grey)
    })
    out += cube(20, -50, z3, 60, 26, 12, red) + cube(110, -50, z3, 60, 26, 12, grey)
    var a = P(50, -37, z3 + 12), b = P(-10, 53, z2 + 14), c = P(52, 225, 24)
    out += '<path d="M' + a + 'L' + b + 'L' + c + '" fill="none" stroke="#cbd5e1" stroke-width="1.6" opacity=".7"/>'
    out += ring(52, 225, 20) + cube(40, 214, 10, 24, 22, 20, red) + ring(-10, 53, z2 + 4) + cube(-18, 45, z2, 16, 16, 14, red)
    out += text(-95, -30, z3, 'Ingresses', '#cbd5e1', 'end') + text(-62, 110, z2, 'Services', '#cbd5e1', 'end') + text(-62, 330, 0, 'Nodes, Pods', '#cbd5e1', 'end')
    out += label(50, -37, z3 + 16, 'storefront') + label(-10, 53, z2 + 22, 'checkout-api') + label(52, 225, 36, 'checkout-api-6f5d4c8b7-q9wnr')
    return '<svg class="k-map" width="956" height="580" style="left:0;top:0"><g transform="translate(62 68) scale(.87)">' + out + '</g></svg><div class="k-legend"><span class="bad">✕ Error</span><span class="warn">▲ Warning</span><span><i></i>OK</span></div><div class="k-views"><span class="on">3D</span><span>Front</span><span>Top</span></div>'
  }
  var issue = function (c, sev, name, ns, msg, cls) { return '<div class="k-issue ' + (cls || '') + '"><span class="tag ' + c + '">' + sev + '</span><b>' + name + '</b>ns: ' + ns + '<p>' + msg + '</p></div>' }

  function draw(box, small) {
    var crit = L('심각', 'CRITICAL'), warn = L('경고', 'WARNING')
    box.innerHTML = '<div class="k' + (small ? ' small' : '') + '">'
      // overview
      + '<div class="k-screen s-over">' + side('Overview', '<i></i><span class="was">dev-seoul</span><span class="now">prod-seoul</span>') + '<div class="k-main">' + head('Overview', L('Kubernetes 클러스터를 한눈에 확인합니다.', 'Get a quick overview of your Kubernetes cluster.'), refresh)
      + [['Namespace', 'Namespaces', 8, 14], ['Pod', 'Pods', 41, 128], ['Service', 'Services', 19, 46], ['Deployment', 'Deployments', 17, 52], ['PVC', 'PVCs', 4, 21], ['Node', 'Nodes', 3, 9]].map(function (c, n) { return panel(24 + n * 160, 102, 150, 92, '<span style="font-size:12.5px;color:#98a4b5">' + L(c[0], c[1]) + '</span>', '<em class="s was">' + c[2] + '</em><em class="s now">' + c[3] + '</em>') }).join('')
      + panel(24, 212, 470, 250, L('Pod 상태', 'Pod status'), '<small>' + L('누르면 상태별 Pod를 봅니다.', 'Click to view pods in each status') + '</small>' + bars([['Running', 39, 95], ['Succeeded', 2, 5, '#94a3b8'], ['Failed', 0, 0], ['Pending', 0, 0], ['Unknown', 0, 0]], 'was') + bars([['Running', 121, 95], ['Succeeded', 7, 6, '#94a3b8'], ['Failed', 0, 0], ['Pending', 0, 0], ['Unknown', 0, 0]], 'now'))
      + panel(510, 212, 470, 250, L('Node 상태', 'Node status'), '<small>' + L('누르면 상태별 Node를 봅니다.', 'Click to view nodes in each status') + '</small>' + bars([['Ready', 3, 100], ['NotReady', 0, 0], ['Unknown', 0, 0]], 'was') + bars([['Ready', 9, 100], ['NotReady', 0, 0], ['Unknown', 0, 0]], 'now'))
      + panel(24, 478, 956, 248, L('리소스 사용 상위 5개 Pod', 'Top 5 pods by resource usage'), '<div class="bars" style="top:52px;gap:18px">' + [['storefront-5d8b7c9f4-lm8zt', 74], ['search-api-7f4c6d9b8-k2v5p', 61], ['orders-db-0', 55], ['payments-api-84b6c7d9f-zzk41', 38], ['cart-api-7c9f8d6b5-x2kqp', 22]].map(function (r) { return '<div style="grid-template-columns:250px 1fr 44px">' + r[0] + '<i style="--v:' + r[1] + '%;--c:' + B + '"></i><u>' + r[1] + '%</u></div>' }).join('') + '</div>')
      + '</div><div class="k-list"><div><i class="k-dot"></i>dev-seoul<small>v1.36</small></div><div class="to"><i class="k-dot"></i>prod-seoul<small>v1.36</small></div><div><i class="k-dot"></i>prod-tokyo<small>v1.35</small></div><div><i class="k-dot"></i>edge-busan<small>v1.35</small></div></div></div>'
      // issues over the overview
      + '<div class="k-dim d1"></div><div class="k-dialog k-issues"><h6>' + L('이슈', 'Issues') + '</h6><div class="k-chips"><span class="tag">' + L('합계', 'Total') + ' 3</span><span class="tag r">' + L('심각', 'Critical') + ' 1</span><span class="tag y">' + L('경고', 'Warning') + ' 2</span></div>'
      + issue('r', crit, 'checkout-api', 'commerce', 'Unavailable · available 0/1', 'hit') + issue('y', warn, 'orders-db', 'commerce', 'Unhealthy · Readiness probe failed') + issue('y', warn, 'log-shipper', 'observability', 'FailedScheduling · 1 node(s) had untolerated taint') + '</div>'
      // Infra Map, the drawer and the chat over them
      + '<div class="k-screen s-pods">' + side('Infra Map') + '<div class="k-main">' + head('Infra Map', L('클러스터의 Ingress, Service, 노드, Pod를 3D로 봅니다.', 'Ingresses, Services, nodes and pods of the cluster in 3D.'), refresh)
      + '<div class="k-panel k-infra" style="left:24px;top:102px;width:956px;height:624px;overflow:hidden">' + map() + '</div></div>'
      + '<div class="k-drawer"><div class="kind">Pod · commerce</div><h6>checkout-api-6f5d4c8b7-q9wnr</h6><div class="k-tabs"><b>' + L('정보', 'Info') + '</b><span>' + L('관련 패널', 'Related panels') + '</span><span>YAML</span></div><div class="k-note"><b>' + L('컨테이너가 기다리는 중 · CrashLoopBackOff', 'Container waiting · CrashLoopBackOff') + '</b>' + L('종료 코드 1', 'Exit code 1') + '<br>' + L('다시 시작 6번', 'Restarts: 6') + '<br><span class="k-link">Logs</span></div><div class="k-kv"><span>' + L('상태', 'Status') + '</span><span><span class="tag r">CrashLoopBackOff</span></span><span>' + L('준비됨', 'Ready') + '</span><span>0/1</span><span>Node</span><span>prod-seoul-worker-a</span><span>Pod IP</span><span>10.20.4.37</span><span>' + L('경과 시간', 'Age') + '</span><span>25m</span></div></div></div>'
      + '<div class="k-chat"><header>AI Chat<small>' + L('현재 화면: Infra Map', 'Current page: Infra Map') + '</small></header><div class="k-talk talk1"><div class="k-ask q1">' + L('이 Pod은 왜 계속 재시작해?', 'Why does this pod keep restarting?') + '</div>' + tool('k8s_describe_resource') + tool('k8s_get_pod_logs')
      + words('컨테이너가 시작하자마자 종료 코드 1로 끝납니다. 직전 로그에 답이 있습니다. PAYMENT_GATEWAY_URL is not set. 결제 주소를 담은 환경 변수가 비어 있어서 앱이 켜지지 못합니다. 25분 전 배포부터 시작됐으니 그 변경을 먼저 확인하세요.', 'The container exits with code 1 as soon as it starts. The previous log says why: PAYMENT_GATEWAY_URL is not set. The environment variable with the payment address is empty, so the app cannot start. It began with the rollout 25 minutes ago, so check that change first.')
      + '</div><div class="k-talk talk2"><div class="k-ask q3">' + L('checkout-config에 그 값이 있어?', 'Is that value in checkout-config?') + '</div>' + tool('k8s_get_resource_yaml') + '<pre class="yaml">data:\n  LOG_LEVEL: info\n  DATABASE_URL: postgres://checkout:<u>&lt;REDACTED:password&gt;</u>@orders-db:5432/orders\n  PAYMENT_API_KEY: <u>&lt;REDACTED:PAYMENT_API_KEY&gt;</u>\n  SESSION_SECRET: <u>&lt;REDACTED:SESSION_SECRET&gt;</u></pre>' + words('없습니다. PAYMENT_GATEWAY_URL 줄이 빠져 있습니다. 비밀번호와 키 세 개는 가려져 있어 값은 알 수 없습니다.', 'No. The PAYMENT_GATEWAY_URL line is missing. The password and two keys are masked, so I cannot see their values.')
      + '</div><div class="in"><span class="hint">' + L('이 화면에 대해 질문하세요…', 'Ask about this page…') + '</span><span class="type"></span></div></div>'
      // the change history
      + '<div class="k-screen s-hist">' + side('Change History') + '<div class="k-main">' + head('Change History', L('K8s 이벤트와 리소스 변경 이력을 시간순으로 확인합니다.', 'View K8s events and resource changes in chronological order.'), refresh) + '<div class="k-seg"><span class="k-btn">commerce</span><span class="k-btn on">' + L('1시간', '1 hour') + '</span><span class="k-btn">' + L('6시간', '6 hours') + '</span><span class="k-btn">' + L('24시간', '24 hours') + '</span></div>'
      + '<div class="k-panel" style="left:24px;top:154px;width:956px;height:572px;overflow:hidden">' + [['1m', Y, 'BackOff', L('컨테이너를 다시 시작하기 전에 기다리는 중', 'Back-off restarting failed container'), 'Pod/checkout-api-6f5d4c8b7-q9wnr'], ['3m', Y, 'Unhealthy', 'Readiness probe failed: connection refused', 'Pod/checkout-api-6f5d4c8b7-q9wnr'], ['24m', Y, 'BackOff', L('컨테이너를 다시 시작하기 전에 기다리는 중', 'Back-off restarting failed container'), 'Pod/checkout-api-6f5d4c8b7-q9wnr'], ['25m', B, 'Rollout · Revision 8', L('이미지 checkout-api:1.4.2', 'Image checkout-api:1.4.2'), 'Deployment/checkout-api', 'hit2'], ['25m', G, 'ScalingReplicaSet', 'Scaled up replica set checkout-api-6f5d4c8b7 to 1', 'Deployment/checkout-api'], ['41m', G, 'Completed', 'Job completed', 'Job/orders-cleanup']].map(function (r) { return '<div class="k-ev-row ' + (r[5] || '') + '"><span>' + r[0] + '</span><i style="--c:' + r[1] + '"></i><div><b style="position:static">' + r[2] + '</b><br>' + r[3] + '<br><em>' + r[4] + '</em></div></div>' }).join('') + '</div></div></div>'
      // the dashboard, its menu and the explanation
      + dash('s-dash', hot, ['09:00', '09:20', '09:40', '10:00'], '<em style="color:' + Y + '">23 / 24</em>') + '<div class="k-menu" style="left:404px;top:262px">' + ITEMS.map(function (t) { return t ? '<span>' + L(t[0], t[1]) + '</span>' : '<hr>' }).join('') + '</div></div><div class="k-dim d2"></div>'
      + '<div class="k-dialog k-expl"><h6>' + L('패널 설명: Restarts by pod', 'Panel explanation: Restarts by pod') + '</h6><div class="read">' + L('서버가 이 설명을 위해 질의 1개를 읽었습니다.', 'The server read 1 query for this explanation.') + '</div>' + words('checkout-api Pod의 재시작이 09:35부터 늘었습니다. 10분 동안의 재시작이 0번에서 4번까지 올랐고, 10:00까지 줄지 않았습니다. 같은 시간 cart-api는 0번입니다.', 'Restarts of the checkout-api pod climb from 09:35. Restarts within ten minutes went from 0 to 4 and had not come down by 10:00. cart-api stayed at 0 over the same time.') + '<div class="k-ev"><b>' + L('숫자를 읽은 곳', 'Where the numbers were read') + '</b><div><code>A&nbsp; ' + QUERY + '</code><span class="k-link">' + L('Explore에서 열기', 'Open in Explore') + '</span></div></div></div></div>'
      // the approval
      + '<div class="k-screen s-chat">' + side('AI Chat') + '<div class="k-main">' + head('AI Chat', L('자연어로 클러스터에 묻고 문제를 해결합니다.', 'Ask the cluster in natural language and solve problems.')) + '</div><div class="k-appr"><div class="k-ask q2">' + L('checkout-api를 직전 리비전으로 되돌려 줘', 'Roll checkout-api back to the previous revision') + '</div><div class="k-tool t3">k8s_rollout</div><div class="k-card"><span class="tag y pend">' + L('승인 대기', 'awaiting approval') + '</span><span class="tag g exec">' + L('실행됨', 'executed') + '</span><b>' + L('클러스터를 변경하는 작업입니다', 'This action changes the cluster') + '</b><p>k8s_rollout · ' + L('클러스터', 'cluster') + ' prod-seoul</p><pre>{\n  "action": "undo",\n  "resource_type": "deployment",\n  "resource_name": "checkout-api",\n  "namespace": "commerce"\n}</pre><div class="btns"><span class="k-btn go">' + L('승인하고 실행', 'Approve and run') + '</span> <span class="k-btn">' + L('거부', 'Reject') + '</span><small>' + L('위에 보이는 인자 그대로, 본인 권한으로 실행됩니다.', 'Runs as you, with the arguments shown above.') + '</small></div></div></div></div>'
      // recovered
      + dash('s-heal', heal, ['09:20', '09:40', '10:00', '10:20'], '<em class="was" style="color:' + Y + '">23 / 24</em><em class="now" style="color:' + G + '">24 / 24</em>') + '</div></div>'
      // a dashboard from words
      + '<div class="k-screen s-make">' + side('Dashboards') + '<div class="k-main">' + head('New dashboard', 'prod · commerce', '<span class="k-btn save">' + L('저장', 'Save') + '</span>') + panel(24, 102, 956, 176, L('AI로 만들기', 'Make it with the AI'), '').replace('class="k-panel"', 'class="k-panel k-make"').replace(/<\/div>$/, '<div class="k-text"></div><span class="k-btn go go2">' + L('초안 만들기', 'Make a draft') + '</span><span class="state"><span class="st1">' + L('지표 · 레이블 이름을 읽는 중', 'Reading metric and label names') + '</span><span class="st2">' + L('질의를 확인하는 중', 'Checking the queries') + '</span></span></div>')
      + '<div class="k-panel k-plan" style="left:24px;top:294px;width:956px;height:412px"><b>' + L('대시보드 계획', 'Dashboard plan') + ': Checkout health</b><p>' + L('클러스터', 'cluster') + ' prod-seoul</p><div class="r h"><span>' + L('패널', 'Panel') + '</span><span>' + L('종류', 'Kind') + '</span><span>' + L('질의', 'Query') + '</span><span>' + L('확인', 'Check') + '</span></div>' + [['Pods ready', 'stat', 'sum(kube_pod_status_ready{namespace="commerce"})', 1], ['Restarts by pod', 'timeseries', QUERY, 24], ['CPU by pod', 'timeseries', 'sum by (pod) (rate(container_cpu_usage_seconds_total{namespace="commerce"}[5m]))', 24], ['Memory by pod', 'timeseries', 'sum by (pod) (container_memory_working_set_bytes{namespace="commerce"})', 24], ['Error logs', 'logs', '{namespace="commerce"} |= "ERROR"', 3]].map(function (r) { return '<div class="r"><span>' + r[0] + '</span><span>' + r[1] + '</span><code>' + r[2].replace(/</g, '&lt;') + '</code><span>' + L('데이터: 시리즈 ' + r[3] + '개', 'Data: ' + r[3] + ' series') + '</span></div>' }).join('') + '<span class="k-btn go use">' + L('편집기에 넣기', 'Put into the editor') + '</span></div></div></div>'
      // the audit log
      + '<div class="k-screen s-audit">' + side('Audit Logs') + '<div class="k-main">' + head('Audit Logs', L('모든 쓰기 작업과 민감 정보 열람 기록입니다.', 'Every write and every sensitive read, with who did it'), '<span class="k-btn">' + L('CSV 내보내기', 'Export CSV') + '</span>') + '<div class="k-panel" style="left:24px;top:102px;width:956px;height:98px"><div class="k-int">' + L('무결성: #4812까지 봉인', 'Integrity: sealed through #4812') + '<span class="k-btn verify">' + L('검증', 'Verify') + '</span></div><div class="k-ok">' + L('✓ #1-#4812 4812행 이상 없음, 앵커 12개 일치', '✓ #1–#4812: 4812 rows intact, anchors matched: 12') + '</div></div>'
      + '<div class="k-panel" style="left:24px;top:216px;width:956px;height:510px;overflow:hidden"><div class="k-log h"><span>' + L('시각', 'Time') + '</span><span>' + L('사용자', 'User') + '</span><span>' + L('영역', 'Area') + '</span><span>' + L('동작', 'Action') + '</span><span>' + L('대상', 'Target') + '</span><span>' + L('결과', 'Result') + '</span></div>' + [['10:04:12', 'AI', 'ai.tool.execute', 'deployment/checkout-api'], ['10:04:11', 'AI', 'ai.tool.approve', 'deployment/checkout-api'], ['10:03:52', 'AI', 'ai.tool.approval_requested', 'deployment/checkout-api'], ['10:01:20', 'AI', 'ai.tool.call', 'configmap/checkout-config'], ['10:00:37', 'AI', 'ai.tool.call', 'pod/checkout-api-6f5d4c8b7-q9wnr'], ['10:00:36', 'AI', 'ai.tool.call', 'pod/checkout-api-6f5d4c8b7-q9wnr'], ['09:58:03', 'Kubernetes', 'k8s.pod.logs.read', 'pod/checkout-api-6f5d4c8b7-q9wnr'], ['09:57:41', L('인증', 'Auth'), 'auth.login', 'sam@example.com']].map(function (r) { return '<div class="k-log"><span>' + r[0] + '</span><span>sam@example.com</span><span>' + r[1] + '</span><code>' + r[2] + '</code><span>' + r[3] + '</span><span><span class="tag g">✓ ' + L('성공', 'Success') + '</span></span></div>' }).join('') + '</div></div></div>'
      // the next alert, already looked into
      + '<div class="k-screen s-alert">' + side('Alerts') + '<div class="k-main">' + head('Alerts', 'prod-seoul', refresh) + '<div class="k-panel" style="left:24px;top:102px;width:956px;height:624px;overflow:hidden"><div class="k-al h"><span>' + L('상태', 'Status') + '</span><span>' + L('알림', 'Alert') + '</span><span>Namespace</span><span>' + L('대상', 'Object') + '</span><span>' + L('시작', 'Started') + '</span><span>' + L('AI 조사', 'AI investigation') + '</span></div>'
      + [['r', 'KubePersistentVolumeFillingUp', 'commerce', 'PVC/orders-db-data', '1m', 1], ['', 'KubePodCrashLooping', 'commerce', 'Deployment/checkout-api', '16h'], ['', 'KubeJobFailed', 'batch', 'Job/report-daily', '2d'], ['', 'NodeMemoryPressure', '-', 'Node/prod-seoul-worker-c', '3d']].map(function (r) { var done = '<span class="tag g">' + L('완료', 'Done') + '</span>'; return '<div class="k-al ' + (r[5] ? 'fresh' : '') + '"><span><span class="tag ' + r[0] + '">' + (r[5] ? L('울리는 중', 'Firing') : L('해결됨', 'Resolved')) + '</span></span><span><b>' + r[1] + '</b><br><span>' + (r[5] ? 'critical' : 'warning') + '</span></span><span>' + r[2] + '</span><span>' + r[3] + '</span><span>' + r[4] + '</span><span class="st">' + (r[5] ? '<span class="tag y busy">' + L('조사 중', 'Running') + '</span>' : '') + done + '</span></div>' }).join('') + '</div></div>'
      + '<div class="k-dim d3"></div><div class="k-dialog k-rep"><h6>KubePersistentVolumeFillingUp</h6><div class="meta"><span>' + L('상태', 'Status') + ': <span class="tag g">' + L('완료', 'Done') + '</span></span><span>' + L('심각도', 'Severity') + ': critical</span><span>' + L('걸린 시간', 'Duration') + ': 23.1 s</span></div>' + words('결론: 원인 찾음. orders-db의 디스크가 91% 찼습니다. 어제 22:00에 정리 Job이 실패한 뒤로 오래된 기록이 지워지지 않고 쌓였습니다. 다른 Pod와 Node는 정상입니다.', 'Outcome: cause found. The orders-db disk is 91% full. Old records have piled up since the cleanup job failed at 22:00 yesterday. The other pods and nodes are normal.')
      + '<div class="k-look">' + L('본 것', 'Looked at') + [['객체', 'Objects'], ['이벤트', 'Events'], ['변경', 'Changes'], ['로그', 'Logs'], ['지표', 'Metrics']].map(function (t) { return '<span class="tag">' + L(t[0], t[1]) + '</span>' }).join('') + '</div></div></div>'
      + '<div class="k-cursor"><svg width="26" height="26" viewBox="0 0 24 24"><path d="M5 2.5 19 12l-6.4 1.2L9.4 19z" fill="#fff" stroke="#0b0e12" stroke-width="1.4" stroke-linejoin="round"/></svg></div></div>'
    var q = function (s) { return box.querySelector(s) }, all = function (s) { return [].slice.call(box.querySelectorAll(s)) }
    var say = function (s) { return [all(s + ' .say [lang=ko] [data-c]'), all(s + ' .say [lang=en] [data-c]')] }
    return { box: box, k: q('.k'), list: q('.k-list'), to: q('.k-list .to'), pick: q('.s-over .k-pick'), was1: all('.s-over .was'), now1: all('.s-over .now'), d1: q('.d1'), issues: q('.k-issues'), hit: q('.k-issue.hit'), pods: q('.s-pods'), drawer: q('.k-drawer'), chat: q('.k-chat'), q1: q('.q1'), tools: all('.talk1 .k-tool'), tool2: q('.talk2 .k-tool'), say1: say('.talk1'), say3: say('.talk2'), box1: q('.k-chat .in'), hint: q('.k-chat .hint'), type: q('.k-chat .type'), talk1: q('.talk1'), talk2: q('.talk2'), q3: q('.q3'), yaml: q('.yaml'), hist: q('.s-hist'), hit2: q('.hit2'), make: q('.s-make'), text: q('.k-text'), run: q('.go2'), st1: q('.st1'), st2: q('.st2'), plan: q('.k-plan'), rows: all('.k-plan .r'), use: q('.use'), save: q('.save'), audit: q('.s-audit'), logs: all('.k-log'), verify: q('.verify'), ok: q('.k-ok'), alert: q('.s-alert'), fresh: q('.fresh'), busy: q('.fresh .busy'), done3: q('.fresh .tag.g'), d3: q('.d3'), rep: q('.k-rep'), say4: say('.k-rep'), look: q('.k-look'),
      dash: q('.s-dash'), draw1: all('.s-dash .draw'), more: q('.s-dash .k-more'), menu: q('.k-menu'), item: all('.k-menu>span')[5], d2: q('.d2'), expl: q('.k-expl'), say2: say('.k-expl'), ev: q('.k-ev'), appr: q('.s-chat'), q2: q('.q2'), t3: q('.t3'), card: q('.k-card'), go: q('.k-card .go'), pend: q('.pend'), exec: q('.exec'), btns: q('.btns'), heal: q('.s-heal'), draw2: all('.s-heal .draw'), was2: q('.s-heal .was'), now2: q('.s-heal .now'), cursor: q('.k-cursor') }
  }

  // ---- what the window shows at u
  // the camera: place, then the left, top and width of the part in view
  var CAM = [[0, 0, 0, 1200], [1.12, 0, 0, 1200], [1.28, 0, 30, 760], [1.55, 0, 30, 760], [1.72, 0, 0, 1200], [2.12, 0, 0, 1200], [2.24, 290, 70, 760], [2.44, 290, 70, 760], [2.52, 0, 0, 1200], [2.62, 0, 0, 1200], [2.78, 600, 0, 600], [3.02, 600, 0, 600], [3.2, 340, 213, 860], [4.1, 340, 213, 860],
    [4.18, 0, 0, 1200], [4.34, 0, 0, 1200], [4.5, 196, 206, 760], [4.72, 196, 206, 760], [4.84, 200, 88, 840], [5.3, 200, 88, 840], [5.36, 0, 0, 1200], [5.46, 0, 0, 1200], [5.6, 220, 100, 820], [6.32, 220, 100, 820], [6.38, 196, 90, 1004], [6.52, 0, 0, 1200], [7, 0, 0, 1200]].map(function (r) { return [at(r[0])].concat(r.slice(1)) }).concat([
    [4.95, 340, 213, 860], [5.05, 0, 0, 1200], [5.25, 0, 0, 1200], [5.4, 196, 90, 800], [5.8, 196, 90, 800], [5.9, 0, 0, 1200],
    [8.98, 0, 0, 1200], [9.08, 204, 90, 700], [9.42, 204, 90, 700], [9.53, 196, 90, 1004], [9.84, 196, 90, 1004], [9.93, 0, 0, 1200], [10.14, 0, 0, 1200], [10.26, 196, 84, 1004], [10.62, 196, 84, 1004], [10.74, 0, 0, 1200], [10.86, 0, 0, 1200], [10.97, 196, 0, 1004], [11.14, 196, 0, 1004], [11.24, 200, 60, 840], [11.58, 200, 60, 840], [11.66, 0, 0, 1200], [LAST, 0, 0, 1200]]).sort(function (a, b) { return a[0] - b[0] })
  var PATH = [[0, 0, 0]]
  function spot(el) { var x = el.offsetWidth * .5, y = el.offsetHeight * .5; for (; el && !el.classList.contains('k'); el = el.offsetParent) { x += el.offsetLeft; y += el.offsetTop } return [x, y] }
  function aim(s) { // where the pressed things are; the language changes their places
    var a = function (u, p) { return [u].concat(p) }
    PATH = [[1.1, 520, 420], a(1.24, spot(s.pick)), a(1.3, spot(s.pick)), a(1.44, spot(s.to)), a(1.5, spot(s.to)), [2.1, 700, 560], a(2.32, spot(s.hit)), a(2.42, spot(s.hit)), [4.4, 900, 600], a(4.54, spot(s.more)), a(4.57, spot(s.more)), a(4.66, spot(s.item)), a(4.74, spot(s.item)), [5.6, 760, 640], a(5.92, spot(s.go)), a(6.05, spot(s.go))].map(function (r) { return [at(r[0])].concat(r.slice(1)) }).concat([[9.02, 700, 560], a(9.33, spot(s.run)), a(9.4, spot(s.run)), a(9.72, spot(s.use)), a(9.8, spot(s.use)), [10.1, 700, 560], a(10.34, spot(s.verify)), a(10.46, spot(s.verify)), [10.9, 760, 600], a(11.1, spot(s.fresh)), a(11.2, spot(s.fresh))])
  }
  var CLICKS = [1.27, 1.48, 2.39, 4.55, 4.7, 5.99].map(at).concat([9.37, 9.77, 10.4, 11.14])
  var ASKED = { ko: 'commerce의 Pod 상태를 한눈에: 준비, 재시작, CPU, 메모리, 오류 로그', en: 'Pods of commerce at a glance: ready, restarts, CPU, memory, error logs' }
  var typed = { ko: '이 Pod은 왜 계속 재시작해?', en: 'Why does this pod keep restarting?' }
  function speak(lists, t) { lists.forEach(function (list) { var n = t * (list.length + 3); list.forEach(function (w, i) { w.style.opacity = clamp((n - i) / 3) }) }) }
  function uncover(paths, d) { paths.forEach(function (p) { p.style.clipPath = 'inset(-5px ' + (d < 1 ? (1 - d) * 100 + '%' : '-5px') + ' -5px -5px)' }) }
  function pop(el, v, x, y) { show(el, v); el.style.transform = 'translate(' + (x || 0) * (1 - v) + 'px,' + (y || 0) * (1 - v) + 'px)' }
  function render(s, now, cam) {
    var u = old(now), c = cam || keys(now, CAM), z = s.box.clientWidth / c[2]
    s.k.style.transform = 'scale(' + z + ') translate(' + -c[0] + 'px,' + -c[1] + 'px)'
    // 1 clusters
    pop(s.list, fade(u, 1.27, 1.33, 1.49, 1.54), 0, -10); s.to.classList.toggle('on', u > 1.42)
    var sw = ease(part(u, 1.5, 1.58)); s.was1.forEach(function (e) { show(e, 1 - sw); e.style.position = 'absolute' }); s.now1.forEach(function (e) { show(e, sw) })
    s.was1[0].style.left = '41px'
    // 2 issues, the pod
    var i = fade(u, 2.06, 2.14, 2.42, 2.48); show(s.d1, i); pop(s.issues, i, 0, 26); s.hit.classList.toggle('on', u > 2.3)
    show(s.pods, ease(part(u, 2.44, 2.5))); pop(s.drawer, ease(part(u, 2.62, 2.76)), 560)
    // 3 the chat
    pop(s.chat, ease(part(u, 3.08, 3.2)), 0, 60)
    var t = part(u, 3.24, 3.44), say = typed[document.documentElement.lang === 'ko' ? 'ko' : 'en'], sent = u > 3.47
    s.type.textContent = sent ? '' : say.slice(0, Math.round(t * say.length)); s.hint.style.display = t > 0 && !sent ? 'none' : ''; s.box1.classList.toggle('t', t > 0 && !sent)
    pop(s.q1, ease(part(u, 3.47, 3.52)), 0, 30); s.tools.forEach(function (e, n) { pop(e, ease(part(u, 3.54 + n * .07, 3.6 + n * .07)), 0, 14) }); speak(s.say1, part(u, 3.7, 3.96))
    // 4 the same chat, the second question: the values it may not read
    var b = ease(part(now, 4.14, 4.26)); show(s.talk1, 1 - b); s.talk1.style.transform = 'translateY(' + -60 * b + 'px)'; show(s.talk2, b > 0 ? 1 : 0)
    pop(s.q3, b, 0, 50); pop(s.tool2, ease(part(now, 4.3, 4.37)), 0, 14); pop(s.yaml, ease(part(now, 4.38, 4.48)), 0, 18); speak(s.say3, part(now, 4.56, 4.78))
    // 5 the change history
    show(s.hist, ease(part(now, 4.98, 5.08))); s.hit2.classList.toggle('on', now > 5.42)
    // 6 the dashboard
    show(s.dash, ease(part(u, 4.12, 4.2))); uncover(s.draw1, mix(.3, 1, part(u, 4.16, 4.42)))
    var m = fade(u, 4.56, 4.6, 4.72, 4.75); pop(s.menu, m, 0, -8); s.more.classList.toggle('on', u > 4.53 && u < 4.74); s.item.classList.toggle('on', u > 4.65)
    var e = fade(u, 4.74, 4.82, 5.34, 5.4); show(s.d2, e); pop(s.expl, e, 0, 26); speak(s.say2, part(u, 4.84, 5.08)); show(s.ev, ease(part(u, 5.08, 5.14)))
    // 7 the approval
    show(s.appr, ease(part(u, 5.34, 5.42))); pop(s.q2, ease(part(u, 5.5, 5.58)), 0, 24); pop(s.t3, ease(part(u, 5.6, 5.66)), 0, 14); pop(s.card, ease(part(u, 5.68, 5.78)), 0, 24)
    s.go.classList.toggle('down', u > 5.98); var done = ease(part(u, 6.04, 6.1)); show(s.pend, 1 - done); s.pend.style.position = 'absolute'; s.pend.style.right = '18px'; show(s.exec, done); s.btns.style.opacity = 1 - done * .65
    // 8 recovered
    show(s.heal, ease(part(u, 6.32, 6.42))); uncover(s.draw2, mix(.58, 1, part(u, 6.46, 6.84))); var ok = ease(part(u, 6.76, 6.82)); show(s.was2, 1 - ok); show(s.now2, ok)
    // 9 a dashboard from words
    var out = 1 - ease(part(now, 11.66, 11.8)); show(s.make, ease(part(now, 8.84, 8.94)) * (now < 11.6 ? 1 : 0)); var asked = ASKED[document.documentElement.lang === 'ko' ? 'ko' : 'en']; s.text.textContent = asked.slice(0, Math.round(part(now, 9.04, 9.3) * asked.length))
    s.run.classList.toggle('down', now > 9.36 && now < 9.5); show(s.st1, fade(now, 9.39, 9.41, 9.46, 9.47)); show(s.st2, fade(now, 9.47, 9.48, 9.53, 9.55)); s.st2.style.position = 'absolute'; s.st2.style.marginLeft = s.st1.offsetWidth ? -s.st1.offsetWidth + 'px' : 0
    pop(s.plan, ease(part(now, 9.5, 9.58)), 0, 24); s.rows.forEach(function (r, n) { r.style.opacity = ease(part(now, 9.54 + n * .02, 9.6 + n * .02)) }); s.use.classList.toggle('down', now > 9.76); s.save.classList.toggle('go', now > 9.79)
    // 10 the audit log
    show(s.audit, ease(part(now, 9.94, 10.04)) * (now < 11.6 ? 1 : 0)); s.logs.forEach(function (r, n) { r.style.opacity = n ? ease(part(now, 9.98 + n * .015, 10.06 + n * .015)) : 1 }); s.verify.classList.toggle('down', now > 10.39); show(s.ok, ease(part(now, 10.45, 10.5)))
    // 11 the next alert, then back to the dashboard for the last picture
    show(s.alert, ease(part(now, 10.76, 10.86)) * out); var n3 = ease(part(now, 10.88, 10.94)); s.fresh.style.opacity = n3; s.fresh.classList.toggle('on', now > 11.08); var dn = ease(part(now, 11.02, 11.06)); show(s.busy, 1 - dn); show(s.done3, dn)
    var p3 = ease(part(now, 11.16, 11.25)); show(s.d3, p3 * out); pop(s.rep, p3 * out, 0, 26); speak(s.say4, part(now, 11.26, 11.44)); show(s.look, ease(part(now, 11.45, 11.5)) * out)
    // the pointer
    var spotted = keys(now, PATH); show(s.cursor, cam ? 0 : fade(now, 9.06, 9.12, 9.44, 9.5) + fade(now, 9.62, 9.66, 9.84, 9.88) + fade(now, 10.12, 10.18, 10.58, 10.64) + fade(now, 10.92, 10.98, 11.18, 11.22) + fade(u, 1.1, 1.16, 1.54, 1.6) + fade(u, 2.12, 2.18, 2.44, 2.48) + fade(u, 4.42, 4.48, 4.75, 4.79) + fade(u, 5.78, 5.84, 6.1, 6.16))
    s.cursor.style.transform = 'translate(' + spotted[0] + 'px,' + spotted[1] + 'px) scale(' + 1 / Math.max(1, z / .9) + ')'
    var r = CLICKS.reduce(function (v, a) { return now > a && now < a + .06 ? (now - a) / .06 : v }, 0); s.cursor.style.setProperty('--ring', r ? 1 - r : 0); s.cursor.style.setProperty('--rs', .4 + r)
  }

  // ---- the page round the window: the first screen leaves, the window comes, the words change
  var box = {}
  function measure() {
    var W = stage.clientWidth, H = stage.clientHeight, w = win.offsetWidth, h = win.offsetHeight
    var mid = Math.min((W - 80) / w, (H - 56) / h), last = Math.min(mid, (H - 130) / h), few = Math.min(last, W * .44 / w)
    var dx = W / 2 - (win.offsetLeft + w / 2)
    // how far below its middle the tilted window's upper edge is drawn, so that the first screen shows just that edge
    var reach = function (deg) { var a = deg * Math.PI / 180, r = mid * h / 2; return r * Math.cos(a) * 1500 / (1500 + r * Math.sin(a)) }
    box = { rows: [[0, dx, H - 58 + reach(24), mid, 24], [.12, dx, H - 96 + reach(23), mid, 23], [.78, dx, H / 2, mid, 0], [.86, dx, H / 2, mid, 0], [1.1, 0, H / 2, 1, 0], [11.64, 0, H / 2, 1, 0], [11.9, dx, (H + 80) / 2, few, 0], [12.6, dx, (H + 80) / 2, few, 0], [12.9, dx, H * .4, few * .86, 0], [LAST, dx, H * .4, few * .86, 0]], H: H }
    items.forEach(function (li) { li.style.top = Math.max(20, (H - li.offsetHeight) / 2 - 20) + 'px' })
  }
  function scenery(u) {
    var p = keys(u, box.rows)
    win.style.transform = 'translate(' + p[0] + 'px,' + (p[1] - win.offsetTop) + 'px) translateY(-50%) perspective(1500px) rotateX(' + p[3] + 'deg) scale(' + p[2] + ')'
    var out = part(u, .06, .5); show(text, 1 - ease(out)); text.style.transform = 'translateY(' + -90 * out + 'px)'
    var a = part(u, .06, .66); show(art, 1 - ease(part(u, .3, .66))); art.style.transform = 'translate(' + -a * 14 + '%,' + a * 16 + '%) scale(' + mix(1, .5, ease(a)) + ')'
    items.forEach(function (li, n) { var v = fade(u, AT[n] + (n ? .05 : .04), AT[n] + .16, AT[n + 1] - .07, AT[n + 1] + .03); show(li, v); li.style.transform = 'translateY(' + (u < AT[n] + .3 ? 26 * (1 - v) : -26 * (1 - v)) + 'px)' })
    show(foot, fade(u, 1, 1.12, 11.6, 11.72)); [].forEach.call(ticks.children, function (b, n) { b.style.setProperty('--fill', part(u, AT[n], AT[n + 1])) })
    show(win, 1 - ease(part(Math.max(u, target), 12.6, 12.82))) // the real console is next, so this follows the scroll without the lag
  }

  function spread(u) { // the names of the rest come from behind the window, and go back
    var gone = 1 - part(Math.max(u, target), 12.6, 12.82), v = Math.min(part(u, 11.7, 11.86), gone); show(more, v)
    chips.forEach(function (c, n) { var t = ease(Math.min(part(u, 11.74 + n % 6 * .025, 11.92 + n % 6 * .025), gone)); c.style.opacity = t; c.style.transform = 'translateX(' + (n < 6 ? 1 : -1) * 170 * (1 - t) + 'px) scale(' + mix(.8, 1, t) + ')' })
  }

  var FLAT = [[1.46, [0, 0, 760], 1.3], [2.98, [672, 0, 528], 1.15], [4.05, [716, 118, 472], .76], [4.94, [716, 118, 472], .76], [5.8, [208, 142, 632], 1.12], [at(5.3), [404, 110, 472], .95], [at(5.9), [232, 100, 596], 1.12], [8.75, [208, 214, 624], 1.22], [9.74, [208, 90, 632], .93], [10.6, [208, 90, 664], 1.12], [11.56, [404, 88, 472], 1.05]]
  var main = draw(win), flats = [], shown = -1, target = 0, frame = 0, before = 0
  var flat = function () { return still.matches || narrow.matches }
  var room = function () { return tale.offsetHeight - stage.offsetHeight }
  function step(time) {
    var gap = before ? Math.min(100, time - before) : 16
    frame = 0
    // follow the scroll with a short lag, so a wheel's steps read as one movement; by time, so it is the same on every display
    shown = shown < 0 || Math.abs(target - shown) < .002 ? target : shown + (target - shown) * (1 - Math.exp(-gap / 45))
    scenery(shown); spread(shown); render(main, shown)
    before = shown !== target ? time : 0
    if (before) frame = requestAnimationFrame(step)
  }
  function place() {
    if (flat()) return flats.forEach(function (s, n) { render(s, FLAT[n][0], FLAT[n][1]) })
    target = clamp((66 - tale.getBoundingClientRect().top) / room()) * LAST
    if (!frame) frame = requestAnimationFrame(step)
  }
  function setup() {
    var on = flat(); tale.classList.toggle('flat', on)
    if (on && !flats.length) {
      ;[text, art, more].concat(items, chips).forEach(function (e) { e.removeAttribute('style') })
      items.forEach(function (li, n) { var w = document.createElement('div'); w.className = 'tale-win'; w.setAttribute('aria-hidden', 'true'); w.style.setProperty('--ar', FLAT[n][2]); li.appendChild(w); flats.push(draw(w, true)) })
    }
    if (!on && flats.length) { flats.forEach(function (s) { s.box.remove() }); flats = [] }
    if (!on) { measure(); aim(main) }
    shown = -1; place()
  }
  var go = function (u) { scrollTo({ top: tale.getBoundingClientRect().top + scrollY - 66 + u / LAST * room(), behavior: 'smooth' }) }
  items.forEach(function (li, n) { var b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-label', String(n + 1)); b.addEventListener('click', function () { go(AT[n] + .2) }); ticks.appendChild(b) })
  // the first screen sits in a pinned box, so the link to it goes to the page's top
  document.querySelectorAll('a[href="#hero"]').forEach(function (a) { a.addEventListener('click', function (e) { e.preventDefault(); scrollTo({ top: 0, behavior: still.matches ? 'auto' : 'smooth' }) }) })
  addEventListener('scroll', function () { if (!flat()) place() }, { passive: true })
  addEventListener('resize', setup); still.addEventListener('change', setup); narrow.addEventListener('change', setup)
  new MutationObserver(setup).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
  setup()
})()

# site-demo — the project site's demo

`site/demo/` runs eight screens from console v0.8.2 (`49b1e68c1176af833db6c12237cee35f024e6a8b`) with sample data. Open https://junginho0901.github.io/Kubeast/demo/ to use Overview, Cluster View, Pods, Monitoring, Cost, Helm, Audit and AI Chat.

`site/index.html` embeds the demo in a frame. On desktop, the frame is 1280×700. `site/interactions.js` loads `site/demo-frame.css` into the framed page so each screen fits without scrolling the page. Overview keeps its title, counts, status charts and quick actions, whose three windows open on the sample data, but omits the lists between them. The line identifying what was deleted takes a row from the charts. In Cluster View, the node boxes scroll independently below the node map. The Helm release Manifest editor is 12 px lower, and AI Chat has a shorter welcome so its message box stays visible.

On phones, only AI Chat uses the frame. The other screens show a recording or a short note. The same stylesheet fits AI Chat to the frame's width and 640 px height. A shorter welcome and smaller answer-table cells leave room for every prepared question and the message box.

This folder contains the demo entry point and sample layer. It imports the console components unchanged from the release commit.

| File | What it does |
| --- | --- |
| `main.tsx` | Defines eight routes with `HashRouter`, so every screen opens and reloads from `demo/` on Pages. As in the console, the resource drawer is drawn only while an object is open, with the Info and YAML tabs that v0.8.2's module registry gives it. As in v0.8.2 with `LIVE_DRAWER_LOGS` off, the Pod drawer reads logs on Load and Refresh. Cluster View's Pod window follows logs through the sample stream. If a screen or the drawer stops on an error while drawing, the frame shows the error and a link back to Overview, and opening another screen draws it again. |
| `sample/install.ts` | Loads first and keeps `localStorage` and `sessionStorage` in page memory. The page handles `/api/…` requests from `fetch` (including axios via its fetch adapter), `XMLHttpRequest`, `EventSource` and `WebSocket`. A followed log streams lines from `…/logs/stream`. If the log can't be read, the stream explains why, ends and reopens after 3 s. The watch socket sends nodes and a node's Pods, followed by changes such as a restart, a Pod deletion and replacement, or a cordon. Other watches receive RESYNC. An exec or node shell terminal opens, explains that the demo has no cluster and closes. The page refuses other requests. Scrolling an element into view inside the site frame moves only the frame's own boxes. |
| `sample/cluster.ts` | Models 11 namespaces, 8 nodes (one NotReady and one Unknown), 25 workloads and their 38 Pods. The sample also contains Services with Endpoints and EndpointSlices, ConfigMaps, masked Secrets, ServiceAccounts, 5 PVCs (one Pending) with their PVs, 2 StorageClasses, Ingresses, an HPA, a CronJob, Jobs and events. List rows, describe responses, YAML and JSON come from these objects as they do in k8s-service. Drawers agree with lists. Cluster View's map, boxes and watches count and colour the same Pods as the Pods page. Creating from YAML, applying YAML, deleting, cordoning, draining, suspending or triggering a CronJob, resizing and changing Helm revisions update every view. Deleting a Node moves its Pods to the remaining nodes. Deleting a Namespace ends its Pods and removes the Namespace unless a Pod on a node that isn't Ready keeps it Terminating. A template change rolls out as in Kubernetes, using a new ReplicaSet or the earlier ReplicaSet for that template, with its own Pods. The old Pods stay if the replacements can't start, for example because a node is full or checkout-api lacks its setting. Scaling down removes the newest Pods first. Connection checks use the sample objects. The sample has no NetworkPolicy. |
| `sample/logs.ts` | Produces logs for each container's app, including access lines, jobs, database checkpoints and the startup error in the crash loop. It adds a line every 0.5–2 s and keeps at most 1 000 lines per container. |
| `sample/yaml.ts` | YAML as kubectl writes it, and the reader the YAML windows use |
| `sample/diff.ts` | The unified diff of two Helm revisions, as the diff windows read it |
| `sample/api.ts` | Answers requests for cluster routes, the account, cost, Helm, audit and chat. Each Helm revision keeps its own values, manifest, history, diffs and previews from the workload objects. Writes update the sample data and display "Demo — nothing really changes". Routes the screens never request return "Not supported in the demo". |
| `sample/chat.ts` | Streams nine prepared conversations and their follow-ups using the chat events. For an unrecognized question, it offers the prepared questions. "Restart checkout-api" displays the approval card. |
| `sample/fixtures.ts` | The account (a Write role without Secret reveal), cost (OpenCost's allocation of the workloads' requests), Helm releases and audit records, over the sample cluster: invented names on `*.northstar.example`, no real cluster, account, key or address |
| `sample/notice.ts` | The demo's own notices and the prepared-question chips |
| `index.html` | The entry, with a Content-Security-Policy that allows the page's own files only |

All interactions run in the page. The demo uses no model, server or persistent storage. Reloading restores the sample data.

The page uses the time it opened to date earlier events. The checkout-api change happened 25 minutes earlier, with corresponding audit records, an alert and graphs. The storefront upgrade happened 9 minutes before that change. The node stopped reporting 9 minutes before the page opened. The same clock sets the time of the CronJob's last half-hourly run. From the checkout-api change onward, the app restarts every 20 s. Its restart count matches its age, and its events and log continue to update while the page is open.

## Build

```sh
site-demo/build.sh
```

The script extracts `frontend/` from v0.8.2 into `site-demo/.release/`. It fetches the commit if your clone is missing it, then runs `npm ci` with the release's lock file. The build writes to `site/demo/` with `/Kubeast/demo/` as its base path. Set `KUBEAST_DEMO_NODE_MODULES=<dir>` to reuse an installed `node_modules` or `KUBEAST_DEMO_BASE=/some/path/` to change the base path. `.github/workflows/pages.yaml` builds `site/demo/` for each deployment, so the output stays out of Git.

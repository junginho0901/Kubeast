**English** | [한국어](ko/upgrade-0.9.3.md)

# Upgrading from 0.9.x to 0.9.3

## In short

1. Back up the database first ([Database backup and restore](database-backup-restore.md)), then upgrade. Database migrations 00069 to 00079 run by themselves: the schema goes from 68 to 79.
2. Upgrade with `--reset-then-reuse-values` or with your own values file. `--reuse-values` stops with a message, since it keeps the earlier chart's values.
3. The sign-in cookie is now `__Host-kubeast.token` where `auth.cookieSecure` is on. People stay signed in; a script that reads the cookie by name takes the new one ([Security and audit](security-audit.md#the-session-cookies-name)).

## Check grants limited to namespaces

From 0.7.0 to 0.9.2, a role change in the "Cluster access" screens could save the grant for the whole cluster, when it was made before the screen had read the person's grants, or while it still showed older ones, for example after another administrator set the namespaces. **Add** in a cluster's access window could do the same to a person who already had a role there. In the same way, a change of the namespaces could save an earlier role again. The upgrade does not change stored grants, so check them once if you limit people to namespaces:

1. When the upgrade has finished and every frontend pod runs 0.9.3, have every administrator reload the Kubeast pages they had open, since a page from before the upgrade can still remove a limit.
2. In Admin → Access Review, open **Cluster roles** and look at the **Namespaces** column. A person you meant to limit whose row says "whole cluster" is not limited. In the CSV the `namespaces` column is empty.
3. The audit log helps to find them. Compare each `user.cluster_role.set` row with the one before it for the same person and cluster, which can also be an `access.request.approve` row. If `namespaces` in `after` is gone or changed where only the role was to change, or `role` went back to an earlier one, check whether that was meant. Rows with `via: oidc` come from single sign-on groups, which always give the whole cluster.
4. Set the namespaces again in the person's "Cluster access".

## New values

| Value | Default | What it does |
|---|---|---|
| `admin.enabled` | `true` | `false` turns the built-in admin off ([Configuration](configuration.md#turning-off-the-built-in-admin)) |
| `admin.changeAtFirstSignIn` | `true` | The first password of the built-in admin, and `reset-admin`'s, are temporary |
| `auth.tempPasswordHours` | `72` | Hours a temporary password signs in, `0` to `720`; `0` is no limit |
| `auth.recentSignInMinutes` | `15` | Minutes a sign-in counts where you are asked again who you are; `0` asks nothing |
| `auth.oidc.reauthPrompt` | `auto` | The `prompt` sent to the provider when someone proves who they are again |
| `auth.oidc.clusterAddonGroupPrefix`, `auth.oidc.clusterAddonGroupMapping` | empty | Single sign-on groups that give the Dashboard write addon ([OIDC](oidc.md#addons-from-groups)) |

## Temporary passwords

- A password an administrator resets, and an account created in the Users screen (where the change is required by default), open no session until the person sets their own password. Accounts that existed before 0.9.3 are not temporary.
- A script that creates or resets an account and then signs in with that password sends `new_password` on the first sign-in ([Configuration](configuration.md#temporary-passwords)).
- The built-in admin's first password matters only for a new install or after `reset-admin`.

## Asking again who you are

- After 15 minutes from the sign-in, making an API key or allowing an MCP client asks you to confirm who you are. One confirmation counts for 15 minutes. Change the time with `auth.recentSignInMinutes`; `0` turns it off.
- An administrator is asked too when creating an account, resetting a password, approving a sign-up or unlocking an account. An installation where that account cannot sign in with a password does not ask.
- Creating or resetting the password of an account with an admin permission, giving, creating or renaming a role with an admin permission, and adding an admin permission to a role are always asked. Taking away and deleting are not.
- A script that sends those requests with a session finishes within 15 minutes of signing in, or sends the password to `POST /api/v1/auth/confirm` first. The new token is in the answer's `Set-Cookie`; a request with the token from before the confirmation is asked again.
- Send `/api/v1/auth/confirm` one at a time, once, before the work starts. Several at once from one sign-in can end that sign-in.
- For the few minutes of the upgrade, a request an old pod answers is not asked again.
- Installs that sign in with Google need no new value: with `auth.oidc.reauthPrompt: auto` (the default) Google is asked with `select_account`, since it does not take `prompt=login`. Choosing the account is the whole confirmation.
- For the same few minutes, coming back from the provider can show a not-found page when an old frontend pod answers `/reauth`. The session is fine; open the page you were on again.
- Installs with Google behind Keycloak set that identity provider's Prompt to `select_account` in Keycloak.
- Five wrong passwords in a row when confirming end that sign-in. Twenty wrong ones in a row within 24 hours for one account close confirming by password for 24 hours. The sign-in itself is not locked, and an account that can sign in with a password opens it at once by signing out and in again.

## Stored dashboards that look different

| What | Which dashboards | To get the earlier text back |
|---|---|---|
| Grafana annotations that are on are drawn as lines on the time series panels, and the dashboard asks the store for them (at most 5 queries for each open dashboard when it opens and each time its range moves, on a refresh at most once a minute). Dashboards imported before 0.9.3 too | those whose `spec.annotations` name Prometheus, Loki or VictoriaLogs and have an expression. One that is off shows a switch and is not asked | Settings, Annotations: switch "On when the dashboard opens" off, or remove the entry |
| Log lines show CRITICAL, INFO, DEBUG and TRACE words and colours, a line whose labels name a level follows the label, the level chips and filters split "other" into info, debug and trace (only levels the lines hold have a chip), and the error count and a `level` column can differ. A level with no line has no chip any more, the volume bars are coloured by the same levels, Explore's log results change the same way, and panels with "Show log level" off follow the labels in their edges, chips and bars too. The "Level" entry in a line's details (Overview tab) names these levels too, also where "Show log level" is off. A level pin saved in the filters keeps its lines but reads differently: `error` reads "error + critical" and `other` reads "not error or warn". The count of errors on screen follows the labels and the AI's log summary reads the text, so the two can differ. Dashboards made in Kubeast change too | every logs panel | no switch brings the earlier look back. Turning "Show log level" off removes the level words on the lines and the new coloured edges |
| A log line's details also list its labels and fields, empty columns are filled from them, and there is a Download button. A field a query's `line_format` left out of the line now shows there: anyone who sees the panel could already read it in Explore | every logs panel | turn Download off with `allowDownload: false` |
| JSON lines that are written out are coloured | logs panels with both "Format JSON lines" and "Highlight syntax" on | turn highlighting off |
| `showLevel` and `showControls` are read | imported dashboards that hold them | turn "Show log controls" and "Show log level" on |
| Time series and trend legends and tooltips write value mapping words and the "No value" text. Dashboards made in Kubeast change too | those with mappings or a "No value" text | remove the mapping or the text (axis text does not change) |
| Line width 0 draws no line and a width above 2 is drawn as written (up to 10). Dashboards made in Kubeast change too | those the AI or the JSON gave such a width; the editor writes 1.5 to 2 | remove the width |
| State timeline and status history draw `perPage` 0 and above 50 (up to 200), a fill above 40% (the words get a plate behind them) and line width 0 | imported dashboards that hold them; the editor does not write these | remove the option |
| Overrides set on a series: value mappings (beyond tables), threshold style, axis label, soft min and max, scale type, bar alignment, "Disconnect values" and the colour modes by thresholds or a continuous scheme are drawn | imported dashboards that hold them; the editor does not write these | remove the override |
| Time series and trend draw the written dash spacing, "Disconnect values" and, for a trend, the tooltip's sort, "hide zeros" and size; a time series coloured by thresholds bands its line and fill by the steps (`gradientMode: scheme`) | imported dashboards that hold them | remove the option |
| State timeline and status history read the name column width (`custom.axisWidth`), "Disconnect values", the legend's table form, side and width, and the tooltip's mode and order | imported dashboards that hold them | remove the option |
| Stat, gauge and bar gauge draw the written text sizes, the bar gauge's gradient bars, value colour and legend table, and a gauge's gradient. Of the dashboards made in Kubeast, those whose JSON was given these keys by hand or whose panel kind was changed | those that hold these options | remove the option |
| Heatmap draws the written colour scheme (in theme colours), `color.fill`, a symlog axis, the Y axis' side, width and title, and the tooltip's size | heatmaps that hold them | remove the option |
| Bar chart draws the axis title, side, width and grid lines, a log or symlog axis, `colorByField`, rounded corners and text sizes; bar chart and pie read the tooltip's sort and "hide zeros", and pie the field filter. A panel whose kind was changed can draw options left over from the earlier kind (an axis title, for example) | those that hold these options | remove the option |
| Histogram draws the bar outline (`custom.lineWidth`) and the tooltip's sort and "hide zeros"; candlestick draws the other series (`includeAllFields`) and reads the tooltip's mode; an XY chart follows each manual series' `y` and `name` and reads `size` and `color`. A panel whose kind was changed from a time series can gain an outline on a histogram from the line width left over | those that hold these options | remove the option, or set the XY chart's mapping to automatic |
| An XY chart reads an x written as `Value #B` as the series of query B: the horizontal axis changes from the first series to query B's, and the note that no series has that name goes | XY charts with such an x | remove the x name. `options.series[0].x`: set "Series along the bottom" to Auto in the editor. `options.dims.x`: delete it in the panel JSON, the editor does not reach it. Setting the mapping to automatic does neither |
| Canvas and geomap options are read: connections, colours by a field, text and shape settings, `panZoom`; on a map every marker layer, the names of other layers, `fit` and country views, controls, tooltip off, fixed colour, opacity and labels | imported dashboards, or ones edited as JSON, that hold them | remove the option in the dashboard's JSON |
| Tables follow the saved sort (`sortBy`; the third press on a header returns to it), page with `enablePagination`, write per-column footer calculations (`custom.footer.reducers`), draw the "Data links" cell and the CSS words of a "Styling from field" column (`color`, `background-color`, `font-weight` only, in theme colours) | imported dashboards that hold them, or the JSON | remove the option |
| A panel's own links (`links` in the panel's JSON) are an icon beside its title, not on the editor, the enlarged or an embedded view. A dashboard link shows its icon and description | imported dashboards that hold them | remove the link |
| A dashboard list shows only the sections switched on (starred, recently viewed, search) under their names, and an annotations list with `showNotes` also lists this dashboard's notes | imported dashboards that hold the switches; a list with none of them is as before | turn the switches off |
| Links and display names fill `${__field.labels}` and `${__field.labels.__values}`. An address that keeps a name of what was pressed (`__value`, `__field`, `__series`, `__data`) is shown as text instead of a link; `${__data.fields.Name}` is filled too. Dashboards made in Kubeast change too | links holding such a name, such as `${__values}` | rewrite the address |
| `allowCustomValue` on a variable (the viewer may type a value; a saved or listed value is queried as before; a value written in the address is used even when the list does not hold it, except one a change of an earlier variable left behind), `hideTimeOverride`, `fieldMinMax` and the transformations "Prepare time series" (long) and "Rows to fields" (a wide table with setting columns) are carried out | imported dashboards that hold them, or the JSON | remove the option |
| A mark next to the panel title says that the panel shows other data than Grafana's: the service call map (node graph), Kubeast's alert inbox (alert list), cluster events and rollouts (annotations list) | imported node graph, alert list and annotations list panels whose file named a plugin version | no switch removes the mark |
| A unit that was written as a name after the number (date, duration and clock units, `time:`) now writes a date, a duration or a clock. Dashboards made in Kubeast change too | those with one of these units typed into an override, written by the AI help or edited as JSON | write the text after `suffix:` |
| A table's CSV holds what these units show, not the number, and the column heading has no unit | the same | clear the unit |
| Every other Grafana unit and `currency:` now writes the value in that unit instead of the number with the name after it. Dashboards made in Kubeast change too | those with one typed into an override, written by the AI help or edited as JSON | write the text after `suffix:` |
| `string` writes every decimal, and `si:` with a prefix letter before a unit symbol (F, m, g, W, Pa and the like) reads it as the step the value is given in | those with these units | `suffix:` for the text |

## Importing and exporting

- A newly imported logs panel is written with Grafana's defaults where they differ from the console's, so it has no level chips, search or volume bars until "Show log controls" is turned on. Panels already stored keep their look; import the file again, or turn the options on one by one. A newly imported time series or trend is also written with a single-series tooltip, solid threshold lines and mapped axis words (switches "Threshold line" and "Axis words"), and a state timeline or status history with no paging and Grafana's fill. A status history can be given as many cells as its width holds with the switch "Cells", which an import does not write.
- A newly imported pie chart is also written with slices sorted from the largest and the legend at the bottom (and a slice per value where the file asks for all values), a bar gauge with gradient bars and coloured values, a stat and a bar gauge without thresholds with Grafana's default ones (green, red from 80), and a bar chart with fill 80 and line width 1. A gauge and a heatmap get theirs only from a file saved by Grafana 13.2; other versions are said in the report.
- A newly imported histogram, candlestick, trend and XY chart are written with ticks and grid lines (switch "Ticks and grid lines on the axes"), a candlestick also with up and down colours and with notes, rollouts and events marked, a histogram with fill 80 and line width 1, an XY chart with point size 5, fill 50, a point outline of 1 and a single-series tooltip. The XY chart takes these only from a file saved by Grafana 13.2.
- An export of a panel made in Kubeast differs from a 0.9.2 export by one option, `kubeast:plain`. In a dashboard imported by 0.9.2, exported and imported again, the panels whose options you did not change take the Grafana defaults, as their source file would.
- A newly imported old `graph`, `singlestat` or `table-old` panel is drawn from its old settings too, so it can look different from a 0.9.2 import of the same file; the report names what was not moved. Panels already stored keep their look.
- What an import writes (the defaults and the old panels' settings) makes a document longer. A file that would pass the size limit only because of it is imported without it, and the report says so. A file already past the limit as it is read is refused as too large.
- Going back to 0.9.2 after importing with 0.9.3: the dashboards open, but 0.9.2 exports the written values and `kubeast.filled`, and unlinks their library panels.
- A newly imported map whose file holds no other control has no scale bar (`controls.showScale: false` is written), as in Grafana. A stored map keeps its scale bar unless that value is written in it.
- A stored canvas or map now shows what was written in its file and not read before: connections, colours, text and shapes, marker layers and their colours, opacity and labels, the view and the controls turned off.

## Rolling back to 0.9.2

Before you roll back:

1. Back up the database ([Database backup and restore](database-backup-restore.md)). The dump does not hold the Secrets; keep them in the source that manages them.
2. Take `resource.dashboard.manage` and `ai.tool.applications` out of each custom role that names them: a save of such a role on 0.9.2 is a 400 `Unknown permissions`. A wildcard such as `ai.tool.*` or `*` can stay.

Then:

```bash
helm history kubeast -n kubeast                        # the revision before the upgrade
helm rollback kubeast <revision> -n kubeast
```

With Docker Compose, check out `v0.9.2` and run `./install-docker.sh --port <your port>`. If you run `docker compose up -d` yourself, run `docker compose restart gateway` after it.

The fixes under Security in the [changelog](../CHANGELOG.md) are not in 0.9.2. While you run it, check a person's namespaces again after you change their role, and reject AI deletes that name `all` or another group of types.

0.9.2 runs on the database of 0.9.3, and `helm rollback` leaves the schema as it is, at 79. What 0.9.3 stored stays in the database, and 0.9.2 does not keep to it:

- A shared dashboard, library panel or library variable under a narrowed **folder** list is seen by its owner alone ([Dashboards](dashboards.md#permissions)). Its owner has to choose a visibility again (Private, Shared or a team) before 0.9.2 saves a dashboard there, and Shared opens it to everyone who reads that cluster's dashboards.
- **View only** is ignored: whoever writes dashboards of a cluster changes shared dashboards, library panels, variables and playlists again.
- The **Dashboard write** addon and dashboards **given** to a person or a team are not read. The addon can last until a token made on 0.9.3 is renewed (`auth.tokenTTLMinutes`, 15 minutes by default).
- Making an API key and the administration that 0.9.3 asked about no longer **ask again who you are**, and wrong current passwords are not counted.
- A **temporary password** signs in without asking for a new one, and has no time limit.
- `admin.enabled: false` is not known: the built-in admin can sign in again.
- With `auth.cookieSecure` on, the session cookie has the old name again, so everyone signs in again.

Imports made on 0.9.3: see [Importing and exporting](#importing-and-exporting).

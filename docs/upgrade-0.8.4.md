**English** | [한국어](ko/upgrade-0.8.4.md)

# Upgrading from 0.8.3 to 0.8.4

**Changes you must act on: none in the chart's values.** The first rows of the shared live lists are new and off by default, so the live lists open as in 0.8.3; [2](#2-turning-the-first-rows-on) says how to turn them on and what they change.

This page is for an install of 0.8.3: what changes by itself, which values are new, how to turn the first rows on and off, what happens while the pods roll, and how to go back.
The upgrade command is the one in [Getting started](getting-started.md#upgrade), with this release's `--version`.

The commands below use the release name `kubeast` in the namespace `kubeast`; put yours in their place.

## In short

- `features.sharedWatch.firstRows` and `features.sharedWatch.firstRowsCheck` are new and off, also with values kept from 0.8.3 (`--reset-then-reuse-values`). Off, the chart renders what 0.8.3 rendered for them: k8s-service gains no variable, `GET /api/v1/cluster/features` has no `sharedWatch` key, and every frame of the live lists is the bytes it was ([1](#1-what-changes-by-itself)).
- k8s-service's `/metrics` has two new counter families, at 0 while the first rows are off: `kubeast_shared_first_rows_total` and `kubeast_shared_first_rows_check_total` ([Metrics](metrics.md)).
- The off list of `PUT /api/v1/sharedwatch/off` takes `firstRows` and `checkFirstRows` ([Operations](operations.md)).
- The database schema stays at 37; there is no migration.
- The target clusters need nothing new ([Target cluster requirements](cluster-requirements.md)).

## 1. What changes by itself

- Nothing a person sees: with `firstRows` off a list screen reads its list and reads it again after a RESYNC, as in 0.8.3.
- `/metrics` of each k8s-service pod lists the two new families with every series at 0. A dashboard or an alert that counts a service's series sees them.
- An off list written by this release keeps the two new fields only when they are `true`, so a list that does not set them is the bytes 0.8.3 wrote.

## 2. Turning the first rows on

With `firstRows` on, a live list of a kind whose list reads are shared gets its first rows over the WebSocket it already has open, from the one list read as `kubeast:cache` that `listReads` makes, instead of the screen reading the list itself. Each person passes the checks of the shared list read first, and only a read started after their list asked reaches them. A list that cannot take them gets `ROWS_NONE` and its screen reads it as before ([Configuration](configuration.md)).

1. `firstRows` needs `listReads`, which needs `enabled`, `nodes` and `clusterScoped` (and `namespaced` for the namespaced kinds). The chart stops a render with `firstRows` on and `listReads` off, and with `firstRowsCheck` on and `firstRows` off.

   ```yaml
   features:
     sharedWatch:
       enabled: true
       nodes: true
       clusterScoped: true
       namespaced: true
       listReads: true
       firstRows: true
       firstRowsCheck: true   # for a first try: each list is read again as its person
   ```

2. Upgrade with `--reset-then-reuse-values`. k8s-service gains `SHARED_WATCH_FIRST_ROWS` and `SHARED_WATCH_FIRST_ROWS_CHECK`, so its pods roll once.
3. With `firstRowsCheck` on, first rows go only when the person's own read gives the same bytes. `kubeast_shared_first_rows_check_total{result="differ"}` should stay at 0; a `differ` writes one log line with the lengths, the row counts and where the two reads first differ, never a row. Compare mode reads each list twice, so turn `firstRowsCheck` off once it has run under your crowds.
4. `kubeast_shared_first_rows_total{result="sent"}` grows while people open lists. Its `none` and `dropped` reasons say which lists still read as before and why ([Metrics](metrics.md)). A list longer than 2 MiB always reads as before (`big`), and one longer than 256 KiB comes in several frames.

## 3. While the pods roll

- The screens ask for first rows only once `GET /api/v1/cluster/features` has said `firstRows`. While pods with it on and pods with it off serve together (turning it on or off, or going back to 0.8.3), a screen that asks a pod that does not send them reads the list itself: at once on a shared watch, whose pod sends a RESYNC without first rows, and after up to 15 s on a list with a watch of its own that has no update yet.
- A screen of 0.8.3 asks for no first rows, so it reads its lists as before on any pod.
- In every case the rows a screen shows come from the person's own read or from first rows that passed that person's checks.

## 4. Turning them off

- While the servers run: `{"off": {"firstRows": true}, "reason": "…"}` on `PUT /api/v1/sharedwatch/off`. Each k8s-service reads it within about 6 s, and from then on each list's next turn gets `ROWS_NONE` and its screen reads the list itself; the list reads and the watches stay shared ([Operations](operations.md)).
- In the chart: `firstRows: false` and an upgrade. The k8s-service pods roll and the screens stop asking once `GET /api/v1/cluster/features` no longer says so.

## 5. Rolling back to 0.8.3

```bash
helm history kubeast -n kubeast                        # the revision of 0.8.3
helm rollback kubeast <revision> -n kubeast
```

- **Database**: nothing to move or undo; the schema is 37 on both sides.
- **Shared live lists**: 0.8.3 reads the `rows` field a screen sends as nothing, and an off list holding `firstRows` or `checkFirstRows` without them. The screens read their lists as in 0.8.3 once the pods have rolled ([3](#3-while-the-pods-roll)).

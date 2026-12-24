# Third-party notices

The frontend uses these packages under the Apache License, Version 2.0 (https://www.apache.org/licenses/LICENSE-2.0). They are loaded as dependencies and their code is not changed or copied into this repository, except that `frontend/src/ui-theme.css` and `ui-components.css` restate some component sizes and colour values of `@seed-design/css`. Kubeast is not affiliated with or endorsed by the SEED design system or its owner.

| Package | Version | Copyright |
|---|---|---|
| `@prometheus-io/lezer-promql` | 0.316.0 | Copyright 2021 The Prometheus Authors |
| `@grafana/lezer-logql` | 0.4.2 | Copyright 2022 Grafana Labs |
| `@grafana/lezer-traceql` | 1.0.3 | Copyright 2022 Grafana Labs |
| `asciinema-player` | 3.18.1 | Copyright 2011-2021 Marcin Kulik |
| `@profoundlogic/hogan` | 3.0.4 | Copyright 2011 Twitter, Inc. |
| `@seed-design/css` | 3.7.1 | Copyright 2021 Danggeun Market Inc.; its NOTICE file: "SEED Design, Copyright 2025 주식회사 당근마켓" |

The two Grafana packages do not carry their LICENSE file in the npm package; their repositories (github.com/grafana/lezer-logql and github.com/grafana/lezer-traceql) do, and it is the Apache License, Version 2.0.

## Eclipse Public License 2.0

The bundle includes `elkjs` 0.12.1 (the layout of the console's graphs), which is licensed `EPL-2.0 OR GPL-3.0-or-later` and is used here under the Eclipse Public License 2.0 (https://www.eclipse.org/legal/epl-2.0/). Its code is not changed. The source code is available under that license from https://github.com/kieler/elkjs (tag 0.12.1), and the source of the Eclipse Layout Kernel it is built from at https://github.com/eclipse-elk/elk.

## Data

The console ships these public domain data sets, cut down to what it uses. No notice is required for them; they are listed to keep the sources in one place.

| Data | Source |
|---|---|
| Land outline of the geomap | Natural Earth 1:110m land (naturalearthdata.com/about/terms-of-use) |
| Countries and US states of the place lookup | Natural Earth v5.1.2, 1:10m admin 0 countries, map units and admin 1 (naturalearthdata.com/about/terms-of-use) |
| Airports of the place lookup | OurAirports `airports.csv`, downloaded 2026-12-22 (ourairports.com/data) |

In the frontend image these files are under `/licenses/` (`LICENSE`, `THIRD_PARTY_NOTICES.md`, `Apache-2.0.txt`, and `npm.txt` with the licence files of the npm packages the bundle is built from).

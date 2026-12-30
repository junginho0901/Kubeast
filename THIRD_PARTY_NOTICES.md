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
| `@karrotmarket/react-monochrome-icon` | 1.40.0 | Copyright 2025 주식회사 당근마켓; its NOTICE file is below. The console bundles its interface icons and none of its brand drawings |

The two Grafana packages do not carry their LICENSE file in the npm package; their repositories (github.com/grafana/lezer-logql and github.com/grafana/lezer-traceql) do, and it is the Apache License, Version 2.0.

The unit IDs and unit names in `frontend/src/utils/units.json` are those of `@grafana/data` 13.2.4 (Copyright Grafana Labs, Apache License, Version 2.0), so that a dashboard written with them reads the same. No code of the package is copied and the package is not a dependency.

The interface font `frontend/public/fonts/pretendard/` is Pretendard 1.3.9 (dynamic subset woff2), under the SIL Open Font License, Version 1.1; its licence is `LICENSE.txt` in that folder. Copyright (c) 2021, Kil Hyung-jin (https://github.com/orioncactus/pretendard), with Reserved Font Name Pretendard.

NOTICE of `@karrotmarket/react-monochrome-icon`:

> Seed Icon
> Copyright 2025 주식회사 당근마켓
>
> 이 저장소가 제공하는 아이콘과 코드는 Apache License 2.0에 따라 배포됩니다.
> 아래에서 정하는 "브랜드 리소스"를 제외하고는 상업적 목적을 포함하여 자유롭게
> 사용, 수정, 재배포할 수 있으며, 이때 Apache License 2.0 제4조에 따라 라이선스
> 사본과 이 고지를 함께 제공해야 합니다.
>
> 이 저장소에서 제공하는 "브랜드 리소스"는 주식회사 당근마켓(이하 "당근마켓")의 자산으로 대한민국 상표법의 보호를 받습니다.
> 브랜드 리소스란 로고, 상호명, 캐릭터 등 당근마켓이나 당근마켓의 제품으로 식별될 수 있는 모든 요소를 의미합니다.
>
> 당근마켓과 사전 협의가 없는 경우 비상업적 목적으로만 사용이 허가되며 [당근마켓 브랜드 리소스 가이드라인]을 준수해야합니다.
> 상표 사용 허가는 당근마켓의 요청에 따라 언제든지 철회될 수 있습니다.
>
> 또한 브랜드 리소스의 사용 여부와 관계없이, 이 저장소의 아이콘을 다음과 같은
> 방식으로 사용할 수 없습니다.
>
> - 당근마켓을 사칭하거나, 당근마켓이 제공하는 제품 또는 서비스인 것처럼
>   오인하게 하는 사용
> - 당근마켓의 제품 또는 서비스와 제휴, 후원, 보증, 그 밖의 관련이 있는 것처럼
>   오인하게 하는 사용
>
> [당근마켓 브랜드 리소스 가이드라인]: https://app.notion.com/p/daangn/6fdd92981e4a42d8b29c89cbbba7a8b7

## Go modules

The k8s-service binary reads Parca's flame chart records with Apache Arrow Go. These modules are linked into it for that; their code is not changed or copied into this repository.

| Module | Version | License | Copyright |
|---|---|---|---|
| `github.com/apache/arrow-go/v18` | 18.9.0 | Apache-2.0 | Copyright 2016-2025 The Apache Software Foundation; its NOTICE file: "Apache Arrow Go. This product includes software developed at The Apache Software Foundation (http://www.apache.org/)." |
| `github.com/google/flatbuffers` | 25.12.19 | Apache-2.0 | Copyright Google Inc. |
| `github.com/pierrec/lz4/v4` | 4.1.33 | BSD-3-Clause | Copyright (c) 2015, Pierre Curto |
| `github.com/klauspost/compress` | 1.20.3 | BSD-3-Clause and others, see its LICENSE | Copyright (c) 2012 The Go Authors, 2019 Klaus Post |
| `github.com/klauspost/cpuid/v2` | 2.4.2 | MIT | Copyright (c) 2015 Klaus Post |
| `github.com/zeebo/xxh3` | 1.1.0 | BSD-2-Clause | Copyright (c) 2012-2014 Yann Collet, 2019 Jeff Wendling |
| `github.com/goccy/go-json` | 0.12.0 | MIT | Copyright (c) 2020 Masaaki Goshima |
| `golang.org/x/exp` | 0.0.0-20261014 | BSD-3-Clause | Copyright 2009 The Go Authors |

## Eclipse Public License 2.0

The bundle includes `elkjs` 0.12.1 (the layout of the console's graphs), which is licensed `EPL-2.0 OR GPL-3.0-or-later` and is used here under the Eclipse Public License 2.0 (https://www.eclipse.org/legal/epl-2.0/). Its code is not changed. The source code is available under that license from https://github.com/kieler/elkjs (tag 0.12.1), and the source of the Eclipse Layout Kernel it is built from at https://github.com/eclipse-elk/elk.

## Data

The console ships these public domain data sets, cut down to what it uses. No notice is required for them; they are listed to keep the sources in one place.

| Data | Source |
|---|---|
| Land outline of the geomap | Natural Earth 1:110m land (naturalearthdata.com/about/terms-of-use) |
| Countries and US states of the place lookup | Natural Earth v5.1.2, 1:10m admin 0 countries, map units and admin 1 (naturalearthdata.com/about/terms-of-use) |
| Airports of the place lookup | OurAirports `airports.csv`, downloaded 2026-12-22 (ourairports.com/data) |

In the frontend image these files are under `/licenses/` (`LICENSE`, `THIRD_PARTY_NOTICES.md`, `Apache-2.0.txt`, and `npm.txt` with the licence files of the npm packages the bundle is built from). The interface font's licence, the full OFL-1.1 text, is beside it at `/fonts/pretendard/LICENSE.txt`.

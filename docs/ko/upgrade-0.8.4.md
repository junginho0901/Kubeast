[English](../upgrade-0.8.4.md) | **한국어**

# 0.8.3에서 0.8.4로 업그레이드

**바꿔야 하는 차트 값: 없음.** 공유 실시간 목록의 첫 행은 새 값이고 기본 끔이라 실시간 목록은 0.8.3처럼 열립니다. 켜는 법과 켜면 바뀌는 것은 [2](#2-첫-행-켜기)에 있습니다.

이 쪽은 0.8.3 설치를 위한 것입니다. 저절로 바뀌는 것, 새 값, 첫 행을 켜고 끄는 법, 파드가 바뀌는 동안 일어나는 일, 되돌리는 법을 적습니다.
업그레이드 명령은 [설치와 첫 설정](getting-started.md#업그레이드)의 명령에 이번 릴리스의 `--version`을 쓴 것입니다.

아래 명령은 네임스페이스 `kubeast`의 릴리스 이름 `kubeast`를 씁니다. 자기 이름으로 바꿔 쓰세요.

## 요약

- `features.sharedWatch.firstRows` · `features.sharedWatch.firstRowsCheck`는 새 값이고 0.8.3에서 가져온 값(`--reset-then-reuse-values`)에서도 꺼져 있습니다. 끄면 차트는 이 둘에 대해 0.8.3과 같게 렌더합니다. k8s-service에 새 변수가 없고, `GET /api/v1/cluster/features`에 `sharedWatch` 키가 없으며, 실시간 목록의 모든 프레임이 전과 같은 바이트입니다([1](#1-저절로-바뀌는-것)).
- k8s-service의 `/metrics`에 첫 행을 끈 동안 0인 counter 두 무리가 새로 생깁니다: `kubeast_shared_first_rows_total` · `kubeast_shared_first_rows_check_total`([메트릭](metrics.md)).
- `PUT /api/v1/sharedwatch/off`의 끄기 목록이 `firstRows` · `checkFirstRows`를 받습니다([운영](operations.md)).
- 데이터베이스 스키마는 37 그대로이고 이주는 없습니다.
- 대상 클러스터에 새로 필요한 것은 없습니다([대상 클러스터 요구 사항](cluster-requirements.md)).

## 1. 저절로 바뀌는 것

- 사람이 보는 것은 없습니다. `firstRows`를 끄면 목록 화면은 0.8.3처럼 목록을 읽고 RESYNC 뒤 다시 읽습니다.
- k8s-service 파드마다 `/metrics`에 새 두 무리가 모든 계열 0으로 나옵니다. 서비스의 계열 수를 세는 대시보드나 알람은 이것을 봅니다.
- 이 릴리스가 쓰는 끄기 목록은 새 두 칸을 `true`일 때만 적습니다. 그래서 둘을 정하지 않은 목록은 0.8.3이 쓴 바이트와 같습니다.

## 2. 첫 행 켜기

`firstRows`를 켜면 목록 읽기를 나눠 쓰는 종류의 실시간 목록이, 화면이 목록을 직접 읽는 대신 `listReads`가 하는 `kubeast:cache` 목록 읽기 한 번에서 이미 열린 WebSocket으로 첫 행을 받습니다. 사람마다 먼저 공유 목록 읽기와 같은 확인을 거치고, 그 사람의 목록이 물은 뒤에 시작한 읽기만 그 사람에게 갑니다. 첫 행을 받을 수 없는 목록은 `ROWS_NONE`을 받고 화면은 전처럼 목록을 읽습니다([설정](configuration.md)).

1. `firstRows`는 `listReads`가 있어야 하고, `listReads`는 `enabled` · `nodes` · `clusterScoped`(네임스페이스 종류는 `namespaced`도)가 있어야 합니다. 차트는 `listReads` 없이 `firstRows`를 켠 렌더와 `firstRows` 없이 `firstRowsCheck`를 켠 렌더를 멈춥니다.

   ```yaml
   features:
     sharedWatch:
       enabled: true
       nodes: true
       clusterScoped: true
       namespaced: true
       listReads: true
       firstRows: true
       firstRowsCheck: true   # 처음 켜 볼 때: 목록마다 그 사람으로 한 번 더 읽음
   ```

2. `--reset-then-reuse-values`로 업그레이드합니다. k8s-service에 `SHARED_WATCH_FIRST_ROWS` · `SHARED_WATCH_FIRST_ROWS_CHECK`가 생겨 파드가 한 번 바뀝니다.
3. `firstRowsCheck`를 켜면 첫 행은 그 사람 자기 읽기가 같은 바이트를 줄 때만 갑니다. `kubeast_shared_first_rows_check_total{result="differ"}`는 0이어야 합니다. `differ`는 두 길이 · 행 수 · 두 읽기가 처음 다른 자리를 적은 로그 한 줄을 남기고 행은 적지 않습니다. 대조 모드는 목록마다 두 번 읽으므로, 자기 설치의 몰림에서 한동안 돌린 뒤 `firstRowsCheck`를 끄세요.
4. 사람들이 목록을 여는 동안 `kubeast_shared_first_rows_total{result="sent"}`가 늘어납니다. `none` · `dropped`의 까닭은 어느 목록이 왜 아직 전처럼 읽는지 알려 줍니다([메트릭](metrics.md)). 2 MiB보다 긴 목록은 늘 전처럼 읽고(`big`), 256 KiB보다 긴 목록은 프레임 여럿으로 옵니다.

## 3. 파드가 바뀌는 동안

- 화면은 `GET /api/v1/cluster/features`가 `firstRows`라고 한 뒤에만 첫 행을 묻습니다. 켠 파드와 끈 파드가 함께 도는 동안(켜거나 끌 때, 0.8.3으로 되돌릴 때) 첫 행을 보내지 않는 파드에 물은 화면은 목록을 직접 읽습니다. 공유 watch 목록은 그 파드가 첫 행 없는 RESYNC를 보내므로 바로, 아직 갱신이 없는 자기 watch 목록은 15초까지 기다린 뒤 읽습니다.
- 0.8.3 화면은 첫 행을 묻지 않으므로 어느 파드에서나 전처럼 목록을 읽습니다.
- 어느 경우든 화면이 보여 주는 행은 그 사람 자기 읽기이거나, 그 사람의 확인을 통과한 첫 행입니다.

## 4. 끄기

- 서버가 도는 중: `PUT /api/v1/sharedwatch/off`에 `{"off": {"firstRows": true}, "reason": "…"}`. k8s-service마다 약 6초 안에 읽고, 그때부터 목록마다 다음 차례는 `ROWS_NONE`을 받고 화면이 목록을 직접 읽습니다. 목록 읽기와 watch 공유는 그대로입니다([운영](operations.md)).
- 차트에서: `firstRows: false`로 업그레이드합니다. k8s-service 파드가 바뀌고, `GET /api/v1/cluster/features`가 더는 그렇게 말하지 않으면 화면이 묻지 않습니다.

## 5. 0.8.3으로 되돌리기

```bash
helm history kubeast -n kubeast                        # 0.8.3의 revision
helm rollback kubeast <revision> -n kubeast
```

- **데이터베이스**: 옮기거나 되돌릴 것이 없습니다. 스키마는 양쪽 모두 37입니다.
- **공유 실시간 목록**: 0.8.3은 화면이 보내는 `rows` 칸을 없는 것으로 읽고, `firstRows`나 `checkFirstRows`가 든 끄기 목록은 그 칸 없이 읽습니다. 파드가 바뀌고 나면 화면은 0.8.3처럼 목록을 읽습니다([3](#3-파드가-바뀌는-동안)).

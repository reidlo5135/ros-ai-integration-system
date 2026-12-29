# Node SDK Odometry PoC

ROS 2 Jazzy와 Node.js 24 이상이 설치된 환경에서 저장소 루트 기준으로 실행한다.

```bash
npm ci
npm run build
export RMW_IMPLEMENTATION=rmw_cyclonedds_cpp
export ROS_AUTOMATIC_DISCOVERY_RANGE=LOCALHOST
tools/with-ros.sh ./examples/node-sdk-poc/odometry.mjs /rais_test/odom 77
```

같은 저장소 루트의 다른 터미널에서 publisher fixture를 실행한다. 터미널에서 stdin을 열어 둔다.

```bash
export RMW_IMPLEMENTATION=rmw_cyclonedds_cpp
export ROS_AUTOMATIC_DISCOVERY_RANGE=LOCALHOST
ROS_DOMAIN_ID=77 tools/with-ros.sh build/colcon/rais/runtime/odometry_publisher /rais_test/odom 20000 reliable
```

Fast DDS로 실행하려면 두 터미널 모두 `RMW_IMPLEMENTATION=rmw_fastrtps_cpp`를 설정한다. PoC 인자를 생략하면 토픽은 `/rais_test/odom`, Domain ID는 `77`이다. 테스트 Domain을 바꿀 때는 PoC 인자와 publisher의 `ROS_DOMAIN_ID`를 맞춘다.

PoC는 수신 순번, 위치(x, y, z), 두 frame ID, SDK 수신부터 JS 콜백까지의 지연(ns)을 출력한다. fixture의 위치 y, z는 각각 `NaN`, `Infinity`다. PoC 터미널에서 Ctrl+C를 누르거나 Node 프로세스에 `SIGTERM`을 보내면 `await sdk.stop()` 후 `state=STOPPED`와 최종 카운터가 출력된다. publisher도 Ctrl+C로 종료한다. [SDK API](../../docs/specification/native-api.md)

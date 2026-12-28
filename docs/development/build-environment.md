# 개발 환경과 빌드

[문서 홈](../README.md) · [디렉터리 구조](repository-structure.md) · [배포 구조](../architecture/deployment-architecture.md)

초기 대상은 Ubuntu 24.04 + ROS 2 Jazzy다. 조사 환경에서 Jazzy `rclcpp`·MCAP 플러그인, colcon, CMake 3.28.3, Node.js 24.19.0, npm 11.17.0이 확인됐다. NestJS 12.7.6, node-addon-api 8.9.2, cmake-js 8.0.1의 조합은 [임시 시험](../decisions/ADR-013-napi-nestjs.md#확인한-동작)에서 동작했다. 실제 버전은 구현할 때 lockfile로 고정한다. 공식 플랫폼과 빌드 구성의 근거는 아래와 같다. [Jazzy Release](https://github.com/ros2/ros2_documentation/blob/jazzy/source/Releases/Release-Jazzy-Jalisco.rst) · [Node-API](https://nodejs.org/api/n-api.html)

## v0.1 빌드 순서

1. ROS underlay 환경을 source하고 C++20 컴파일러, CMake, Node.js, `rclcpp`, `nav_msgs`를 확인한다.
2. `packages/native`의 ament 패키지 `rois`를 colcon으로 빌드한다. `rois::core`(헤더)와 `rois::runtime`(정적 라이브러리) target, 의존성을 export한다.
3. overlay를 source하고 `packages/sdk`에서 `cmake-js`로 애드온을 빌드한다. `find_package(rois)`가 2의 설치 결과를 찾는다.
4. TypeScript client를 빌드하고 Node에서 버전 함수를 호출한다. 별도 local ROS Domain에서 typed 테스트 publisher를 띄워 발견과 샘플 수신을 확인한다. 실행할 때도 ROS 환경의 `LD_LIBRARY_PATH`가 필요하다.

아래는 `packages/native`와 `packages/sdk`가 생성된 뒤의 예시다. ROIS 밖의 전용 빌드 디렉터리에서 실행하고 경로를 환경에 맞게 지정한다.

```bash
rois_source_dir=/path/to/ros-rois
source /opt/ros/jazzy/setup.bash
colcon list --base-paths "$rois_source_dir/packages/native"
colcon build --base-paths "$rois_source_dir/packages/native" --packages-up-to rois
source install/setup.bash
cd "$rois_source_dir"
npm ci
npm exec --workspace @rois/sdk -- cmake-js compile
npm run build --workspaces --if-present
```

colcon은 C++ 패키지를, npm workspaces는 애드온, TypeScript client, 서버, 웹 앱을 빌드한다. 애드온은 colcon 설치 결과를 사용하므로 colcon을 먼저 실행한다. npm script는 비대화형 셸에서 실행되어 ROS 환경이 없을 수 있으므로, 환경을 확인하는 실행 스크립트를 둔다. 구체적인 패키징과 CI는 각 산출물이 생기는 단계에서 Linux/Node.js/ROS 조합을 고정하며, 재현 로그에 ROS/RMW·Node.js·컴파일러·CMake 버전과 git revision을 기록한다. [ament_cmake](https://github.com/ros2/ros2_documentation/blob/jazzy/source/How-To-Guides/Ament-CMake-Documentation.rst) · [colcon Discovery](https://colcon.readthedocs.io/en/released/reference/discovery-arguments.html)

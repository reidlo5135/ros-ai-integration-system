# 개발 환경과 빌드

[문서 홈](../README.md) · [디렉터리 구조](repository-structure.md) · [배포 구조](../architecture/deployment-architecture.md)

초기 대상은 Ubuntu 24.04 + ROS 2 Jazzy다. 조사 환경에서 Jazzy `rclcpp`·MCAP 플러그인, colcon, CMake 3.28.3, OpenJDK/Javac 21이 확인됐다. JDK 21은 v0.1 PoC 후보이며 배포 JDK·Spring Boot·Gradle·Electron 상세 버전은 별도 호환 검증에서 고정한다. 공식 플랫폼과 빌드 구성의 근거는 아래와 같다. [Jazzy Release](https://github.com/ros2/ros2_documentation/blob/jazzy/source/Releases/Release-Jazzy-Jalisco.rst) · [Spring Boot System Requirements](https://docs.spring.io/spring-boot/system-requirements.html)

## v0.1 빌드 순서

1. ROS underlay 환경을 source하고 C++20 컴파일러, CMake, JDK 헤더, `rclcpp`, `nav_msgs`를 확인한다. JDK 경로는 CMake가 찾을 수 있도록 지정하고 실제 `java`/`javac` 경로의 일관성을 확인한다.
2. `rois_sdk`를 colcon으로 빌드한다. JNI가 설치된 공개 헤더와 Core 공유 라이브러리를 찾도록 ament target·dependency를 export하고 두 package.xml에 의존성을 선언한다.
3. 의존하는 `rois_jni`에서 CMake의 JNI 탐색 결과로 shared library를 빌드하고 설치한다. JVM이 JNI 라이브러리를 로드할 때 필요한 Core/rclcpp 의존성을 찾는지 install 경로와 전이 의존성에서 확인한다.
4. overlay를 source한 뒤 Gradle로 `java/rois-bridge`와 PoC를 빌드하고 JVM에서 JNI ABI 버전 스모크를 실행한다. 별도 local ROS Domain에서 typed 테스트 publisher를 띄워 발견과 배치 수신을 확인한다.

아래는 두 패키지가 생성된 뒤의 예시다. ROIS 밖의 전용 빌드 디렉터리에서 실행하고 경로를 환경에 맞게 지정한다.

```bash
rois_source_dir=/path/to/ros-rois
source /opt/ros/jazzy/setup.bash
colcon list --base-paths "$rois_source_dir/native"
colcon build --base-paths "$rois_source_dir/native" --packages-up-to rois_jni
source install/local_setup.bash
```

Gradle은 v0.1의 `java/rois-bridge`와 PoC, v0.2의 서버를 빌드하고 Native 빌드는 colcon에 맡긴다. v0.3 npm은 Studio renderer 및 Desktop shell을 빌드한다. 구체적인 패키징과 CI는 각 산출물이 생기는 단계에서 Linux/JDK/ROS 조합을 고정하며, 재현 로그에 ROS/RMW·JDK·컴파일러·CMake 버전과 git revision을 기록한다. [ament_cmake](https://github.com/ros2/ros2_documentation/blob/jazzy/source/How-To-Guides/Ament-CMake-Documentation.rst) · [colcon Discovery](https://colcon.readthedocs.io/en/released/reference/discovery-arguments.html)

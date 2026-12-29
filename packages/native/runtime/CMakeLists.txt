# The only target that knows ROS 2. Its public headers must not include rclcpp.
set(MODULE_NAME runtime)

find_package(rclcpp REQUIRED)
find_package(nav_msgs REQUIRED)
find_package(rmw_implementation REQUIRED)

set(SOURCES
  src/runtime.cpp
  src/environment.cpp
  src/ros_mapper.cpp
  src/subscription_state.cpp
)
add_library(${MODULE_NAME} STATIC ${SOURCES})
# Installed as librais_runtime.a: a bare libruntime.a could clash with another package.
set_target_properties(${MODULE_NAME} PROPERTIES OUTPUT_NAME rais_${MODULE_NAME})
target_include_directories(${MODULE_NAME}
  PUBLIC
    $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
    $<INSTALL_INTERFACE:include>
  PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_compile_options(${MODULE_NAME} PRIVATE -Wall -Wextra -Wpedantic)
target_link_libraries(${MODULE_NAME}
  PUBLIC core
  PRIVATE
    rclcpp::rclcpp
    nav_msgs::nav_msgs
    rmw_implementation::rmw_implementation)

install(DIRECTORY include/ DESTINATION include)
install(TARGETS ${MODULE_NAME} EXPORT rais_targets ARCHIVE DESTINATION lib)

if(BUILD_TESTING)
  set(TEST_SOURCES
    test/runtime_test.cpp
    test/environment_test.cpp
    test/runtime_state_test.cpp
    test/ros_mapper_test.cpp
    test/subscription_test.cpp
  )
  # Test nodes stay on this host.
  ament_add_gtest(${MODULE_NAME}_test ${TEST_SOURCES}
    ENV ROS_AUTOMATIC_DISCOVERY_RANGE=LOCALHOST)
  target_include_directories(${MODULE_NAME}_test PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/src)
  target_link_libraries(${MODULE_NAME}_test
    ${MODULE_NAME} rclcpp::rclcpp nav_msgs::nav_msgs)

  # Publishes known values for the Node tests of packages/sdk. Not installed.
  add_executable(odometry_publisher test/odometry_publisher.cpp)
  target_link_libraries(odometry_publisher PRIVATE rclcpp::rclcpp nav_msgs::nav_msgs)
endif()

# The only target that knows ROS 2. Its public headers must not include rclcpp.
set(MODULE_NAME runtime)

find_package(rclcpp REQUIRED)
find_package(nav_msgs REQUIRED)
find_package(rmw_implementation REQUIRED)

set(SOURCES
  src/runtime.cpp
  src/environment.cpp
)
add_library(${MODULE_NAME} STATIC ${SOURCES})
# Installed as librois_runtime.a: a bare libruntime.a could clash with another package.
set_target_properties(${MODULE_NAME} PROPERTIES OUTPUT_NAME rois_${MODULE_NAME})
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
install(TARGETS ${MODULE_NAME} EXPORT rois_targets ARCHIVE DESTINATION lib)

if(BUILD_TESTING)
  set(TEST_SOURCES
    test/runtime_test.cpp
    test/environment_test.cpp
    # Enable after RuntimeOptions, diagnostics() and src/runtime_impl.hpp exist.
    # test/runtime_state_test.cpp
  )
  ament_add_gtest(${MODULE_NAME}_test ${TEST_SOURCES})
  target_include_directories(${MODULE_NAME}_test PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/src)
  target_link_libraries(${MODULE_NAME}_test ${MODULE_NAME} rclcpp::rclcpp)
endif()

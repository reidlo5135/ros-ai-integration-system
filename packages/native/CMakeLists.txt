cmake_minimum_required(VERSION 3.22)
project(rais VERSION 0.0.1 LANGUAGES C CXX)

# Without a build type CMake does not optimize, which makes analytics about 100 times slower.
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE RelWithDebInfo CACHE STRING "Build type" FORCE)
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)
set(CMAKE_CXX_VISIBILITY_PRESET hidden)
set(CMAKE_VISIBILITY_INLINES_HIDDEN ON)

# Only build tools here. ROS packages are found in runtime/, so core and analytics cannot link them.
find_package(ament_cmake REQUIRED)
if(BUILD_TESTING)
  find_package(ament_cmake_gtest REQUIRED)
endif()

add_subdirectory(core)
add_subdirectory(analytics)
add_subdirectory(runtime)

# Consumers use find_package(rais), then rais::core, rais::analytics and rais::runtime. The
# dependencies are what they need to link the static libraries.
ament_export_targets(rais_targets NAMESPACE rais::)
ament_export_dependencies(Eigen3 rclcpp nav_msgs rmw_implementation)
ament_package()

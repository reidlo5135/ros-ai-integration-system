# Value types and the queue, all in headers. No ROS and no N-API here.
set(MODULE_NAME core)

add_library(${MODULE_NAME} INTERFACE)
target_include_directories(${MODULE_NAME} INTERFACE
  $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
  $<INSTALL_INTERFACE:include>)
target_compile_features(${MODULE_NAME} INTERFACE cxx_std_20)
target_compile_definitions(${MODULE_NAME} INTERFACE RAIS_VERSION="${PROJECT_VERSION}")

install(DIRECTORY include/ DESTINATION include)
install(TARGETS ${MODULE_NAME} EXPORT rais_targets)

if(BUILD_TESTING)
  ament_add_gtest(${MODULE_NAME}_test test/version_test.cpp test/bounded_queue_test.cpp)
  target_link_libraries(${MODULE_NAME}_test ${MODULE_NAME})
endif()

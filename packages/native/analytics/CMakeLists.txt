# Geometry on maps and scans. Knows neither ROS nor N-API, so it can be tested and used anywhere.
set(MODULE_NAME analytics)

find_package(Eigen3 REQUIRED NO_MODULE)

set(SOURCES
  src/grid_map.cpp
  src/scan_evidence.cpp
  src/localization_trust.cpp
)
add_library(${MODULE_NAME} STATIC ${SOURCES})
set_target_properties(${MODULE_NAME} PROPERTIES OUTPUT_NAME rais_${MODULE_NAME})
target_include_directories(${MODULE_NAME} PUBLIC
  $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
  $<INSTALL_INTERFACE:include>)
target_compile_options(${MODULE_NAME} PRIVATE -Wall -Wextra -Wpedantic)
target_link_libraries(${MODULE_NAME} PUBLIC core Eigen3::Eigen)

install(DIRECTORY include/ DESTINATION include)
install(TARGETS ${MODULE_NAME} EXPORT rais_targets ARCHIVE DESTINATION lib)

if(BUILD_TESTING)
  ament_add_gtest(${MODULE_NAME}_test
    test/grid_map_test.cpp
    test/scan_evidence_test.cpp
    test/localization_trust_test.cpp)
  target_link_libraries(${MODULE_NAME}_test ${MODULE_NAME})

  # Judges scans from stdin, to compare the rule with another implementation. Not installed.
  add_executable(trust_probe test/trust_probe.cpp)
  target_link_libraries(trust_probe PRIVATE ${MODULE_NAME})
endif()

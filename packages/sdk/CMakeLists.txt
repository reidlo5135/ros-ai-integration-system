cmake_minimum_required(VERSION 3.22)
project(rais_binding LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)
set(CMAKE_CXX_VISIBILITY_PRESET hidden)
set(CMAKE_VISIBILITY_INLINES_HIDDEN ON)

if(NOT CMAKE_JS_INC)
  message(FATAL_ERROR "Build with cmake-js: npm run build:sdk at the repository root")
endif()

# packages/native, as npm run build:native installs it. A sourced overlay wins over the hint.
find_package(rais REQUIRED HINTS ${CMAKE_CURRENT_SOURCE_DIR}/../../install/rais)

# include_dir is relative to where node runs, so resolve it.
execute_process(
  COMMAND node -p "require('path').resolve(require('node-addon-api').include_dir)"
  WORKING_DIRECTORY ${PROJECT_SOURCE_DIR}
  OUTPUT_VARIABLE NODE_ADDON_API_DIR
  OUTPUT_STRIP_TRAILING_WHITESPACE
  COMMAND_ERROR_IS_FATAL ANY)

set(MODULE_NAME binding)
set(EXPORTS_MAP ${CMAKE_CURRENT_SOURCE_DIR}/binding/exports.map)

set(SOURCES
  binding/addon.cpp
  binding/convert.cpp
  binding/runtime_wrap.cpp
)
add_library(${MODULE_NAME} SHARED ${SOURCES} ${CMAKE_JS_SRC})
# The TypeScript client loads build/Release/rais.node.
set_target_properties(${MODULE_NAME} PROPERTIES OUTPUT_NAME rais PREFIX "" SUFFIX ".node")
target_include_directories(${MODULE_NAME} PRIVATE ${CMAKE_JS_INC} ${NODE_ADDON_API_DIR})
# CPP_EXCEPTIONS_ALL also turns std::exception, which rclcpp throws, into a JS Error.
target_compile_definitions(${MODULE_NAME} PRIVATE
  NAPI_VERSION=8 NODE_ADDON_API_CPP_EXCEPTIONS_ALL)
target_compile_options(${MODULE_NAME} PRIVATE -Wall -Wextra -Wpedantic)
target_link_libraries(${MODULE_NAME} PRIVATE ${CMAKE_JS_LIB} rais::runtime rais::core)
# Hidden visibility does not cover symbols that rclcpp headers mark as public.
target_link_options(${MODULE_NAME} PRIVATE "LINKER:--version-script=${EXPORTS_MAP}")
set_target_properties(${MODULE_NAME} PROPERTIES LINK_DEPENDS ${EXPORTS_MAP})

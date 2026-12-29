# Built by localization-trust.test.mjs, against the library that "npm run build:native" installed.
cmake_minimum_required(VERSION 3.28)
project(rais_trust_eval CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

find_package(rais REQUIRED)

add_executable(trust_eval trust_eval.cpp)
target_compile_options(trust_eval PRIVATE -Wall -Wextra -Wpedantic)
target_link_libraries(trust_eval PRIVATE rais::analytics)
